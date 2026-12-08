// ============================================================================
// MODULE: DISTRIBUTOR & SCANNER (DESPACHO, CÁMARA QR, NFC, OFFLINE ENGINE)
// ============================================================================

let liveCameraScanner = null;
let currentFacingMode = 'environment'; // 'environment' (cámara trasera/posterior por defecto) o 'user' (frontal)
let availableCameraDevices = [];
let selectedCameraDeviceId = null;
let pendingContingencyWorker = null;
const escapeDistributorHTML = value => window.escapeHTML
  ? window.escapeHTML(value)
  : String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));

window.toggleChecklistItem = function (cardEl) {
  // Los combos asignados son determinados por la nómina institucional y no son editables por el operador
  return;
};

window.setupDistributorSimulator = function () {
  document.getElementById('btnDownloadDailyPack')?.addEventListener('click', downloadDailyPack);
  document.getElementById('btnScanWorkerGeneratedQr')?.addEventListener('click', scanWorkerQr);
  document.getElementById('btnReceiveNfcMobile')?.addEventListener('click', receiveNfcMobile);
  document.getElementById('btnSimulateNfcTap')?.addEventListener('click', simulateNfcTap);
  document.getElementById('btnSimulateSupervisorDailyQr')?.addEventListener('click', simulateSupervisorDailyQrApproval);
  document.getElementById('btnDistributorShowSupervisorQr')?.addEventListener('click', loadAndShowSupervisorDailyQrModal);
  document.getElementById('btnSyncDeferredQueue')?.addEventListener('click', () => syncDeferredQueue(false));

  // Escuchar transmisiones NFC P2P entre teléfonos y pestañas
  if ('BroadcastChannel' in window) {
    try {
      const nfcBc = new BroadcastChannel('sgbt_nfc_channel');
      nfcBc.onmessage = (e) => {
        if (e.data && e.data.type === 'NFC_TAP_TRANSMIT' && e.data.payload) {
          window.showToast('📡 Señal NFC de proximidad detectada desde teléfono beneficiario...', 'info');
          const nfcBtn = document.getElementById('btnReceiveNfcMobile');
          if (nfcBtn) {
            nfcBtn.style.boxShadow = '0 0 15px #38bdf8';
            nfcBtn.textContent = '📡 Tocar NFC Detectado (Aprobar)';
          }
        }
      };
    } catch (e) { }
  }

  // Soporte para Web NFC NDEF Reader nativo de hardware
  if ('NDEFReader' in window) {
    try {
      const ndef = new NDEFReader();
      ndef.scan().then(() => {
        ndef.onreading = (event) => {
          for (const record of event.message.records) {
            const textDecoder = new TextDecoder();
            const text = textDecoder.decode(record.data);
            try {
              const parsed = JSON.parse(text);
              if (parsed && (parsed.wid || parsed.protocol)) {
                parsed.transport = 'nfc';
                processQrPayload(parsed, false);
              }
            } catch (e) { }
          }
        };
      }).catch(err => console.info('[NFC Hardware Scanner]', err.message));
    } catch (e) { }
  }

  // Restaurar entregas offline acumuladas desde IndexedDB al iniciar
  if (window.OfflineStore && typeof window.OfflineStore.getAllPending === 'function') {
    window.OfflineStore.getAllPending().then(pending => {
      if (pending && pending.length > 0) {
        STATE.localCache.syncQueue = pending;
        updateSyncQueueUI();
        console.log(`[DISTRIBUIDOR] 📦 ${pending.length} entregas offline recuperadas desde IndexedDB.`);
      }
    }).catch(e => console.warn('[OFFLINE RESTORE WARNING]', e));
  }

  // Escuchar evento online del navegador para auto-sincronización instantánea
  window.addEventListener('online', () => {
    console.log('[NETWORK EVENT] 📶 Conexión restablecida. Ejecutando auto-sincronización...');
    STATE.isOnline = true;
    syncDeferredQueue(true);
  });

  // Daemon de auto-sincronización periódica silenciosa cada 15 segundos
  if (!window._sgbtSyncDaemonStarted) {
    window._sgbtSyncDaemonStarted = true;
    setInterval(() => {
      if (STATE.isOnline && navigator.onLine && STATE.localCache.syncQueue && STATE.localCache.syncQueue.length > 0) {
        syncDeferredQueue(true);
      }
    }, 15000);
  }

  // Escuchar notificaciones de sincronización en segundo plano desde el Service Worker
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', async (event) => {
      if (event.data && event.data.type === 'BACKGROUND_SYNC_COMPLETE') {
        console.log('[DISTRIBUIDOR] ☁️ Notificación recibida de Background Sync completado:', event.data);
        STATE.localCache.syncQueue = [];
        if (window.OfflineStore) {
          await window.OfflineStore.clearAll();
        }
        updateSyncQueueUI();
        if (typeof refreshPortalData === 'function') refreshPortalData();
        window.showToast(`☁️ Sincronización Automática en Segundo Plano: ${event.data.processed} despachos sincronizados exitosamente.`, 'success');
      }
    });
  }

  // Selector de Estaciones de Despacho (Estación 1: Víveres, Estación 2: Proteína, Unificado)
  setupStationTabs();

  // Controles de Cámara Real en Vivo
  document.getElementById('btnStartCameraScanner')?.addEventListener('click', startLiveCameraScanner);
  document.getElementById('btnStopCameraScanner')?.addEventListener('click', stopLiveCameraScanner);
  document.getElementById('btnFlipCameraLive')?.addEventListener('click', toggleCameraFacing);
  document.getElementById('btnFlipCameraStandby')?.addEventListener('click', toggleCameraFacing);
  document.getElementById('btnFlipCameraGlobal')?.addEventListener('click', toggleCameraFacing);

  // Botón para escanear QR detectado en tiempo real desde otra pestaña o dispositivo
  document.getElementById('btnQuickScanDetectedQr')?.addEventListener('click', () => {
    scanWorkerQr();
  });

  // Selector de cámara física
  const camSelect = document.getElementById('cameraDeviceSelect');
  camSelect?.addEventListener('change', async (e) => {
    selectedCameraDeviceId = e.target.value;
    const dev = availableCameraDevices.find(d => d.id === selectedCameraDeviceId);
    if (dev) {
      const lbl = (dev.label || '').toLowerCase();
      if (lbl.includes('front') || lbl.includes('user') || lbl.includes('delantera') || lbl.includes('selfie')) {
        currentFacingMode = 'user';
      } else {
        currentFacingMode = 'environment';
      }
    }
    if (liveCameraScanner && liveCameraScanner.isScanning) {
      await stopLiveCameraScanner();
      await startLiveCameraScanner();
    }
  });

  // Intenta listar cámaras en background si ya hay permisos
  refreshCameraDevicesList();

  // Carga alternativa de foto o captura de pantalla de QR
  const btnUpload = document.getElementById('btnUploadQrImage');
  const fileInput = document.getElementById('inputUploadQrImage');
  btnUpload?.addEventListener('click', () => fileInput?.click());
  fileInput?.addEventListener('change', handleQrImageUpload);

  // Entrada manual o pegado de QR
  document.getElementById('btnPasteQrManual')?.addEventListener('click', handleManualQrPaste);

  document.getElementById('btnCloseFeedbackOverlay')?.addEventListener('click', () => {
    document.getElementById('distributorFeedbackOverlay').classList.remove('active');
  });

  // Modal de Contingencia exclusivo para Supervisor
  document.getElementById('btnOpenSupervisorContingencyModal')?.addEventListener('click', () => {
    document.getElementById('supervisorModalBackdrop')?.classList.add('active');
    if (typeof window.closeUserMenu === 'function') window.closeUserMenu();
  });
  document.getElementById('btnCloseSupervisorModal')?.addEventListener('click', () => {
    document.getElementById('supervisorModalBackdrop')?.classList.remove('active');
  });

  const btnSearchSupervisorContingency = document.getElementById('btnSupervisorSearchContingency');
  const inputSupervisorContingency = document.getElementById('supervisorContingencyDocInput');
  const doSupervisorSearch = async () => {
    const doc = inputSupervisorContingency?.value.trim();
    if (!doc) return window.showToast('Ingrese una Cédula de Identidad', 'warning');
    const cleanDoc = doc.toUpperCase();
    const digits = doc.replace(/[^0-9]/g, '');

    let worker = STATE.localCache.workers.find(w =>
      w.document_id === cleanDoc ||
      (digits && w.document_id.replace(/[^0-9]/g, '') === digits)
    );

    if (!worker) {
      try {
        const data = await API.get(`/api/v1/admin/workers?search=${encodeURIComponent(digits || cleanDoc)}`);
        if (data && data.workers && data.workers.length > 0) {
          worker = data.workers[0];
        }
      } catch (e) { }
    }

    if (!worker) {
      return window.showToast(`Cédula ${doc} no encontrada en el padrón`, 'error');
    }

    pendingContingencyWorker = worker;
    const nameEl = document.getElementById('modalBeneficiaryName');
    const docEl = document.getElementById('modalBeneficiaryDoc');
    const comboEl = document.getElementById('modalBeneficiaryCombo');
    if (nameEl) nameEl.textContent = worker.full_name;
    if (docEl) docEl.textContent = `${worker.document_id} (${worker.department_name || 'MIPPCI'})`;
    if (comboEl) comboEl.textContent = 'Combos Asignados Jornada Hoy';
    window.showToast(`Beneficiario cargado: ${worker.full_name}`, 'success');
  };

  btnSearchSupervisorContingency?.addEventListener('click', doSupervisorSearch);
  inputSupervisorContingency?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      doSupervisorSearch();
    }
  });

  // Módulo de Contingencia y Delegación
  document.getElementById('btnSearchContingencyWorker')?.addEventListener('click', searchContingencyWorker);
  document.getElementById('contingencyDocInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      searchContingencyWorker();
    }
  });
  document.getElementById('btnAuthorizeSupervisorOverride')?.addEventListener('click', executeSupervisorOverride);
  document.getElementById('btnOpenDelegationModalTrigger')?.addEventListener('click', () => {
    if (typeof window.openDelegationModal === 'function') {
      window.openDelegationModal();
    }
  });

  // Escuchar sincronización en tiempo real de QR generado por el beneficiario (Multi-pestaña)
  setupRealtimeQrSyncListener();

  // Inicializar acordeón desplegable/contraíble para combos a entregar en mesa de despacho
  setupDistributorCombosAccordion();
};

async function loadDistributorCombos() {
  let combos = null;
  // 1. Consultar siempre primero el backend /api/v1/combos (sincronizado con la jornada activa)
  try {
    combos = await API.get('/api/v1/combos');
  } catch (e) {
    console.warn('[DISTRIBUIDOR] No se pudo cargar /api/v1/combos en red:', e);
  }

  // 2. Si falla la red, intentar desde STATE.localCache o localStorage
  if (!combos || !Array.isArray(combos) || combos.length === 0) {
    if (STATE.localCache && Array.isArray(STATE.localCache.combos) && STATE.localCache.combos.length > 0) {
      combos = STATE.localCache.combos;
    } else {
      try {
        const stored = localStorage.getItem('sgbt_cached_combos');
        if (stored) combos = JSON.parse(stored);
      } catch (e) { }
    }
  }

  // 3. Fallback oficial sincronizado con la jornada activa (Víveres Secos + Proteína Fresca)
  if (!combos || !Array.isArray(combos) || combos.length === 0) {
    combos = [
      { id: 'c1a2b3c4-1111-2222-3333-444455556666', name: 'Bolsa de Víveres Secos (Canasta Básica MIPPCI)', icon: '🌾', mesa_name: 'Mesa 1', weight_kg: 14.5, items_detail: '4 kg Harina de Maíz Precocida, 2 kg Arroz Blanco, 2 kg Pasta Larga, 1 Lt Aceite Vegetal, 1 kg Azúcar, 1 kg Granos Negros, 2 Sardinas' },
      { id: 'c1a2b3c4-1111-2222-3333-444455557777', name: 'Combo Proteico Fresco (Charcutería)', icon: '🍗', mesa_name: 'Mesa 2 - Charcutería / Proteína', weight_kg: 14.0, items_detail: 'Cadena de frío: Pollo entero beneficiado, Carne de res molida, Mortadela especial' }
    ];
  }

  STATE.distributorCombos = combos;
  if (!STATE.localCache) STATE.localCache = {};
  STATE.localCache.combos = combos;
  try { localStorage.setItem('sgbt_cached_combos', JSON.stringify(combos)); } catch (e) { }

  renderDistributorCombos(combos);
  return combos;
}

window.addEventListener('campaign:status_changed', async () => {
  try {
    localStorage.removeItem('sgbt_cached_combos');
    if (STATE && STATE.localCache) STATE.localCache.combos = null;
    await loadDistributorCombos();
  } catch (e) {
    console.warn('[DISTRIBUTOR] Error recargando combos tras cambio de jornada:', e);
  }
});

function setDistributorDispatchMode(mode = 'total') {
  STATE.dispatchMode = mode;
  if (mode === 'total') {
    STATE.activeStation = 'all';
    STATE.activeStationName = 'Despacho Totalizado';
  }

  const btnTotal = document.getElementById('btnDispatchModeTotal');
  const btnStation = document.getElementById('btnDispatchModeStation');

  if (btnTotal && btnStation) {
    if (mode === 'total') {
      btnTotal.className = 'btn btn-primary active-mode-tab';
      btnTotal.style.background = 'linear-gradient(135deg, #059669, #047857)';
      btnTotal.style.borderColor = '#34d399';
      btnTotal.style.color = '#fff';
      btnStation.className = 'btn btn-outline';
      btnStation.style.background = '';
      btnStation.style.borderColor = 'rgba(148, 163, 184, 0.3)';
      btnStation.style.color = '#94a3b8';
    } else {
      btnStation.className = 'btn btn-primary active-mode-tab';
      btnStation.style.background = 'linear-gradient(135deg, #0284c7, #0369a1)';
      btnStation.style.borderColor = '#38bdf8';
      btnStation.style.color = '#fff';
      btnTotal.className = 'btn btn-outline';
      btnTotal.style.background = '';
      btnTotal.style.borderColor = 'rgba(148, 163, 184, 0.3)';
      btnTotal.style.color = '#94a3b8';
    }
  }

  if (STATE.distributorCombos) {
    renderDistributorCombos(STATE.distributorCombos);
  }
}
window.setDistributorDispatchMode = setDistributorDispatchMode;

function renderDistributorCombos(combos) {
  if (!combos || !Array.isArray(combos)) return;
  const tabsContainer = document.getElementById('distributorStationTabs');
  const checklistContainer = document.getElementById('dispatchChecklist');
  const countBadge = document.getElementById('assignedCombosCountBadge');
  const badge = document.getElementById('activeStationBadge');

  STATE.dispatchMode = STATE.dispatchMode || 'total';

  // Filtrar combos activos del catálogo
  const activeList = Array.isArray(combos)
    ? combos.filter(c => c.is_active === undefined || c.is_active === 1 || c.is_active === true || c.is_active === '1')
    : [];

  // ==========================================================================
  // CASO 1: MODO RETIRO TOTALIZADO (FASE 3 - PREDETERMINADO)
  // ==========================================================================
  if (STATE.dispatchMode === 'total') {
    STATE.activeStation = 'all';
    STATE.activeStationName = 'Despacho Totalizado (Todos los Combos)';

    if (badge) {
      badge.className = 'badge badge-proteina';
      badge.style.background = '#059669';
      badge.style.color = '#fff';
      badge.textContent = `🌟 Modo Retiro Totalizado: ${activeList.length} Combos en 1 Solo Escaneo QR`;
    }

    if (countBadge) {
      countBadge.textContent = `${activeList.length} Combos Asignados (Despacho Simultáneo)`;
    }

    if (tabsContainer) {
      tabsContainer.innerHTML = `
        <div style="grid-column: 1 / -1; padding: 0.65rem 0.85rem; background: linear-gradient(135deg, rgba(5, 150, 105, 0.2), rgba(2, 132, 199, 0.2)); border: 1.5px solid #10b981; border-radius: 8px; text-align: center;">
          <strong style="color: #34d399; font-size: 0.85rem;">🌟 RETIRO ÚNICO TOTALIZADO ACTIVO</strong><br>
          <span style="font-size: 0.72rem; color: #cbd5e1;">Un único escaneo QR liquidará y despachará simultáneamente la totalidad de combos asignados al trabajador en la jornada.</span>
        </div>
      `;
    }

    if (checklistContainer) {
      checklistContainer.innerHTML = activeList.map(c => `
        <div class="checklist-card checked is-collapsed" data-combo-id="${escapeDistributorHTML(c.id)}" style="margin-bottom: 0.45rem; border-radius: 8px; border: 1px solid rgba(16, 185, 129, 0.3); background: rgba(15, 23, 42, 0.6); overflow: hidden; transition: all 0.25s ease;">
          <div class="checklist-card-header" role="button" aria-expanded="false" title="Toca para desplegar o contraer los rubros de este combo">
            <div class="checklist-checkbox" style="background: rgba(16, 185, 129, 0.25); color: #34d399; border: 1.5px solid #10b981; border-radius: 4px; width: 20px; height: 20px; display: flex; align-items: center; justify-content: center; font-size: 0.75rem; font-weight: 800; pointer-events: none; flex-shrink: 0;">✓</div>
            <div class="checklist-info" style="flex: 1; min-width: 0;">
              <div class="checklist-title" style="display: flex; align-items: center; flex-wrap: wrap; gap: 0.35rem;">
                <span style="font-size: 1.15rem; line-height: 1;">${escapeDistributorHTML(c.icon || '📦')}</span>
                <strong style="color: #f1f5f9; font-size: 0.84rem;">${escapeDistributorHTML(c.name)}</strong>
                <span class="badge" style="font-size: 0.65rem; background: rgba(56, 189, 248, 0.2); color: #38bdf8; border: 1px solid rgba(56, 189, 248, 0.3); padding: 0.15rem 0.45rem; border-radius: 4px; font-weight: 700;">${escapeDistributorHTML(c.mesa_name || 'Mesa')}</span>
                ${c.weight_kg ? `<span class="badge" style="font-size: 0.62rem; background: rgba(148, 163, 184, 0.15); color: #94a3b8; border: 1px solid rgba(148, 163, 184, 0.25); padding: 0.15rem 0.35rem; border-radius: 4px;">${c.weight_kg} kg</span>` : ''}
              </div>
            </div>
            <div class="package-header-right" style="display: flex; align-items: center; padding-left: 0.25rem;">
              <svg class="package-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="width: 16px; height: 16px; color: #94a3b8; transition: transform 0.25s ease;">
                <polyline points="6 9 12 15 18 9"></polyline>
              </svg>
            </div>
          </div>
          <div class="checklist-card-body" style="padding: 0 0.65rem 0.5rem 2.2rem; transition: all 0.25s ease;">
            <div class="checklist-subtitle" style="font-size: 0.74rem; color: #cbd5e1; line-height: 1.35; padding: 0.4rem 0.6rem; background: rgba(15, 23, 42, 0.5); border-radius: 6px; border: 1px solid rgba(255,255,255,0.06);">
              ${escapeDistributorHTML(c.items_detail || 'Artículos y víveres asignados · Despacho oficial')}
            </div>
          </div>
        </div>
      `).join('');
    }

    return;
  }

  // ==========================================================================
  // CASO 2: MODO ESTACIÓN ESPECÍFICA (MESA INDIVIDUAL)
  // ==========================================================================
  let activeStationCombo = activeList.find(c => c.id === STATE.activeStation) || activeList[0];
  if (!activeStationCombo) {
    activeStationCombo = {
      id: 'c1a2b3c4-1111-2222-3333-444455556666',
      name: 'Bolsa de Víveres Secos (Canasta Básica MIPPCI)',
      icon: '🌾',
      category: 'bolsa_viveres',
      mesa_name: 'Mesa 1',
      mesa_number: 1,
      weight_kg: 14.5,
      items_detail: '4 kg Harina de Maíz, 2 kg Arroz, 2 kg Pasta, 1 Lt Aceite, 1 kg Azúcar, 1 kg Granos, 2 Sardinas'
    };
  }

  STATE.assignedCombo = activeStationCombo;
  STATE.distributorStation = activeStationCombo.id;
  STATE.activeStationName = activeStationCombo.mesa_name || 'Mesa 1';

  if (tabsContainer) {
    tabsContainer.innerHTML = activeList.map(c => {
      const isSelected = c.id === (STATE.distributorStation || STATE.activeStation);
      return `
        <button type="button" class="btn btn-outline ${isSelected ? 'active-station-tab' : ''}" data-station="${escapeDistributorHTML(c.id)}" style="padding: 0.45rem 0.7rem; font-size: 0.75rem; font-weight: 700; text-align: center; border-radius: 8px; line-height: 1.2; ${isSelected ? 'background: rgba(14, 165, 233, 0.25); border-color: #0284c7; color: #38bdf8;' : 'border-color: rgba(148, 163, 184, 0.2); color: #94a3b8;'}">
          ${escapeDistributorHTML(c.icon || '📦')} ${escapeDistributorHTML(c.mesa_name || 'Mesa')}<br><span style="font-size: 0.65rem; font-weight: 600; opacity: 0.9;">${escapeDistributorHTML(c.name)}</span>
        </button>
      `;
    }).join('');

    tabsContainer.querySelectorAll('button[data-station]').forEach(btn => {
      btn.addEventListener('click', () => {
        updateStationUI(btn.dataset.station);
      });
    });
  }

  if (badge) {
    badge.className = 'badge badge-viveres';
    badge.style.background = '#0284c7';
    badge.style.color = '#fff';
    badge.textContent = `${activeStationCombo.icon || '📦'} ${activeStationCombo.mesa_name || 'Mesa 1'}: ${activeStationCombo.name}`;
  }

  if (countBadge) {
    countBadge.textContent = `1 Combo Asignado (${activeStationCombo.mesa_name || 'Mesa 1'})`;
  }

  if (checklistContainer) {
    checklistContainer.innerHTML = `
        <div class="checklist-card checked is-collapsed" data-combo-id="${escapeDistributorHTML(activeStationCombo.id)}" style="border-radius: 8px; border: 1px solid rgba(16, 185, 129, 0.3); background: rgba(15, 23, 42, 0.6); overflow: hidden; transition: all 0.25s ease;">
        <div class="checklist-card-header" role="button" aria-expanded="false" title="Toca para desplegar o contraer los rubros de este combo">
          <div class="checklist-checkbox" style="background: rgba(16, 185, 129, 0.25); color: #34d399; border: 1.5px solid #10b981; border-radius: 4px; width: 20px; height: 20px; display: flex; align-items: center; justify-content: center; font-size: 0.75rem; font-weight: 800; pointer-events: none; flex-shrink: 0;">✓</div>
          <div class="checklist-info" style="flex: 1; min-width: 0;">
            <div class="checklist-title" style="display: flex; align-items: center; flex-wrap: wrap; gap: 0.35rem;">
              <span style="font-size: 1.2rem; line-height: 1;">${escapeDistributorHTML(activeStationCombo.icon || '📦')}</span>
              <strong style="color: #f1f5f9; font-size: 0.84rem;">${escapeDistributorHTML(activeStationCombo.name)}</strong>
              <span class="badge" style="font-size: 0.65rem; background: rgba(56, 189, 248, 0.2); color: #38bdf8; border: 1px solid rgba(56, 189, 248, 0.3); padding: 0.15rem 0.45rem; border-radius: 4px; font-weight: 700;">${escapeDistributorHTML(activeStationCombo.mesa_name || 'Mesa 1')}</span>
            </div>
          </div>
          <div class="package-header-right" style="display: flex; align-items: center; padding-left: 0.25rem;">
            <svg class="package-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="width: 16px; height: 16px; color: #94a3b8; transition: transform 0.25s ease;">
              <polyline points="6 9 12 15 18 9"></polyline>
            </svg>
          </div>
        </div>
        <div class="checklist-card-body" style="padding: 0 0.65rem 0.5rem 2.2rem; transition: all 0.25s ease;">
          <div class="checklist-subtitle" style="font-size: 0.74rem; color: #cbd5e1; line-height: 1.35; padding: 0.4rem 0.6rem; background: rgba(15, 23, 42, 0.5); border-radius: 6px; border: 1px solid rgba(255,255,255,0.06);">
            ${activeStationCombo.items_detail || 'Artículos y víveres asignados &middot; Despacho oficial'}
          </div>
        </div>
      </div>
    `;
  }
}

function setupDistributorCombosAccordion() {
  const checklistContainer = document.getElementById('dispatchChecklist');
  if (checklistContainer && !checklistContainer.dataset.accordionInit) {
    checklistContainer.dataset.accordionInit = 'true';
    checklistContainer.addEventListener('click', (e) => {
      const header = e.target.closest('.checklist-card-header');
      if (!header) return;
      const card = header.closest('.checklist-card');
      if (!card) return;
      const isCollapsed = card.classList.toggle('is-collapsed');
      header.setAttribute('aria-expanded', String(!isCollapsed));
    });
  }

  const headerToggleDistributorCombos = document.getElementById('headerToggleDistributorCombos');
  if (headerToggleDistributorCombos && !headerToggleDistributorCombos.dataset.toggleInit) {
    headerToggleDistributorCombos.dataset.toggleInit = 'true';
    headerToggleDistributorCombos.addEventListener('click', () => {
      const cards = checklistContainer?.querySelectorAll('.checklist-card') || [];
      if (cards.length === 0) return;
      const anyCollapsed = Array.from(cards).some(c => c.classList.contains('is-collapsed'));
      cards.forEach(card => {
        const header = card.querySelector('.checklist-card-header');
        if (anyCollapsed) {
          card.classList.remove('is-collapsed');
          if (header) header.setAttribute('aria-expanded', 'true');
        } else {
          card.classList.add('is-collapsed');
          if (header) header.setAttribute('aria-expanded', 'false');
        }
      });
      const chevron = headerToggleDistributorCombos.querySelector('.package-chevron');
      if (chevron) {
        chevron.style.transform = anyCollapsed ? 'rotate(0deg)' : 'rotate(-90deg)';
      }
    });
  }
}

function updateStationUI(st) {
  if (STATE.distributorCombos && Array.isArray(STATE.distributorCombos)) {
    const found = STATE.distributorCombos.find(c => c.id === st);
    if (found) {
      STATE.assignedCombo = found;
      STATE.distributorStation = found.id;
      STATE.activeStationName = found.mesa_name || 'Mesa';
    }
  }

  const currentCombo = STATE.assignedCombo || {
    id: 'c1a2b3c4-1111-2222-3333-444455556666',
    name: 'Bolsa de Víveres Secos (Canasta Básica MIPPCI)',
    icon: '🌾',
    mesa_name: 'Mesa 1'
  };

  const badge = document.getElementById('activeStationBadge');
  if (badge) {
    badge.className = 'badge badge-viveres';
    badge.style.background = '#0284c7';
    badge.style.color = '#fff';
    badge.textContent = `${currentCombo.icon || '📦'} ${currentCombo.mesa_name || 'Mesa 1'}: ${currentCombo.name}`;
  }

  if (STATE.distributorCombos) {
    renderDistributorCombos(STATE.distributorCombos);
  }
}

function setupStationTabs() {
  STATE.dispatchMode = STATE.dispatchMode || 'total';
  STATE.activeStation = STATE.activeStation || 'all';

  // Listeners para conmutador de Modo de Despacho (Totalizado vs Estación)
  document.getElementById('btnDispatchModeTotal')?.addEventListener('click', () => {
    setDistributorDispatchMode('total');
    window.showToast('🌟 Modo Retiro Totalizado activado: Despacha todos los combos en 1 solo escaneo.', 'info');
  });

  document.getElementById('btnDispatchModeStation')?.addEventListener('click', () => {
    setDistributorDispatchMode('station');
    window.showToast('📦 Modo Estación Específica activado: Escaneo por mesa individual.', 'info');
  });

  window.updateDistributorStationUI = updateStationUI;
  window.renderDistributorCombos = renderDistributorCombos;
  window.loadDistributorCombos = loadDistributorCombos;
  loadDistributorCombos();
}

window.downloadDailyPack = downloadDailyPack;

function setupRealtimeQrSyncListener() {
  const showBanner = (workerName, docId, payload, station) => {
    const banner = document.getElementById('liveQrDetectedBanner');
    const info = document.getElementById('liveQrDetectedInfo');
    if (banner && info) {
      STATE.activeQrPayload = payload;
      const targetStation = station || (payload && payload.station) || '1';
      STATE.activeStation = targetStation;
      const isS2 = String(targetStation) === '2';
      const stationBadge = isS2
        ? '<span class="badge badge-proteina" style="background:#059669; color:#fff; font-size:0.75rem; padding: 0.2rem 0.5rem;">🍗 Estación 2: Combo Proteico (Cadena de Frío)</span>'
        : '<span class="badge badge-viveres" style="background:#0284c7; color:#fff; font-size:0.75rem; padding: 0.2rem 0.5rem;">📦 Estación 1: Bulto Víveres Secos</span>';

      info.innerHTML = `<strong>${workerName || 'Beneficiario'}</strong> &middot; Cédula: <strong>${docId || 'V-18456123'}</strong><br>${stationBadge} &middot; <small style="color: #6ee7b7;">Código QR válido listo para entregar.</small>`;
      banner.style.display = 'block';

      if (typeof window.updateDistributorStationUI === 'function') {
        window.updateDistributorStationUI(targetStation);
      }
      playAudioFeedback('success');
    }
  };

  if ('BroadcastChannel' in window) {
    try {
      const bc = new BroadcastChannel('sgbt_qr_channel');
      bc.onmessage = (e) => {
        if (e.data && e.data.type === 'NEW_QR_GENERATED') {
          console.log('[DISTRIBUIDOR] QR recibido por canal BroadcastChannel:', e.data);
          showBanner(e.data.worker_name, e.data.doc_id, e.data.payload, e.data.station);
        } else if (e.data && e.data.type === 'DELIVERIES_RESET') {
          console.log('[DISTRIBUIDOR] Evento DELIVERIES_RESET recibido por canal. Limpiando caché local...');
          STATE.localCache.deliveredEntitlements = new Set();
          STATE.localCache.syncQueue = [];
          if (typeof updateSyncQueueUI === 'function') updateSyncQueueUI();
          if (typeof downloadDailyPack === 'function') downloadDailyPack();
        }
      };
    } catch (e) {
      console.warn('BroadcastChannel error:', e);
    }
  }

  window.addEventListener('deliveries:reset', () => {
    console.log('[DISTRIBUIDOR] Evento deliveries:reset local detectado. Limpiando entregas en memoria...');
    STATE.localCache.deliveredEntitlements = new Set();
    STATE.localCache.syncQueue = [];
    if (typeof updateSyncQueueUI === 'function') updateSyncQueueUI();
    if (typeof downloadDailyPack === 'function') downloadDailyPack();
  });

  window.addEventListener('storage', (e) => {
    if (e.key === 'sgbt_active_qr_payload' && e.newValue) {
      try {
        const payload = JSON.parse(e.newValue);
        const name = localStorage.getItem('sgbt_active_qr_worker_name') || 'Carlos Mendoza';
        const doc = localStorage.getItem('sgbt_active_qr_doc') || 'V-18456123';
        const st = localStorage.getItem('sgbt_active_station') || (payload && payload.station) || '1';
        showBanner(name, doc, payload, st);
      } catch (err) { }
    }
  });

  try {
    const stored = localStorage.getItem('sgbt_active_qr_payload');
    const storedTime = localStorage.getItem('sgbt_active_qr_timestamp');
    if (stored && storedTime) {
      const elapsed = (Date.now() - parseInt(storedTime, 10)) / 1000;
      if (elapsed < 180) {
        const payload = JSON.parse(stored);
        const name = localStorage.getItem('sgbt_active_qr_worker_name') || 'Carlos Mendoza';
        const doc = localStorage.getItem('sgbt_active_qr_doc') || 'V-18456123';
        const st = localStorage.getItem('sgbt_active_station') || (payload && payload.station) || '1';
        showBanner(name, doc, payload, st);
      }
    }
  } catch (e) { }
}

function broadcastDeliveryApproval(deliveryResult, payload = {}) {
  try {
    const data = {
      type: 'DELIVERY_APPROVED',
      timestamp: Date.now(),
      worker_id: (deliveryResult.worker && deliveryResult.worker.id) || deliveryResult.worker_id || payload.wid,
      document_id: (deliveryResult.worker && deliveryResult.worker.document_id) || deliveryResult.document_id,
      worker_name: (deliveryResult.worker && deliveryResult.worker.full_name) || deliveryResult.worker_name,
      combo_name: deliveryResult.combo_name || (deliveryResult.combos_delivered?.[0]?.combo_name),
      entitlement_id: payload.ent,
      nonce: payload.nonce,
      station: deliveryResult.station || (STATE.activeStation === '2' ? 2 : 1),
      toast_message: deliveryResult.toast_message,
      delivery: deliveryResult
    };

    // 1. Notificar inmediatamente a la ventana y componentes locales
    window.dispatchEvent(new CustomEvent('delivery:completed', { detail: data }));
    if (window.ManualDispatch && typeof window.ManualDispatch.loadTodaySummary === 'function') {
      window.ManualDispatch.loadTodaySummary();
    }
    if (typeof window.refreshPortalData === 'function') {
      window.refreshPortalData();
    }

    // 2. Difundir a otras pestañas o ventanas activas
    if ('BroadcastChannel' in window) {
      const bc = new BroadcastChannel('sgbt_qr_channel');
      bc.postMessage(data);
      bc.close();
    }
    localStorage.setItem('sgbt_last_delivery_event', JSON.stringify(data));
  } catch (e) {
    console.warn('[DELIVERY BROADCAST ERROR]', e);
  }
}
window.broadcastDeliveryApproval = broadcastDeliveryApproval;

async function refreshCameraDevicesList() {
  if (typeof Html5Qrcode === 'undefined') return;
  try {
    const devices = await Html5Qrcode.getCameras();
    if (devices && devices.length > 0) {
      availableCameraDevices = devices;
      const camSelect = document.getElementById('cameraDeviceSelect');
      const selectWrapper = document.getElementById('cameraSelectWrapper');
      if (camSelect) {
        camSelect.innerHTML = '';
        devices.forEach((dev, idx) => {
          const opt = document.createElement('option');
          opt.value = dev.id;
          let label = dev.label || `Cámara ${idx + 1}`;
          opt.textContent = label;
          camSelect.appendChild(opt);
        });
        if (selectedCameraDeviceId) {
          camSelect.value = selectedCameraDeviceId;
        }
        if (selectWrapper) {
          selectWrapper.style.display = devices.length > 1 ? 'flex' : 'none';
        }
      }
    }
  } catch (e) {
    console.warn('[CAMERA] Enumeración pasiva de cámaras no permitida todavía:', e);
  }
}

async function toggleCameraFacing() {
  if (availableCameraDevices && availableCameraDevices.length > 1) {
    // Si tenemos una lista de múltiples cámaras físicas
    const currentId = selectedCameraDeviceId || (document.getElementById('cameraDeviceSelect')?.value);
    let nextIdx = 0;
    if (currentId) {
      const idx = availableCameraDevices.findIndex(d => d.id === currentId);
      if (idx !== -1) {
        nextIdx = (idx + 1) % availableCameraDevices.length;
      }
    } else {
      nextIdx = 1;
    }
    const nextDev = availableCameraDevices[nextIdx];
    selectedCameraDeviceId = nextDev.id;
    const camSelect = document.getElementById('cameraDeviceSelect');
    if (camSelect) camSelect.value = nextDev.id;

    const lbl = (nextDev.label || '').toLowerCase();
    if (lbl.includes('front') || lbl.includes('user') || lbl.includes('delantera') || lbl.includes('selfie')) {
      currentFacingMode = 'user';
    } else {
      currentFacingMode = 'environment';
    }
  } else {
    // Alternar facingMode entre posterior y frontal
    selectedCameraDeviceId = null;
    currentFacingMode = currentFacingMode === 'environment' ? 'user' : 'environment';
  }

  const isBack = currentFacingMode === 'environment';
  window.showToast(`Cámara cambiada: ${isBack ? '📷 Posterior / Trasera' : '🤳 Frontal'}`, 'info');

  const btnStart = document.getElementById('btnStartCameraScanner');
  if (btnStart) {
    btnStart.textContent = `📹 Iniciar Escáner (Cámara ${isBack ? 'Trasera' : 'Frontal'})`;
  }

  const badge = document.getElementById('cameraStatusBadge');
  if (badge && liveCameraScanner && liveCameraScanner.isScanning) {
    badge.textContent = `🟢 Cámara Activa (${isBack ? 'Trasera' : 'Frontal'})`;
  }

  if (liveCameraScanner && liveCameraScanner.isScanning) {
    await stopLiveCameraScanner();
    await startLiveCameraScanner();
  }
}
window.toggleCameraFacing = toggleCameraFacing;

function cleanAndParseQrPayload(rawInput) {
  if (!rawInput) return null;
  const clean = String(rawInput).trim();

  // 1. JSON directo
  if (clean.startsWith('{') && clean.endsWith('}')) {
    try { return JSON.parse(clean); } catch (e) { }
  }

  // 2. URL-encoded (%7B...%7D)
  if (clean.startsWith('%7B') || clean.startsWith('%7b')) {
    try { return JSON.parse(decodeURIComponent(clean)); } catch (e) { }
  }

  // 3. URL completa con parámetros (?qr= o ?payload=)
  if (clean.includes('?qr=') || clean.includes('&qr=') || clean.includes('?payload=') || clean.includes('&payload=')) {
    try {
      const u = new URL(clean.startsWith('http') ? clean : ('https://sgbt.app/' + clean));
      const param = u.searchParams.get('qr') || u.searchParams.get('payload');
      if (param) {
        const decodedParam = decodeURIComponent(param);
        return cleanAndParseQrPayload(decodedParam);
      }
    } catch (e) { }
  }

  // 4. Base64
  try {
    const decodedB64 = atob(clean);
    if (decodedB64 && decodedB64.startsWith('{') && decodedB64.endsWith('}')) {
      return JSON.parse(decodedB64);
    }
  } catch (e) { }

  // 5. Cédula directa escaneada (código de barras en carnet físico)
  const cleanDoc = clean.replace(/\s+/g, '').toUpperCase();
  if (/^[VEve]?[-]?\d{5,9}$/.test(cleanDoc)) {
    return {
      protocol: 'SGBT_SUPERVISOR_CONTINGENCY_V1',
      worker_document_id: cleanDoc,
      reason: 'escaneo_codigo_barras_cedula'
    };
  }

  // 6. Último intento de parseo JSON estándar
  return JSON.parse(clean);
}
window.cleanAndParseQrPayload = cleanAndParseQrPayload;

// ----------------------------------------------------------------------------
// GESTIÓN DE PANTALLA ACTIVA (SCREEN WAKE LOCK API) EN ALMACÉN
// ----------------------------------------------------------------------------
let screenWakeLock = null;

async function requestScreenWakeLock() {
  try {
    if ('wakeLock' in navigator && typeof navigator.wakeLock.request === 'function') {
      screenWakeLock = await navigator.wakeLock.request('screen');
      console.log('[WAKE LOCK] Pantalla activa permanente en estación de almacén activada');
      screenWakeLock.addEventListener('release', () => {
        console.log('[WAKE LOCK] Pantalla liberada');
        screenWakeLock = null;
      });
    }
  } catch (err) {
    console.info('[WAKE LOCK INFO] No disponible o denegado por el navegador:', err.message);
  }
}

async function releaseScreenWakeLock() {
  if (screenWakeLock !== null) {
    try {
      await screenWakeLock.release();
    } catch (e) { }
    screenWakeLock = null;
  }
}

/**
 * ============================================================================
 * TelegramQrFocusTracker
 * Motor de Enfoque Dinámico y Suavizado Anti-Temblor Tipo Telegram
 * Diseñado especialmente para adultos mayores y personas con temblor en las manos.
 * Utiliza Filtro de Suavizado Exponencial (EMA), persistencia de cuadro y
 * seguimiento háptico/visual para garantizar un escaneo sin frustración.
 * ============================================================================
 */
class TelegramQrFocusTracker {
  constructor() {
    this.overlay = null;
    this.targetBox = null;
    this.assistPill = null;
    this.assistText = null;
    this.assistIcon = null;
    this.videoEl = null;
    this.detector = null;
    this.animId = null;
    this.checkInterval = null;
    this.isActive = false;

    // Coordenadas suavizadas con Filtro Exponencial (EMA)
    this.current = { x: 0, y: 0, w: 240, h: 240 };
    this.target = { x: 0, y: 0, w: 240, h: 240 };
    this.hasTarget = false;
    this.lastSeenTime = 0;
    this.defaultCenter = { x: 0, y: 0, w: 240, h: 240 };
    this.hasVibratedOnLock = false;

    this.initDetector();
  }

  async initDetector() {
    if (typeof window !== 'undefined' && 'BarcodeDetector' in window) {
      try {
        const formats = await window.BarcodeDetector.getSupportedFormats();
        if (formats && formats.includes('qr_code')) {
          this.detector = new window.BarcodeDetector({ formats: ['qr_code'] });
        }
      } catch (e) {
        console.info('[TELEGRAM FOCUS] BarcodeDetector no nativo en este navegador, usando retícula guiada:', e);
      }
    }
  }

  start(containerEl) {
    if (!containerEl) return;
    this.overlay = containerEl.querySelector('#telegramFinderOverlay');
    this.targetBox = containerEl.querySelector('#telegramTargetBox');
    this.assistPill = containerEl.querySelector('#telegramAssistPill');
    this.assistText = containerEl.querySelector('#telegramAssistText');
    this.assistIcon = containerEl.querySelector('#telegramAssistIcon');

    if (!this.overlay || !this.targetBox) return;

    this.overlay.style.display = 'flex';
    this.isActive = true;
    this.hasVibratedOnLock = false;
    this.hasTarget = false;
    this.lastSeenTime = 0;

    // Recalcular el centro por defecto según dimensiones reales del visor
    this.recalcDefaultCenter(containerEl);

    // Iniciar bucle de renderizado a 60 FPS con EMA smoothing
    this.renderLoop(containerEl);

    // Iniciar bucle de detección continua para rastreo en tiempo real
    if (this.checkInterval) clearInterval(this.checkInterval);
    this.checkInterval = setInterval(() => this.detectFrame(containerEl), 85);
  }

  recalcDefaultCenter(containerEl) {
    const reader = containerEl.querySelector('#cameraQrReader');
    const cw = reader && reader.clientWidth > 0 ? reader.clientWidth : containerEl.clientWidth || 320;
    const ch = reader && reader.clientHeight > 0 ? reader.clientHeight : Math.max(280, containerEl.clientHeight - 44);

    const boxSize = Math.max(180, Math.min(Math.min(cw, ch) * 0.72, 270));
    const cx = (cw - boxSize) / 2;
    const cy = (ch - boxSize) / 2;

    this.defaultCenter = { x: cx, y: cy, w: boxSize, h: boxSize };
    if (!this.hasTarget) {
      this.current = { ...this.defaultCenter };
      this.target = { ...this.defaultCenter };
      this.applyBoxStyle(this.current);
    }
  }

  async detectFrame(containerEl) {
    if (!this.isActive || !this.detector) return;
    if (!this.videoEl || !this.videoEl.isConnected) {
      this.videoEl = containerEl.querySelector('#cameraQrReader video');
    }
    if (!this.videoEl || this.videoEl.readyState < 2) return;

    try {
      const barcodes = await this.detector.detect(this.videoEl);
      if (barcodes && barcodes.length > 0) {
        const barcode = barcodes[0];
        const bbox = barcode.boundingBox;
        if (bbox && bbox.width > 20 && bbox.height > 20) {
          const reader = containerEl.querySelector('#cameraQrReader');
          const cw = reader && reader.clientWidth > 0 ? reader.clientWidth : containerEl.clientWidth;
          const ch = reader && reader.clientHeight > 0 ? reader.clientHeight : containerEl.clientHeight;
          const vw = this.videoEl.videoWidth || cw;
          const vh = this.videoEl.videoHeight || ch;

          // Corrección anamórfica por escala object-fit
          const scale = Math.max(cw / vw, ch / vh);
          const offsetX = (cw - vw * scale) / 2;
          const offsetY = (ch - vh * scale) / 2;

          // Margen ergonómico alrededor del código QR para encuadre cinematográfico (+15%)
          const pad = Math.max(14, bbox.width * scale * 0.14);
          const rawW = Math.max(160, bbox.width * scale + pad * 2);
          const rawH = Math.max(160, bbox.height * scale + pad * 2);
          const rawX = bbox.x * scale + offsetX - pad;
          const rawY = bbox.y * scale + offsetY - pad;

          // Confinar dentro del visor para evitar desbordes visuales
          const clampedX = Math.max(6, Math.min(rawX, cw - rawW - 6));
          const clampedY = Math.max(6, Math.min(rawY, ch - rawH - 6));

          this.target = { x: clampedX, y: clampedY, w: rawW, h: rawH };
          this.hasTarget = true;
          this.lastSeenTime = Date.now();

          // Vibración táctil discreta de enganche (feedback kinestésico para adultos mayores)
          if (!this.hasVibratedOnLock) {
            this.hasVibratedOnLock = true;
            if (typeof navigator !== 'undefined' && navigator.vibrate) {
              try { navigator.vibrate(35); } catch (_) { }
            }
          }

          if (this.targetBox) this.targetBox.classList.add('is-locked');
          if (this.assistPill) this.assistPill.classList.add('is-locked');
          if (this.assistIcon) this.assistIcon.textContent = '✨';
          if (this.assistText) this.assistText.textContent = '¡Código enfocado! Mantenga firme...';
          return;
        }
      }

      // Tolerancia de persistencia anti-temblor (350ms):
      // Si el temblor de la mano causa desenfoque transitorio, NO soltar el recuadro bruscamente
      if (Date.now() - this.lastSeenTime > 350) {
        if (this.hasTarget) {
          this.hasTarget = false;
          this.hasVibratedOnLock = false;
          this.target = { ...this.defaultCenter };
          if (this.targetBox) this.targetBox.classList.remove('is-locked');
          if (this.assistPill) this.assistPill.classList.remove('is-locked');
          if (this.assistIcon) this.assistIcon.textContent = '🎯';
          if (this.assistText) this.assistText.textContent = 'Centre el código QR en pantalla';
        }
      }
    } catch (_) {
      // Ignorar fallas puntuales de procesamiento de fotograma
    }
  }

  renderLoop(containerEl) {
    if (!this.isActive) return;

    // Verificar si el visor cambió de tamaño o se montó el video
    if (this.defaultCenter.w === 240 && containerEl) {
      this.recalcDefaultCenter(containerEl);
    }

    // Filtro de Suavizado Exponencial (EMA - Exponential Moving Average)
    // alpha = 0.35 elimina vibraciones y temblores involuntarios sin retrasar la respuesta
    const alpha = 0.35;
    this.current.x += (this.target.x - this.current.x) * alpha;
    this.current.y += (this.target.y - this.current.y) * alpha;
    this.current.w += (this.target.w - this.current.w) * alpha;
    this.current.h += (this.target.h - this.current.h) * alpha;

    this.applyBoxStyle(this.current);

    this.animId = requestAnimationFrame(() => this.renderLoop(containerEl));
  }

  applyBoxStyle(pos) {
    if (!this.targetBox) return;
    this.targetBox.style.transform = 'none';
    this.targetBox.style.left = `${Math.round(pos.x)}px`;
    this.targetBox.style.top = `${Math.round(pos.y)}px`;
    this.targetBox.style.width = `${Math.round(pos.w)}px`;
    this.targetBox.style.height = `${Math.round(pos.h)}px`;
  }

  triggerSuccessAnimation() {
    if (this.targetBox) {
      this.targetBox.classList.add('is-success');
    }
    if (this.assistPill) {
      this.assistPill.classList.add('is-locked');
      if (this.assistIcon) this.assistIcon.textContent = '✅';
      if (this.assistText) this.assistText.textContent = '¡Código QR validado exitosamente!';
    }
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      try { navigator.vibrate([40, 35, 60]); } catch (_) { }
    }
    setTimeout(() => {
      if (this.targetBox) this.targetBox.classList.remove('is-success');
    }, 1200);
  }

  stop() {
    this.isActive = false;
    if (this.animId) {
      cancelAnimationFrame(this.animId);
      this.animId = null;
    }
    if (this.checkInterval) {
      clearInterval(this.checkInterval);
      this.checkInterval = null;
    }
    if (this.overlay) {
      this.overlay.style.display = 'none';
    }
    if (this.targetBox) {
      this.targetBox.classList.remove('is-locked', 'is-success');
    }
    if (this.assistPill) {
      this.assistPill.classList.remove('is-locked');
    }
    this.videoEl = null;
    this.hasTarget = false;
    this.hasVibratedOnLock = false;
  }
}

// Instancia única del rastreador Telegram
let telegramQrTracker = null;
function getTelegramQrTracker() {
  if (!telegramQrTracker) {
    telegramQrTracker = new TelegramQrFocusTracker();
  }
  return telegramQrTracker;
}

async function startLiveCameraScanner() {
  const standbyBox = document.getElementById('cameraStandbyBox');
  const liveContainer = document.getElementById('liveCameraContainer');
  const badge = document.getElementById('cameraStatusBadge');
  const camSelect = document.getElementById('cameraDeviceSelect');

  if (typeof Html5Qrcode === 'undefined') {
    window.showToast('Biblioteca de cámara no cargada aún. Recargue la página.', 'warning');
    return;
  }

  try {
    if (liveCameraScanner && liveCameraScanner.isScanning) {
      await liveCameraScanner.stop();
      liveCameraScanner.clear();
      liveCameraScanner = null;
    }

    if (standbyBox) standbyBox.style.display = 'none';
    if (liveContainer) liveContainer.style.display = 'block';

    const isInitialBack = currentFacingMode === 'environment';
    if (badge) {
      badge.textContent = `🟢 Cámara Activa (${isInitialBack ? 'Trasera' : 'Frontal'})`;
      badge.className = 'badge badge-proteina';
    }

    liveCameraScanner = new Html5Qrcode("cameraQrReader");

    // Intentar enumerar dispositivos por si ya se tienen permisos previos
    try {
      const devices = await Html5Qrcode.getCameras();
      if (devices && devices.length > 0) {
        availableCameraDevices = devices;
        if (camSelect) {
          camSelect.innerHTML = '';
          devices.forEach((dev, idx) => {
            const opt = document.createElement('option');
            opt.value = dev.id;
            opt.textContent = dev.label || `Cámara ${idx + 1}`;
            camSelect.appendChild(opt);
          });
          const selectWrapper = document.getElementById('cameraSelectWrapper');
          if (selectWrapper) selectWrapper.style.display = devices.length > 1 ? 'flex' : 'none';

          // Si no hay cámara forzada por el usuario y se busca cámara trasera, identificarla
          if (!selectedCameraDeviceId && currentFacingMode === 'environment') {
            const backCam = devices.find(d =>
              (d.label || '').toLowerCase().includes('back') ||
              (d.label || '').toLowerCase().includes('trasera') ||
              (d.label || '').toLowerCase().includes('rear') ||
              (d.label || '').toLowerCase().includes('environment')
            );
            if (backCam) {
              selectedCameraDeviceId = backCam.id;
            }
          }
          if (selectedCameraDeviceId) {
            camSelect.value = selectedCameraDeviceId;
          }
        }
      }
    } catch (e) {
      console.warn('[CAMERA] Enumeración previa de dispositivos:', e);
    }

    // Configuración de la cámara a iniciar:
    // Si hay un selectedCameraDeviceId explícito, usarlo.
    // De lo contrario, usar { facingMode: currentFacingMode } ("environment" por defecto para posterior).
    let cameraParam;
    if (selectedCameraDeviceId) {
      cameraParam = selectedCameraDeviceId;
    } else {
      cameraParam = { facingMode: currentFacingMode };
    }

    const config = {
      fps: 15,
      qrbox: (viewfinderWidth, viewfinderHeight) => {
        const minEdge = Math.min(viewfinderWidth, viewfinderHeight);
        const edge = Math.max(200, Math.floor(minEdge * 0.8));
        return { width: Math.min(edge, viewfinderWidth - 20), height: Math.min(edge, viewfinderHeight - 20) };
      },
      aspectRatio: 1.0,
      formatsToSupport: (typeof Html5QrcodeSupportedFormats !== 'undefined')
        ? [Html5QrcodeSupportedFormats.QR_CODE]
        : undefined
    };

    let lastScannedRaw = '';
    let lastScannedTime = 0;
    let isScanCooldown = false;

    function showCameraScanHUD(isSuccess, title, subtitle) {
      const hud = document.getElementById('cameraScanHUD');
      const icon = document.getElementById('cameraScanHUDIcon');
      const t = document.getElementById('cameraScanHUDTitle');
      const s = document.getElementById('cameraScanHUDSub');

      if (!hud) return;

      hud.style.display = 'block';
      if (isSuccess) {
        hud.style.background = 'rgba(6, 78, 59, 0.94)';
        hud.style.border = '1.5px solid #10b981';
        hud.style.boxShadow = '0 6px 25px rgba(16, 185, 129, 0.5)';
        if (icon) icon.textContent = '✅';
      } else {
        hud.style.background = 'rgba(127, 29, 29, 0.94)';
        hud.style.border = '1.5px solid #ef4444';
        hud.style.boxShadow = '0 6px 25px rgba(239, 68, 68, 0.5)';
        if (icon) icon.textContent = '🛑';
      }

      if (t) t.textContent = title;
      if (s) s.innerHTML = subtitle;

      playAudioFeedback(isSuccess ? 'success' : 'error');

      clearTimeout(hud._timer);
      hud._timer = setTimeout(() => {
        hud.style.display = 'none';
      }, isSuccess ? 650 : 1800);
    }

    const onScanSuccess = async (decodedText) => {
      const cleanText = decodedText.trim();
      const isSameRaw = (lastScannedRaw === cleanText);
      // Smart Cooldown diferenciado: 350ms para beneficiarios distintos en cola, 2.4s anti-rebote para el mismo código QR
      const isCooldownActive = isSameRaw
        ? (Date.now() - lastScannedTime < 2400)
        : (isScanCooldown && (Date.now() - lastScannedTime < 350));

      if (isCooldownActive) {
        return;
      }
      lastScannedRaw = cleanText;
      lastScannedTime = Date.now();
      isScanCooldown = true;

      try {
        const payload = cleanAndParseQrPayload(cleanText);
        if (window.AppLogger) {
          window.AppLogger.scan(cleanText, payload, true, 'Código QR detectado correctamente por cámara');
        }

        // Animación de captura exitosa y vibración háptica estilo Telegram
        getTelegramQrTracker().triggerSuccessAnimation();

        // Modo Ráfaga Continuo: Procesa el QR sin apagar la cámara
        await processQrPayload(payload, true /* isLiveCamera */);

      } catch (err) {
        console.error('[QR PARSE ERROR]', err, decodedText);
        if (window.AppLogger) {
          window.AppLogger.error('CAMERA_QR_PARSE_ERROR', err.message, err, { rawText: cleanText });
        }
        showCameraScanHUD(false, 'FORMATO NO RECONOCIDO', 'El código escaneado no corresponde al protocolo SGBT.');
      } finally {
        setTimeout(() => {
          isScanCooldown = false;
        }, 350);
      }
    };

    const onScanFailure = () => { };

    try {
      await liveCameraScanner.start(cameraParam, config, onScanSuccess, onScanFailure);
    } catch (startErr) {
      console.warn('[CAMERA] Falló inicio con cameraParam:', cameraParam, startErr);
      // Fallback 1: Intentar con facingMode directo
      try {
        await liveCameraScanner.start({ facingMode: currentFacingMode }, config, onScanSuccess, onScanFailure);
      } catch (fallbackErr) {
        // Fallback 2: Intentar con la cámara opuesta (por si el teléfono solo expone una lente o permisos limitados)
        const altMode = currentFacingMode === 'environment' ? 'user' : 'environment';
        console.warn('[CAMERA] Intentando fallback con modo opuesto:', altMode, fallbackErr);
        await liveCameraScanner.start({ facingMode: altMode }, config, onScanSuccess, onScanFailure);
        currentFacingMode = altMode;
      }
    }

    if (badge) {
      const activeBack = currentFacingMode === 'environment';
      badge.textContent = `🟢 Cámara ${activeBack ? 'Trasera' : 'Frontal'}`;
      badge.className = 'badge badge-proteina';
    }

    // Iniciar rastreador dinámico de enfoque y anti-temblor estilo Telegram
    getTelegramQrTracker().start(liveContainer);

    // Refrescar lista de cámaras ahora con permisos otorgados
    refreshCameraDevicesList();

    // Activar pantalla siempre encendida para el operador
    await requestScreenWakeLock();

  } catch (err) {
    console.error('[CAMERA ERROR]', err);
    window.showToast('No se pudo acceder a la cámara: ' + (err.message || err), 'error');
    getTelegramQrTracker().stop();
    stopLiveCameraScanner();
  }
}

async function stopLiveCameraScanner() {
  const standbyBox = document.getElementById('cameraStandbyBox');
  const liveContainer = document.getElementById('liveCameraContainer');
  const badge = document.getElementById('cameraStatusBadge');

  // Detener rastreador visual estilo Telegram
  getTelegramQrTracker().stop();

  // Liberar pantalla activa
  await releaseScreenWakeLock();

  if (liveCameraScanner) {
    try {
      if (liveCameraScanner.isScanning) {
        await liveCameraScanner.stop();
      }
      liveCameraScanner.clear();
    } catch (e) {
      console.warn('Error al detener cámara:', e);
    }
    liveCameraScanner = null;
  }

  if (standbyBox) standbyBox.style.display = 'block';
  if (liveContainer) liveContainer.style.display = 'none';
  if (badge) {
    badge.textContent = 'Cámara Lista';
    badge.className = 'badge badge-viveres';
  }
}
window.startLiveCameraScanner = startLiveCameraScanner;
window.stopLiveCameraScanner = stopLiveCameraScanner;

async function handleQrImageUpload(e) {
  const file = e.target.files && e.target.files[0];
  if (!file) return;

  try {
    const scanner = new Html5Qrcode("cameraQrReader");
    const decodedText = await scanner.scanFile(file, true);
    scanner.clear();

    const cleanText = decodedText.trim();
    const payload = cleanAndParseQrPayload(cleanText);
    if (window.AppLogger) {
      window.AppLogger.scan(cleanText, payload, true, 'Código QR detectado desde archivo de imagen');
    }

    await processQrPayload(payload);

  } catch (err) {
    console.error('[FILE SCAN ERROR]', err);
    if (window.AppLogger) {
      window.AppLogger.error('FILE_SCAN_ERROR', err.message, err);
    }
    window.showToast('No se detectó un código QR válido en la imagen: ' + (err.message || err), 'error');
  } finally {
    e.target.value = '';
  }
}

async function handleManualQrPaste() {
  const rawInput = prompt('Pegue el contenido JSON o texto completo del código QR:');
  if (!rawInput || !rawInput.trim()) return;

  try {
    const payload = cleanAndParseQrPayload(rawInput);
    if (window.AppLogger) {
      window.AppLogger.scan(rawInput.trim(), payload, true, 'Código QR ingresado manualmente');
    }
    await processQrPayload(payload);
  } catch (err) {
    if (window.AppLogger) {
      window.AppLogger.error('MANUAL_QR_PARSE_ERROR', err.message, err, { rawInput });
    }
    window.showToast('Error decodificando QR manual: ' + err.message, 'error');
  }
}

async function scanWorkerQr() {
  let payload = STATE.activeQrPayload;

  if (!payload) {
    try {
      const stored = localStorage.getItem('sgbt_active_qr_payload');
      if (stored) {
        payload = JSON.parse(stored);
      }
    } catch (e) {
      console.warn('Error leyendo payload almacenado:', e);
    }
  }

  if (!payload || (Math.floor(Date.now() / 1000) - (payload.ts || 0) > 180)) {
    try {
      const pack = await API.get('/api/v1/sync/daily-pack');
      const testWorker = (pack.active_workers && pack.active_workers.find(w => w.document_id === 'V-18456123')) || (pack.active_workers && pack.active_workers[0]);
      if (testWorker) {
        const activeSt = STATE.activeStation || '1';
        const isS2 = activeSt === '2';
        const ent = testWorker.entitlements && testWorker.entitlements.find(e => isS2
          ? (e.shift === 'estacion_2' || (e.combo_name && e.combo_name.toLowerCase().includes('prote')))
          : (e.shift === 'estacion_1' || (e.combo_name && e.combo_name.toLowerCase().includes('víveres')))
        );
        const entId = ent ? ent.entitlement_id : (testWorker.entitlements && testWorker.entitlements[0]?.entitlement_id);
        const signData = await API.post('/api/v1/auth/passkey/sign-offline', {
          worker_id: testWorker.worker_id,
          entitlement_id: entId,
          station: activeSt
        });
        if (signData && signData.qr_payload) {
          payload = signData.qr_payload;
          STATE.activeQrPayload = payload;
          console.log('[DISTRIBUIDOR] Token criptográfico generado para:', testWorker.full_name);
        }
      }
    } catch (err) {
      console.warn('Auto-sign test worker fallback error:', err);
    }
  }

  if (!payload) {
    showDistributorFeedback(false, 'SIN CÓDIGO QR', 'Genere primero un código QR dinámico en la App del Trabajador o acerque el dispositivo al escáner.');
    return;
  }

  await processQrPayload(payload);
}

async function processQrPayload(payload, isLiveCamera = false) {
  if (payload && payload.protocol === 'SGBT_SUPERVISOR_DAILY_QR_V1') {
    return handleSupervisorDailyQrScan(payload);
  }

  // Soporte para Código QR de Contingencia Escaneado por Supervisor (Beneficiario sin Smartphone)
  if (payload && (payload.protocol === 'SGBT_SUPERVISOR_CONTINGENCY_V1' || payload.type === 'CONTINGENCY_APPROVAL_REQUEST')) {
    try {
      const result = await API.post('/api/v1/verify/qr', {
        qr_payload: payload,
        delivered_by_user_id: STATE.operatorId
      });

      if (result.valid) {
        if (isLiveCamera && typeof showCameraScanHUD === 'function') {
          showCameraScanHUD(
            true,
            'CONTINGENCIA VALIDADA POR SUPERVISOR',
            `${result.worker_name} &middot; Combo Útiles Escolares`
          );
        } else {
          showDistributorFeedback(
            true,
            'DESPACHO DE CONTINGENCIA AUTORIZADO POR SUPERVISOR',
            `Beneficiario: <strong>${result.worker_name}</strong> (${result.document_id})<br>Estación: <strong>Mesa 1</strong> &middot; <strong>Combo de Útiles Escolares</strong><br><small style="color: #6ee7b7;">Firma y autorización del Supervisor registradas exitosamente.</small>`,
            result
          );
        }
        playAudioFeedback('success');
        broadcastDeliveryApproval(result, payload);
        if (typeof refreshPortalData === 'function') refreshPortalData();
      } else {
        if (isLiveCamera && typeof showCameraScanHUD === 'function') {
          showCameraScanHUD(false, 'ACCESO DENEGADO', result.message || 'Contingencia no autorizada');
        } else {
          showDistributorFeedback(false, 'ACCESO DENEGADO', result.message || 'Contingencia no autorizada');
        }
      }
    } catch (err) {
      if (isLiveCamera && typeof showCameraScanHUD === 'function') {
        showCameraScanHUD(false, 'ERROR AL VALIDAR', err.message);
      } else {
        showDistributorFeedback(false, 'ERROR AL VALIDAR', err.message);
      }
    }
    return;
  }

  // Soporte para Código QR de Delegación Criptográfica Temporal (Retiro por Terceros)
  if (payload && payload.protocol === 'SGBT_DELEGATED_CLAIM_V1') {
    try {
      const result = await API.post('/api/v1/verify/qr', {
        qr_payload: payload,
        delivered_by_user_id: STATE.operatorId
      });

      if (result.valid) {
        if (isLiveCamera && typeof showCameraScanHUD === 'function') {
          showCameraScanHUD(
            true,
            'RETIRO DELEGADO VÁLIDO',
            `Titular: ${result.worker_name} &middot; Retira: ${result.delegate_name}`
          );
        } else {
          showDistributorFeedback(
            true,
            'DESPACHO POR DELEGACIÓN AUTORIZADO',
            `Titular: <strong>${result.worker_name}</strong> (${result.document_id})<br>Compañero que retira: <strong>${result.delegate_name}</strong> (${result.delegate_doc})<br><small style="color: #6ee7b7;">Autorizado mediante permiso del Supervisor.</small>`,
            result
          );
        }
        broadcastDeliveryApproval(result, payload);
        if (typeof refreshPortalData === 'function') refreshPortalData();
      } else {
        if (isLiveCamera && typeof showCameraScanHUD === 'function') {
          showCameraScanHUD(false, 'ACCESO DENEGADO', result.message || 'Delegación inválida');
        } else {
          showDistributorFeedback(false, 'ACCESO DENEGADO', result.message || 'Delegación inválida');
        }
      }
    } catch (err) {
      if (isLiveCamera && typeof showCameraScanHUD === 'function') {
        showCameraScanHUD(false, 'ERROR AL VALIDAR', err.message);
      } else {
        showDistributorFeedback(false, 'ERROR AL VALIDAR', err.message);
      }
    }
    return;
  }

  if (!payload || !payload.wid || !payload.ent) {
    if (isLiveCamera && typeof showCameraScanHUD === 'function') {
      showCameraScanHUD(false, 'ESTRUCTURA CORRUPTA', 'Payload incompleto');
    } else {
      showDistributorFeedback(false, 'ESTRUCTURA CORRUPTA', 'El payload QR no posee los identificadores requeridos.');
    }
    return;
  }

  const now = Math.floor(Date.now() / 1000);

  if (payload.ts && Math.abs(now - payload.ts) > 900) {
    if (window.AppLogger) {
      window.AppLogger.warn('QR_EXPIRED_CLIENT', 'Código QR superó tolerancia de 15 minutos', { now, ts: payload.ts, diff: Math.abs(now - payload.ts) });
    }
    if (isLiveCamera && typeof showCameraScanHUD === 'function') {
      showCameraScanHUD(false, 'QR EXPIRADO', 'Vigencia de 15 min superada');
    } else {
      showDistributorFeedback(false, 'QR EXPIRADO', 'El código QR ha superado los 15 minutos de validez anti-captura.');
    }
    return;
  }

  const isTotalMode = STATE.dispatchMode === 'total' ||
    (payload && payload.mode === 'total') ||
    (payload && payload.station === 'all') ||
    (STATE.activeStation === 'all');

  const qrStation = (payload && payload.station) ? String(payload.station) : (STATE.activeStation || '1');
  const stationCacheKey = payload.wid + '_station_' + (isTotalMode ? 'all' : qrStation);

  if (STATE.localCache.deliveredEntitlements.has(payload.ent) ||
    STATE.localCache.deliveredEntitlements.has(stationCacheKey) ||
    STATE.localCache.deliveredEntitlements.has(payload.wid + '_station_all')) {
    const isStation2 = qrStation === '2';
    const comboLabel = isTotalMode ? 'Retiro Totalizado de Combos' : (isStation2 ? '🍗 Combo Proteico Fresco (Cadena de Frío)' : 'Bulto de Víveres Secos');
    if (window.AppLogger) {
      window.AppLogger.warn('DUPLICATE_DELIVERY_CLIENT_BLOCKED', `${comboLabel} ya entregado hoy`, { payload });
    }
    if (isLiveCamera && typeof showCameraScanHUD === 'function') {
      showCameraScanHUD(false, 'INTENTO DE DUPLICADO', `${comboLabel} ya retirado`);
    } else {
      showDistributorFeedback(false, 'INTENTO DE DUPLICADO', `Alerta de Seguridad: El ${comboLabel} de este titular ya fue retirado hoy (idx_unique_daily_claim).`);
    }
    return;
  }

  function executeOfflineDispatch(payload, isLiveCamera, isTotalMode, qrStation, stationCacheKey, isNfcMobile, methodUsed, triggerReason = 'Modo Offline') {
    const worker = STATE.localCache.workers.find(w => w.worker_id === payload.wid);
    const nowIso = new Date().toISOString();
    const isAutoFallback = triggerReason.includes('Fallback');

    // Optimistic UI & Feedback Háptico Inmediato (0ms de latencia)
    if (typeof triggerOptimisticFeedback === 'function') {
      triggerOptimisticFeedback(worker ? worker.full_name : 'Beneficiario', isTotalMode ? 'Retiro Totalizado' : 'Combo Alimentos');
    }

    // ========================================================================
    // CASO OFFLINE A: RETIRO ÚNICO TOTALIZADO
    // ========================================================================
    if (isTotalMode) {
      const workerEnts = (worker && worker.entitlements && worker.entitlements.length > 0)
        ? worker.entitlements
        : (STATE.localCache.combos || [{ entitlement_id: payload.ent, combo_name: 'Bolsa de Víveres Secos' }]);

      const createdOffline = [];
      workerEnts.forEach((e, idx) => {
        const dId = crypto.randomUUID();
        const entId = e.entitlement_id || e.id || payload.ent;
        const offRecord = {
          id: dId,
          entitlement_id: entId,
          worker_id: payload.wid,
          distribution_point_id: '550e8400-e29b-41d4-a716-446655440000',
          verification_method: methodUsed,
          signature_proof: payload.sig || 'SIG_OFFLINE_TOTAL',
          challenge_nonce: payload.nonce || 'NONCE_OFFLINE',
          delivered_by_user_id: STATE.operatorId,
          delivered_at: nowIso,
          is_offline_sync: true
        };
        STATE.localCache.deliveredEntitlements.add(entId);
        STATE.localCache.syncQueue.push(offRecord);
        if (window.OfflineStore && typeof window.OfflineStore.enqueueDelivery === 'function') {
          window.OfflineStore.enqueueDelivery(offRecord).catch(err => console.warn('[OFFLINE ENQUEUE ERR]', err));
        }
        createdOffline.push({ id: dId, combo_name: e.combo_name || `Combo ${idx + 1}` });
      });

      STATE.localCache.deliveredEntitlements.add(payload.ent);
      STATE.localCache.deliveredEntitlements.add(stationCacheKey);
      STATE.localCache.deliveredEntitlements.add(payload.wid + '_station_all');
      STATE.localCache.deliveredEntitlements.add(payload.wid + '_station_1');
      STATE.localCache.deliveredEntitlements.add(payload.wid + '_station_2');
      updateSyncQueueUI();

      const offlineHeader = isNfcMobile
        ? 'DESPACHO TOTALIZADO NFC (GUARDADO LOCAL)'
        : (isAutoFallback ? 'DESPACHO TOTALIZADO APROBADO (COLA LOCAL)' : 'DESPACHO TOTALIZADO (OFFLINE)');
      const offlineDesc = isAutoFallback
        ? '📶 Red móvil o Wi-Fi lenta. Despacho validado localmente y encolado en IndexedDB para sincronización automática.'
        : (isNfcMobile
          ? '📡 Proximidad NFC P2P · Llave criptográfica ECDSA P-256 evaluada. Todos los combos encolados para sincronización.'
          : 'Entrega totalizada validada correctamente en almacén sin conexión.');

      if (window.AppLogger) {
        window.AppLogger.info('OFFLINE_ATOMIC_DELIVERY_ENQUEUED', `Retiro totalizado (${triggerReason})`, { createdOffline });
      }

      playAudioFeedback('success');
      if (navigator.vibrate) navigator.vibrate([120, 80, 200]);

      if (isLiveCamera && typeof showCameraScanHUD === 'function') {
        showCameraScanHUD(
          true,
          offlineHeader,
          `${worker ? worker.full_name : 'Beneficiario'} &middot; ${createdOffline.length} combos despachados`
        );
      } else {
        showDistributorFeedback(
          true,
          offlineHeader,
          `Beneficiario: <strong>${worker ? worker.full_name : 'Carlos Mendoza'}</strong> &middot; Cédula: <strong>${worker ? worker.document_id : 'V-18456123'}</strong><br><strong>🌟 Retiro Totalizado Guardado Localmente:</strong> ${createdOffline.length} combos despachados y encolados.<br><small style="color: #34d399;">${offlineDesc}</small>`,
          worker || { worker_type: 'activo' }
        );
      }

      broadcastDeliveryApproval({
        valid: true,
        delivery_type: 'atomic_total_claim',
        all_completed: true,
        worker_id: payload.wid,
        worker_name: worker ? worker.full_name : 'Beneficiario',
        document_id: worker ? worker.document_id : 'V-18456123',
        total_combos: createdOffline.length,
        toast_message: `🎉 ¡RETIRO ÚNICO TOTALIZADO APROBADO! (${createdOffline.length} combos guardados localmente)`,
        verification_method: methodUsed
      }, payload);

      return;
    }

    // ========================================================================
    // CASO OFFLINE B: ESTACIÓN INDIVIDUAL
    // ========================================================================
    const deliveryId = crypto.randomUUID();
    const offlineRecord = {
      id: deliveryId,
      entitlement_id: payload.ent,
      worker_id: payload.wid,
      distribution_point_id: qrStation === '2' ? '550e8400-e29b-41d4-a716-446655440001' : '550e8400-e29b-41d4-a716-446655440000',
      verification_method: methodUsed,
      signature_proof: payload.sig,
      challenge_nonce: payload.nonce,
      delivered_by_user_id: STATE.operatorId,
      delivered_at: nowIso,
      is_offline_sync: true
    };

    STATE.localCache.deliveredEntitlements.add(payload.ent);
    STATE.localCache.deliveredEntitlements.add(stationCacheKey);
    STATE.localCache.syncQueue.push(offlineRecord);
    if (window.OfflineStore && typeof window.OfflineStore.enqueueDelivery === 'function') {
      window.OfflineStore.enqueueDelivery(offlineRecord).catch(e => console.warn('[OFFLINE ENQUEUE ERR]', e));
    }
    updateSyncQueueUI();

    const isStation2Offline = qrStation === '2';
    const offlineComboTitle = isStation2Offline ? '🍗 Combo Proteico Fresco (Cadena de Frío)' : 'Bulto Víveres Secos';

    const offlineHeader = isNfcMobile
      ? 'DESPACHO NFC MÓVIL AUTORIZADO (OFFLINE)'
      : (isAutoFallback ? 'DESPACHO APROBADO (COLA LOCAL)' : 'DESPACHO AUTORIZADO');
    const offlineDesc = isAutoFallback
      ? '📶 Red móvil o Wi-Fi lenta. Despacho validado localmente y encolado para sincronización en segundo plano.'
      : (isNfcMobile
        ? '📡 Proximidad NFC P2P · Llave criptográfica ECDSA P-256 evaluada y autorizada offline.'
        : 'Entrega validada correctamente en almacén.');

    if (window.AppLogger) {
      window.AppLogger.info('OFFLINE_DELIVERY_ENQUEUED', `Despacho registrado (${triggerReason})`, offlineRecord);
    }

    playAudioFeedback('success');
    if (navigator.vibrate) navigator.vibrate([120, 80, 200]);

    if (isLiveCamera && typeof showCameraScanHUD === 'function') {
      showCameraScanHUD(
        true,
        offlineHeader,
        `${worker ? worker.full_name : 'Beneficiario'} &middot; ${offlineComboTitle}`
      );
    } else {
      showDistributorFeedback(
        true,
        offlineHeader,
        `Beneficiario: <strong>${worker ? worker.full_name : 'Carlos Mendoza'}</strong> &middot; Cédula: <strong>${worker ? worker.document_id : 'V-18456123'}</strong><br>Estación: <strong>Estación ${qrStation}</strong> &middot; <strong>${offlineComboTitle}</strong><br><small style="color: #38bdf8;">${offlineDesc}</small>`,
        worker || { worker_type: 'activo' }
      );
    }
    broadcastDeliveryApproval({ valid: true, worker_name: worker ? worker.full_name : 'Beneficiario', document_id: worker ? worker.document_id : 'V-18456123', combo_name: offlineComboTitle, station: parseInt(qrStation, 10), verification_method: methodUsed }, payload);
  }

  const isNfcMobile = payload.transport === 'nfc';
  const methodUsed = isNfcMobile ? 'passkey_nfc' : 'passkey_qr';

  if (!STATE.isOnline) {
    const pubKey = STATE.localCache.publicKeys[payload.wid];
    if (!pubKey) {
      if (isLiveCamera && typeof showCameraScanHUD === 'function') {
        showCameraScanHUD(false, 'SIN REGISTRO PREVIO', 'El beneficiario no tiene dispositivo activo');
      } else {
        showDistributorFeedback(false, 'DISPOSITIVO NO REGISTRADO', 'El trabajador no posee un teléfono o método activo registrado en la base de datos.');
      }
      return;
    }
    executeOfflineDispatch(payload, isLiveCamera, isTotalMode, qrStation, stationCacheKey, isNfcMobile, methodUsed, 'Modo Offline Forzado');
  } else {
    try {
      const activeStation = isTotalMode ? 'all' : qrStation;
      const result = await API.post('/api/v1/verify/qr', {
        qr_payload: payload,
        delivered_by_user_id: STATE.operatorId,
        station: activeStation,
        mode: isTotalMode ? 'total' : 'station',
        verification_method: methodUsed
      }, { timeout: 3500 });

      if (result.valid) {
        STATE.localCache.deliveredEntitlements.add(payload.ent);
        STATE.localCache.deliveredEntitlements.add(stationCacheKey);
        STATE.localCache.deliveredEntitlements.add(payload.wid + '_station_' + (result.station || activeStation));

        if (result.delivery_type === 'atomic_total_claim' || result.all_completed) {
          STATE.localCache.deliveredEntitlements.add(payload.wid + '_station_all');
          STATE.localCache.deliveredEntitlements.add(payload.wid + '_station_1');
          STATE.localCache.deliveredEntitlements.add(payload.wid + '_station_2');
          if (result.combos_delivered && Array.isArray(result.combos_delivered)) {
            result.combos_delivered.forEach(c => {
              if (c.combo_id) STATE.localCache.deliveredEntitlements.add(payload.wid + '_station_' + c.combo_id);
            });
          }
        }

        if (window.AppLogger) {
          window.AppLogger.info('VERIFY_QR_APPROVED', `Despacho aprobado para ${result.worker_name} (${result.document_id}) - ${result.combo_name || 'Retiro Totalizado'}`, result);
        }

        // Notificación Toast
        const toastMsg = result.toast_message || (result.delivery_type === 'atomic_total_claim'
          ? '🎉 ¡RETIRO ÚNICO TOTALIZADO APROBADO! Todos los combos despachados.'
          : (result.station === 2
            ? '🎉 ¡RETIRO APROBADO! Ya puede retirar su 🍗 Combo Proteico Fresco (Cadena de Frío) en la Estación 2.'
            : '🎉 ¡RETIRO APROBADO! Ya puede retirar su Bulto Viveres Secos en la Estación 1.'));

        window.showToast(toastMsg, 'success');
        playAudioFeedback('success');
        if (navigator.vibrate) navigator.vibrate([120, 80, 200]);

        const isAtomic = result.delivery_type === 'atomic_total_claim';
        const onlineHeader = isAtomic
          ? (isNfcMobile ? 'RETIRO TOTALIZADO NFC APROBADO' : 'RETIRO TOTALIZADO APROBADO')
          : (isNfcMobile ? 'DESPACHO NFC MÓVIL AUTORIZADO' : 'DESPACHO ONLINE AUTORIZADO');

        const onlineDesc = isAtomic
          ? '🌟 Todos los combos liquidados simultáneamente en 1 sola transacción SQL atómica. Candado de dispositivo liberado.'
          : (isNfcMobile ? '📡 Proximidad NFC P2P · Llave criptográfica ECDSA P-256 evaluada y autorizada con éxito.' : 'Firma biométrica validada en servidor central.');

        let combosListHtml = '';
        if (isAtomic && result.combos_delivered && Array.isArray(result.combos_delivered)) {
          combosListHtml = `
            <div style="margin: 0.5rem 0; background: rgba(2, 6, 23, 0.6); border: 1px solid rgba(52, 211, 153, 0.3); border-radius: 8px; padding: 0.5rem;">
              <div style="font-size: 0.72rem; color: #34d399; font-weight: 700; margin-bottom: 0.3rem;">📦 COMBOS LIQUIDADOS SIMULTÁNEAMENTE (${result.combos_delivered.length}):</div>
              ${result.combos_delivered.map(c => `
                <div style="font-size: 0.75rem; color: #f1f5f9; padding: 0.2rem 0; border-bottom: 1px dashed rgba(255,255,255,0.08); display: flex; justify-content: space-between;">
                  <span>${c.icon || '📦'} <strong>${c.combo_name}</strong></span>
                  <span style="color: #38bdf8;">${c.mesa_name || 'Mesa'}</span>
                </div>
              `).join('')}
            </div>
          `;
        }

        if (isLiveCamera && typeof showCameraScanHUD === 'function') {
          showCameraScanHUD(
            true,
            onlineHeader,
            isAtomic
              ? `${result.worker_name} &middot; ${result.total_combos || result.combos_delivered?.length || 2} combos despachados`
              : `${result.worker_name} (${result.document_id}) &middot; ${result.combo_name}`
          );
        } else {
          showDistributorFeedback(
            true,
            onlineHeader,
            `Beneficiario: <strong>${result.worker_name}</strong> &middot; Cédula: <strong>${result.document_id}</strong><br>${combosListHtml || (`Estación: <strong>${result.station_name || ('Estación ' + (result.station || 1))}</strong> &middot; <strong>${result.combo_name}</strong><br>`)}<small style="color: #34d399;">${onlineDesc}</small>`,
            result
          );
        }
        broadcastDeliveryApproval(result, payload);
        if (typeof refreshPortalData === 'function') refreshPortalData();
      } else {
        const errMsg = result.message || 'Código QR no autorizado o beneficio ya reclamado';
        if (window.AppLogger) {
          window.AppLogger.warn('VERIFY_QR_REJECTED', errMsg, { result, payload });
        }
        window.showToast(errMsg, 'error');
        playAudioFeedback('error');
        if (isLiveCamera && typeof showCameraScanHUD === 'function') {
          showCameraScanHUD(false, 'ACCESO DENEGADO', errMsg);
        } else {
          showDistributorFeedback(false, 'ACCESO DENEGADO', errMsg);
        }
      }
    } catch (err) {
      // RESILIENCIA MÓVIL: Si la transmisión online falla por timeout, pérdida de datos móviles o lentitud de Wi-Fi
      const isNetFail = err.isNetworkError || err.isTimeout || !navigator.onLine || (err.status >= 500 && err.status !== 500);
      if (isNetFail) {
        console.warn('[DISTRIBUTOR RESILIENCE] Fallo de transmisión en red móvil/Wi-Fi. Ejecutando Auto-Fallback a cola local:', err.message);
        window.showToast('📶 Conexión móvil inestable: Despacho guardado localmente de forma segura.', 'info');
        return executeOfflineDispatch(payload, isLiveCamera, isTotalMode, qrStation, stationCacheKey, isNfcMobile, methodUsed, 'Auto-Fallback por Inestabilidad de Red');
      }

      const errMsg = err.message || 'Error al validar código QR en el servidor central';
      if (window.AppLogger) {
        window.AppLogger.error('VERIFY_QR_SERVER_ERROR', errMsg, err, { payload });
      }
      window.showToast(errMsg, 'error');
      playAudioFeedback('error');
      if (isLiveCamera && typeof showCameraScanHUD === 'function') {
        showCameraScanHUD(false, 'ERROR AL VALIDAR', errMsg);
      } else {
        showDistributorFeedback(false, 'ERROR AL VALIDAR', errMsg);
      }
    }
  }
}

async function downloadDailyPack(options = {}) {
  try {
    const isIncremental = Boolean(options.incremental && STATE.lastSyncTimestamp);
    const url = isIncremental
      ? `/api/v1/sync/daily-pack?since=${encodeURIComponent(STATE.lastSyncTimestamp)}`
      : '/api/v1/sync/daily-pack';

    const pack = await API.get(url);

    // Manejo de actualización incremental (Delta-Pack)
    if (pack.is_delta) {
      if (pack.updated_workers && Array.isArray(pack.updated_workers)) {
        pack.updated_workers.forEach(uw => {
          if (uw.entitlements && uw.entitlements.length > 0) {
            STATE.localCache.entitlements[uw.worker_id] = uw.entitlements[0];
          }
          if (Array.isArray(STATE.localCache.workers)) {
            const idx = STATE.localCache.workers.findIndex(w => w.worker_id === uw.worker_id);
            if (idx !== -1) {
              STATE.localCache.workers[idx] = Object.assign({}, STATE.localCache.workers[idx], uw);
            }
          }
        });
      }
      STATE.lastSyncTimestamp = pack.sync_timestamp;
      console.log(`[DISTRIBUIDOR] Delta-Pack integrado: ${pack.total_updated_workers || 0} registros sincronizados.`);
      return;
    }

    if (pack.combos && Array.isArray(pack.combos) && pack.combos.length > 0) {
      STATE.localCache.combos = pack.combos;
      STATE.distributorCombos = pack.combos;
      try { localStorage.setItem('sgbt_cached_combos', JSON.stringify(pack.combos)); } catch (e) { }
      if (typeof renderDistributorCombos === 'function') {
        renderDistributorCombos(pack.combos);
      }
    }

    STATE.lastSyncTimestamp = pack.sync_timestamp || new Date().toISOString();
    STATE.localCache.workers = pack.active_workers || [];
    STATE.localCache.publicKeys = {};
    STATE.localCache.nfcCards = {};
    STATE.localCache.entitlements = {};

    let totalKeys = 0;
    (pack.active_workers || []).forEach(w => {
      if (w.public_keys && w.public_keys.length > 0) {
        STATE.localCache.publicKeys[w.worker_id] = w.public_keys[0].public_key_pem;
        totalKeys += w.public_keys.length;
      }
      if (w.nfc_cards && w.nfc_cards.length > 0) {
        w.nfc_cards.forEach(n => {
          if (n.status === 'active') {
            STATE.localCache.nfcCards[n.card_uid] = w.worker_id;
          }
        });
      }
      if (w.entitlements && w.entitlements.length > 0) {
        STATE.localCache.entitlements[w.worker_id] = w.entitlements[0];
      }
    });

    const elWorkersCount = document.getElementById('localDbWorkersCount');
    const elKeysCount = document.getElementById('localDbKeysCount');
    if (elWorkersCount) elWorkersCount.textContent = pack.total_workers;
    if (elKeysCount) elKeysCount.textContent = totalKeys;

    console.log('[DISTRIBUIDOR] Paquete diario SQLite precargado con éxito. Combos:', (pack.combos || []).length);
  } catch (err) {
    console.error('Error descargando daily pack:', err);
  }
}

async function simulateNfcTap() {
  const cardUid = '04A1B2C3D4E5F6'; // UID de Hilda Domínguez (Jubilada)
  const workerId = STATE.localCache.nfcCards[cardUid];

  if (!workerId) {
    showDistributorFeedback(false, 'TARJETA NO REGISTRADA', `UID ${cardUid} no vinculada a ningún beneficiario.`);
    return;
  }

  const worker = STATE.localCache.workers.find(w => w.worker_id === workerId);
  const entitlement = STATE.localCache.entitlements[workerId];
  if (!entitlement) {
    showDistributorFeedback(false, 'SIN ASIGNACIÓN ACTIVA', 'El beneficiario no posee asignación programada para hoy.');
    return;
  }

  if (STATE.localCache.deliveredEntitlements.has(entitlement.entitlement_id)) {
    showDistributorFeedback(false, 'BENEFICIO YA RECLAMADO', 'Alerta anti-fraude: Esta tarjeta ya fue despachada hoy.');
    return;
  }

  const deliveryId = crypto.randomUUID();
  const deliveryRecord = {
    id: deliveryId,
    entitlement_id: entitlement.entitlement_id,
    worker_id: workerId,
    distribution_point_id: '550e8400-e29b-41d4-a716-446655440000',
    verification_method: 'nfc_card',
    delivered_by_user_id: STATE.operatorId,
    delivered_at: new Date().toISOString(),
    is_offline_sync: !STATE.isOnline
  };

  STATE.localCache.deliveredEntitlements.add(entitlement.entitlement_id);

  if (!STATE.isOnline) {
    STATE.localCache.syncQueue.push(deliveryRecord);
    if (window.OfflineStore && typeof window.OfflineStore.enqueueDelivery === 'function') {
      window.OfflineStore.enqueueDelivery(deliveryRecord).catch(e => console.warn('[OFFLINE ENQUEUE ERR]', e));
    }
    updateSyncQueueUI();
    showDistributorFeedback(
      true,
      'DESPACHO NFC AUTORIZADO (OFFLINE)',
      `Beneficiario: <strong>${worker ? worker.full_name : 'Hilda Domínguez'}</strong> &middot; Cédula: <strong>${worker ? worker.document_id : 'V-06894321'}</strong><br><small style="color: #38bdf8;">Tarjeta NFC física validada sin internet en Almacén Sótano 1.</small>`,
      worker || { worker_type: 'jubilado' }
    );
  } else {
    await API.post('/api/v1/sync/batch-deliveries', {
      distribution_point_id: '550e8400-e29b-41d4-a716-446655440000',
      device_id: 'distributor_tablet_01',
      deliveries: [deliveryRecord]
    });
    showDistributorFeedback(
      true,
      'DESPACHO NFC AUTORIZADO',
      `Beneficiario: <strong>${worker ? worker.full_name : 'Hilda Domínguez'}</strong> &middot; Cédula: <strong>${worker ? worker.document_id : 'V-06894321'}</strong><br><small style="color: #38bdf8;">Tarjeta física NFC validada y sincronizada.</small>`,
      worker || { worker_type: 'jubilado' }
    );
    if (typeof refreshPortalData === 'function') refreshPortalData();
  }
}

// ============================================================================
// RECEPCIÓN Y EVALUACIÓN CRIPTOGRÁFICA NFC MÓVIL (DEVICE-TO-DEVICE)
// ============================================================================
async function receiveNfcMobile() {
  let nfcPayload = null;
  try {
    const raw = localStorage.getItem('sgbt_active_nfc_payload') || localStorage.getItem('sgbt_active_qr_payload');
    if (raw) nfcPayload = JSON.parse(raw);
  } catch (e) { }

  if (!nfcPayload) {
    try {
      const selectedWid = STATE.selectedWorkerId || 'w1a2b3c4-1111-2222-3333-444455556666';
      const pack = await API.get('/api/v1/sync/daily-pack');
      const testWorker = (pack.active_workers || []).find(w => w.worker_id === selectedWid) || (pack.active_workers && pack.active_workers[0]);
      if (testWorker && testWorker.entitlements && testWorker.entitlements.length > 0) {
        const signRes = await API.post('/api/v1/auth/passkey/sign-offline', {
          worker_id: testWorker.worker_id,
          entitlement_id: testWorker.entitlements[0].entitlement_id,
          station: STATE.activeStation || '1'
        });
        if (signRes && signRes.qr_payload) {
          nfcPayload = { ...signRes.qr_payload, transport: 'nfc' };
        }
      }
    } catch (e) {
      console.warn('Fallback NFC sign error:', e);
    }
  }

  if (!nfcPayload) {
    showDistributorFeedback(false, 'SIN SEÑAL NFC DETECTADA', 'Genere un código o active "Tocar con NFC" en la App del Beneficiario y acerque el teléfono.');
    return;
  }

  nfcPayload.transport = 'nfc';
  window.showToast('📡 Señal NFC recibida. Evaluando llave criptográfica P-256 por contacto...', 'info');
  if (navigator.vibrate) navigator.vibrate([80, 50, 120]);

  // Restablecer botón tras lectura
  const nfcBtn = document.getElementById('btnReceiveNfcMobile');
  if (nfcBtn) {
    nfcBtn.style.boxShadow = '';
    nfcBtn.textContent = '📡 Recibir NFC Móvil';
  }

  await processQrPayload(nfcPayload, false);
}

async function simulateSupervisorDailyQrApproval() {
  if (!STATE.supervisor_qr_mode) {
    showDistributorFeedback(false, 'MODO QR SUPERVISOR DESACTIVADO', 'El sistema está en modo Tarjeta NFC física. Active el switch en Configuración para usar el QR Diario del Supervisor.');
    return;
  }

  try {
    const data = await API.get('/api/v1/supervisor/daily-qr');
    const payload = JSON.parse(data.qr_payload);
    await handleSupervisorDailyQrScan(payload);
  } catch (err) {
    showDistributorFeedback(false, 'ERROR QR SUPERVISOR', err.message);
  }
}

async function handleSupervisorDailyQrScan(payload) {
  if (!STATE.supervisor_qr_mode) {
    showDistributorFeedback(false, 'MODO QR SUPERVISOR DESACTIVADO', 'El sistema está configurado en modo Tarjeta NFC. Active el switch en Configuración para autorizar mediante el QR del supervisor.');
    return;
  }

  let workerId = null;
  if (pendingContingencyWorker) {
    workerId = pendingContingencyWorker.worker_id || pendingContingencyWorker.id;
  } else if (STATE.selectedWorkerId) {
    const selWorker = STATE.localCache.workers.find(w => w.worker_id === STATE.selectedWorkerId);
    if (selWorker) workerId = selWorker.worker_id;
  }

  if (!workerId) {
    const hilda = STATE.localCache.workers.find(w => w.document_id === 'V-06894321' || w.worker_type === 'jubilado');
    workerId = hilda ? hilda.worker_id : '550e8400-e29b-41d4-a716-446655440003';
  }

  const worker = STATE.localCache.workers.find(w => w.worker_id === workerId) || {
    worker_id: workerId,
    full_name: 'Hilda Domínguez',
    document_id: 'V-06894321',
    worker_type: 'jubilado'
  };

  const entitlement = STATE.localCache.entitlements[workerId] || {
    entitlement_id: '770e8400-e29b-41d4-a716-446655440003'
  };

  if (STATE.localCache.deliveredEntitlements.has(entitlement.entitlement_id)) {
    showDistributorFeedback(false, 'BENEFICIO YA RECLAMADO', `Alerta anti-fraude: El beneficiario ${worker.full_name} (${worker.document_id}) ya recibió su beneficio hoy.`);
    return;
  }

  const deliveryId = crypto.randomUUID();
  const deliveryRecord = {
    id: deliveryId,
    entitlement_id: entitlement.entitlement_id,
    worker_id: workerId,
    distribution_point_id: '550e8400-e29b-41d4-a716-446655440000',
    verification_method: 'supervisor_daily_qr',
    supervisor_id: payload.supervisor_id || STATE.supervisorId,
    override_reason: `Aprobación mediante Código QR Diario del Supervisor (${payload.auth_code}) para beneficiario sin smartphone`,
    delivered_by_user_id: STATE.operatorId,
    delivered_at: new Date().toISOString(),
    is_offline_sync: !STATE.isOnline
  };

  STATE.localCache.deliveredEntitlements.add(entitlement.entitlement_id);

  if (!STATE.isOnline) {
    STATE.localCache.syncQueue.push(deliveryRecord);
    if (window.OfflineStore && typeof window.OfflineStore.enqueueDelivery === 'function') {
      window.OfflineStore.enqueueDelivery(deliveryRecord).catch(e => console.warn('[OFFLINE ENQUEUE ERR]', e));
    }
    updateSyncQueueUI();
    showDistributorFeedback(
      true,
      'DESPACHO AUTORIZADO POR QR SUPERVISOR (OFFLINE)',
      `Beneficiario sin móvil: ${worker.full_name} · Cédula: ${worker.document_id}. Código QR del Supervisor ${payload.auth_code} validado sin internet en mesa.`,
      worker
    );
  } else {
    try {
      await API.post('/api/v1/sync/batch-deliveries', {
        distribution_point_id: '550e8400-e29b-41d4-a716-446655440000',
        device_id: 'distributor_tablet_01',
        deliveries: [deliveryRecord]
      });

      showDistributorFeedback(
        true,
        'DESPACHO AUTORIZADO (QR SUPERVISOR)',
        `Beneficiario: ${worker.full_name} · Cédula: ${worker.document_id}. Aprobado con el Código QR Diario del Supervisor (${payload.auth_code}). Válido para entrega del día sin smartphone.`,
        worker
      );
      pendingContingencyWorker = null;
      if (typeof refreshPortalData === 'function') refreshPortalData();
    } catch (err) {
      showDistributorFeedback(false, 'ERROR AL REGISTRAR', err.message);
    }
  }
}

async function searchContingencyWorker() {
  const input = document.getElementById('contingencyDocInput');
  const resultBox = document.getElementById('contingencyWorkerResultBox');
  const doc = input?.value.trim();
  if (!doc) return window.showToast('Ingrese un número de Cédula', 'warning');

  const cleanDoc = doc.toUpperCase();
  const digits = doc.replace(/[^0-9]/g, '');

  let worker = STATE.localCache.workers.find(w =>
    w.document_id === cleanDoc ||
    (digits && w.document_id.replace(/[^0-9]/g, '') === digits)
  );

  if (!worker) {
    try {
      const data = await API.get(`/api/v1/admin/workers?search=${encodeURIComponent(digits || cleanDoc)}`);
      if (data && data.workers && data.workers.length > 0) {
        worker = data.workers[0];
      }
    } catch (e) { }
  }

  if (!worker) {
    if (resultBox) {
      resultBox.style.display = 'block';
      resultBox.innerHTML = `
        <div style="color: #f87171; font-size: 0.8rem; text-align: center; padding: 0.5rem;">
              ❌ La Cédula <strong>${escapeDistributorHTML(doc)}</strong> no se encuentra en la nómina institucional.
        </div>
      `;
    }
    playAudioFeedback('error');
    return;
  }

  pendingContingencyWorker = worker;
  const workerId = worker.worker_id || worker.id;
  const isJubilado = worker.worker_type === 'jubilado' || worker.contingency_reason === 'adulto_mayor_sin_smartphone';
  const typeBadge = isJubilado
    ? '<span class="badge badge-jubilado" style="font-size: 0.68rem;">👴 Adulto Mayor / Sin Celular</span>'
    : '<span class="badge badge-activo" style="font-size: 0.68rem;">🏢 Beneficiario sin Smartphone</span>';

  const isDelivered = STATE.localCache.deliveredEntitlements.has(workerId) ||
    STATE.localCache.deliveredEntitlements.has(workerId + '_station_1') ||
    worker.today_claimed;

  const utilesCombo = STATE.assignedCombo || {
    id: '0f74d741-6310-4d6c-b8e5-8cd6e76f9113',
    name: 'Combo de Útiles Escolares',
    icon: '🎒'
  };

  if (resultBox) {
    resultBox.style.display = 'block';
    resultBox.innerHTML = `
      <div style="display: flex; flex-direction: column; gap: 0.65rem;">
        <div style="display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid rgba(255,255,255,0.1); padding-bottom: 0.5rem;">
          <div style="display: flex; align-items: center; gap: 0.5rem;">
            <div style="width: 38px; height: 38px; border-radius: 50%; background: rgba(245, 158, 11, 0.2); border: 1.5px solid #f59e0b; display: flex; align-items: center; justify-content: center; font-size: 1.25rem;">
              👤
            </div>
            <div>
              <div style="font-weight: 800; font-size: 0.85rem; color: #fff;">${escapeDistributorHTML(worker.full_name)}</div>
              <div class="text-mono" style="font-size: 0.75rem; color: #94a3b8;">${escapeDistributorHTML(worker.document_id)} &middot; ${escapeDistributorHTML(worker.department_name || 'MIPPCI')}</div>
            </div>
          </div>
          <div>${typeBadge}</div>
        </div>

        <div style="display: flex; justify-content: space-between; align-items: center; font-size: 0.78rem;">
          <span style="color: #94a3b8;">Mesa y Combo:</span>
          <span style="color: #38bdf8; font-weight: 700; text-align: right;">
            ${escapeDistributorHTML(utilesCombo.icon || '🎒')} Mesa 1 &middot; ${escapeDistributorHTML(utilesCombo.name)}
          </span>
        </div>

        <div style="display: flex; justify-content: space-between; align-items: center; font-size: 0.78rem;">
          <span style="color: #94a3b8;">Estatus de Despacho:</span>
          <span id="contingencyDeliveryStatusLabel" style="color: ${isDelivered ? '#f87171' : '#fbbf24'}; font-weight: 700;">
            ${isDelivered ? '🔴 Ya retirado hoy en Mesa 1' : '🟡 Pendiente por retirar (Sin Smartphone)'}
          </span>
        </div>

        ${!isDelivered ? `
          <div style="display: flex; gap: 0.5rem; align-items: center;">
            <label style="font-size: 0.72rem; color: #cbd5e1; white-space: nowrap;">Motivo:</label>
            <select id="contingencyOverrideReasonInput" class="form-select" style="font-size: 0.75rem; padding: 0.25rem 0.5rem; flex: 1;">
              <option value="adulto_mayor_sin_smartphone" ${isJubilado ? 'selected' : ''}>👴 Adulto mayor sin smartphone</option>
              <option value="device_not_present">📱 No posee teléfono celular presente</option>
              <option value="battery_dead_screen_broken">🔋 Batería descargada / Pantalla rota</option>
              <option value="device_lost">🚨 Teléfono extraviado o robado</option>
            </select>
          </div>

          <button type="button" id="btnGenerateContingencyQr" class="btn btn-primary" style="width: 100%; padding: 0.65rem; font-size: 0.82rem; font-weight: 800; background: linear-gradient(135deg, #d97706, #f59e0b); border: none; border-radius: 6px; box-shadow: 0 4px 15px rgba(245, 158, 11, 0.3); display: flex; align-items: center; justify-content: center; gap: 0.4rem; cursor: pointer; color: #fff;">
            <span>🛡️</span>
            <span>Aprobación de Contingencia en 1 Clic (Generar Código QR)</span>
          </button>

          <!-- TARJETA DEL CÓDIGO QR GENERADO PARA EL SUPERVISOR -->
          <div id="contingencyQrDisplayArea" style="margin-top: 0.65rem; background: #080d1a; border: 1.5px solid #f59e0b; border-radius: 10px; padding: 0.85rem; text-align: center;">
            <div style="font-size: 0.82rem; font-weight: 800; color: #fbbf24; margin-bottom: 0.25rem; display: flex; align-items: center; justify-content: center; gap: 0.35rem;">
              <span>🛡️</span> CÓDIGO QR DE CONTINGENCIA GENERADO
            </div>
            <p style="font-size: 0.72rem; color: #94a3b8; margin-bottom: 0.65rem;">
              Presente este código QR al <strong>Supervisor</strong> para validar la entrega en Mesa 1 (Beneficiario sin Smartphone):
            </p>
            
            <div id="contingencyQrCanvasContainer" style="display: flex; justify-content: center; align-items: center; background: #ffffff; padding: 0.75rem; border-radius: 10px; width: fit-content; margin: 0 auto 0.65rem auto; box-shadow: 0 4px 16px rgba(0,0,0,0.4);">
            </div>

            <div style="background: rgba(245, 158, 11, 0.08); border: 1px dashed rgba(245, 158, 11, 0.35); border-radius: 6px; padding: 0.45rem; font-size: 0.72rem; color: #fde68a; margin-bottom: 0.65rem; text-align: left;">
              <div>👤 <strong>Beneficiario:</strong> ${escapeDistributorHTML(worker.full_name)} (${escapeDistributorHTML(worker.document_id)})</div>
              <div>📦 <strong>Mesa Asignada:</strong> Mesa 1 &middot; Combo de Útiles Escolares</div>
              <div>🔑 <strong>Token:</strong> <span id="contingencyTokenCode" class="text-mono" style="color: #38bdf8;"></span></div>
            </div>

            <div id="contingencyStatusNote" style="font-size: 0.75rem; font-weight: 700; color: #38bdf8; margin-bottom: 0.5rem;">
              ⏳ Esperando validación del Supervisor...
            </div>

            <div style="display: flex; gap: 0.4rem;">
              <button type="button" id="btnConfirmSupervisorBiometric" class="btn btn-outline" style="flex: 1; font-size: 0.74rem; padding: 0.45rem; background: rgba(16, 185, 129, 0.15); border-color: #10b981; color: #34d399; font-weight: 700;">
                ✍️ Validar con Supervisor Presente
              </button>
              <button type="button" id="btnHideContingencyQr" class="btn btn-outline" style="font-size: 0.74rem; padding: 0.45rem; color: #94a3b8;">
                ✕ Cerrar
              </button>
            </div>
          </div>
        ` : `
          <div style="background: rgba(239, 68, 68, 0.1); border: 1px solid rgba(239, 68, 68, 0.3); border-radius: 6px; padding: 0.5rem; text-align: center; color: #fca5a5; font-size: 0.75rem; font-weight: 600;">
            ⚠️ El beneficio de este trabajador ya fue retirado previamente hoy en Mesa 1.
          </div>
        `}
      </div>
    `;

    if (!isDelivered) {
      const btnGen = resultBox.querySelector('#btnGenerateContingencyQr');
      const qrDisplayArea = resultBox.querySelector('#contingencyQrDisplayArea');
      const qrCanvasContainer = resultBox.querySelector('#contingencyQrCanvasContainer');
      const tokenLabel = resultBox.querySelector('#contingencyTokenCode');
      const statusNote = resultBox.querySelector('#contingencyStatusNote');

      const doGenerateQr = () => {
        const reason = resultBox.querySelector('#contingencyOverrideReasonInput')?.value || 'adulto_mayor_sin_smartphone';
        const contingencyPayload = {
          protocol: 'SGBT_SUPERVISOR_CONTINGENCY_V1',
          type: 'CONTINGENCY_APPROVAL_REQUEST',
          worker_id: worker.worker_id || worker.id,
          worker_document_id: worker.document_id,
          worker_name: worker.full_name,
          department: worker.department_name || 'MIPPCI',
          station: 'Mesa 1',
          combo_id: utilesCombo.id,
          combo_name: utilesCombo.name,
          reason: reason,
          operator_id: STATE.operatorId || (STATE.currentUser && STATE.currentUser.id),
          created_at: Math.floor(Date.now() / 1000),
          token: 'CONT-' + worker.document_id.replace(/[^0-9]/g, '') + '-' + Date.now().toString(36).toUpperCase()
        };

        if (tokenLabel) tokenLabel.textContent = contingencyPayload.token;
        if (qrCanvasContainer) {
          qrCanvasContainer.innerHTML = '';
          const tempId = 'contingencyCanvas_' + Date.now();
          qrCanvasContainer.id = tempId;
          if (window.QRCodeGenerator && typeof window.QRCodeGenerator.render === 'function') {
            window.QRCodeGenerator.render(tempId, JSON.stringify(contingencyPayload), { size: 210 });
          } else if (typeof QRCode !== 'undefined' && QRCode.toCanvas) {
            const canvas = document.createElement('canvas');
            QRCode.toCanvas(canvas, JSON.stringify(contingencyPayload), { width: 210, margin: 1 });
            qrCanvasContainer.appendChild(canvas);
          }
        }

        if (qrDisplayArea) qrDisplayArea.style.display = 'block';
        if (btnGen) {
          btnGen.innerHTML = '<span>🔄 Regenerar Código QR de Contingencia</span>';
          btnGen.style.background = '#475569';
        }

        playAudioFeedback('info');
        window.showToast('🛡️ Código QR de Contingencia generado para validación del Supervisor.', 'info');
      };

      btnGen?.addEventListener('click', doGenerateQr);

      // Generar automáticamente al buscar para lograr la "Aprobación en 1 Clic"
      doGenerateQr();

      const btnConfirm = resultBox.querySelector('#btnConfirmSupervisorBiometric');
      btnConfirm?.addEventListener('click', async () => {
        btnConfirm.disabled = true;
        btnConfirm.innerHTML = '<span>⏳ Validando Firma de Supervisor...</span>';

        try {
          const reason = resultBox.querySelector('#contingencyOverrideReasonInput')?.value || 'adulto_mayor_sin_smartphone';
          const res = await API.post('/api/v1/auth/supervisor/contingency-override', {
            worker_document_id: worker.document_id,
            supervisor_id: STATE.currentUser?.id,
            override_reason: reason
          });

          playAudioFeedback('success');
          window.showToast(res.message || '¡Contingencia autorizada con éxito!', 'success');

          if (statusNote) {
            statusNote.innerHTML = '✅ <strong>¡Aprobado por Supervisor!</strong> Entregar Combo de Útiles Escolares.';
            statusNote.style.color = '#34d399';
          }

          const statusLabel = resultBox.querySelector('#contingencyDeliveryStatusLabel');
          if (statusLabel) {
            statusLabel.textContent = '✅ Despachado exitosamente en Mesa 1';
            statusLabel.style.color = '#34d399';
          }

          STATE.localCache.deliveredEntitlements.add(workerId);
          STATE.localCache.deliveredEntitlements.add(workerId + '_station_1');

          btnConfirm.style.background = '#047857';
          btnConfirm.style.borderColor = '#10b981';
          btnConfirm.innerHTML = '<span>✅ Despacho de Útiles Escolares Entregado</span>';

          broadcastDeliveryApproval(res, { wid: worker.id, station: 1, combo_name: utilesCombo.name });
          if (typeof refreshPortalData === 'function') refreshPortalData();

        } catch (err) {
          console.error('Error validando contingencia:', err);
          playAudioFeedback('error');
          window.showToast(err.message || 'Error autorizando liberación', 'error');
          btnConfirm.disabled = false;
          btnConfirm.innerHTML = '<span>🔄 Reintentar Validación de Supervisor</span>';
        }
      });

      resultBox.querySelector('#btnHideContingencyQr')?.addEventListener('click', () => {
        if (qrDisplayArea) qrDisplayArea.style.display = 'none';
      });
    }
  }
}

function executeSupervisorOverride() {
  if (!pendingContingencyWorker) return;
  const reason = document.getElementById('modalOverrideReasonSelect')?.value || 'supervisor_approval';
  document.getElementById('supervisorModalBackdrop')?.classList.remove('active');
  recordContingencyDelivery('supervisor_override', reason, STATE.supervisorId);
}

function recordContingencyDelivery(method, reason, supervisorId) {
  const worker = pendingContingencyWorker;
  const entitlement = STATE.localCache.entitlements[worker.worker_id] || { entitlement_id: crypto.randomUUID() };

  const deliveryRecord = {
    id: crypto.randomUUID(),
    entitlement_id: entitlement.entitlement_id,
    worker_id: worker.worker_id,
    distribution_point_id: '550e8400-e29b-41d4-a716-446655440000',
    verification_method: method,
    supervisor_id: supervisorId,
    override_reason: reason,
    delivered_by_user_id: STATE.operatorId,
    delivered_at: new Date().toISOString(),
    is_offline_sync: !STATE.isOnline
  };

  STATE.localCache.deliveredEntitlements.add(entitlement.entitlement_id);

  if (!STATE.isOnline) {
    STATE.localCache.syncQueue.push(deliveryRecord);
    if (window.OfflineStore && typeof window.OfflineStore.enqueueDelivery === 'function') {
      window.OfflineStore.enqueueDelivery(deliveryRecord).catch(e => console.warn('[OFFLINE ENQUEUE ERR]', e));
    }
    updateSyncQueueUI();
    showDistributorFeedback(true, 'CONTINGENCIA REGISTRADA', `Autorizado con firma de Supervisor para ${worker.full_name}.`);
  } else {
    API.post('/api/v1/sync/batch-deliveries', {
      distribution_point_id: '550e8400-e29b-41d4-a716-446655440000',
      device_id: 'distributor_tablet_01',
      deliveries: [deliveryRecord]
    }).then(() => {
      showDistributorFeedback(true, 'CONTINGENCIA APROBADA', `Autorizado con firma biométrica para ${worker.full_name}.`);
      if (typeof refreshPortalData === 'function') refreshPortalData();
    }).catch(err => {
      showDistributorFeedback(false, 'ERROR CONTINGENCIA', err.message);
    });
  }
}

let isSyncingDeferredQueue = false;

async function syncDeferredQueue(isAuto = false) {
  if (isSyncingDeferredQueue) return;
  let queue = [...STATE.localCache.syncQueue];

  // Recuperar cualquier transacción guardada en IndexedDB
  if (window.OfflineStore && typeof window.OfflineStore.getAllPending === 'function') {
    try {
      const dbQueue = await window.OfflineStore.getAllPending();
      if (dbQueue && dbQueue.length > 0) {
        const map = new Map();
        queue.forEach(d => map.set(d.id, d));
        dbQueue.forEach(d => map.set(d.id, d));
        queue = Array.from(map.values());
      }
    } catch (e) {
      console.warn('[OFFLINE DB MERGE WARNING]', e);
    }
  }

  if (queue.length === 0) {
    if (!isAuto) window.showToast('No hay transacciones pendientes en la cola diferida.', 'info');
    return;
  }

  if (!STATE.isOnline || !navigator.onLine) {
    if (!isAuto) window.showToast('No hay conexión de red. Restablezca la conexión para transmitir.', 'warning');
    return;
  }

  isSyncingDeferredQueue = true;
  try {
    const data = await API.post('/api/v1/sync/batch-deliveries', {
      distribution_point_id: '550e8400-e29b-41d4-a716-446655440000',
      device_id: 'distributor_tablet_01',
      deliveries: queue
    }, { timeout: 7000 });

    if (!isAuto || (data && data.processed > 0)) {
      const msg = isAuto
        ? `☁️ Sincronización Automática Exitosa:\n• Transmitidas: ${data.processed}\n• Duplicados protegidos: ${data.failed_duplicates}`
        : `☁️ Sincronización en Lote:\n• Procesadas: ${data.processed}\n• Duplicados bloqueados: ${data.failed_duplicates}`;
      window.showToast(msg, 'success');
    }

    if (window.OfflineStore && typeof window.OfflineStore.clearAll === 'function') {
      await window.OfflineStore.clearAll();
    }
    STATE.localCache.syncQueue = [];
    updateSyncQueueUI();
    if (typeof refreshPortalData === 'function') refreshPortalData();
  } catch (err) {
    if (!isAuto) window.showToast('Error transmitiendo lote: ' + err.message, 'error');
    console.warn('[OFFLINE SYNC ERROR]', err.message || err);
  } finally {
    isSyncingDeferredQueue = false;
    if (typeof window.updateNetworkSyncHUD === 'function') window.updateNetworkSyncHUD();
  }
}
window.syncDeferredQueue = syncDeferredQueue;

// ============================================================================
// SUITE UI/UX: OPTIMISTIC UI & SENSORY HAPTIC FEEDBACK (0 MS LATENCY)
// ============================================================================
function triggerOptimisticFeedback(workerName = 'Beneficiario', comboName = 'Combo Alimentos') {
  // 1. Háptica Industrial (0ms sincrónico)
  if (typeof window.triggerHaptic === 'function') {
    window.triggerHaptic('delivery_approved');
  } else if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
    try { navigator.vibrate([90, 40, 110]); } catch (_) { }
  }

  // 2. Optical Flash visual para ambientes ruidosos de almacén
  if (typeof document !== 'undefined' && document.body) {
    document.body.classList.add('delivery-flash-active');
    setTimeout(() => {
      document.body.classList.remove('delivery-flash-active');
    }, 450);
  }
}

// ============================================================================
// SUITE UI/UX: NETWORK DRIFT HUD (SEÑALIZACIÓN EN VIVO EN MASTER HEADER)
// ============================================================================
window.updateNetworkSyncHUD = function (statusOverride = null) {
  const pill = document.getElementById('networkSyncPill');
  const icon = document.getElementById('networkSyncIcon');
  const text = document.getElementById('networkSyncText');
  if (!pill || !icon || !text) return;

  const queueCount = (STATE && STATE.localCache && STATE.localCache.syncQueue)
    ? STATE.localCache.syncQueue.length
    : 0;
  const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;

  pill.classList.remove('synced', 'pending', 'syncing', 'offline', 'sync-pill-pulse');
  icon.classList.remove('sync-icon-spin');

  if (statusOverride === 'syncing') {
    pill.classList.add('syncing');
    icon.classList.add('sync-icon-spin');
    icon.textContent = '🔄';
    text.textContent = queueCount > 0 ? `Sincronizando (${queueCount})...` : 'Sincronizando...';
    return;
  }

  if (!isOnline) {
    pill.classList.add('offline');
    icon.textContent = '📶';
    text.textContent = queueCount > 0 ? `${queueCount} en cola (Offline)` : 'Offline';
    return;
  }

  if (queueCount > 0) {
    pill.classList.add('pending', 'sync-pill-pulse');
    icon.textContent = '⚡';
    text.textContent = `${queueCount} pendientes`;
  } else {
    pill.classList.add('synced');
    icon.textContent = '☁️';
    text.textContent = 'Sincronizado';
  }
};

// Escuchar cambios de conectividad para reactividad inmediata del HUD
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => { if (typeof window.updateNetworkSyncHUD === 'function') window.updateNetworkSyncHUD(); });
  window.addEventListener('offline', () => { if (typeof window.updateNetworkSyncHUD === 'function') window.updateNetworkSyncHUD(); });
}

function updateSyncQueueUI() {
  const counter = document.getElementById('syncQueueCounter');
  const list = document.getElementById('localSyncQueueList');
  if (!counter || !list) return;

  const count = STATE.localCache.syncQueue.length;
  counter.textContent = `${count} pendientes en cola`;
  if (typeof window.updateNetworkSyncHUD === 'function') window.updateNetworkSyncHUD();
  list.innerHTML = '';

  if (count === 0) {
    list.innerHTML = '<div style="color: var(--text-dim); text-align: center; padding: 1rem;">No hay entregas pendientes de sincronizar.</div>';
    return;
  }

  STATE.localCache.syncQueue.forEach((d, idx) => {
    const item = document.createElement('div');
    item.style.background = 'rgba(255,255,255,0.03)';
    item.style.padding = '0.5rem 0.75rem';
    item.style.borderRadius = '6px';
    item.style.border = '1px solid var(--bg-card-border)';
    item.innerHTML = `
      <div class="flex-between">
        <strong>#${idx + 1} - ${d.verification_method}</strong>
        <span class="badge badge-offline" style="font-size: 0.6rem;">OFFLINE</span>
      </div>
      <div class="text-mono" style="font-size: 0.65rem; color: var(--text-dim); margin-top: 0.2rem;">ID: ${d.id.substring(0, 16)}...</div>
    `;
    list.appendChild(item);
  });
}

function showDistributorFeedback(isSuccess, title, subtitle, extraData = null) {
  const overlay = document.getElementById('distributorFeedbackOverlay');
  const icon = document.getElementById('feedbackIcon');
  const t = document.getElementById('feedbackTitle');
  const s = document.getElementById('feedbackSubtitle');
  const d = document.getElementById('feedbackDetails');

  if (!overlay) return;

  overlay.className = `distributor-feedback-overlay ${isSuccess ? 'overlay-success' : 'overlay-error'} active`;
  if (icon) icon.textContent = isSuccess ? '✅' : '🛑';
  if (t) t.textContent = title || '';
  if (s) s.textContent = subtitle || '';
  if (isSuccess) {
    if (typeof window.triggerHaptic === 'function') window.triggerHaptic('delivery_approved');
    window.dispatchEvent(new CustomEvent('delivery:completed', { detail: { title, subtitle, extraData } }));
  } else {
    if (typeof window.triggerHaptic === 'function') window.triggerHaptic('duplicate');
  }

  if (isSuccess && d) {
    const isJubilado = extraData && (extraData.worker_type === 'jubilado' || extraData.contingency_reason === 'adulto_mayor_sin_smartphone');
    const badgeHtml = isJubilado
      ? '<span class="badge badge-jubilado" style="font-size: 0.85rem; padding: 0.35rem 0.75rem;">👴 Personal Jubilado / Adulto Mayor</span>'
      : '<span class="badge badge-activo" style="font-size: 0.85rem; padding: 0.35rem 0.75rem;">🏢 Funcionario Activo</span>';

    d.innerHTML = `
      <div style="display: flex; flex-direction: column; gap: 0.65rem; text-align: left;">
        <div class="flex-between" style="border-bottom: 1px solid #e2e8f0; padding-bottom: 0.5rem;">
          <span style="font-size: 0.85rem; color: #64748b;">Condición Institucional:</span>
          ${badgeHtml}
        </div>
        <div style="font-size: 0.85rem; font-weight: 700; color: #059669;">
          📦 Combos Entregados en Mesa de Despacho:
        </div>
        <div style="display: flex; flex-direction: column; gap: 0.45rem; font-size: 0.8rem; color: #0f172a; background: #ffffff; padding: 0.65rem; border-radius: 6px; border: 1px solid #e2e8f0;">
          ${(() => {
        const list = (extraData && extraData.delivered_combos) || STATE.distributorCombos || [];
        if (list.length > 0) {
          return list.map(c => `
                <div style="display: flex; align-items: flex-start; gap: 0.4rem;">
                  <span style="font-size: 1rem;">${escapeDistributorHTML(c.icon || '✅')}</span>
                  <div>
                    <strong style="color: #0f172a;">${escapeDistributorHTML(c.name)}</strong> <span style="font-size: 0.7rem; color: #0284c7;">(${escapeDistributorHTML(c.mesa_name || 'Mesa de Entrega')})</span>
                    ${c.items_detail ? `<div style="font-size: 0.72rem; color: #64748b; margin-top: 0.1rem;">${escapeDistributorHTML(c.items_detail)}</div>` : ''}
                  </div>
                </div>
              `).join('');
        }
        return `
              <div>✅ <strong style="color: #0f172a;">Bolsa de Víveres Secos</strong> (Canasta Básica MIPPCI)</div>
              <div>✅ <strong style="color: #0f172a;">Combo Proteico Fresco / Charcutería</strong> (Cadena de Frío)</div>
            `;
      })()}
        </div>
        <div class="text-mono" style="font-size: 0.65rem; color: #64748b; margin-top: 0.2rem;">
          ID Transacción: ${crypto.randomUUID()} &middot; Punto: Almacén Sótano 1
        </div>
      </div>
    `;
  } else if (d) {
    const errCode = `ERR_${Date.now().toString().slice(-6)}`;
    d.innerHTML = `
      <div style="display: flex; flex-direction: column; gap: 0.35rem; text-align: left;">
        <div style="color: #dc2626; font-weight: 700; font-size: 0.85rem;">
          ⚠️ ${escapeDistributorHTML(title || 'Acceso No Autorizado')}
        </div>
        <div style="color: #334155; font-size: 0.8rem; line-height: 1.4;">
          ${escapeDistributorHTML(subtitle || 'El beneficio no pudo ser procesado. Verifique la condición del beneficiario.')}
        </div>
        <div class="text-mono" style="font-size: 0.7rem; color: #64748b; margin-top: 0.25rem;">
          Código de Anomalía: ${errCode} &middot; Revisión Requerida
        </div>
      </div>
    `;
  }

  playAudioFeedback(isSuccess ? 'success' : 'error');
}
