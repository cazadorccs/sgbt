// ============================================================================
// MODULE: PAYROLL SSOT, CSV INGESTION, DISCREPANCIES & KILL-SWITCH
// ============================================================================

let parsedCsvWorkers = [];
const escapePayrollHTML = value => window.escapeHTML
  ? window.escapeHTML(value)
  : String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));

window.setupPayrollSimulator = function() {
  const logsConsole = document.getElementById('payrollLogsConsole');
  function appendLog(msg) {
    if (logsConsole) {
      logsConsole.textContent = `[${new Date().toLocaleTimeString()}] ${msg}\n` + logsConsole.textContent;
    }
  }

  // 1. Webhook
  document.getElementById('btnSendPayrollWebhook')?.addEventListener('click', async () => {
    const doc = document.getElementById('whDocInput')?.value;
    const name = document.getElementById('whNameInput')?.value;
    const email = document.getElementById('whEmailInput')?.value;
    const workerType = document.getElementById('whWorkerTypeSelect')?.value || 'activo';
    const shift = document.getElementById('whShiftSelect')?.value || 'diurno';

    const payload = {
      event_id: `evt_${Date.now()}`,
      event_type: 'employee.updated',
      timestamp: new Date().toISOString(),
      data: {
        document_id: doc,
        full_name: name,
        email: email,
        worker_type: workerType,
        shift: shift,
        status: 'active',
        has_smartphone: workerType !== 'jubilado'
      }
    };

    try {
      const signature = 'sha256=test_signature_for_local_demo';
      const data = await API.post('/api/v1/payroll/webhook', payload);
      appendLog(`Webhook respondido: ${JSON.stringify(data)}`);
      window.showToast('Webhook de nómina procesado con éxito', 'success');
      if (typeof refreshPortalData === 'function') refreshPortalData();
    } catch (err) {
      appendLog(`Error webhook: ${err.message}`);
      window.showToast('Error webhook: ' + err.message, 'error');
    }
  });

  // 2. Tab switcher (CSV vs JSON)
  const tabCsvBtn = document.getElementById('tabPayrollCsvBtn');
  const tabJsonBtn = document.getElementById('tabPayrollJsonBtn');
  const csvContainer = document.getElementById('payrollCsvContainer');
  const jsonContainer = document.getElementById('payrollJsonContainer');

  tabCsvBtn?.addEventListener('click', () => {
    tabCsvBtn.style.background = '#0284c7';
    tabCsvBtn.style.color = '#ffffff';
    if (tabJsonBtn) {
      tabJsonBtn.style.background = 'transparent';
      tabJsonBtn.style.color = '#94a3b8';
    }
    if (csvContainer) csvContainer.style.display = 'block';
    if (jsonContainer) jsonContainer.style.display = 'none';
  });

  tabJsonBtn?.addEventListener('click', () => {
    tabJsonBtn.style.background = '#0284c7';
    tabJsonBtn.style.color = '#ffffff';
    if (tabCsvBtn) {
      tabCsvBtn.style.background = 'transparent';
      tabCsvBtn.style.color = '#94a3b8';
    }
    if (jsonContainer) jsonContainer.style.display = 'block';
    if (csvContainer) csvContainer.style.display = 'none';
  });

  // Manejo de Carga CSV
  const csvDropzone = document.getElementById('payrollCsvDropzone');
  const csvFileInput = document.getElementById('payrollCsvFileInput');
  const csvPreview = document.getElementById('payrollCsvPreviewSummary');
  const csvStatsText = document.getElementById('payrollCsvStatsText');
  const btnProcessCsv = document.getElementById('btnProcessCsvBatch');
  let loadedCsvText = '';
  let loadedExcelBase64 = null;
  let loadedFileName = '';

  csvDropzone?.addEventListener('click', () => csvFileInput?.click());

  csvDropzone?.addEventListener('dragover', (e) => {
    e.preventDefault();
    csvDropzone.style.borderColor = '#10b981';
    csvDropzone.style.background = 'rgba(16, 185, 129, 0.08)';
  });

  csvDropzone?.addEventListener('dragleave', () => {
    csvDropzone.style.borderColor = '#0284c7';
    csvDropzone.style.background = 'rgba(2, 132, 199, 0.04)';
  });

  csvDropzone?.addEventListener('drop', (e) => {
    e.preventDefault();
    csvDropzone.style.borderColor = '#0284c7';
    csvDropzone.style.background = 'rgba(2, 132, 199, 0.04)';
    if (e.dataTransfer?.files?.length) {
      handlePayrollFile(e.dataTransfer.files[0]);
    }
  });

  csvFileInput?.addEventListener('change', (e) => {
    if (e.target.files?.length) {
      handlePayrollFile(e.target.files[0]);
    }
  });

  function handlePayrollFile(file) {
    const fname = file.name.toLowerCase();
    const isExcel = fname.endsWith('.xlsx') || fname.endsWith('.xls');
    const isCsv = fname.endsWith('.csv');

    if (!isExcel && !isCsv) {
      window.showToast('Por favor seleccione un archivo Excel (.xlsx/.xls) o .CSV institucional.', 'warning');
      return;
    }

    loadedFileName = file.name;

    if (isExcel) {
      const reader = new FileReader();
      reader.onload = (event) => {
        const dataUrl = event.target.result;
        const b64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
        loadedExcelBase64 = b64;
        loadedCsvText = '';

        if (csvPreview) csvPreview.style.display = 'block';
        if (csvStatsText) {
          csvStatsText.innerHTML = `
            <strong>Archivo Excel:</strong> ${escapePayrollHTML(file.name)} (${(file.size / 1024).toFixed(1)} KB)<br>
            <strong>Formato:</strong> Hoja de cálculo Excel (.xlsx / .xls) oficial MIPPCI<br>
            <strong>Lector:</strong> Motor SheetJS activo en backend (Columnas: CÉDULA, NOMBRES Y APELLIDOS, UNIDAD, CARGO, FECHA DE INGRESO).<br>
            <strong>Estado:</strong> Los nuevos beneficiarios ingresarán en estado <code>precargado</code>.
          `;
        }
        if (btnProcessCsv) {
          btnProcessCsv.style.display = 'block';
          btnProcessCsv.textContent = '🚀 Ingerir Nómina desde Excel a Base de Datos';
        }
        appendLog(`Archivo Excel "${file.name}" cargado en memoria (${(file.size / 1024).toFixed(1)} KB) listo para procesar.`);
      };
      reader.readAsDataURL(file);
    } else {
      const reader = new FileReader();
      reader.onload = (event) => {
        loadedCsvText = event.target.result;
        loadedExcelBase64 = null;
        const lines = loadedCsvText.trim().split(/\r?\n/).filter(l => l.trim().length > 0);
        const rowCount = Math.max(0, lines.length - 1);

        if (csvPreview) csvPreview.style.display = 'block';
        if (csvStatsText) {
          csvStatsText.innerHTML = `
            <strong>Archivo CSV:</strong> ${escapePayrollHTML(file.name)} (${(file.size / 1024).toFixed(1)} KB)<br>
            <strong>Registros detectados:</strong> ${rowCount} trabajadores listos para ingesta.<br>
            <strong>Encabezado:</strong> <code style="font-size:0.68rem; color:#38bdf8;">${lines[0].substring(0, 70)}...</code>
          `;
        }
        if (btnProcessCsv) {
          btnProcessCsv.style.display = 'block';
          btnProcessCsv.textContent = '🚀 Ingerir Nómina desde CSV a Base de Datos';
        }
        appendLog(`Archivo CSV "${file.name}" cargado en memoria (${rowCount} filas detectadas).`);
      };
      reader.readAsText(file, 'utf-8');
    }
  }

  btnProcessCsv?.addEventListener('click', async () => {
    if (!loadedCsvText && !loadedExcelBase64) return;
    btnProcessCsv.disabled = true;
    btnProcessCsv.textContent = '⏳ Procesando e ingiriendo nómina en base de datos...';
    try {
      let payload = {
        batch_id: `batch_${Date.now()}`,
        source: loadedExcelBase64 ? 'excel_upload' : 'csv_upload',
        filename: loadedFileName
      };
      if (loadedExcelBase64) {
        payload.excelBase64 = loadedExcelBase64;
      } else {
        payload.csvText = loadedCsvText;
      }

      const data = await API.post('/api/v1/payroll/batch-import', payload);
      if (data.success) {
        appendLog(`✓ INGESTA EXITOSA: ${data.processed} procesados (${data.updated} en DB, ${data.failed} omitidos).`);
        if (data.department_warnings && data.department_warnings.length > 0) {
          appendLog(`⚠️ ADVERTENCIA: Se detectaron ${data.department_warnings.length} discrepancias tipográficas en departamentos (símbolos °, acentos o transcripción). Se normalizaron automáticamente al catálogo oficial canónico:`);
          data.department_warnings.slice(0, 10).forEach(w => {
            appendLog(`   - Fila ${w.row} [${w.document_id} ${w.worker_name}]: "${w.raw_department}" ➔ "${w.resolved_department}"`);
          });
          if (data.department_warnings.length > 10) {
            appendLog(`   ... y ${data.department_warnings.length - 10} discrepancias adicionales normalizadas.`);
          }
          window.showToast(`¡Sincronización completada con ${data.department_warnings.length} correcciones de departamento!\nRevise el registro de auditoría.`, 'warning');
        } else {
          window.showToast(`¡Sincronización de nómina completada!\n${data.processed} trabajadores procesados.`, 'success');
        }
        if (csvPreview) csvPreview.style.display = 'none';
        if (btnProcessCsv) btnProcessCsv.style.display = 'none';
        loadedCsvText = '';
        loadedExcelBase64 = null;
        if (csvFileInput) csvFileInput.value = '';
        if (typeof refreshEnrollmentStats === 'function') refreshEnrollmentStats();
        if (typeof refreshPortalData === 'function') refreshPortalData();
        if (typeof loadWorkersDirectory === 'function') loadWorkersDirectory();
      } else {
        throw new Error(data.error || 'Error al procesar lote');
      }
    } catch (err) {
      appendLog(`Error al procesar nómina: ${err.message}`);
      window.showToast('Error de conexión o procesamiento: ' + err.message, 'error');
    } finally {
      btnProcessCsv.disabled = false;
      btnProcessCsv.textContent = '🚀 Ingerir Nómina a Base de Datos';
    }
  });

  // Función de actualización de Estadísticas de Formalización
  window.refreshEnrollmentStats = async function() {
    if (window.API && !window.API.hasToken()) return;
    try {
      const stats = await API.get('/api/v1/payroll/enrollment-stats');
      if (stats.success) {
        const totalEl = document.getElementById('statTotalWorkers');
        const preEl = document.getElementById('statPrecargados');
        const regEl = document.getElementById('statRegistrados');
        const pctEl = document.getElementById('statEnrollmentPct');
        const barEl = document.getElementById('statEnrollmentBar');

        if (totalEl) totalEl.textContent = stats.total_workers.toLocaleString();
        if (preEl) preEl.textContent = stats.precargados.toLocaleString();
        if (regEl) regEl.textContent = stats.registrados.toLocaleString();
        if (pctEl) pctEl.textContent = `${stats.progress_pct}%`;
        if (barEl) barEl.style.width = `${stats.progress_pct}%`;
      }
    } catch (e) {
      console.warn('No se pudieron cargar estadísticas de formalización:', e.message);
    }
  };

  document.getElementById('btnRefreshEnrollmentStats')?.addEventListener('click', () => {
    window.refreshEnrollmentStats();
    window.showToast('Estadísticas de formalización actualizadas', 'info');
  });

  // Carga inicial de estadísticas (solo si existe token de sesión administrativa)
  if (window.API && window.API.hasToken()) {
    window.refreshEnrollmentStats();
  }

  // 2.2 JSON Batch Import (SFTP Simulator)
  document.getElementById('btnSendBatchImport')?.addEventListener('click', async () => {
    try {
      const workers = JSON.parse(document.getElementById('batchJsonInput').value);
      const data = await API.post('/api/v1/payroll/batch-import', {
        batch_id: `batch_${Date.now()}`,
        source: 'sftp_pgp_import',
        workers
      });
      appendLog(`Carga masiva JSON completada: ${data.processed} procesados, ${data.failed} fallidos.`);
      window.showToast(`Carga masiva: ${data.processed} procesados`, 'success');
      if (typeof refreshPortalData === 'function') refreshPortalData();
    } catch (e) {
      window.showToast('Error en formato JSON: ' + e.message, 'error');
    }
  });

  // 3. Kill-Switch
  const killSelect = document.getElementById('killSwitchWorkerSelect');
  async function loadKillSwitchSelect() {
    if (!killSelect) return;
    if (window.API && !window.API.hasToken()) return;
    try {
      const data = await API.get('/api/v1/admin/workers?status=active');
      killSelect.innerHTML = '';
      data.workers.forEach(w => {
        const opt = document.createElement('option');
        opt.value = w.id;
        opt.textContent = `${w.full_name} (${w.document_id})`;
        killSelect.appendChild(opt);
      });
    } catch (err) {
      console.warn('Error al cargar lista de kill-switch:', err);
    }
  }

  // Carga inicial de kill-switch (solo si existe token de sesión administrativa)
  if (window.API && window.API.hasToken()) {
    loadKillSwitchSelect();
  }

  document.getElementById('btnExecuteKillSwitch')?.addEventListener('click', async () => {
    if (!killSelect) return;
    const workerId = killSelect.value;
    const reason = document.getElementById('killSwitchReasonInput')?.value || 'Revocación disciplinaria';

    if (!confirm('⚠️ ¿ESTÁ SEGURO DE EJECUTAR EL KILL-SWITCH? Esto revocará en cascada todas las credenciales Passkey, tarjetas NFC y beneficios del trabajador de forma inmediata.')) return;

    try {
      const data = await API.post(`/api/v1/payroll/employees/${workerId}/terminate`, {
        reason,
        authorized_by: 'admin_hr_supervisor'
      });
      appendLog(`KILL-SWITCH EJECUTADO: ${data.message} (Passkeys: ${data.summary.passkeysRevoked}, NFC: ${data.summary.nfcRevoked})`);
      window.showToast(data.message, 'warning');
      loadKillSwitchSelect();
      if (typeof refreshPortalData === 'function') refreshPortalData();
    } catch (err) {
      window.showToast('Error ejecutando Kill-Switch: ' + err.message, 'error');
    }
  });
};

window.setupWorkerManagement = function() {
  const modalCreate = document.getElementById('createWorkerModalBackdrop');
  const btnOpenCreate = document.getElementById('btnOpenCreateWorkerModal');
  const btnCloseCreate = document.getElementById('btnCloseCreateWorkerModal');
  const btnCancelCreate = document.getElementById('btnCancelCreateWorker');
  const formCreate = document.getElementById('createWorkerForm');
  const alertCreate = document.getElementById('newWorkerAlertBox');

  const modalImport = document.getElementById('importPayrollModalBackdrop');
  const btnOpenImport = document.getElementById('btnOpenImportPayrollModal');
  const btnCloseImport = document.getElementById('btnCloseImportPayrollModal');
  const btnCancelImport = document.getElementById('btnCancelImportPayroll');
  const fileDropzone = document.getElementById('csvFileDropzone');
  const fileInput = document.getElementById('csvFileInput');
  const statusText = document.getElementById('csvFileStatusText');
  const previewContainer = document.getElementById('csvPreviewContainer');
  const previewBody = document.getElementById('csvPreviewTableBody');
  const btnExecuteImport = document.getElementById('btnExecuteBatchImport');
  const btnDownloadSample = document.getElementById('btnDownloadCsvSample');
  const alertCsv = document.getElementById('csvAlertBox');

  btnOpenCreate?.addEventListener('click', () => {
    formCreate?.reset();
    if (alertCreate) alertCreate.style.display = 'none';
    modalCreate?.classList.add('active');
  });

  const closeCreate = () => modalCreate?.classList.remove('active');
  btnCloseCreate?.addEventListener('click', closeCreate);
  btnCancelCreate?.addEventListener('click', closeCreate);

  formCreate?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const docType = document.getElementById('newWorkerDocType').value;
    const docNum = document.getElementById('newWorkerDocNumber').value.trim();
    const document_id = `${docType}-${docNum}`;
    const full_name = document.getElementById('newWorkerFullName').value.trim();
    const worker_type = document.getElementById('newWorkerType').value;
    const role = document.getElementById('newWorkerRole')?.value || 'worker';
    const department_id = document.getElementById('newWorkerDepartment').value || null;
    const ente = document.getElementById('newWorkerEnte')?.value.trim() || 'MIPPCI';
    const phone_number = document.getElementById('newWorkerPhone').value.trim() || null;
    const email = document.getElementById('newWorkerEmail').value.trim() || null;
    const has_smartphone = document.getElementById('newWorkerHasSmartphone').checked;

    try {
      const data = await API.post('/api/v1/admin/workers', {
        document_id,
        full_name,
        worker_type,
        role,
        department_id,
        ente,
        phone_number,
        email,
        has_smartphone
      });

      closeCreate();
      if (typeof loadWorkersDirectory === 'function') await loadWorkersDirectory();
      playAudioFeedback('success');
      window.showToast(`✅ Beneficiario "${full_name}" (${document_id}) incorporado exitosamente.`, 'success');

    } catch (err) {
      if (alertCreate) {
        alertCreate.textContent = err.message;
        alertCreate.style.display = 'block';
      }
    }
  });

  let duplicateResolutionsMap = {};
  const auditPanel = document.getElementById('payrollDuplicateAuditPanel');
  const auditSummary = document.getElementById('payrollDuplicateAuditSummary');
  const auditList = document.getElementById('payrollDuplicateAuditList');

  btnOpenImport?.addEventListener('click', () => {
    parsedCsvWorkers = [];
    duplicateResolutionsMap = {};
    if (previewContainer) previewContainer.style.display = 'none';
    if (auditPanel) auditPanel.style.display = 'none';
    if (alertCsv) alertCsv.style.display = 'none';
    if (btnExecuteImport) btnExecuteImport.disabled = true;
    if (statusText) statusText.textContent = 'Ningún archivo seleccionado';
    modalImport?.classList.add('active');
  });

  const closeImport = () => modalImport?.classList.remove('active');
  btnCloseImport?.addEventListener('click', closeImport);
  btnCancelImport?.addEventListener('click', closeImport);

  fileDropzone?.addEventListener('click', () => fileInput?.click());
  fileDropzone?.addEventListener('dragover', (e) => {
    e.preventDefault();
    fileDropzone.classList.add('dragover');
  });
  fileDropzone?.addEventListener('dragleave', () => fileDropzone.classList.remove('dragover'));
  fileDropzone?.addEventListener('drop', (e) => {
    e.preventDefault();
    fileDropzone.classList.remove('dragover');
    if (e.dataTransfer.files.length > 0) {
      handleCsvFile(e.dataTransfer.files[0]);
    }
  });

  fileInput?.addEventListener('change', (e) => {
    if (e.target.files.length > 0) {
      handleCsvFile(e.target.files[0]);
    }
  });

  function handleCsvFile(file) {
    if (!file) return;
    if (statusText) statusText.textContent = `Archivo: ${file.name} (${Math.round(file.size / 1024)} KB)`;
    duplicateResolutionsMap = {};
    if (auditPanel) auditPanel.style.display = 'none';

    const lowerName = file.name.toLowerCase();
    const isExcel = lowerName.endsWith('.xlsx') || lowerName.endsWith('.xls');

    if (isExcel) {
      const reader = new FileReader();
      reader.onload = async (e) => {
        try {
          if (statusText) statusText.textContent = `⏳ Auditando archivo Excel: ${file.name}...`;
          const base64Data = e.target.result;
          const auditRes = await API.post('/api/v1/admin/workers/audit-duplicates', {
            excelBase64: base64Data,
            source: 'excel_upload'
          });
          applyParsedWorkersAndAudit(auditRes.workers || [], auditRes);
          if (statusText) statusText.textContent = `Archivo Excel: ${file.name} (${Math.round(file.size / 1024)} KB)`;
        } catch (err) {
          window.showToast('Error leyendo archivo Excel: ' + err.message, 'error');
          if (statusText) statusText.textContent = `❌ Error al analizar ${file.name}`;
        }
      };
      reader.readAsDataURL(file);
    } else {
      const reader = new FileReader();
      reader.onload = (e) => {
        parseCsvContent(e.target.result);
      };
      reader.readAsText(file);
    }
  }

  function applyParsedWorkersAndAudit(workersList, auditRes) {
    parsedCsvWorkers = workersList || [];
    if (previewBody) previewBody.innerHTML = '';

    parsedCsvWorkers.slice(0, 15).forEach(w => {
      if (!previewBody) return;
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td><strong>${escapePayrollHTML(w.document_id)}</strong></td>
        <td>${escapePayrollHTML(w.full_name)}</td>
        <td><span class="ente-badge-pill">${escapePayrollHTML(w.ente || 'MIPPCI')}</span></td>
        <td>${escapePayrollHTML(w.department_name || 'Sin Asignar')}</td>
        <td>${escapePayrollHTML(w.worker_type || 'activo')}</td>
      `;
      previewBody.appendChild(tr);
    });

    if (auditRes && auditRes.has_duplicates && auditRes.duplicate_warnings && auditRes.duplicate_warnings.length > 0) {
      if (auditPanel && auditSummary && auditList) {
        auditPanel.style.display = 'block';
        auditSummary.innerHTML = `Se detectaron <strong>${auditRes.duplicate_count}</strong> cédula(s) duplicada(s) dentro del archivo (${auditRes.total_rows} filas totales → ${auditRes.unique_rows} registros únicos). Seleccione cuál registro preservar antes de importar:`;
        auditList.innerHTML = '';

        auditRes.duplicate_warnings.forEach(dw => {
          duplicateResolutionsMap[dw.document_id] = dw.preserved_index;
          const card = document.createElement('div');
          card.style.cssText = 'background: #ffffff; border: 1px solid #fcd34d; border-radius: 6px; padding: 0.55rem 0.7rem; font-size: 0.75rem;';
          const optionsHtml = (dw.records || []).map((rec, rIdx) => `
            <label style="display: flex; align-items: flex-start; gap: 0.4rem; margin-top: 0.3rem; cursor: pointer;">
              <input type="radio" name="dup_res_${escapePayrollHTML(dw.document_id)}" value="${Number(rec.index) || 0}" ${rec.is_preserved ? 'checked' : ''} style="margin-top: 0.15rem;" />
              <span>
                <strong>Registro ${rIdx + 1} (Fila ${rec.row_number}):</strong>
                <span class="ente-badge-pill" style="font-size: 0.68rem; padding: 0.08rem 0.4rem;">${escapePayrollHTML(rec.ente)}</span>
                ${escapePayrollHTML(rec.full_name)} — <em>Depto:</em> ${escapePayrollHTML(rec.department_name || '(Vacía)')}${rec.job_title ? ` — <em>Cargo:</em> ${escapePayrollHTML(rec.job_title)}` : ''}
              </span>
            </label>
          `).join('');

          card.innerHTML = `
            <div style="font-weight: 700; color: #92400e;">⚠️ Cédula Duplicada: ${escapePayrollHTML(dw.document_id)} (${Number(dw.occurrences_count) || 0} ocurrencias)</div>
            ${optionsHtml}
          `;
          card.querySelectorAll('input[type="radio"]').forEach(radio => {
            radio.addEventListener('change', (ev) => {
              duplicateResolutionsMap[dw.document_id] = parseInt(ev.target.value, 10);
            });
          });
          auditList.appendChild(card);
        });
      }
    } else if (auditPanel) {
      auditPanel.style.display = 'none';
    }

    if (parsedCsvWorkers.length > 0) {
      if (previewContainer) previewContainer.style.display = 'block';
      if (btnExecuteImport) btnExecuteImport.disabled = false;
      if (alertCsv) {
        alertCsv.className = auditRes && auditRes.has_duplicates ? 'alert-box alert-warning' : 'alert-box alert-info';
        alertCsv.innerHTML = auditRes && auditRes.has_duplicates
          ? `🛡️ <strong>Auditoría Activa:</strong> ${auditRes.total_rows} filas analizadas. Al importar se preservarán <strong>${auditRes.unique_rows} registros únicos</strong> eliminando los duplicados seleccionados.`
          : `📋 Se detectaron <strong>${parsedCsvWorkers.length} registros válidos</strong> sin duplicidades, listos para importar.`;
        alertCsv.style.display = 'block';
      }
    } else {
      window.showToast('No se pudieron extraer registros válidos del archivo.', 'error');
    }
  }

  async function parseCsvContent(text) {
    const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (lines.length < 2) {
      window.showToast('El archivo CSV debe contener al menos la cabecera y una fila de datos.', 'warning');
      return;
    }

    try {
      const auditRes = await API.post('/api/v1/admin/workers/audit-duplicates', {
        csvText: text,
        source: 'csv_upload'
      });
      applyParsedWorkersAndAudit(auditRes.workers || [], auditRes);
    } catch (err) {
      // Fallback parser local si falla la petición previa
      const delimiter = lines[0].includes(';') ? ';' : ',';
      const localWorkers = [];
      for (let i = 1; i < lines.length; i++) {
        const parts = lines[i].split(delimiter).map(p => p.trim().replace(/^["']|["']$/g, ''));
        if (parts.length < 2) continue;
        let doc = parts[0] || '';
        if (!doc.startsWith('V-') && !doc.startsWith('E-')) doc = 'V-' + doc.replace(/\D/g, '');
        const name = parts[1] || '';
        const condition = parts[2] ? parts[2].toLowerCase() : 'activo';
        const phone = parts[3] || '';
        const email = parts[4] || '';
        const ente = parts[5] ? parts[5].toUpperCase() : 'MIPPCI';
        const dept = parts[6] || null;
        if (!name) continue;
        localWorkers.push({
          row_number: i + 1,
          document_id: doc,
          full_name: name,
          ente,
          department_name: dept,
          worker_type: condition.includes('jub') ? 'jubilado' : (condition.includes('cont') ? 'contratado' : 'activo'),
          phone_number: phone,
          email: email
        });
      }
      applyParsedWorkersAndAudit(localWorkers, { has_duplicates: false, total_rows: localWorkers.length, unique_rows: localWorkers.length });
    }
  }

  btnDownloadSample?.addEventListener('click', () => {
    const sampleCsv = 
`cedula,nombre_completo,condicion,telefono,correo,ente,unidad_de_adscripcion
V-19876543,Ana Beatriz Morales,activo,+584141112233,ana.morales@mippci.gob.ve,MIPPCI,OFICINA DE GESTION HUMANA
V-07654321,Pedro José Castillo,jubilado,+584129998877,pedro.castillo@mippci.gob.ve,JUBILADOS,
V-25111222,Mariana Elena Torres,contratado,+584163334455,mariana.torres@mippci.gob.ve,RADIO MIRAFLORES,`;

    const blob = new Blob([sampleCsv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'plantilla_nomina_institucional.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  });

  btnExecuteImport?.addEventListener('click', async () => {
    if (parsedCsvWorkers.length === 0) return;

    btnExecuteImport.disabled = true;
    let totalImported = 0;
    let totalDeptWarnings = 0;
    let totalDuplicatesFiltered = 0;

    try {
      // Si el lote cabe en el límite del endpoint (<= 5,000), enviarlo completo con las resoluciones de auditoría anti-duplicidad
      if (parsedCsvWorkers.length <= 5000) {
        btnExecuteImport.textContent = `⏳ Auditando e importando ${parsedCsvWorkers.length} registros...`;
        const data = await API.post('/api/v1/admin/workers/batch', {
          workers: parsedCsvWorkers,
          duplicate_resolutions: duplicateResolutionsMap
        });
        totalImported = data.imported || data.processed || 0;
        totalDeptWarnings = (data.department_warnings || []).length;
        totalDuplicatesFiltered = data.duplicates_filtered || 0;
      } else {
        const CHUNK_SIZE = 500;
        const totalBatches = Math.ceil(parsedCsvWorkers.length / CHUNK_SIZE);
        for (let b = 0; b < totalBatches; b++) {
          const chunk = parsedCsvWorkers.slice(b * CHUNK_SIZE, (b + 1) * CHUNK_SIZE);
          btnExecuteImport.textContent = `⏳ Procesando lote ${b + 1} de ${totalBatches}... (${totalImported} registrados)`;
          const data = await API.post('/api/v1/admin/workers/batch', { workers: chunk, duplicate_resolutions: duplicateResolutionsMap });
          totalImported += (data.imported || data.processed || 0);
          totalDeptWarnings += (data.department_warnings || []).length;
          totalDuplicatesFiltered += (data.duplicates_filtered || 0);
        }
      }

      if (totalDuplicatesFiltered > 0 || totalDeptWarnings > 0) {
        window.showToast(`🛡️ ¡Importación auditada! ${totalImported} trabajadores procesados (${totalDuplicatesFiltered} duplicados depurados, ${totalDeptWarnings} departamentos normalizados).`, 'warning');
      } else {
        window.showToast(`🎉 ¡Importación completada con éxito! Se procesaron ${totalImported} trabajadores.`, 'success');
      }
      closeImport();
      if (typeof loadWorkersDirectory === 'function') await loadWorkersDirectory();
      if (typeof refreshPortalData === 'function') await refreshPortalData();
      playAudioFeedback('success');

    } catch (err) {
      window.showToast('Error durante la importación masiva: ' + err.message, 'error');
    } finally {
      btnExecuteImport.disabled = false;
      btnExecuteImport.textContent = '🚀 Importar Beneficiarios';
    }
  });
};
