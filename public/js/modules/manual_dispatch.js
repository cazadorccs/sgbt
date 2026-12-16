// ============================================================================
// MÓDULO: DESPACHO MANUAL POR CÉDULA & INCORPORACIÓN A NÓMINA (PRIMERA JORNADA)
// Permite entrega de combos sin QR/NFC, descuento manual e incorporación al vuelo
// ============================================================================

window.ManualDispatch = (function() {
  let currentWorkerData = null;
  let departmentsCache = [];
  let cachedGroupedDeliveries = [];
  let summaryInFlight = null;
  let summaryRetryTimer = null;
  let departmentsInFlight = null;
  let cachedJornadasList = [];
  let manageCombosState = {
    campaign: null,
    combos: [],
    existingIds: new Set(),
    deliveredMap: new Map(),
    selected: new Set(),
    busy: false
  };

  // Inicialización del módulo
  async function init() {
    setupEventListeners();
    if (window.API && window.API.hasToken()) {
      await Promise.all([
        loadDepartmentsList(),
        loadTodaySummary(),
        loadJornadasSummary()
      ]);
    }
  }

  // Configurar escuchadores de eventos
  function setupEventListeners() {
    // Formulario de búsqueda
    const searchForm = document.getElementById('formManualSearch');
    const searchInput = document.getElementById('inputManualCedula');
    const btnSearch = document.getElementById('btnSearchManual');

    if (searchForm) {
      searchForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const val = searchInput ? searchInput.value.trim() : '';
        if (val) searchWorker(val);
      });
    }

    if (btnSearch) {
      btnSearch.addEventListener('click', (e) => {
        if (e) e.preventDefault();
        const val = searchInput ? searchInput.value.trim() : '';
        if (val) searchWorker(val);
      });
    }

    // Auto-búsqueda con tecla Enter en el input
    if (searchInput) {
      searchInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          const val = searchInput.value.trim();
          if (val) searchWorker(val);
        }
      });
    }

    // Botón de entrega manual
    const btnDeliver = document.getElementById('btnExecuteManualDelivery');
    if (btnDeliver) {
      btnDeliver.addEventListener('click', executeDelivery);
    }

    // Feedback táctil al seleccionar/deseleccionar combos individuales
    document.addEventListener('change', (e) => {
      if (e.target && e.target.classList && e.target.classList.contains('manual-combo-checkbox')) {
        if (typeof window.triggerHaptic === 'function') {
          window.triggerHaptic('tick');
        }
      }
    });

    // Botón para abrir modal de incorporación rápida
    const btnOpenIncorporate = document.getElementById('btnOpenFastIncorporate');
    if (btnOpenIncorporate) {
      btnOpenIncorporate.addEventListener('click', () => {
        if (typeof window.triggerHaptic === 'function') window.triggerHaptic('tick');
        const searchInput = document.getElementById('inputManualCedula');
        const typedCedula = searchInput ? searchInput.value.trim() : '';
        openFastIncorporateModal(typedCedula);
      });
    }

    // Formulario de incorporación rápida
    const formIncorporate = document.getElementById('formFastIncorporate');
    if (formIncorporate) {
      formIncorporate.addEventListener('submit', handleFastIncorporateSubmit);
    }

    const btnCloseIncorporate = document.getElementById('btnCloseFastIncorporateModal');
    if (btnCloseIncorporate) {
      btnCloseIncorporate.addEventListener('click', closeFastIncorporateModal);
    }

    // Botón de reinicio de entregas a 0
    const btnReset = document.getElementById('btnResetDeliveriesToZero');
    if (btnReset) {
      btnReset.addEventListener('click', handleResetDeliveries);
    }

    // Botón de refrescar resumen
    const btnRefresh = document.getElementById('btnRefreshManualSummary');
    if (btnRefresh) {
      btnRefresh.addEventListener('click', () => {
        loadTodaySummary();
        loadJornadasSummary();
      });
    }

    // Botón de refrescar listado de jornadas
    const btnRefreshJornadas = document.getElementById('btnRefreshJornadasList');
    if (btnRefreshJornadas) {
      btnRefreshJornadas.addEventListener('click', async () => {
        if (btnRefreshJornadas.disabled) return;
        btnRefreshJornadas.disabled = true;
        try {
          await loadJornadasSummary();
        } finally {
          btnRefreshJornadas.disabled = false;
        }
      });
    }

    // Botón para auditar el archivo Excel raíz oficial (bd-dic.xlsx)
    const btnAuditRootFile = document.getElementById('btnAuditRootPayrollFile');
    if (btnAuditRootFile) {
      btnAuditRootFile.addEventListener('click', openRootFileAuditModal);
    }

    // Delegación de eventos para los botones de cargar padrón y gestionar combos en el listado de jornadas
    const jornadasList = document.getElementById('jornadasSummaryList');
    if (jornadasList) {
      jornadasList.addEventListener('click', async (e) => {
        const btnManageCombos = e.target.closest('.btn-manage-campaign-combos');
        if (btnManageCombos) {
          const id = btnManageCombos.getAttribute('data-id');
          if (id) openManageCampaignCombosModal(id);
          return;
        }

        const btn = e.target.closest('.btn-load-roster-excel');
        if (!btn) return;
        const id = btn.getAttribute('data-id');
        if (!id) return;
        // Abre la auditoría del archivo Excel raíz con la jornada preseleccionada
        openRootFileAuditModal(id);
      });
    }

    // Botones para abrir modal de Registro de Despachos en Vivo
    const btnOpenModalKpi = document.getElementById('btnOpenRecentDeliveriesModal');
    const btnOpenModalBottom = document.getElementById('btnOpenRecentDeliveriesModalBottom');
    if (btnOpenModalKpi) {
      btnOpenModalKpi.addEventListener('click', openRecentDeliveriesModal);
    }
    if (btnOpenModalBottom) {
      btnOpenModalBottom.addEventListener('click', openRecentDeliveriesModal);
    }

    // Botones para cerrar modal de Despachos en Vivo
    const btnCloseModal = document.getElementById('btnCloseRecentDeliveriesModal');
    const btnFooterCloseModal = document.getElementById('btnFooterCloseRecentDeliveriesModal');
    if (btnCloseModal) {
      btnCloseModal.addEventListener('click', closeRecentDeliveriesModal);
    }
    if (btnFooterCloseModal) {
      btnFooterCloseModal.addEventListener('click', closeRecentDeliveriesModal);
    }

    // Botón de refrescar dentro del modal
    const btnRefreshModal = document.getElementById('btnRefreshModalDeliveries');
    if (btnRefreshModal) {
      btnRefreshModal.addEventListener('click', async () => {
        btnRefreshModal.disabled = true;
        btnRefreshModal.textContent = '⏳ Cargando...';
        await loadTodaySummary();
        btnRefreshModal.disabled = false;
        btnRefreshModal.textContent = '🔄 Actualizar';
      });
    }

    // Cerrar modal al hacer clic en el backdrop fuera del diálogo
    const modalBackdrop = document.getElementById('recentDeliveriesModalBackdrop');
    if (modalBackdrop) {
      modalBackdrop.addEventListener('click', (e) => {
        if (e.target === modalBackdrop) closeRecentDeliveriesModal();
      });
    }

    // Cerrar modal con tecla Escape
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && modalBackdrop && modalBackdrop.classList.contains('active')) {
        closeRecentDeliveriesModal();
      }
    });

    // Filtro en vivo dentro del modal con debounce de 180ms para suavidad en dispositivos táctiles
    const inputFilter = document.getElementById('inputFilterRecentDeliveries');
    if (inputFilter) {
      let filterDebounceTimer = null;
      inputFilter.addEventListener('input', () => {
        clearTimeout(filterDebounceTimer);
        filterDebounceTimer = setTimeout(() => {
          const query = inputFilter.value.toLowerCase().trim();
          filterAndRenderModalDeliveries(query);
        }, 180);
      });
    }

    // Carga proactiva manejada de forma única desde init() con candado anti-duplicidad
  }

  // Cargar lista de departamentos para el select de incorporación
  async function loadDepartmentsList() {
    if (window.API && !window.API.hasToken()) return;
    if (departmentsCache.length > 0) return;
    if (departmentsInFlight) return departmentsInFlight;

    departmentsInFlight = (async () => {
      try {
        const res = await API.get('/api/v1/department-batches/departments', { timeout: 20000, silent: true });
        if (res && Array.isArray(res.departments)) {
          departmentsCache = res.departments;
        }
      } catch (e) {
        if (!e || !e.isTimeout) {
          console.warn('Error cargando departamentos:', (e && e.message) || e);
        }
      } finally {
        departmentsInFlight = null;
      }
    })();

    return departmentsInFlight;
  }

  function ensureManualDispatchStatusBanner() {
    let banner = document.getElementById('manualDispatchSyncStatus');
    if (banner) return banner;
    const container = document.getElementById('subtab-manual-dispatch')
      || document.getElementById('supervisorWorkspaceContainer')
      || document.getElementById('jornadasSummaryList');
    if (!container) return null;
    banner = document.createElement('div');
    banner.id = 'manualDispatchSyncStatus';
    banner.className = 'alert-box alert-warning';
    banner.style.cssText = 'display:none; margin-bottom:0.75rem; font-size:0.78rem; align-items:center; justify-content:space-between; gap:0.75rem; flex-wrap:wrap; text-align:left;';
    banner.innerHTML = '<span id="manualDispatchSyncStatusText"></span><button type="button" id="btnManualDispatchSyncRetry" class="btn btn-outline" style="font-size:0.72rem; padding:0.25rem 0.6rem; flex-shrink:0;">🔄 Reintentar</button>';
    if (container.firstChild) container.insertBefore(banner, container.firstChild);
    else container.appendChild(banner);
    const retryBtn = banner.querySelector('#btnManualDispatchSyncRetry');
    if (retryBtn) {
      retryBtn.addEventListener('click', () => {
        loadTodaySummary();
        loadJornadasSummary();
      });
    }
    return banner;
  }

  function setManualDispatchSyncBanner(message) {
    const banner = ensureManualDispatchStatusBanner();
    if (!banner) return;
    if (!message) {
      banner.style.display = 'none';
      return;
    }
    const textEl = banner.querySelector('#manualDispatchSyncStatusText');
    if (textEl) textEl.textContent = message;
    banner.style.display = 'flex';
  }

  function scheduleSummaryRetry() {
    if (summaryRetryTimer) return;
    summaryRetryTimer = setTimeout(() => {
      summaryRetryTimer = null;
      if (document.visibilityState === 'visible') {
        loadTodaySummary();
      }
    }, 3000);
  }

  // Cargar resumen de hoy y despachos recientes (con protección anti-solapamiento)
  async function loadTodaySummary() {
    if (window.API && !window.API.hasToken()) return;
    if (summaryInFlight) return summaryInFlight;

    summaryInFlight = (async () => {
      try {
        const data = await API.get('/api/v1/manual-dispatch/today-summary?_t=' + Date.now(), { timeout: 20000, silent: true });
        if (data && data.stats) {
          const elWorkers = document.getElementById('manualKpiWorkers');
          const elAssigned = document.getElementById('manualKpiAssigned');
          const elProgrammedFormula = document.getElementById('manualKpiProgrammedFormula');
          const elDeliveredToday = document.getElementById('manualKpiDeliveredToday');
          const elDelivered = document.getElementById('manualKpiDelivered');
          const elPending = document.getElementById('manualKpiPending');

          const programmedVal = data.stats.combos_programmed ?? data.stats.combos_assigned_today ?? 0;
          const activeCombosCnt = data.stats.active_combos_count || 4;
          const totalDelivered = data.stats.combos_delivered_today || 0;
          const beneficiariesAttended = data.stats.workers_attended_today ?? Math.floor(totalDelivered / activeCombosCnt);

          if (elWorkers) elWorkers.textContent = data.stats.total_workers;
          if (elAssigned) elAssigned.textContent = programmedVal;
          if (elProgrammedFormula) elProgrammedFormula.textContent = `${data.stats.total_workers} × ${activeCombosCnt} combos activos`;
          if (elDeliveredToday) elDeliveredToday.textContent = beneficiariesAttended;
          if (elDelivered) elDelivered.textContent = totalDelivered;
          if (elPending) elPending.textContent = data.stats.combos_pending_today;

          // Renderizar tabla de entregas recientes
          renderRecentDeliveries(data.recent_deliveries || []);

          if (data.cloud_sync_warning) {
            setManualDispatchSyncBanner('⚠️ Contadores pendientes de sincronizar: ' + data.cloud_sync_warning);
            scheduleSummaryRetry();
          } else {
            if (summaryRetryTimer) {
              clearTimeout(summaryRetryTimer);
              summaryRetryTimer = null;
            }
            setManualDispatchSyncBanner(null);
          }
        }
      } catch (err) {
        if (!err || !err.isTimeout) {
          console.warn('Error cargando resumen manual:', (err && err.message) || err);
        }
        const msg = (err && err.message) ? err.message : 'Error de conexión con el servidor';
        setManualDispatchSyncBanner('⚠️ No se pudieron actualizar los contadores: ' + msg);
        scheduleSummaryRetry();
      } finally {
        summaryInFlight = null;
      }
    })();

    return summaryInFlight;
  }

  // Escapado seguro de contenido dinámico
  const escapeJornada = value => window.escapeHTML
    ? window.escapeHTML(value)
    : String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

  // Determina si el usuario actual puede cargar/versionar padrones
  const canManageRosters = () => {
    let user = (window.STATE && window.STATE.currentUser) || null;
    if (!user) {
      try { user = JSON.parse(sessionStorage.getItem('sgbt_user') || 'null'); } catch (e) { user = null; }
    }
    const role = user && (user.role || user.rol);
    return ['admin', 'director', 'supervisor'].includes(role);
  };

  // Determina si el usuario actual puede agregar/quitar combos de una jornada (RBAC backend: admin/director)
  const canManageCampaignCombos = () => {
    let user = (window.STATE && window.STATE.currentUser) || null;
    if (!user) {
      try { user = JSON.parse(sessionStorage.getItem('sgbt_user') || 'null'); } catch (e) { user = null; }
    }
    const role = user && (user.role || user.rol);
    return ['admin', 'director'].includes(role);
  };

  // Cargar resumen de TODAS las jornadas institucionales
  async function loadJornadasSummary() {
    if (window.API && !window.API.hasToken()) return;
    const container = document.getElementById('jornadasSummaryList');
    try {
      const data = await API.get('/api/v1/manual-dispatch/jornadas-summary?_t=' + Date.now(), { timeout: 20000, silent: true });
      cachedJornadasList = (data && data.jornadas) || [];
      renderJornadasSummary(cachedJornadasList);
    } catch (err) {
      if (err && err.isTimeout) return; // se reintenta en el siguiente ciclo/refresco
      console.warn('Error cargando jornadas:', (err && err.message) || err);
      if (container) {
        const msg = (err && err.message) ? escapeJornada(err.message) : 'Error de conexión';
        container.innerHTML = '<div style="text-align: center; color: #b45309; background: #fffbeb; border: 1px solid #fde68a; border-radius: 10px; padding: 1.25rem; font-size: 0.85rem;">' +
          '⚠️ No se pudo cargar el listado de jornadas.<br>' +
          '<span style="font-size: 0.78rem; color: #92400e;">' + msg + '</span>' +
          '<div style="margin-top: 0.6rem;"><button class="btn btn-outline" onclick="window.ManualDispatch.loadJornadasSummary()" style="font-size: 0.78rem; font-weight: 700;">🔄 Reintentar</button></div>' +
          '</div>';
      }
    }
  }

  // Cargar/versionar el padrón de una jornada desde el directorio maestro
  async function snapshotRoster(campaignId, btn) {
    if (btn && btn.dataset.busy === '1') return;
    if (btn) { btn.dataset.busy = '1'; btn.disabled = true; }
    try {
      const data = await API.post('/api/v1/manual-dispatch/rosters/' + campaignId + '/snapshot', {});
      if (window.Toast && typeof window.Toast.success === 'function') {
        window.Toast.success(data.message);
      } else if (typeof window.showToast === 'function') {
        window.showToast(data.message, 'success');
      }
      await loadJornadasSummary();
      await loadTodaySummary();
    } catch (err) {
      const msg = (err && err.message) || 'Error cargando padrón';
      if (window.Toast && typeof window.Toast.error === 'function') {
        window.Toast.error(msg);
      } else if (typeof window.showToast === 'function') {
        window.showToast(msg, 'error');
      }
    } finally {
      if (btn) { btn.disabled = false; delete btn.dataset.busy; }
    }
  }

  // ---- Gestión directa del checklist de combos por jornada desde el Cronograma ----

  function ensureCampaignCombosModal() {
    let modal = document.getElementById('manageCampaignCombosModal');
    if (modal) return modal;

    modal = document.createElement('div');
    modal.id = 'manageCampaignCombosModal';
    modal.className = 'modal-backdrop';
    modal.style.cssText = 'position: fixed; inset: 0; background: rgba(15,23,42,0.6); display: none; align-items: center; justify-content: center; z-index: 2100; padding: 1rem;';
    modal.innerHTML = `
      <div role="dialog" aria-modal="true" aria-labelledby="manageCampaignCombosTitle" style="background:#ffffff; border-radius:14px; max-width:680px; width:100%; max-height:88vh; display:flex; flex-direction:column; overflow:hidden; box-shadow:0 20px 60px rgba(0,0,0,0.28);">
        <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:0.75rem; padding:1rem 1.15rem; border-bottom:1px solid #e2e8f0;">
          <div>
            <h4 id="manageCampaignCombosTitle" style="margin:0; font-size:1rem; font-weight:800; color:#0f172a;">⚙️ Gestionar combos de la jornada</h4>
            <div id="manageCampaignCombosSubtitle" style="margin-top:0.2rem; font-size:0.75rem; color:#64748b;"></div>
          </div>
          <button type="button" id="btnCloseManageCampaignCombos" class="modal-close-btn" aria-label="Cerrar modal" style="border:none; background:transparent; font-size:1.3rem; cursor:pointer; color:#64748b;">✕</button>
        </div>
        <div style="padding:0.9rem 1.15rem; overflow:auto; flex:1;">
          <div style="font-size:0.74rem; color:#475569; background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:0.5rem 0.65rem; margin-bottom:0.7rem;">
            Marque o desmarque los combos que se entregarán en esta jornada. Al agregar un combo se generarán asignaciones pendientes para el padrón aprobado; las entregas ya registradas se conservan.
          </div>
          <div id="manageCampaignCombosAlert" class="alert-box alert-warning" style="display:none; font-size:0.75rem; margin-bottom:0.65rem;"></div>
          <div id="manageCampaignCombosList" style="display:flex; flex-direction:column; gap:0.4rem;">
            <div style="font-size:0.78rem; color:#94a3b8; text-align:center; padding:1rem;">⏳ Cargando combos…</div>
          </div>
        </div>
        <div style="display:flex; justify-content:space-between; align-items:center; gap:0.75rem; padding:0.85rem 1.15rem; border-top:1px solid #e2e8f0; background:#f8fafc;">
          <div id="manageCampaignCombosCount" style="font-size:0.72rem; color:#64748b; font-weight:700;">0 combos seleccionados</div>
          <div style="display:flex; gap:0.5rem;">
            <button type="button" id="btnCancelManageCampaignCombos" class="btn btn-outline" style="font-size:0.78rem;">Cancelar</button>
            <button type="button" id="btnSaveManageCampaignCombos" class="btn btn-primary" style="font-size:0.78rem; font-weight:700;">💾 Guardar cambios</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(modal);

    const closeModal = () => closeManageCampaignCombosModal();
    modal.querySelector('#btnCloseManageCampaignCombos').addEventListener('click', closeModal);
    modal.querySelector('#btnCancelManageCampaignCombos').addEventListener('click', closeModal);
    modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });
    modal.querySelector('#btnSaveManageCampaignCombos').addEventListener('click', saveManageCampaignCombos);
    modal.querySelector('#manageCampaignCombosList').addEventListener('change', (e) => {
      const cb = e.target && e.target.closest ? e.target.closest('.manage-campaign-combo-checkbox') : null;
      if (!cb) return;
      if (cb.checked) manageCombosState.selected.add(cb.value);
      else manageCombosState.selected.delete(cb.value);
      updateManageCampaignCombosUi();
    });
    modal.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });
    return modal;
  }

  function closeManageCampaignCombosModal() {
    const modal = document.getElementById('manageCampaignCombosModal');
    if (modal) modal.style.display = 'none';
    manageCombosState.busy = false;
    manageCombosState.loading = false;
  }

  function updateManageCampaignCombosUi() {
    const modal = document.getElementById('manageCampaignCombosModal');
    if (!modal) return;
    const countEl = modal.querySelector('#manageCampaignCombosCount');
    const alertEl = modal.querySelector('#manageCampaignCombosAlert');
    const saveBtn = modal.querySelector('#btnSaveManageCampaignCombos');
    if (!alertEl || !saveBtn) return;

    const selectedCount = manageCombosState.selected.size;
    if (countEl) countEl.textContent = `${selectedCount} combo${selectedCount === 1 ? '' : 's'} seleccionado${selectedCount === 1 ? '' : 's'}`;

    const removedWithDeliveries = Array.from(manageCombosState.existingIds).filter(id => {
      if (manageCombosState.selected.has(id)) return false;
      return (manageCombosState.deliveredMap.get(id) || 0) > 0;
    });

    let alertMsg = '';
    if (!manageCombosState.loading) {
      if (selectedCount === 0) {
        alertMsg = 'Debe mantener al menos un combo asignado a la jornada.';
      } else if (removedWithDeliveries.length > 0) {
        const detail = removedWithDeliveries.map(id => {
          const combo = manageCombosState.combos.find(c => c.id === id);
          const delivered = manageCombosState.deliveredMap.get(id) || 0;
          return `${combo ? combo.name : id} (${delivered} entregado${delivered === 1 ? '' : 's'})`;
        }).join(', ');
        alertMsg = `⚠️ Se quitará(n): ${detail}. Las entregas registradas se conservan para auditoría; solo se retirarán las asignaciones pendientes.`;
      }
    }

    alertEl.style.display = alertMsg ? 'block' : 'none';
    alertEl.textContent = alertMsg;
    saveBtn.disabled = Boolean(manageCombosState.busy || manageCombosState.loading) || selectedCount === 0;
    saveBtn.textContent = manageCombosState.busy ? '⏳ Guardando...' : '💾 Guardar cambios';
  }

  async function openManageCampaignCombosModal(campaignId) {
    const modal = ensureCampaignCombosModal();
    const subtitleEl = modal.querySelector('#manageCampaignCombosSubtitle');
    const alertEl = modal.querySelector('#manageCampaignCombosAlert');
    const listEl = modal.querySelector('#manageCampaignCombosList');

    manageCombosState = {
      campaign: null,
      combos: [],
      existingIds: new Set(),
      deliveredMap: new Map(),
      selected: new Set(),
      busy: false,
      loading: true
    };
    modal.style.display = 'flex';
    if (alertEl) { alertEl.style.display = 'none'; alertEl.textContent = ''; }
    if (subtitleEl) subtitleEl.textContent = 'Cargando jornada…';
    if (listEl) listEl.innerHTML = '<div style="font-size:0.78rem; color:#94a3b8; text-align:center; padding:1rem;">⏳ Cargando combos de la jornada…</div>';
    updateManageCampaignCombosUi();

    try {
      const [campaignsRes, combosRes] = await Promise.all([
        API.get('/api/v1/admin/campaigns', { timeout: 20000, silent: true }),
        API.get('/api/v1/admin/combos', { timeout: 20000, silent: true })
      ]);
      const campaigns = Array.isArray(campaignsRes) ? campaignsRes : ((campaignsRes && campaignsRes.campaigns) || []);
      const campaign = campaigns.find(c => c.id === campaignId);
      if (!campaign) throw new Error('No se encontró la jornada seleccionada.');
      if (campaign.status === 'finalizada') throw new Error('Una jornada finalizada no puede modificarse.');

      const catalogRaw = Array.isArray(combosRes) ? combosRes : ((combosRes && combosRes.combos) || []);
      const catalog = catalogRaw.filter(c => c && c.id && !String(c.name || '').startsWith('__SYSTEM_'));
      const currentCombos = Array.isArray(campaign.combos) ? campaign.combos : [];

      manageCombosState.campaign = campaign;
      manageCombosState.existingIds = new Set(currentCombos.map(c => c.id));
      manageCombosState.deliveredMap = new Map(currentCombos.map(c => [c.id, Number(c.delivered_qty) || 0]));
      manageCombosState.selected = new Set(manageCombosState.existingIds);

      const comboMap = new Map(catalog.map(c => [c.id, c]));
      for (const current of currentCombos) {
        if (!comboMap.has(current.id)) {
          catalog.push(current);
          comboMap.set(current.id, current);
        }
      }

      const sortedCombos = catalog.slice().sort((a, b) => {
        const aSel = manageCombosState.existingIds.has(a.id) ? 1 : 0;
        const bSel = manageCombosState.existingIds.has(b.id) ? 1 : 0;
        if (aSel !== bSel) return bSel - aSel;
        const aActive = (a.is_active === 0 || a.is_active === false) ? 0 : 1;
        const bActive = (b.is_active === 0 || b.is_active === false) ? 0 : 1;
        if (aActive !== bActive) return bActive - aActive;
        return String(a.name || '').localeCompare(String(b.name || ''), 'es');
      });
      manageCombosState.combos = sortedCombos;

      if (subtitleEl) {
        subtitleEl.textContent = `${campaign.name || 'Jornada'} · ${campaign.start_date || '—'} → ${campaign.end_date || '—'}`;
      }
      if (listEl) {
        listEl.innerHTML = sortedCombos.map(cb => {
          const rawId = String(cb.id);
          const isExisting = manageCombosState.existingIds.has(rawId);
          const checked = isExisting ? 'checked' : '';
          const delivered = manageCombosState.deliveredMap.get(rawId) || 0;
          const isInactive = cb.is_active === 0 || cb.is_active === false;
          const badges = [
            isExisting ? '<span style="font-size:0.62rem; font-weight:700; color:#0369a1; background:#e0f2fe; border:1px solid #bae6fd; border-radius:999px; padding:0.12rem 0.4rem;">Asignado</span>' : '',
            delivered > 0 ? `<span style="font-size:0.62rem; font-weight:700; color:#166534; background:#dcfce7; border:1px solid #bbf7d0; border-radius:999px; padding:0.12rem 0.4rem;">${delivered} entregado${delivered === 1 ? '' : 's'}</span>` : '',
            isInactive ? '<span style="font-size:0.62rem; font-weight:700; color:#b45309; background:#fffbeb; border:1px solid #fde68a; border-radius:999px; padding:0.12rem 0.4rem;">Inactivo en catálogo</span>' : ''
          ].filter(Boolean).join('');
          const weight = (cb.weight_kg !== undefined && cb.weight_kg !== null && cb.weight_kg !== '') ? ` · ${escapeJornada(cb.weight_kg)} kg` : '';
          return `
            <label class="manage-campaign-combo-row" data-combo-id="${escapeJornada(rawId)}" style="display:flex; align-items:center; justify-content:space-between; gap:0.6rem; padding:0.55rem 0.65rem; border:1px solid ${isExisting ? '#bae6fd' : '#e2e8f0'}; border-radius:8px; cursor:pointer; background:${isExisting ? '#f0f9ff' : '#ffffff'};">
              <span style="display:flex; align-items:center; gap:0.55rem; min-width:0; flex:1;">
                <input type="checkbox" class="manage-campaign-combo-checkbox" value="${escapeJornada(rawId)}" ${checked} style="width:17px; height:17px; accent-color:#0284c7; cursor:pointer; flex-shrink:0;" />
                <span style="font-size:1.25rem; flex-shrink:0;">${escapeJornada(cb.icon || '🍱')}</span>
                <span style="min-width:0;">
                  <span style="display:block; font-weight:700; color:#0f172a; font-size:0.82rem; word-break:break-word;">${escapeJornada(cb.name || 'Combo')}</span>
                  <span style="display:block; font-size:0.68rem; color:#64748b; margin-top:0.1rem;">${escapeJornada(cb.category || 'general')}${weight}</span>
                </span>
              </span>
              ${badges ? `<span style="display:flex; flex-direction:column; align-items:flex-end; gap:0.2rem; flex-shrink:0;">${badges}</span>` : ''}
            </label>`;
        }).join('');
      }
      manageCombosState.loading = false;
      updateManageCampaignCombosUi();
      const closeBtn = modal.querySelector('#btnCloseManageCampaignCombos');
      if (closeBtn) closeBtn.focus();
    } catch (err) {
      manageCombosState.loading = false;
      if (subtitleEl) subtitleEl.textContent = 'Jornada';
      if (listEl) {
        listEl.innerHTML = `<div style="color:#b91c1c; font-size:0.8rem; text-align:center; padding:1rem;">❌ ${escapeJornada((err && err.message) || 'No se pudieron cargar los combos.')}</div>`;
      }
      updateManageCampaignCombosUi();
    }
  }

  async function saveManageCampaignCombos() {
    const campaign = manageCombosState.campaign;
    if (!campaign || manageCombosState.busy) return;
    const selectedIds = Array.from(manageCombosState.selected);
    if (selectedIds.length === 0) {
      updateManageCampaignCombosUi();
      return;
    }

    const removedWithDeliveries = Array.from(manageCombosState.existingIds).filter(id => {
      return !manageCombosState.selected.has(id) && (manageCombosState.deliveredMap.get(id) || 0) > 0;
    });
    if (removedWithDeliveries.length > 0) {
      const detail = removedWithDeliveries.map(id => {
        const combo = manageCombosState.combos.find(c => c.id === id);
        const delivered = manageCombosState.deliveredMap.get(id) || 0;
        return `${combo ? combo.name : id} (${delivered} entregado(s))`;
      }).join('\n• ');
      const confirmed = window.confirm(`⚠️ Se quitará(n) de la jornada:\n• ${detail}\n\nLas entregas ya registradas se conservarán para auditoría. Solo se retirarán las asignaciones pendientes.\n\n¿Desea continuar?`);
      if (!confirmed) return;
    }

    const modal = document.getElementById('manageCampaignCombosModal');
    const alertEl = modal ? modal.querySelector('#manageCampaignCombosAlert') : null;
    manageCombosState.busy = true;
    manageCombosState.loading = false;
    updateManageCampaignCombosUi();

    try {
      const res = await API.put(`/api/v1/admin/campaigns/${encodeURIComponent(campaign.id)}`, { combo_ids: selectedIds }, { timeout: 35000 });
      const msg = (res && res.message) || 'Combos de la jornada actualizados con éxito.';
      if (window.Toast && typeof window.Toast.success === 'function') {
        window.Toast.success(msg);
      } else if (typeof window.showToast === 'function') {
        window.showToast(msg, 'success');
      }
      manageCombosState.busy = false;
      closeManageCampaignCombosModal();
      await Promise.allSettled([loadJornadasSummary(), loadTodaySummary()]);
      if (typeof window.loadCampaigns === 'function') {
        try { await window.loadCampaigns(); } catch (e) {}
      }
    } catch (err) {
      manageCombosState.busy = false;
      updateManageCampaignCombosUi();
      const msg = (err && err.message) || 'No se pudieron actualizar los combos de la jornada.';
      if (alertEl) {
        alertEl.style.display = 'block';
        alertEl.textContent = '❌ ' + msg;
      }
    }
  }

  // ---- Auditoría e importación del archivo Excel raíz oficial (bd-dic.xlsx) ----

  let rootFileAuditData = null;
  let rootFileResolutions = {};
  let rootFilePreselectedCampaign = null;
  let rootFileUpload = null;

  function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || '');
        const commaIdx = result.indexOf(',');
        resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
      };
      reader.onerror = () => reject(reader.error || new Error('No se pudo leer el archivo seleccionado.'));
      reader.readAsDataURL(file);
    });
  }

  function ensureRootFileModal() {
    let modal = document.getElementById('rootPayrollAuditModal');
    if (modal) return modal;
    modal = document.createElement('div');
    modal.id = 'rootPayrollAuditModal';
    modal.className = 'modal-backdrop';
    modal.style.cssText = 'position: fixed; inset: 0; background: rgba(15,23,42,0.6); display: none; align-items: center; justify-content: center; z-index: 2000; padding: 1rem;';
    modal.innerHTML = `
      <div style="background: #ffffff; border-radius: 14px; max-width: 720px; width: 100%; max-height: 86vh; overflow: auto; box-shadow: 0 20px 60px rgba(0,0,0,0.25);">
        <div style="display: flex; justify-content: space-between; align-items: center; padding: 1rem 1.25rem; border-bottom: 1px solid #e2e8f0;">
          <h4 style="margin: 0; font-size: 1.05rem; font-weight: 800; color: #0f172a;">📂 Auditoría del Padrón desde Excel</h4>
          <button id="rootPayrollAuditClose" class="modal-close-btn" style="border: none; background: transparent; font-size: 1.3rem; cursor: pointer; color: #64748b;">✕</button>
        </div>
        <div style="display: flex; align-items: center; gap: 0.65rem; flex-wrap: wrap; padding: 0.75rem 1.25rem; border-bottom: 1px solid #e2e8f0; background: #f8fafc;">
          <input id="rootPayrollFileInput" type="file" accept=".xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel" style="display: none;" />
          <button type="button" id="btnSelectRootPayrollFile" class="btn btn-outline" style="font-size: 0.78rem; font-weight: 700; padding: 0.35rem 0.7rem;">📂 Seleccionar archivo Excel...</button>
          <span id="rootPayrollFileSelectedName" style="font-size: 0.74rem; color: #64748b;">Usando archivo raíz del servidor (bd-dic.xlsx)</span>
        </div>
        <div id="rootPayrollAuditBody" style="padding: 1rem 1.25rem;"></div>
        <div id="rootPayrollAuditFooter" style="display: flex; justify-content: flex-end; gap: 0.5rem; padding: 1rem 1.25rem; border-top: 1px solid #e2e8f0;"></div>
      </div>`;
    document.body.appendChild(modal);
    modal.querySelector('#rootPayrollAuditClose').addEventListener('click', () => { modal.style.display = 'none'; });
    modal.addEventListener('click', (e) => { if (e.target === modal) modal.style.display = 'none'; });

    const fileInput = modal.querySelector('#rootPayrollFileInput');
    const selectFileBtn = modal.querySelector('#btnSelectRootPayrollFile');
    if (selectFileBtn && fileInput) {
      selectFileBtn.addEventListener('click', () => fileInput.click());
      fileInput.addEventListener('change', async () => {
        const file = fileInput.files && fileInput.files[0];
        if (!file) return;
        const campaignSelect = document.getElementById('rootPayrollCampaignSelect');
        const currentCampaignId = campaignSelect ? campaignSelect.value : rootFilePreselectedCampaign;
        await openRootFileAuditModal(currentCampaignId, file);
        fileInput.value = '';
      });
    }
    return modal;
  }

  async function openRootFileAuditModal(preselectedCampaignId, selectedFile = null) {
    const modal = ensureRootFileModal();
    const body = modal.querySelector('#rootPayrollAuditBody');
    const footer = modal.querySelector('#rootPayrollAuditFooter');
    const fileNameLabel = modal.querySelector('#rootPayrollFileSelectedName');
    modal.style.display = 'flex';
    footer.innerHTML = '';
    rootFileResolutions = {};
    rootFilePreselectedCampaign = preselectedCampaignId || null;
    rootFileUpload = null;

    if (selectedFile) {
      body.innerHTML = `<div style="text-align:center; color:#64748b; padding: 1.5rem;">⏳ Leyendo "${escapeJornada(selectedFile.name)}" y auditando duplicados…</div>`;
      try {
        const base64 = await readFileAsBase64(selectedFile);
        rootFileUpload = { name: selectedFile.name, size: selectedFile.size, base64 };
      } catch (readErr) {
        body.innerHTML = '<div style="color:#b91c1c; text-align:center; padding:1.5rem;">❌ ' + escapeJornada((readErr && readErr.message) || 'No se pudo leer el archivo seleccionado.') + '</div>';
        return;
      }
    } else {
      body.innerHTML = '<div style="text-align:center; color:#64748b; padding: 1.5rem;">⏳ Leyendo archivo raíz y auditando duplicados…</div>';
    }

    if (fileNameLabel) {
      fileNameLabel.textContent = rootFileUpload
        ? `Archivo seleccionado: ${rootFileUpload.name} (${Math.round((rootFileUpload.size || 0) / 1024)} KB)`
        : 'Usando archivo raíz del servidor (bd-dic.xlsx)';
    }

    try {
      const payload = rootFileUpload
        ? { filename: rootFileUpload.name, file_base64: rootFileUpload.base64 }
        : {};
      const data = await API.post('/api/v1/payroll/root-file/audit', payload, { timeout: 30000 });
      rootFileAuditData = data;
      renderRootFileAudit(data);
    } catch (err) {
      body.innerHTML = '<div style="color:#b91c1c; text-align:center; padding:1.5rem;">❌ ' + escapeJornada((err && err.message) || 'Error auditando archivo Excel') + '</div>';
    }
  }

  function renderRootFileAudit(data) {
    const modal = ensureRootFileModal();
    const body = modal.querySelector('#rootPayrollAuditBody');
    const footer = modal.querySelector('#rootPayrollAuditFooter');

    const file = data.file || {};
    const dupes = data.duplicate_warnings || [];
    const hasDupes = data.has_duplicates && dupes.length > 0;

    let dupesHtml = '';
    if (hasDupes) {
      dupesHtml = `
        <div style="margin-top: 0.9rem;">
          <div style="font-weight: 800; color: #b45309; font-size: 0.82rem; margin-bottom: 0.5rem;">⚠️ Cédulas duplicadas detectadas — seleccione cuál registro preservar:</div>
          ${dupes.map((dw, di) => `
            <div style="border: 1px solid #fcd34d; background: #fffbeb; border-radius: 8px; padding: 0.6rem 0.75rem; margin-bottom: 0.5rem;">
              <div style="font-weight: 800; color: #92400e; font-size: 0.78rem;">Cédula ${escapeJornada(dw.document_id)} (${dw.occurrences_count} ocurrencias)</div>
              ${(dw.records || []).map((rec, ri) => {
                const radioName = 'rootdup_' + di;
                const checked = rec.is_preserved ? 'checked' : '';
                return `
                <label style="display: flex; align-items: flex-start; gap: 0.4rem; margin-top: 0.35rem; cursor: pointer; font-size: 0.76rem; color: #334155;">
                  <input type="radio" name="${radioName}" data-doc="${escapeJornada(dw.document_id)}" data-index="${rec.index}" ${checked} style="margin-top: 0.15rem;" />
                  <span>
                    <strong>Fila ${rec.row_number}:</strong> ${escapeJornada(rec.full_name)} — <em>Ente:</em> ${escapeJornada(rec.ente)} — <em>Depto:</em> ${escapeJornada(rec.department_name || '(Vacía)')}${rec.job_title ? ' — <em>Cargo:</em> ' + escapeJornada(rec.job_title) : ''}
                  </span>
                </label>`;
              }).join('')}
            </div>
          `).join('')}
        </div>`;
    }

    const campaignOptions = (cachedJornadasList || []).map((j) => {
      const suffix = j.status === 'en_curso' ? ' (ACTIVA)' : (j.status === 'programada' ? ' (Programada)' : '');
      const selected = (rootFilePreselectedCampaign && j.id === rootFilePreselectedCampaign) ? ' selected' : '';
      return '<option value="' + escapeJornada(j.id) + '"' + selected + '>' + escapeJornada(j.name) + suffix + '</option>';
    }).join('');
    const campaignSelectHtml = (cachedJornadasList && cachedJornadasList.length > 0)
      ? '<div style="margin-top:0.9rem;">' +
          '<label style="font-size:0.75rem; font-weight:700; color:#334155;">🎯 Asignar padrón aprobado a la jornada:</label>' +
          '<select id="rootPayrollCampaignSelect" class="form-select" style="margin-top:0.3rem; font-weight:600;">' + campaignOptions + '</select>' +
        '</div>'
      : '<div style="margin-top:0.9rem; font-size:0.75rem; color:#b45309;">⚠️ No hay jornadas registradas; el padrón solo actualizará el directorio maestro.</div>';

    body.innerHTML = `
      <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 0.6rem; margin-bottom: 0.75rem;">
        <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:0.6rem; text-align:center;">
          <div style="font-size:1.3rem; font-weight:800; color:#0f172a;">${data.total_rows ?? 0}</div>
          <div style="font-size:0.62rem; text-transform:uppercase; color:#64748b; font-weight:700;">Filas leídas</div>
        </div>
        <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:0.6rem; text-align:center;">
          <div style="font-size:1.3rem; font-weight:800; color:#0369a1;">${data.unique_documents ?? 0}</div>
          <div style="font-size:0.62rem; text-transform:uppercase; color:#64748b; font-weight:700;">Cédulas únicas</div>
        </div>
        <div style="background:${hasDupes ? '#fef3c7' : '#f0fdf4'}; border:1px solid ${hasDupes ? '#fde68a' : '#bbf7d0'}; border-radius:8px; padding:0.6rem; text-align:center;">
          <div style="font-size:1.3rem; font-weight:800; color:${hasDupes ? '#b45309' : '#166534'};">${data.duplicate_count ?? 0}</div>
          <div style="font-size:0.62rem; text-transform:uppercase; color:#64748b; font-weight:700;">Duplicados</div>
        </div>
      </div>
      <div style="font-size:0.72rem; color:#64748b; background:#f8fafc; border:1px solid #e2e8f0; border-radius:6px; padding:0.45rem 0.6rem;">
        📄 <strong>${escapeJornada(file.name || '—')}</strong> · ${Math.round((file.size || 0) / 1024)} KB
        <span style="display:block; margin-top:0.15rem; word-break:break-all; opacity:0.7;">SHA-256: ${escapeJornada(file.sha256 || '—')}</span>
      </div>
      ${dupesHtml}
      <div style="margin-top:0.75rem; font-size:0.76rem; color:${hasDupes ? '#b45309' : '#166534'};">
        ${hasDupes
          ? '⚠️ Existen conflictos. Debe seleccionar el registro a preservar por cada cédula duplicada antes de importar.'
          : '✅ Sin duplicados. El padrón está listo para importar al directorio maestro.'}
      </div>
      ${campaignSelectHtml}`;

    footer.innerHTML = `
      <button id="rootPayrollAuditCancel" class="btn btn-outline" style="font-size:0.8rem;">Cerrar</button>
      <button id="rootPayrollImportBtn" class="btn btn-primary" style="font-size:0.8rem; font-weight:700;">✅ Importar padrón (${data.unique_documents ?? 0} registros)</button>`;

    // Resoluciones de duplicados por radio
    body.querySelectorAll('input[type="radio"][data-doc]').forEach(radio => {
      radio.addEventListener('change', () => {
        if (radio.checked) {
          rootFileResolutions[radio.getAttribute('data-doc')] = parseInt(radio.getAttribute('data-index'), 10);
        }
      });
    });

    footer.querySelector('#rootPayrollAuditCancel').addEventListener('click', () => { modal.style.display = 'none'; });
    footer.querySelector('#rootPayrollImportBtn').addEventListener('click', () => { importRootFilePadron(); });
  }

  async function importRootFilePadron() {
    const modal = ensureRootFileModal();
    const body = modal.querySelector('#rootPayrollAuditBody');
    const footer = modal.querySelector('#rootPayrollAuditFooter');

    // Validar que todos los duplicados tengan resolución explícita
    if (rootFileAuditData && rootFileAuditData.has_duplicates) {
      const unresolved = (rootFileAuditData.duplicate_warnings || []).filter(dw => rootFileResolutions[dw.document_id] === undefined);
      if (unresolved.length > 0) {
        if (window.Toast && typeof window.Toast.error === 'function') {
          window.Toast.error(`Seleccione el registro a preservar para las ${unresolved.length} cédula(s) duplicada(s) restantes.`);
        }
        return;
      }
    }

    footer.querySelector('#rootPayrollImportBtn').disabled = true;
    body.innerHTML = '<div style="text-align:center; color:#64748b; padding:1.5rem;">⏳ Importando padrón al directorio maestro…</div>';

    try {
      const campaignSelect = document.getElementById('rootPayrollCampaignSelect');
      const campaignId = campaignSelect ? campaignSelect.value : null;
      const importPayload = {
        filename: rootFileUpload
          ? rootFileUpload.name
          : (rootFileAuditData && rootFileAuditData.file ? rootFileAuditData.file.name : undefined),
        duplicate_resolutions: rootFileResolutions,
        campaign_id: campaignId || null
      };
      if (rootFileUpload && rootFileUpload.base64) {
        importPayload.file_base64 = rootFileUpload.base64;
      }
      const data = await API.post('/api/v1/payroll/root-file/import', importPayload, { timeout: 45000 });
      const rosterInfo = data.roster
        ? ` · Padrón asignado a la jornada (${data.roster.total_beneficiaries} beneficiarios)`
        : '';
      const msg = (data.message || 'Padrón importado correctamente') + rosterInfo;
      if (window.Toast && typeof window.Toast.success === 'function') {
        window.Toast.success(msg);
      } else if (typeof window.showToast === 'function') {
        window.showToast(msg, 'success');
      }
      modal.style.display = 'none';
      await loadJornadasSummary();
      await loadTodaySummary();
      if (typeof window.refreshPortalData === 'function') await window.refreshPortalData();
      if (typeof window.loadWorkersDirectory === 'function') await window.loadWorkersDirectory();
    } catch (err) {
      const msg = (err && err.message) || 'Error importando padrón';
      body.innerHTML = '<div style="color:#b91c1c; text-align:center; padding:1.5rem;">❌ ' + escapeJornada(msg) + '</div>';
      footer.querySelector('#rootPayrollImportBtn').disabled = false;
    }
  }

  // Renderizar el listado cronológico de jornadas con indicadores por nómina y combos asignados
  function renderJornadasSummary(jornadas) {
    const container = document.getElementById('jornadasSummaryList');
    if (!container) return;

    if (!jornadas || jornadas.length === 0) {
      container.innerHTML = '<div style="text-align: center; color: #64748b; padding: 1.5rem; font-size: 0.85rem;">No hay jornadas registradas.</div>';
      return;
    }

    const STATUS = {
      en_curso: { label: 'EN CURSO (ACTIVA)', bg: '#dcfce7', color: '#15803d', border: '#bbf7d0', dot: '🟢' },
      programada: { label: 'PROGRAMADA', bg: '#fef9c3', color: '#854d0e', border: '#fde68a', dot: '🟡' },
      suspendida: { label: 'SUSPENDIDA', bg: '#fef3c7', color: '#b45309', border: '#fde68a', dot: '⏸️' },
      finalizada: { label: 'FINALIZADA', bg: '#f1f5f9', color: '#475569', border: '#cbd5e1', dot: '⚪' }
    };
    const TARGET = {
      all: 'Nómina completa',
      activo: 'Nómina activos',
      jubilado: 'Jubilados / Pensionados',
      contratado: 'Nómina contratados'
    };

    const miniKpi = (label, value, valueColor, tip) => `
      <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 0.5rem 0.6rem; text-align: center;" ${tip ? `title="${escapeJornada(tip)}"` : ''}>
        <div style="font-size: 0.6rem; text-transform: uppercase; font-weight: 700; color: #64748b; letter-spacing: 0.02em;">${label}</div>
        <div style="font-size: 1.15rem; font-weight: 800; color: ${valueColor || '#0f172a'};">${value ?? 0}</div>
      </div>`;

    container.innerHTML = jornadas.map((j) => {
      const s = STATUS[j.status] || STATUS.finalizada;
      const active = j.status === 'en_curso';
      const combosHtml = (j.combos && j.combos.length)
        ? j.combos.map((c) => `<span class="badge" style="background:#e0f2fe; color:#0369a1; border:1px solid #bae6fd; font-size:0.7rem; padding:0.2rem 0.5rem; border-radius:999px; font-weight:700;">${escapeJornada(c.icon || '🍱')} ${escapeJornada(c.name)}</span>`).join(' ')
        : '<span style="color:#94a3b8; font-size:0.75rem;">Sin combos asignados</span>';

      const rosterBadgeHtml = j.roster_loaded
        ? `<span class="badge" style="background:#ecfdf5; color:#047857; border:1px solid #a7f3d0; font-size:0.68rem; font-weight:700; padding:0.2rem 0.5rem; border-radius:999px;" title="Padrón aprobado de esta jornada">📋 Padrón v${j.roster_version}: ${j.total_eligible} beneficiarios${j.roster_source === 'root_excel_file' ? ' (Excel)' : ''}</span>`
        : `<span class="badge" style="background:#fffbeb; color:#b45309; border:1px solid #fde68a; font-size:0.68rem; font-weight:700; padding:0.2rem 0.5rem; border-radius:999px;">📋 Padrón pendiente de carga</span>`;

      const rosterActionHtml = canManageRosters()
        ? `<button class="btn btn-outline btn-load-roster-excel" data-id="${escapeJornada(j.id)}" data-name="${escapeJornada(j.name)}" style="font-size:0.72rem; font-weight:700; border-color:#f59e0b; color:#b45309; background:#fffbeb; padding:0.22rem 0.6rem; border-radius:6px;" title="Auditar bd-dic.xlsx y asignar el padrón aprobado a esta jornada">📂 Cargar padrón (Excel)</button>`
        : '';

      const combosActionHtml = (canManageCampaignCombos() && j.status !== 'finalizada')
        ? `<button type="button" class="btn btn-outline btn-manage-campaign-combos" data-id="${escapeJornada(j.id)}" data-name="${escapeJornada(j.name)}" style="font-size:0.72rem; font-weight:700; border-color:#0284c7; color:#0369a1; background:#f0f9ff; padding:0.22rem 0.6rem; border-radius:6px;" title="Agregar o quitar combos asignados a esta jornada">⚙️ Gestionar combos</button>`
        : '';

      return `
        <div style="border:1px solid ${active ? '#4ade80' : '#e2e8f0'}; background:${active ? '#f0fdf4' : '#ffffff'}; border-radius:12px; padding:0.9rem 1rem; box-shadow:0 2px 8px rgba(0,0,0,0.04);">
          <div style="display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:0.9rem;">
            <div style="min-width:230px; flex:1;">
              <div style="display:flex; align-items:center; gap:0.5rem; flex-wrap:wrap;">
                <span style="font-size:1.15rem;">${s.dot}</span>
                <strong style="font-size:0.98rem; color:#0f172a;">${escapeJornada(j.name)}</strong>
                <span class="badge" style="background:${s.bg}; color:${s.color}; border:1px solid ${s.border}; font-size:0.66rem; font-weight:800; padding:0.18rem 0.5rem; border-radius:999px;">${s.label}</span>
              </div>
              <div style="font-size:0.72rem; color:#64748b; margin-top:0.35rem;">
                🗓️ ${escapeJornada(j.start_date || '—')} → ${escapeJornada(j.end_date || '—')} &nbsp;·&nbsp; 👥 ${TARGET[j.target_group] || escapeJornada(j.target_group) || 'Nómina completa'}
              </div>
              <div style="margin-top:0.55rem; display:flex; gap:0.35rem; flex-wrap:wrap;">${rosterBadgeHtml}</div>
              <div style="margin-top:0.55rem; display:flex; gap:0.35rem; flex-wrap:wrap;">${combosHtml}</div>
            </div>
            <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(92px, 1fr)); gap:0.5rem; min-width:330px; flex:1.4;">
              ${miniKpi('Nómina de esta Jornada', j.total_eligible, null, 'Total de beneficiarios del padrón aprobado para esta jornada. No cambia al entregar combos.')}
              ${miniKpi('Combos en la Jornada', j.combos_count, '#0284c7', 'Tipos de combo asignados a esta jornada (no es cantidad entregada).')}
              ${miniKpi('Programados', j.total_combos_programados, null, 'Nómina × combos asignados a esta jornada.')}
              ${miniKpi('Entregados', j.total_combos_delivered, '#16a34a', 'Combos despachados en vivo.')}
              ${miniKpi('Pendientes', j.total_combos_remaining, '#dc2626', 'Remanente por retirar en mesa.')}
            </div>
          </div>
          ${(combosActionHtml || rosterActionHtml) ? `<div style="margin-top:0.6rem; display:flex; justify-content:flex-end; gap:0.4rem; flex-wrap:wrap;">${combosActionHtml}${rosterActionHtml}</div>` : ''}
        </div>`;
    }).join('');
  }

  // Renderizar despachos recientes simplificados y agrupados por funcionario
  function renderRecentDeliveries(deliveries) {
    const countBadge = document.getElementById('recentDeliveriesCount');
    const modalCountBadge = document.getElementById('modalRecentDeliveriesCount');

    if (!deliveries || deliveries.length === 0) {
      cachedGroupedDeliveries = [];
      if (countBadge) countBadge.textContent = '0 entregas';
      if (modalCountBadge) modalCountBadge.textContent = '0 entregas';
      renderEmptyState();
      return;
    }

    // Normalizar a lista agrupada por funcionario y momento de entrega
    const grouped = [];
    const map = new Map();

    for (const d of deliveries) {
      if (d.combos && Array.isArray(d.combos)) {
        grouped.push(d);
      } else {
        const timeKey = (d.delivered_at || '').substring(0, 19);
        const groupKey = `${d.document_id}_${timeKey}`;
        if (!map.has(groupKey)) {
          const item = {
            ...d,
            combos_count: 0,
            combos: []
          };
          map.set(groupKey, item);
          grouped.push(item);
        }
        const grp = map.get(groupKey);
        grp.combos_count++;
        grp.combos.push({
          name: d.combo_name,
          icon: d.combo_icon || '🍱'
        });
      }
    }

    cachedGroupedDeliveries = grouped;

    const totalCombosDelivered = grouped.reduce((sum, g) => sum + (g.combos_count || (g.combos ? g.combos.length : 1)), 0);
    const labelCount = `${grouped.length} funcionarios atendidos (${totalCombosDelivered} combos)`;
    
    if (countBadge) countBadge.textContent = labelCount;
    if (modalCountBadge) modalCountBadge.textContent = labelCount;

    // Actualizar contadores en la vista del distribuidor / mesa de despacho
    const distBadgeEl = document.getElementById('distributorLiveDeliveriesCountBadge');
    const distHeaderCountEl = document.getElementById('distributorDeliveriesHeaderCount');
    if (distBadgeEl) distBadgeEl.textContent = `${grouped.length} funcionarios`;
    if (distHeaderCountEl) distHeaderCountEl.textContent = grouped.length;

    // Renderizar en el modal, en tabla inline y en panel lateral de distribuidor
    const modalTbody = document.getElementById('modalRecentDeliveriesBody');
    const inlineTbody = document.getElementById('recentManualDeliveriesBody');
    const distListEl = document.getElementById('distributorRecentDeliveriesList');

    if (modalTbody) renderTableRows(modalTbody, grouped);
    if (inlineTbody) renderTableRows(inlineTbody, grouped);
    if (distListEl) renderDistributorDeliveryCards(distListEl, grouped);
  }

  // Renderizar filas HTML en un elemento tbody
  function renderTableRows(tbodyEl, list) {
    if (!tbodyEl) return;

    if (!list || list.length === 0) {
      tbodyEl.innerHTML = `
        <tr>
          <td colspan="5" style="text-align: center; padding: 2.5rem; color: #94a3b8;">
            <div style="font-size: 2.2rem; margin-bottom: 0.5rem;">📦</div>
            <div style="font-size: 0.95rem; font-weight: 600;">No se encontraron registros de entregas para este filtro.</div>
          </td>
        </tr>
      `;
      return;
    }

    tbodyEl.innerHTML = list.map(d => {
      let timeStr = '--:--';
      if (d.delivered_at) {
        let dateVal = d.delivered_at;
        if (typeof dateVal === 'string' && !dateVal.endsWith('Z') && !dateVal.includes('+')) {
          dateVal = dateVal.replace(' ', 'T') + 'Z';
        }
        const dObj = new Date(dateVal);
        timeStr = !isNaN(dObj) 
          ? dObj.toLocaleTimeString('es-VE', { timeZone: 'America/Caracas', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true })
          : d.delivered_at;
      }

      let badgeMethod = '<span class="badge" style="background: #0284c7; color: white;">Manual RRHH</span>';
      if (d.verification_method === 'manual_incorporation_rrhh') {
        badgeMethod = '<span class="badge" style="background: #8b5cf6; color: white;">Incorporación Directa</span>';
      } else if (d.verification_method === 'passkey_qr') {
        badgeMethod = '<span class="badge" style="background: #10b981; color: white;">🛡️ Passkey QR</span>';
      } else if (d.verification_method === 'passkey_nfc') {
        badgeMethod = '<span class="badge" style="background: #06b6d4; color: white;">📶 Proximidad NFC</span>';
      } else if (d.verification_method === 'delegated_proxy_qr') {
        badgeMethod = '<span class="badge" style="background: #f59e0b; color: white;">🤝 Retiro Delegado</span>';
      } else if (d.verification_method === 'supervisor_override') {
        badgeMethod = '<span class="badge" style="background: #eab308; color: #713f12; font-weight: 700;">🔑 Contingencia Supervisor</span>';
      } else if (d.verification_method === 'barcode_id' || (d.override_reason && d.override_reason.includes('codigo_barras'))) {
        badgeMethod = '<span class="badge" style="background: #6366f1; color: white;">🏷️ Código de Barras</span>';
      }

      const combosList = d.combos || [{ name: d.combo_name || 'Combo Alimenticio', icon: d.combo_icon || '🍱' }];
      const count = d.combos_count || combosList.length;

      return `
        <tr style="border-bottom: 1px solid var(--border-subtle); transition: background 0.15s ease;" onmouseover="this.style.background='var(--bg-surface-0)'" onmouseout="this.style.background='transparent'">
          <td style="padding: 0.75rem 0.85rem; font-family: monospace; font-weight: 700; color: var(--text-accent); white-space: nowrap; vertical-align: middle;">
            ${timeStr}
          </td>
          <td style="padding: 0.75rem 0.85rem; vertical-align: middle;">
            <div style="font-weight: 700; color: var(--text-main); font-size: 0.9rem;">${escapeHtml(d.full_name || 'Funcionario')}</div>
            <div style="font-size: 0.75rem; color: var(--text-dim); font-family: monospace; margin-top: 0.1rem;">
              ${escapeHtml(d.document_id)} &middot; <span style="text-transform: capitalize; font-weight: 600;">${escapeHtml(d.worker_type || 'activo')}</span>
            </div>
          </td>
          <td style="padding: 0.75rem 0.85rem; font-size: 0.82rem; color: var(--text-muted); vertical-align: middle; max-width: 360px;">
            ${escapeHtml(d.department_name || 'Nómina Central')}
          </td>
          <td style="padding: 0.75rem 0.85rem; vertical-align: middle;">
            <div style="display: flex; flex-direction: column; gap: 0.35rem;">
              <div style="display: flex; align-items: center; gap: 0.4rem; flex-wrap: wrap;">
                <span style="display: inline-flex; align-items: center; gap: 0.25rem; font-weight: 800; font-size: 0.75rem; background: var(--badge-blue-bg); color: var(--badge-blue-text); border: 1px solid var(--badge-blue-border); padding: 0.2rem 0.55rem; border-radius: 9999px;">
                  📦 ${count} ${count === 1 ? 'combo' : 'combos'}
                </span>
                ${combosList.map(c => `
                  <span style="display: inline-flex; align-items: center; gap: 0.25rem; font-size: 0.75rem; background: var(--badge-green-bg); color: var(--badge-green-text); border: 1px solid var(--badge-green-border); padding: 0.15rem 0.45rem; border-radius: 6px; font-weight: 600;">
                    <span>${c.icon}</span>
                    <span>${escapeHtml(c.name)}</span>
                  </span>
                `).join('')}
              </div>
            </div>
          </td>
          <td style="padding: 0.75rem 0.85rem; vertical-align: middle; white-space: nowrap;">
            ${badgeMethod}
          </td>
        </tr>
      `;
    }).join('');
  }

  // Renderizar tarjetas en el panel lateral del distribuidor
  function renderDistributorDeliveryCards(container, list) {
    if (!container) return;
    if (!list || list.length === 0) {
      container.innerHTML = `
        <div style="text-align: center; padding: 2rem 1rem; color: #94a3b8; background: rgba(255,255,255,0.02); border-radius: 8px; border: 1px dashed rgba(255,255,255,0.1);">
          <div style="font-size: 1.8rem; margin-bottom: 0.35rem;">📦</div>
          <div style="font-weight: 600; font-size: 0.8rem; color: #cbd5e1;">Sin despachos registrados hoy</div>
          <div style="font-size: 0.7rem; color: #64748b; margin-top: 0.2rem;">Los combos aprobados en esta mesa aparecerán aquí en vivo.</div>
        </div>
      `;
      return;
    }

    container.innerHTML = list.map(d => {
      let timeStr = '--:--';
      if (d.delivered_at) {
        let dateVal = d.delivered_at;
        if (typeof dateVal === 'string' && !dateVal.endsWith('Z') && !dateVal.includes('+')) {
          dateVal = dateVal.replace(' ', 'T') + 'Z';
        }
        const dObj = new Date(dateVal);
        timeStr = !isNaN(dObj) 
          ? dObj.toLocaleTimeString('es-VE', { timeZone: 'America/Caracas', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true })
          : d.delivered_at;
      }

      const combosList = d.combos || [{ name: d.combo_name || 'Combo Alimenticio', icon: d.combo_icon || '🍱' }];

      let badgeMethod = '<span class="badge" style="background: rgba(2, 132, 199, 0.2); color: #38bdf8; font-size: 0.65rem;">Manual</span>';
      if (d.verification_method === 'passkey_qr') {
        badgeMethod = '<span class="badge" style="background: rgba(16, 185, 129, 0.2); color: #34d399; font-size: 0.65rem;">🛡️ Passkey QR</span>';
      } else if (d.verification_method === 'passkey_nfc') {
        badgeMethod = '<span class="badge" style="background: rgba(6, 182, 212, 0.2); color: #22d3ee; font-size: 0.65rem;">📶 NFC</span>';
      } else if (d.verification_method === 'supervisor_override') {
        badgeMethod = '<span class="badge" style="background: rgba(234, 179, 8, 0.2); color: #fde047; font-size: 0.65rem;">🔑 Contingencia</span>';
      } else if (d.verification_method === 'delegated_proxy_qr') {
        badgeMethod = '<span class="badge" style="background: rgba(245, 158, 11, 0.2); color: #fbbf24; font-size: 0.65rem;">🤝 Delegado</span>';
      }

      return `
        <div style="background: var(--bg-surface-card); border: 1.5px solid var(--border-subtle); border-radius: 8px; padding: 0.75rem 0.85rem; border-left: 4px solid var(--accent-emerald); box-shadow: var(--shadow-xs); margin-bottom: 0.15rem;">
          <div class="flex-between" style="margin-bottom: 0.25rem;">
            <div style="font-weight: 800; color: var(--text-main); font-size: 0.88rem; line-height: 1.2;">
              ${escapeHtml(d.full_name || 'Funcionario')}
            </div>
            <span style="font-family: monospace; font-size: 0.72rem; color: var(--text-accent); font-weight: 700;">
              ${timeStr}
            </span>
          </div>

          <div class="flex-between" style="margin-bottom: 0.35rem; font-size: 0.74rem; color: var(--text-dim);">
            <span style="font-family: monospace; font-weight: 600;">${escapeHtml(d.document_id)} &middot; <span style="text-transform: capitalize; color: var(--text-muted);">${escapeHtml(d.worker_type || 'activo')}</span></span>
            ${badgeMethod}
          </div>

          <div style="font-size: 0.72rem; color: var(--text-muted); margin-bottom: 0.35rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
            🏢 ${escapeHtml(d.department_name || 'Nómina Central')}
          </div>

          <div style="display: flex; gap: 0.35rem; flex-wrap: wrap; padding-top: 0.35rem; border-top: 1px dashed var(--border-subtle);">
            ${combosList.map(c => `
              <span style="font-size: 0.72rem; background: var(--badge-green-bg); color: var(--badge-green-text); border: 1px solid var(--badge-green-border); padding: 0.15rem 0.45rem; border-radius: 5px; display: inline-flex; align-items: center; gap: 0.25rem; font-weight: 600;">
                <span>${c.icon || '🍱'}</span>
                <span>${escapeHtml(c.name)}</span>
              </span>
            `).join('')}
          </div>
        </div>
      `;
    }).join('');
  }

  // Renderizar estado vacío en las tablas
  function renderEmptyState() {
    const emptyHtml = `
      <tr>
        <td colspan="5" style="text-align: center; padding: 2rem; color: #94a3b8;">
          <div style="font-size: 2rem; margin-bottom: 0.5rem;">📦</div>
          <div>No se han registrado entregas todavía hoy. Las entregas están en 0.</div>
        </td>
      </tr>
    `;
    const modalTbody = document.getElementById('modalRecentDeliveriesBody');
    const inlineTbody = document.getElementById('recentManualDeliveriesBody');
    const distListEl = document.getElementById('distributorRecentDeliveriesList');
    if (modalTbody) modalTbody.innerHTML = emptyHtml;
    if (inlineTbody) inlineTbody.innerHTML = emptyHtml;
    if (distListEl) renderDistributorDeliveryCards(distListEl, []);
  }

  // Abrir modal de entregas en vivo
  async function openRecentDeliveriesModal() {
    const modal = document.getElementById('recentDeliveriesModalBackdrop');
    if (!modal) return;

    modal.classList.add('active');

    // Limpiar filtro anterior
    const inputFilter = document.getElementById('inputFilterRecentDeliveries');
    if (inputFilter) {
      inputFilter.value = '';
    }

    // Renderizar de inmediato lo que tengamos en caché para evitar parpadeos
    if (cachedGroupedDeliveries && cachedGroupedDeliveries.length > 0) {
      filterAndRenderModalDeliveries('');
    } else {
      const modalTbody = document.getElementById('modalRecentDeliveriesBody');
      if (modalTbody && !modalTbody.innerHTML.trim()) {
        modalTbody.innerHTML = `
          <tr>
            <td colspan="5" style="text-align: center; padding: 2.5rem; color: #0284c7;">
              <div style="font-size: 2rem; margin-bottom: 0.5rem;">⏳</div>
              <div style="font-weight: 700; font-size: 0.95rem;">Consultando registros de despacho en vivo...</div>
            </td>
          </tr>
        `;
      }
    }

    // Refrescar datos en segundo plano/proactivamente para mostrar siempre lo último
    await loadTodaySummary();

    if (inputFilter) {
      setTimeout(() => inputFilter.focus(), 100);
    }
  }

  // Cerrar modal de entregas en vivo
  function closeRecentDeliveriesModal() {
    const modal = document.getElementById('recentDeliveriesModalBackdrop');
    if (modal) modal.classList.remove('active');
  }

  // Exponer funciones de modal globalmente
  window.openRecentDeliveriesModal = openRecentDeliveriesModal;
  window.closeRecentDeliveriesModal = closeRecentDeliveriesModal;

  // Filtrar y renderizar entregas en el modal
  function filterAndRenderModalDeliveries(query = '') {
    const tbody = document.getElementById('modalRecentDeliveriesBody');
    if (!tbody) return;

    let items = cachedGroupedDeliveries;
    if (query) {
      items = cachedGroupedDeliveries.filter(d => {
        const full = `${d.full_name || ''} ${d.document_id || ''} ${d.department_name || ''}`.toLowerCase();
        return full.includes(query);
      });
    }

    renderTableRows(tbody, items);
  }

  // Buscar trabajador por cédula
  async function searchWorker(cedula) {
    const cardResult = document.getElementById('manualWorkerResultCard');
    const cardNotFound = document.getElementById('manualWorkerNotFoundCard');
    const loadingEl = document.getElementById('manualSearchLoading');

    if (loadingEl) loadingEl.style.display = 'block';
    if (cardResult) cardResult.style.display = 'none';
    if (cardNotFound) cardNotFound.style.display = 'none';

    try {
      const data = await API.get(`/api/v1/manual-dispatch/search/${encodeURIComponent(cedula)}`);
      if (loadingEl) loadingEl.style.display = 'none';

      if (!data.found) {
        currentWorkerData = null;
        showNotFound(data);
        return;
      }

      currentWorkerData = data;
      renderWorkerCard(data);
    } catch (err) {
      if (loadingEl) loadingEl.style.display = 'none';
      Toast.error('Error en la búsqueda: ' + err.message);
    }
  }

  // Mostrar mensaje cuando no se encuentra el trabajador
  function showNotFound(data) {
    const cardNotFound = document.getElementById('manualWorkerNotFoundCard');
    const searchedCedulaEl = document.getElementById('notFoundCedulaText');

    if (searchedCedulaEl) {
      searchedCedulaEl.textContent = data.suggested_cedula || data.searched_term;
    }

    if (cardNotFound) {
      cardNotFound.style.display = 'block';
    }
  }

  // Renderizar la ficha del trabajador encontrado y sus combos
  function renderWorkerCard(data) {
    const card = document.getElementById('manualWorkerResultCard');
    const { worker, summary, entitlements } = data;

    // Campos del trabajador
    document.getElementById('manualWorkerFullName').textContent = worker.full_name;
    document.getElementById('manualWorkerDocument').textContent = worker.document_id;
    document.getElementById('manualWorkerDepartment').textContent = worker.department_name || 'Sin Dirección Asignada';
    
    const workerTypeBadge = document.getElementById('manualWorkerTypeBadge');
    if (workerTypeBadge) {
      workerTypeBadge.textContent = worker.worker_type ? worker.worker_type.toUpperCase() : 'ACTIVO';
      workerTypeBadge.className = worker.worker_type === 'jubilado' ? 'badge badge-warning' : 'badge badge-success';
    }

    // Resumen de estado de entrega de hoy
    const statusBox = document.getElementById('manualDeliveryStatusBox');
    const btnDeliver = document.getElementById('btnExecuteManualDelivery');
    const secIdentity = document.getElementById('manualWorkerIdentitySection');
    const secCombos = document.getElementById('manualWorkerCombosSection');
    const secAction = document.getElementById('manualWorkerActionSection');
    const searchInput = document.getElementById('inputManualCedula');

    if (!entitlements || entitlements.length === 0) {
      if (statusBox) {
        statusBox.className = 'alert-box alert-warning';
        statusBox.innerHTML = `
          <div style="display: flex; align-items: center; gap: 0.85rem; padding: 0.25rem 0;">
            <span style="font-size: 1.8rem;">⚠️</span>
            <div>
              <strong style="color: #b45309; font-size: 0.95rem; display: block;">SIN COMBOS DISPONIBLES PARA ESTA JORNADA</strong>
              <p style="font-size: 0.82rem; color: #92400e; margin: 0.25rem 0 0 0; font-weight: 500;">
                La jornada activa no tiene combos vinculados o el trabajador no tiene asignaciones pendientes.
              </p>
            </div>
          </div>
        `;
      }
      if (secIdentity) secIdentity.style.display = 'flex';
      if (secCombos) secCombos.style.display = 'none';
      if (secAction) secAction.style.display = 'flex';
      if (btnDeliver) {
        btnDeliver.disabled = true;
        btnDeliver.innerHTML = '<span>Sin combos disponibles</span>';
        btnDeliver.style.opacity = '0.6';
      }
      const emptyCombosContainer = document.getElementById('manualWorkerCombosList');
      if (emptyCombosContainer) emptyCombosContainer.innerHTML = '';
      if (card) {
        card.style.display = 'block';
        card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
      return;
    }

    if (summary.is_fully_delivered) {
      // Ya retiró todos sus combos
      const lastDelivery = entitlements.find(e => e.delivery_id);
      const deliveryDate = (lastDelivery && lastDelivery.delivered_at) 
        ? new Date(lastDelivery.delivered_at) 
        : new Date();
      const hh = String(deliveryDate.getHours()).padStart(2, '0');
      const mm = String(deliveryDate.getMinutes()).padStart(2, '0');
      const deliveryTime = `${hh}:${mm}`;
      
      statusBox.className = 'alert-box alert-warning';
      statusBox.innerHTML = `
        <div style="display: flex; align-items: center; gap: 0.85rem; padding: 0.25rem 0;">
          <span style="font-size: 1.8rem;">🛑</span>
          <div>
            <strong style="color: #b45309; font-size: 1rem; letter-spacing: 0.02em; display: block;">YA RETIRÓ TODOS SUS COMBOS HOY</strong>
            <p style="font-size: 0.85rem; color: #92400e; margin: 0.25rem 0 0 0; font-weight: 500;">
              El funcionario completó su cuota institucional asignada para la jornada (${summary.claimed_combos} combos entregados a las ${deliveryTime}).
            </p>
          </div>
        </div>
      `;

      // Ocultar las secciones de identidad, combos y botones para que SOLO muestre el mensaje
      if (secIdentity) secIdentity.style.display = 'none';
      if (secCombos) secCombos.style.display = 'none';
      if (secAction) secAction.style.display = 'none';

      // Limpiar campo de búsqueda y situar foco nuevamente
      if (searchInput) {
        searchInput.value = '';
        setTimeout(() => searchInput.focus(), 80);
      }

      if (btnDeliver) {
        btnDeliver.disabled = true;
        btnDeliver.innerHTML = `<span>✓ Todos los Combos Entregados</span>`;
        btnDeliver.style.opacity = '0.6';
      }
    } else {
      // Restaurar visibilidad de secciones si tiene combos pendientes
      if (secIdentity) secIdentity.style.display = 'flex';
      if (secCombos) secCombos.style.display = 'block';
      if (secAction) secAction.style.display = 'flex';
      
      if (summary.has_partial_delivery) {
      // Retiró parcialmente
      statusBox.className = 'alert-box alert-info';
      statusBox.innerHTML = `
        <div style="display: flex; align-items: center; gap: 0.75rem;">
          <span style="font-size: 1.5rem;">⏳</span>
          <div>
            <strong style="color: #0369a1; font-size: 0.95rem;">ENTREGA PARCIAL: TIENE COMBOS PENDIENTES</strong>
            <p style="font-size: 0.8rem; color: #0284c7; margin: 0.2rem 0 0 0;">
              Ya retiró ${summary.claimed_combos} combo(s). Restan ${summary.pending_combos} combo(s) por retirar en esta jornada.
            </p>
          </div>
        </div>
      `;
      if (btnDeliver) {
        btnDeliver.disabled = false;
        btnDeliver.innerHTML = `<span>📦 Despachar ${summary.pending_combos} Combo(s) Pendiente(s)</span>`;
        btnDeliver.style.opacity = '1';
      }
    } else {
      // Todo pendiente por retirar
      statusBox.className = 'alert-box alert-success';
      statusBox.innerHTML = `
        <div style="display: flex; align-items: center; gap: 0.75rem;">
          <span style="font-size: 1.5rem;">🟢</span>
          <div>
            <strong style="color: #047857; font-size: 0.95rem;">BENEFICIO DISPONIBLE &middot; PENDIENTE POR RETIRAR</strong>
            <p style="font-size: 0.8rem; color: #065f46; margin: 0.2rem 0 0 0;">
              Asignación activa para hoy: ${summary.total_combos} combos autorizados listos para descontar y entregar.
            </p>
          </div>
        </div>
      `;
      if (btnDeliver) {
        btnDeliver.disabled = false;
        btnDeliver.innerHTML = `<span>📦 REGISTRAR ENTREGA & DESCONTAR (${summary.pending_combos} COMBOS)</span>`;
        btnDeliver.style.opacity = '1';
      }
    }

    // Botón de captura de huella (alternativa biométrica)
    let btnFp = document.getElementById('btnFingerprintEnroll');
    if (!btnFp && secAction) {
      btnFp = document.createElement('button');
      btnFp.id = 'btnFingerprintEnroll';
      btnFp.className = 'btn btn-outline';
      btnFp.style.cssText = 'font-size:0.75rem;padding:0.3rem 0.65rem;color:#0284c7;border-color:#bae6fd;background:#f0f9ff;display:inline-flex;align-items:center;gap:0.25rem;';
      btnFp.innerHTML = '🖐️ Capturar Huella';
      btnFp.addEventListener('click', async () => {
        try {
          const res = await API.post('/api/v1/fingerprint/enroll', { worker_id: worker.id });
          Toast.success(res.success ? 'Huella registrada' : 'Error al registrar');
        } catch (e) { Toast.error(e.message); }
      });
      secAction.appendChild(btnFp);
    }
  }

  // Renderizar desglose de combos en 2 columnas
    const combosContainer = document.getElementById('manualWorkerCombosList');
    if (combosContainer) {
      combosContainer.innerHTML = entitlements.map((ent, idx) => {
        const isClaimed = ent.status === 'claimed';
        const nameLower = (ent.combo_name || '').toLowerCase();
        let comboIcon = ent.icon && ent.icon !== '🍱' && ent.icon !== '📦' ? ent.icon : null;
        if (!comboIcon) {
          if (ent.category === 'bolsa_viveres' || nameLower.includes('víveres') || nameLower.includes('canasta')) comboIcon = '🌾';
          else if (ent.category === 'combo_proteico' || nameLower.includes('charcutería') || nameLower.includes('prote')) comboIcon = '🍗';
          else if (nameLower.includes('limpieza')) comboIcon = '🧹';
          else if (ent.category === 'combo_higienico' || nameLower.includes('higiene') || nameLower.includes('aseo')) comboIcon = '🧼';
          else if (ent.category === 'utiles_escolares' || nameLower.includes('escolar')) comboIcon = '🎒';
          else comboIcon = '📦';
        }

        const shiftLabel = ent.mesa_name || (
          ent.shift === 'estacion_1' || ent.category === 'bolsa_viveres' ? 'Mesa 1 &middot; Víveres Secos' :
          ent.shift === 'estacion_2' || ent.category === 'combo_proteico' ? 'Mesa 2 &middot; Charcutería / Proteína' :
          nameLower.includes('limpieza') ? 'Mesa 4 &middot; Artículos de Limpieza' :
          (ent.category === 'combo_higienico' || nameLower.includes('higiene')) ? 'Mesa 2 &middot; Higiene y Aseo Personal' :
          'Mesa de Despacho Institucional'
        );

        let itemsDetailBadge = '';
        if (ent.items_detail) {
          itemsDetailBadge = `<div style="font-size: 0.70rem; color: #0369a1; margin-top: 0.25rem; font-weight: 600; line-height: 1.2;">📦 Unidad: 1 combo (${escapeHtml(ent.items_detail)})</div>`;
        } else if (nameLower.includes('higiene')) {
          itemsDetailBadge = `<div style="font-size: 0.70rem; color: #0369a1; margin-top: 0.25rem; font-weight: 600; line-height: 1.2;">📦 Unidad: 1 combo (4 artículos: Jabón, Crema Dental, Champú y Papel)</div>`;
        } else if (nameLower.includes('limpieza')) {
          itemsDetailBadge = `<div style="font-size: 0.70rem; color: #0369a1; margin-top: 0.25rem; font-weight: 600; line-height: 1.2;">📦 Unidad: 1 combo (Artículos de limpieza del hogar)</div>`;
        }

        return `
          <div style="display: flex; align-items: center; justify-content: space-between; padding: 0.85rem 1rem; border-radius: 10px; border: 1.5px solid ${isClaimed ? '#cbd5e1' : '#bae6fd'}; background: ${isClaimed ? '#f8fafc' : '#ffffff'}; box-shadow: ${isClaimed ? 'none' : '0 2px 6px rgba(2, 132, 199, 0.06)'}; height: 100%; box-sizing: border-box; transition: transform 0.15s ease, box-shadow 0.15s ease;">
            <div style="display: flex; align-items: center; gap: 0.85rem; flex: 1; min-width: 0;">
              <span style="font-size: 1.65rem; flex-shrink: 0; width: 42px; height: 42px; display: inline-flex; align-items: center; justify-content: center; background: ${isClaimed ? '#e2e8f0' : 'rgba(2, 132, 199, 0.08)'}; border-radius: 9px;">
                ${comboIcon}
              </span>
              <div style="min-width: 0; flex: 1;">
                <div style="font-weight: 700; color: #0f172a; font-size: 0.88rem; line-height: 1.25; word-break: break-word;">
                  ${escapeHtml(ent.combo_name)}
                </div>
                <div style="font-size: 0.74rem; color: #64748b; margin-top: 0.15rem; font-weight: 500;">
                  ${shiftLabel} ${ent.weight_kg ? `&middot; ~${ent.weight_kg} kg` : ''}
                </div>
                ${itemsDetailBadge}
              </div>
            </div>
            <div style="margin-left: 0.75rem; flex-shrink: 0;">
              ${isClaimed 
                ? '<span class="badge badge-success" style="background: #10b981; color: white; font-size: 0.75rem; padding: 0.35rem 0.65rem; border-radius: 6px; font-weight: 700;">✓ Entregado</span>'
                : `<label style="display: inline-flex; align-items: center; gap: 0.45rem; cursor: pointer; font-size: 0.82rem; font-weight: 700; color: #0284c7; background: #f0f9ff; padding: 0.4rem 0.75rem; border-radius: 8px; border: 1.5px solid #bae6fd; user-select: none;">
                    <input type="checkbox" class="manual-combo-checkbox" value="${ent.entitlement_id}" checked style="width: 17px; height: 17px; cursor: pointer; accent-color: #0284c7;" />
                    <span>Entregar</span>
                  </label>`
              }
            </div>
          </div>
        `;
      }).join('');
    }

    if (card) {
      card.style.display = 'block';
      card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }

  // Ejecutar entrega manual y descontar
  async function executeDelivery() {
    if (!currentWorkerData || !currentWorkerData.worker) return;

    // Obtener checkboxes seleccionados
    const checkedBoxes = Array.from(document.querySelectorAll('.manual-combo-checkbox:checked'));
    const entitlementIds = checkedBoxes.map(cb => cb.value);

    if (entitlementIds.length === 0) {
      Toast.warning('Debe seleccionar al menos un combo para entregar.');
      return;
    }

    const btnDeliver = document.getElementById('btnExecuteManualDelivery');
    if (btnDeliver) {
      btnDeliver.disabled = true;
      btnDeliver.innerHTML = `<span>⏳ Procesando Despacho...</span>`;
    }

    try {
      const payload = {
        worker_id: currentWorkerData.worker.id,
        entitlement_ids: entitlementIds,
        note: 'Entrega manual registrada en Portal RRHH'
      };

      const res = await API.post('/api/v1/manual-dispatch/deliver', payload);

      if (res.success) {
        if (typeof window.playAudioFeedback === 'function') {
          window.playAudioFeedback('delivery_approved');
        } else if (typeof window.triggerHaptic === 'function') {
          window.triggerHaptic('delivery_approved');
        }
        Toast.success(res.message);

        // Recargar datos del trabajador y resumen
        const docId = currentWorkerData.worker.document_id;
        await searchWorker(docId);
        await loadTodaySummary();

        // Difundir evento para sincronización en tiempo real en todos los paneles
        if (typeof window.broadcastDeliveryApproval === 'function') {
          window.broadcastDeliveryApproval({
            valid: true,
            worker: currentWorkerData.worker,
            document_id: currentWorkerData.worker.document_id,
            worker_name: currentWorkerData.worker.full_name,
            combo_name: 'Despacho Manual RRHH',
            verification_method: 'manual_rrhh'
          }, { wid: currentWorkerData.worker.id });
        } else {
          window.dispatchEvent(new CustomEvent('delivery:completed', { detail: res }));
        }

        // Limpiar el campo de búsqueda y reenfocar
        const searchInput = document.getElementById('inputManualCedula');
        if (searchInput) {
          searchInput.value = '';
          setTimeout(() => searchInput.focus(), 80);
        }
      } else {
        if (typeof window.playAudioFeedback === 'function') {
          window.playAudioFeedback('error');
        }
        Toast.error(res.error || 'Error al procesar la entrega.');
        if (btnDeliver) btnDeliver.disabled = false;
      }
    } catch (err) {
      if (typeof window.playAudioFeedback === 'function') {
        window.playAudioFeedback('error');
      }
      Toast.error('Fallo de conexión o error: ' + err.message);
      if (btnDeliver) btnDeliver.disabled = false;
    }
  }

  // Abrir modal de incorporación rápida
  function openFastIncorporateModal(prefilledCedula = '') {
    const modal = document.getElementById('fastIncorporateModalBackdrop');
    const inputCedula = document.getElementById('fastWorkerDoc');
    const selectDep = document.getElementById('fastWorkerDepartment');

    if (inputCedula) {
      // Limpiar prefijo para dejar solo los números si viene con V-
      const cleanDigits = prefilledCedula.replace(/[^0-9]/g, '');
      inputCedula.value = cleanDigits || prefilledCedula;
    }

    // Poblar departamentos
    if (selectDep && departmentsCache.length > 0) {
      selectDep.innerHTML = `
        <option value="">-- Seleccionar Dirección / Departamento --</option>
        ${departmentsCache.map(d => `<option value="${escapeHtml(d.name)}">${escapeHtml(d.name)}</option>`).join('')}
      `;
    }

    if (modal) {
      modal.classList.add('active');
    }
  }

  // Cerrar modal de incorporación
  function closeFastIncorporateModal() {
    const modal = document.getElementById('fastIncorporateModalBackdrop');
    if (modal) modal.classList.remove('active');
  }

  // Procesar envío de incorporación rápida
  async function handleFastIncorporateSubmit(e) {
    e.preventDefault();

    const docType = document.getElementById('fastWorkerDocType')?.value || 'V';
    const docNumber = document.getElementById('fastWorkerDoc')?.value.trim();
    const fullName = document.getElementById('fastWorkerFullName')?.value.trim();
    const departmentName = document.getElementById('fastWorkerDepartment')?.value.trim();
    const workerType = document.getElementById('fastWorkerType')?.value || 'activo';
    const combosQty = document.getElementById('fastWorkerCombosQty')?.value || '2';
    const deliverNow = document.getElementById('fastWorkerDeliverNow')?.checked;

    if (!docNumber || !fullName) {
      Toast.warning('Cédula y Nombres Completos son obligatorios.');
      return;
    }

    const formattedCedula = `${docType}-${docNumber.replace(/[^0-9]/g, '')}`;

    const btnSubmit = document.getElementById('btnSubmitFastIncorporate');
    if (btnSubmit) {
      btnSubmit.disabled = true;
      btnSubmit.textContent = 'Guardando e Incorporando...';
    }

    try {
      const payload = {
        document_id: formattedCedula,
        full_name: fullName,
        department_name: departmentName,
        worker_type: workerType,
        combos_qty: parseInt(combosQty, 10),
        deliver_now: deliverNow,
        note: 'Incorporación al vuelo por contingencia de primera jornada'
      };

      const res = await API.post('/api/v1/manual-dispatch/incorporate', payload);

      if (res.success) {
        if (typeof SoundManager !== 'undefined' && SoundManager.playSuccess) {
          SoundManager.playSuccess();
        }
        Toast.success(res.message);
        closeFastIncorporateModal();

        // Limpiar input de búsqueda con la nueva cédula y buscarla para mostrar su ficha
        const searchInput = document.getElementById('inputManualCedula');
        if (searchInput) searchInput.value = formattedCedula;

        await searchWorker(formattedCedula);
        await loadTodaySummary();
      } else {
        Toast.error(res.error || 'Error al incorporar trabajador.');
      }
    } catch (err) {
      Toast.error('Fallo de conexión o error: ' + err.message);
    } finally {
      if (btnSubmit) {
        btnSubmit.disabled = false;
        btnSubmit.textContent = '🚀 Incorporar y Despachar Combos Ahora';
      }
    }
  }

  // Reiniciar entregas a 0 con confirmación y clave de seguridad 0578
  async function handleResetDeliveries() {
    const key = prompt(
      '🔒 AUTORIZACIÓN DE SEGURIDAD REQUERIDA:\n\n' +
      'Esta acción reiniciará a CERO (0) todas las entregas registradas hoy y restaurará las asignaciones a estado PENDIENTE.\n\n' +
      'Ingrese la clave de seguridad para autorizar:'
    );

    if (key === null) return; // Usuario canceló el diálogo

    if (key.trim() !== '0578') {
      Toast.error('Clave de seguridad incorrecta. Acción cancelada.');
      return;
    }

    try {
      const res = await API.post('/api/v1/manual-dispatch/reset-deliveries', { key: key.trim() });
      if (res.success) {
        Toast.success('¡Entregas reiniciadas a 0 exitosamente!');

        // Limpiar caché local en memoria de entregas de la sesión actual
        if (window.STATE && window.STATE.localCache) {
          window.STATE.localCache.deliveredEntitlements = new Set();
          window.STATE.localCache.syncQueue = [];
        }
        if (window.STATE) {
          window.STATE.deliveredStations = new Set();
          window.STATE.workerActiveStation = null;
        }

        // Difundir reseteo a todas las pestañas y módulos abiertos (Mesa de Despacho y Mi Carnet)
        try {
          if ('BroadcastChannel' in window) {
            const bc = new BroadcastChannel('sgbt_qr_channel');
            bc.postMessage({ type: 'DELIVERIES_RESET', timestamp: Date.now() });
            bc.close();
          }
          localStorage.removeItem('sgbt_last_delivery_event');
          window.dispatchEvent(new CustomEvent('deliveries:reset'));
        } catch (e) {}

        // Limpiar tarjeta actual si había alguien buscado
        const cardResult = document.getElementById('manualWorkerResultCard');
        if (cardResult) cardResult.style.display = 'none';

        const searchInput = document.getElementById('inputManualCedula');
        if (searchInput && searchInput.value) {
          searchWorker(searchInput.value);
        }

        await loadTodaySummary();
      } else {
        Toast.error(res.error || 'Error reiniciando entregas.');
      }
    } catch (err) {
      Toast.error('Error: ' + err.message);
    }
  }

  function escapeHtml(str) {
    if (!str) return '';
    return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  return {
    init,
    searchWorker,
    loadDepartmentsList,
    loadTodaySummary,
    loadJornadasSummary,
    snapshotRoster,
    openRecentDeliveriesModal,
    closeRecentDeliveriesModal,
    handleResetDeliveries
  };
})();

// Helper global y auto-inicializar cuando el DOM esté listo
window.loadManualDispatchStats = () => {
  const tasks = [];
  if (window.ManualDispatch && typeof window.ManualDispatch.loadTodaySummary === 'function') {
    tasks.push(window.ManualDispatch.loadTodaySummary());
  }
  if (window.ManualDispatch && typeof window.ManualDispatch.loadJornadasSummary === 'function') {
    tasks.push(window.ManualDispatch.loadJornadasSummary());
  }
  return tasks.length ? Promise.allSettled(tasks) : Promise.resolve();
};

window.addEventListener('combos:updated', () => {
  if (window.ManualDispatch && typeof window.ManualDispatch.loadTodaySummary === 'function') {
    window.ManualDispatch.loadTodaySummary();
  }
  if (window.ManualDispatch && typeof window.ManualDispatch.loadJornadasSummary === 'function') {
    window.ManualDispatch.loadJornadasSummary();
  }
});

// Actualizar automáticamente tras cada entrega validada en cualquier módulo
window.addEventListener('delivery:completed', (e) => {
  console.log('⚡ [MANUAL DISPATCH] Evento delivery:completed detectado, refrescando feed en vivo...');
  if (window.ManualDispatch && typeof window.ManualDispatch.loadTodaySummary === 'function') {
    window.ManualDispatch.loadTodaySummary();
  }
  if (window.ManualDispatch && typeof window.ManualDispatch.loadJornadasSummary === 'function') {
    window.ManualDispatch.loadJornadasSummary();
  }
});

// Sincronización en tiempo real entre pestañas mediante BroadcastChannel
if ('BroadcastChannel' in window) {
  try {
    const liveDispatchChannel = new BroadcastChannel('sgbt_qr_channel');
    liveDispatchChannel.onmessage = (event) => {
      if (event && event.data && (event.data.type === 'DELIVERY_APPROVED' || event.data.type === 'DELIVERY_COMPLETED')) {
        console.log('📡 [MANUAL DISPATCH] Mensaje BroadcastChannel recibido:', event.data);
        if (window.ManualDispatch && typeof window.ManualDispatch.loadTodaySummary === 'function') {
          window.ManualDispatch.loadTodaySummary();
        }
        if (window.ManualDispatch && typeof window.ManualDispatch.loadJornadasSummary === 'function') {
          window.ManualDispatch.loadJornadasSummary();
        }
      }
    };
  } catch (bcErr) {
    console.warn('[MANUAL DISPATCH] Error inicializando BroadcastChannel:', bcErr);
  }
}

// Respaldo de sincronización inter-ventanas mediante StorageEvent
window.addEventListener('storage', (e) => {
  if (e.key === 'sgbt_last_delivery_event') {
    if (window.ManualDispatch && typeof window.ManualDispatch.loadTodaySummary === 'function') {
      window.ManualDispatch.loadTodaySummary();
    }
  }
});

// Refrescar al reenfocar la ventana o cambiar de pestaña
window.addEventListener('focus', () => {
  if (window.ManualDispatch && typeof window.ManualDispatch.loadTodaySummary === 'function') {
    window.ManualDispatch.loadTodaySummary();
  }
  if (window.ManualDispatch && typeof window.ManualDispatch.loadJornadasSummary === 'function') {
    window.ManualDispatch.loadJornadasSummary();
  }
});

// Sondeo adaptativo en segundo plano cada 5 segundos si el panel o el modal de despachos están visibles (exclusivo Admin/Supervisor)
setInterval(() => {
  const isModalOpen = document.getElementById('recentDeliveriesModalBackdrop')?.classList.contains('active');
  const isManualTabActive = document.getElementById('subtab-manual-dispatch')?.style.display === 'block' || Boolean(document.getElementById('supervisorWorkspaceContainer'));
  
  if ((isModalOpen || isManualTabActive) && document.visibilityState === 'visible') {
    if (window.ManualDispatch && typeof window.ManualDispatch.loadTodaySummary === 'function') {
      window.ManualDispatch.loadTodaySummary();
    }
  }
}, 5000);

document.addEventListener('DOMContentLoaded', () => {
  if (window.ManualDispatch && typeof window.ManualDispatch.init === 'function') {
    window.ManualDispatch.init();
  }
});
