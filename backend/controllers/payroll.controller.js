// backend/controllers/payroll.controller.js
// Controlador para ingesta masiva de nómina, webhooks institucionales y bajas inmediatas (kill-switch)

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const xlsx = require('xlsx');
const { db, syncWorkersMetaToCloud } = require('../db');
const rosterService = require('../services/roster.service');
const {
  getPayrollWebhookSecret,
  isDemoSignatureAllowed,
  verifyPayrollSignature
} = require('../services/payroll_webhook_security.service');

const WEBHOOK_SECRET = getPayrollWebhookSecret(process.env);

function normalizeDocumentId(doc) {
  if (!doc) return '';
  const clean = String(doc).trim().toUpperCase().replace(/\./g, '');
  if (/^[VE]-\d+$/.test(clean)) return clean;
  const digits = clean.replace(/[^0-9]/g, '');
  if (!digits) return clean;
  const prefix = clean.startsWith('E') ? 'E-' : 'V-';
  return `${prefix}${digits}`;
}

/**
 * Normaliza un nombre de departamento eliminando ruido tipográfico común en OCR / transcripción:
 * - Caracteres parásitos: °, º, ª, *, ~, _, comillas, dobles apóstrofes, acentos circunflejos.
 * - Descompone y elimina acentos y diacríticos (NFD).
 * - Colapsa espacios múltiples y recorta extremos.
 * - Convierte a mayúsculas para comparación uniforme.
 */
function canonicalizeDepartmentName(str) {
  if (!str) return '';
  return String(str)
    .replace(/[\xB0\xBA\xAA*~_\"'\`\^\.\,\;\:\/\\]/g, ' ')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

/**
 * Limpia el nombre de departamento para presentación visual o inserción limpia en base de datos.
 */
function sanitizeDepartmentDisplayName(str) {
  if (!str) return '';
  return String(str)
    .replace(/[\xB0\xBA\xAA*~_\"'\`\^]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseExcelToWorkers(buffer) {
  if (!buffer) return [];
  try {
    const workbook = xlsx.read(buffer, { type: 'buffer' });
    const sheetName = workbook.SheetNames[0];
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) return [];

    const rawRows = xlsx.utils.sheet_to_json(sheet, { header: 1, defval: '' });
    if (rawRows.length < 2) return [];

    let headerRowIdx = 0;
    for (let r = 0; r < Math.min(6, rawRows.length); r++) {
      const rowStr = rawRows[r].map(c => String(c).toLowerCase()).join(' ');
      if (rowStr.includes('cedula') || rowStr.includes('document') || rowStr.includes('nombre')) {
        headerRowIdx = r;
        break;
      }
    }

    const rawHeaders = rawRows[headerRowIdx].map(h => 
      String(h).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, '_').trim()
    );

    const docIdx = rawHeaders.findIndex(h => h.includes('cedula') || h.includes('document') || h.includes('ci') || h.includes('id'));
    const nameIdx = rawHeaders.findIndex(h => h.includes('nombre') || h.includes('apellidos') || h.includes('trabajador') || h.includes('empleado'));
    const enteIdx = rawHeaders.findIndex(h => h === 'ente' || h.includes('ente') || h.includes('organismo') || h.includes('institucion'));
    const deptIdx = rawHeaders.findIndex(h => h.includes('adscripcion') || h.includes('departamento') || h.includes('unidad') || h.includes('gerencia') || h.includes('direccion') || h.includes('area'));
    const jobIdx = rawHeaders.findIndex(h => h.includes('cargo') || h.includes('puesto') || h.includes('posicion'));
    const hireIdx = rawHeaders.findIndex(h => h.includes('ingreso') || h.includes('fecha_de_ingreso') || h.includes('contratacion'));
    const emailIdx = rawHeaders.findIndex(h => h.includes('email') || h.includes('correo'));
    const phoneIdx = rawHeaders.findIndex(h => h.includes('telefono') || h.includes('phone') || h.includes('celular') || h.includes('movil'));
    const typeIdx = rawHeaders.findIndex(h => h.includes('tipo') || h.includes('condicion'));

    const workers = [];
    for (let i = headerRowIdx + 1; i < rawRows.length; i++) {
      const row = rawRows[i];
      if (!row || row.length === 0) continue;

      const rawDoc = docIdx >= 0 ? String(row[docIdx] || '').trim() : '';
      const cleanDoc = normalizeDocumentId(rawDoc);
      if (!cleanDoc) continue;

      const fullName = nameIdx >= 0 && row[nameIdx] 
        ? String(row[nameIdx]).trim().replace(/\s+/g, ' ') 
        : `Funcionario ${cleanDoc}`;

      const enteName = enteIdx >= 0 && row[enteIdx] ? String(row[enteIdx]).trim().toUpperCase() : 'MIPPCI';
      const deptName = deptIdx >= 0 && row[deptIdx] ? String(row[deptIdx]).trim() : '';
      const jobTitle = jobIdx >= 0 && row[jobIdx] ? String(row[jobIdx]).trim() : '';
      let hireDate = '';
      if (hireIdx >= 0 && row[hireIdx]) {
        const rawHire = row[hireIdx];
        if (typeof rawHire === 'number') {
          const dateObj = xlsx.SSF.parse_date_code(rawHire);
          if (dateObj) {
            hireDate = `${dateObj.y}-${String(dateObj.m).padStart(2, '0')}-${String(dateObj.d).padStart(2, '0')}`;
          }
        } else {
          hireDate = String(rawHire).trim();
        }
      }

      let email = emailIdx >= 0 && row[emailIdx] ? String(row[emailIdx]).trim().toLowerCase() : null;
      if (email && !email.includes('@')) email += '@mippci.gob.ve';

      const phone = phoneIdx >= 0 && row[phoneIdx] ? String(row[phoneIdx]).trim() : null;
      const rawType = typeIdx >= 0 && row[typeIdx] ? String(row[typeIdx]).toLowerCase() : '';
      let workerType = 'activo';
      if (rawType.includes('jubilad') || enteName === 'JUBILADOS') workerType = 'jubilado';
      else if (rawType.includes('pensionad') || enteName === 'PENSIONADOS') workerType = 'pensionado';
      else if (rawType.includes('contratad')) workerType = 'contratado';

      workers.push({
        row_number: i + 1,
        document_id: cleanDoc,
        full_name: fullName,
        email: email,
        ente: enteName || 'MIPPCI',
        department_name: deptName || null,
        job_title: jobTitle,
        hire_date: hireDate,
        phone_number: phone,
        worker_type: workerType,
        shift: 'jornada_continua',
        status: 'active',
        has_smartphone: 1,
        contingency_reason: null,
        enrollment_status: 'precargado'
      });
    }
    return workers;
  } catch (err) {
    console.error('[EXCEL PARSE ERROR]', err);
    return [];
  }
}

function parseCsvToWorkers(csvText) {
  if (!csvText || !csvText.trim()) return [];
  const lines = csvText.trim().split(/\r?\n/).filter(line => line.trim().length > 0);
  if (lines.length < 2) return [];

  const separator = lines[0].includes(';') ? ';' : ',';
  const parseRow = (line) => {
    const row = [];
    let insideQuotes = false;
    let current = '';
    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      if (char === '"') {
        insideQuotes = !insideQuotes;
      } else if (char === separator && !insideQuotes) {
        row.push(current.trim().replace(/^"|"$/g, ''));
        current = '';
      } else {
        current += char;
      }
    }
    row.push(current.trim().replace(/^"|"$/g, ''));
    return row;
  };

  const headers = parseRow(lines[0]).map(h => h.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, '_'));

  const docIdx = headers.findIndex(h => h.includes('cedula') || h.includes('document') || h.includes('ci') || h.includes('id'));
  const nameIdx = headers.findIndex(h => h.includes('nombre') || h.includes('name') || h.includes('trabajador') || h.includes('empleado'));
  const emailIdx = headers.findIndex(h => h.includes('email') || h.includes('correo'));
  const phoneIdx = headers.findIndex(h => h.includes('telefono') || h.includes('phone') || h.includes('celular') || h.includes('movil'));
  const enteIdx = headers.findIndex(h => h === 'ente' || h.includes('ente') || h.includes('organismo') || h.includes('institucion'));
  const deptIdx = headers.findIndex(h => h.includes('adscripcion') || h.includes('departamento') || h.includes('department') || h.includes('unidad') || h.includes('sede') || h.includes('area') || h.includes('gerencia') || h.includes('direccion'));
  const jobIdx = headers.findIndex(h => h.includes('cargo') || h.includes('puesto'));
  const shiftIdx = headers.findIndex(h => h.includes('turno') || h.includes('shift') || h.includes('jornada'));
  const typeIdx = headers.findIndex(h => h.includes('tipo') || h.includes('type') || h.includes('condicion'));
  const phoneHasIdx = headers.findIndex(h => h.includes('smartphone') || h.includes('telefono_propio') || h.includes('tiene_telefono'));

  const workers = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = parseRow(lines[i]);
    if (cols.length < 2) continue;

    const rawDoc = docIdx >= 0 ? cols[docIdx] : cols[0];
    const docId = normalizeDocumentId(rawDoc);
    if (!docId) continue;

    const fullName = nameIdx >= 0 && cols[nameIdx] ? cols[nameIdx] : (cols[1] || `Funcionario ${docId}`);
    let email = emailIdx >= 0 && cols[emailIdx] ? cols[emailIdx] : `${docId.replace(/[^a-zA-Z0-9]/g, '')}@mippci.gob.ve`;
    if (!email.includes('@')) email += '@mippci.gob.ve';

    const phone = phoneIdx >= 0 && cols[phoneIdx] ? cols[phoneIdx] : null;
    const enteName = enteIdx >= 0 && cols[enteIdx] ? cols[enteIdx].trim().toUpperCase() : 'MIPPCI';
    const deptName = deptIdx >= 0 && cols[deptIdx] ? cols[deptIdx].trim() : null;
    const jobTitle = jobIdx >= 0 && cols[jobIdx] ? cols[jobIdx].trim() : '';
    const shift = shiftIdx >= 0 && cols[shiftIdx] ? cols[shiftIdx].toLowerCase().replace(/\s+/g, '_') : 'jornada_continua';
    const workerType = typeIdx >= 0 && cols[typeIdx] ? cols[typeIdx].toLowerCase() : '';

    let resolvedType = 'activo';
    if (workerType.includes('jubilad') || enteName === 'JUBILADOS') resolvedType = 'jubilado';
    else if (workerType.includes('pensionad') || enteName === 'PENSIONADOS') resolvedType = 'pensionado';
    else if (workerType.includes('contratad')) resolvedType = 'contratado';

    let hasSmart = 1;
    if (phoneHasIdx >= 0 && cols[phoneHasIdx]) {
      const val = cols[phoneHasIdx].toLowerCase().trim();
      if (val === 'no' || val === '0' || val === 'false' || val === 'sin_smartphone') hasSmart = 0;
    }

    workers.push({
      row_number: i + 1,
      document_id: docId.trim(),
      full_name: fullName.trim(),
      email: email.trim().toLowerCase(),
      ente: enteName || 'MIPPCI',
      phone_number: phone ? phone.trim() : null,
      department_name: deptName || null,
      job_title: jobTitle,
      shift: shift || 'jornada_continua',
      worker_type: resolvedType,
      status: 'active',
      has_smartphone: hasSmart,
      contingency_reason: hasSmart ? null : 'adulto_mayor_sin_smartphone'
    });
  }
  return workers;
}

const handleWebhook = (req, res) => {
  const signatureHeader = req.headers['x-payroll-signature'];
  if (!WEBHOOK_SECRET && process.env.NODE_ENV !== 'test') {
    return res.status(503).json({
      error: 'El webhook de nómina no está configurado.',
      code: 'PAYROLL_WEBHOOK_NOT_CONFIGURED'
    });
  }

  const demoAllowed = isDemoSignatureAllowed(signatureHeader, process.env);
  if (!demoAllowed && !verifyPayrollSignature(req.rawBody, signatureHeader, process.env)) {
    return res.status(401).json({ error: 'Firma HMAC inválida o ausente en cabecera X-Payroll-Signature' });
  }

  const { event_id, event_type, data } = req.body;
  if (
    process.env.NODE_ENV === 'production'
    && (typeof event_id !== 'string' || !event_id.trim())
  ) {
    return res.status(400).json({
      error: 'event_id es obligatorio para evitar la repetición de eventos de nómina.',
      code: 'PAYROLL_EVENT_ID_REQUIRED'
    });
  }
  if (!data || typeof data.document_id !== 'string' || !data.document_id.trim()) {
    return res.status(400).json({ error: 'Payload de empleado inválido' });
  }

  const cleanDoc = normalizeDocumentId(data.document_id);

  const tx = db.transaction(() => {
    if (event_id) {
      const previousEvent = db.prepare(`
        SELECT details FROM payroll_sync_logs
        WHERE source = 'webhook' AND batch_id = ? AND status = 'success'
        ORDER BY executed_at DESC LIMIT 1
      `).get(String(event_id));
      if (previousEvent) {
        let previousDetails = {};
        try { previousDetails = JSON.parse(previousEvent.details || '{}'); } catch {}
        return { workerId: previousDetails.workerId || null, replayed: true };
      }
    }

    let workerId = data.worker_id;
    let existing = db.prepare('SELECT id FROM workers WHERE document_id = ? OR document_id = ?').get(cleanDoc, data.document_id);

    if (existing) {
      workerId = existing.id;
      db.prepare(`
        UPDATE workers
        SET full_name = ?, email = ?, shift = COALESCE(?, shift), status = COALESCE(?, status),
            worker_type = COALESCE(?, worker_type),
            has_smartphone = COALESCE(?, has_smartphone), contingency_reason = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(
        data.full_name,
        data.email,
        data.shift || 'jornada_continua',
        data.status || 'active',
        data.worker_type || null,
        data.has_smartphone !== undefined ? (data.has_smartphone ? 1 : 0) : 1,
        data.contingency_reason || null,
        workerId
      );
    } else {
      if (!workerId) workerId = crypto.randomUUID();
      db.prepare(`
        INSERT INTO workers (id, document_id, full_name, email, shift, status, worker_type, has_smartphone, contingency_reason)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        workerId,
        cleanDoc,
        data.full_name,
        data.email,
        data.shift || 'jornada_continua',
        data.status || 'active',
        data.worker_type || 'activo',
        data.has_smartphone !== undefined ? (data.has_smartphone ? 1 : 0) : 1,
        data.contingency_reason || null
      );
    }

    db.prepare(`
      INSERT INTO payroll_sync_logs (id, batch_id, source, records_processed, records_failed, status, details)
      VALUES (?, ?, 'webhook', 1, 0, 'success', ?)
    `).run(crypto.randomUUID(), event_id || `evt_${Date.now()}`, JSON.stringify({ event_type, workerId }));

    return { workerId, replayed: false };
  });

  const result = tx();
  res.json({
    status: 'success',
    event_id,
    event_type,
    worker_id: result.workerId,
    replayed: result.replayed,
    timestamp: new Date().toISOString()
  });
};

/**
 * Filtro de Auditoría Anti-Duplicidad para cargas masivas de nómina:
 * Detecta múltiples ocurrencias de una misma cédula dentro del lote cargado,
 * permitiendo resolución explícita o deduplicación auditada.
 */
function auditDuplicateWorkers(workersList, duplicateResolutions = {}) {
  const occurrencesMap = new Map();

  workersList.forEach((w, idx) => {
    const cleanDoc = normalizeDocumentId(w && w.document_id ? w.document_id : '');
    if (!cleanDoc) return;
    if (!occurrencesMap.has(cleanDoc)) occurrencesMap.set(cleanDoc, []);
    occurrencesMap.get(cleanDoc).push({
      index: idx,
      row_number: w.row_number || (idx + 2),
      document_id: cleanDoc,
      full_name: (w.full_name || '').trim(),
      ente: (w.ente || 'MIPPCI').trim().toUpperCase(),
      department_name: w.department_name || '',
      job_title: w.job_title || '',
      worker_type: w.worker_type || 'activo',
      raw: { ...w, document_id: cleanDoc }
    });
  });

  const duplicateWarnings = [];
  const skipIndices = new Set();

  for (const [docId, group] of occurrencesMap.entries()) {
    if (group.length > 1) {
      // Si el usuario envió una resolución explícita (index elegido o 'last'), preservar ese registro
      const resChoice = duplicateResolutions ? duplicateResolutions[docId] : undefined;
      let chosenEntry = group[group.length - 1]; // Predeterminado: último registro válido del lote
      if (typeof resChoice === 'number') {
        const found = group.find(g => g.index === resChoice || g.row_number === resChoice);
        if (found) chosenEntry = found;
      } else if (typeof resChoice === 'string' && resChoice.trim() !== '') {
        const parsedIdx = parseInt(resChoice, 10);
        const found = group.find(g => g.index === parsedIdx || g.row_number === parsedIdx || g.ente === resChoice.trim().toUpperCase());
        if (found) chosenEntry = found;
      }

      for (const item of group) {
        if (item.index !== chosenEntry.index) {
          skipIndices.add(item.index);
        }
      }

      duplicateWarnings.push({
        document_id: docId,
        occurrences_count: group.length,
        conflict_type: 'duplicate_document_in_batch',
        preserved_index: chosenEntry.index,
        preserved_row: chosenEntry.row_number,
        preserved_record: {
          row_number: chosenEntry.row_number,
          full_name: chosenEntry.full_name,
          ente: chosenEntry.ente,
          department_name: chosenEntry.department_name || '(Vacía)',
          job_title: chosenEntry.job_title
        },
        records: group.map(g => ({
          index: g.index,
          row_number: g.row_number,
          full_name: g.full_name,
          ente: g.ente,
          department_name: g.department_name || '(Vacía)',
          job_title: g.job_title,
          is_preserved: g.index === chosenEntry.index
        })),
        message: `Cédula duplicada ${docId} detectada ${group.length} veces en el archivo (${group.map(g => `${g.ente}: ${g.full_name}`).join(' vs ')}).`
      });
    }
  }

  const deduplicatedWorkers = workersList.filter((w, idx) => {
    const cleanDoc = normalizeDocumentId(w && w.document_id ? w.document_id : '');
    if (!cleanDoc) return true; // handleBatchImport lo contará en failed
    return !skipIndices.has(idx);
  });

  return {
    has_duplicates: duplicateWarnings.length > 0,
    duplicate_count: duplicateWarnings.length,
    duplicates_filtered: skipIndices.size,
    total_rows: workersList.length,
    unique_rows: deduplicatedWorkers.length,
    duplicate_warnings: duplicateWarnings,
    deduplicated_workers: deduplicatedWorkers
  };
}

function parsePayrollInputPayload(body) {
  let { source, workers, csvText, excelBase64, fileBase64 } = body || {};
  if (excelBase64 || fileBase64) {
    const rawB64 = String(excelBase64 || fileBase64).replace(/^data:.*?;base64,/, '');
    const buf = Buffer.from(rawB64, 'base64');
    workers = parseExcelToWorkers(buf);
    source = source || 'excel_upload';
  } else if (csvText && typeof csvText === 'string') {
    if (csvText.length > 10 * 1024 * 1024) {
      return { errorStatus: 413, error: 'El archivo CSV excede el tamaño máximo permitido de 10MB.' };
    }
    workers = parseCsvToWorkers(csvText);
    source = source || 'csv_upload';
  } else if (typeof workers === 'string') {
    if (workers.length > 10 * 1024 * 1024) {
      return { errorStatus: 413, error: 'La carga excede el tamaño máximo permitido de 10MB.' };
    }
    try {
      workers = JSON.parse(workers);
    } catch (e) {
      workers = parseCsvToWorkers(workers);
      source = source || 'csv_upload';
    }
  }

  if (!workers || !Array.isArray(workers)) {
    return { errorStatus: 400, error: 'Array de trabajadores, texto CSV o archivo Excel en Base64 requerido' };
  }
  if (workers.length > 5000) {
    return { errorStatus: 413, error: 'El lote excede el límite máximo permitido de 5,000 registros por carga. Divida el lote en bloques menores.' };
  }
  return { workers, source };
}

const auditDuplicatesEndpoint = (req, res) => {
  const parsed = parsePayrollInputPayload(req.body);
  if (parsed.error) {
    return res.status(parsed.errorStatus).json({ error: parsed.error });
  }

  const { workers, source } = parsed;
  const audit = auditDuplicateWorkers(workers, req.body?.duplicate_resolutions);

  if (audit.has_duplicates) {
    try {
      const { logActivity } = require('../services/logger.service');
      logActivity({
        level: 'WARN',
        source: 'PAYROLL_DUPLICATE_AUDIT',
        action: 'PAYROLL_DUPLICATES_DETECTED',
        method: req.method,
        endpoint: req.originalUrl,
        statusCode: 200,
        userId: req.user?.id || 'admin',
        userName: req.user?.full_name || 'Administrador Institucional',
        ipAddress: req.ip,
        requestPayload: JSON.stringify({ total_rows: audit.total_rows, source: source || 'upload' }),
        responsePayload: JSON.stringify({ duplicate_count: audit.duplicate_count, duplicate_warnings: audit.duplicate_warnings.slice(0, 25) })
      });
    } catch (e) {}
  }

  res.json({
    success: true,
    source: source || 'upload',
    has_duplicates: audit.has_duplicates,
    duplicate_count: audit.duplicate_count,
    duplicates_filtered: audit.duplicates_filtered,
    total_rows: audit.total_rows,
    unique_rows: audit.unique_rows,
    duplicate_warnings: audit.duplicate_warnings,
    workers: workers.map((w, idx) => ({
      ...w,
      index: idx,
      document_id: normalizeDocumentId(w.document_id)
    }))
  });
};

// ============================================================================
// AUTOMATIZACIÓN DE ARCHIVO RAÍZ: lectura del padrón oficial (bd-dic.xlsx)
// ============================================================================

const OFFICIAL_ROOT_PAYROLL_FILE = 'bd-dic.xlsx';

function getOfficialRootPayrollFileName() {
  return String(process.env.ROOT_PAYROLL_FILE || OFFICIAL_ROOT_PAYROLL_FILE).trim() || OFFICIAL_ROOT_PAYROLL_FILE;
}

// Lista únicamente el archivo oficial del padrón en el directorio raíz del proyecto.
// No se hace fallback a bd.xlsx ni a otros Excel legados para evitar auditar/importar datos obsoletos.
function findRootPayrollFiles() {
  const root = path.resolve(process.cwd());
  const name = getOfficialRootPayrollFileName();
  const p = path.join(root, name);
  if (!fs.existsSync(p)) return [];
  return [{ name, path: p, size: fs.statSync(p).size }];
}

// Lee un archivo Excel subido desde el modal (Base64 / DataURL) sin escribirlo en disco
function readUploadedPayrollFile(filename, fileBase64) {
  if (!fileBase64 || typeof fileBase64 !== 'string') return null;
  const cleanBase64 = fileBase64.trim().replace(/^data:[^;]+;base64,/i, '');
  if (!cleanBase64) return { error: 'El archivo Excel seleccionado está vacío.' };

  let buffer;
  try {
    buffer = Buffer.from(cleanBase64, 'base64');
  } catch (e) {
    return { error: 'No se pudo decodificar el archivo Excel seleccionado.' };
  }
  if (!buffer || buffer.length === 0) {
    return { error: 'El archivo Excel seleccionado está vacío.' };
  }
  const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
  if (buffer.length > MAX_UPLOAD_BYTES) {
    return { error: 'El archivo seleccionado supera el límite de 15MB.' };
  }

  const safeName = path.basename(String(filename || 'padron.xlsx'))
    .replace(/[^\w.\- ()áéíóúÁÉÍÓÚñÑ]/g, '_') || 'padron.xlsx';
  if (!/\.xlsx?$/i.test(safeName)) {
    return { error: 'Debe seleccionar un archivo Excel (.xlsx o .xls).' };
  }

  return {
    file: { name: safeName, size: buffer.length, path: null, uploaded: true },
    buffer
  };
}

// Lee el archivo oficial del padrón raíz o el archivo Excel seleccionado desde el modal
function readRootPayrollFile(filename, fileBase64) {
  const uploaded = readUploadedPayrollFile(filename, fileBase64);
  if (uploaded) return uploaded;

  const officialName = getOfficialRootPayrollFileName();
  const files = findRootPayrollFiles();
  if (files.length === 0) {
    return { error: `No se encontró el archivo oficial del padrón "${officialName}" en el directorio raíz del proyecto.` };
  }
  const target = filename
    ? files.find(f => f.name === filename || f.name.toLowerCase() === String(filename).toLowerCase())
    : files[0];
  if (!target) {
    return { error: `El archivo "${filename}" no corresponde al padrón oficial. Archivo requerido: ${officialName}.` };
  }
  return { file: target, buffer: fs.readFileSync(target.path) };
}

// Audita el archivo Excel raíz (detecta duplicados y conflictos) SIN modificar la base de datos
const auditRootFileEndpoint = (req, res) => {
  try {
    const { filename, file_base64 } = req.body || {};
    const read = readRootPayrollFile(filename, file_base64);
    if (read.error) return res.status(400).json({ error: read.error });

    const workers = parseExcelToWorkers(read.buffer);
    if (!workers || workers.length === 0) {
      return res.status(400).json({ error: 'No se pudieron leer registros con cédula desde el archivo Excel seleccionado.' });
    }
    const audit = auditDuplicateWorkers(workers);
    const hash = crypto.createHash('sha256').update(read.buffer).digest('hex');

    res.json({
      success: true,
      file: { name: read.file.name, size: read.file.size, sha256: hash },
      total_rows: workers.length,
      valid_documents: workers.filter(w => w.document_id).length,
      unique_documents: audit.unique_rows,
      has_duplicates: audit.has_duplicates,
      duplicate_count: audit.duplicate_count,
      duplicates_filtered: audit.duplicates_filtered,
      duplicate_warnings: audit.duplicate_warnings,
      workers: workers.map((w, idx) => ({ ...w, index: idx, document_id: normalizeDocumentId(w.document_id) }))
    });
  } catch (err) {
    console.error('[AUDIT ROOT FILE ERROR]', err);
    res.status(500).json({ error: err.message });
  }
};

// Importa el archivo Excel raíz aplicando el Filtro Anti-Duplicidad, persiste en el directorio
// maestro y, si se indica una jornada, asigna el padrón aprobado y reconcilia las asignaciones pendientes.
const importRootFileEndpoint = (req, res) => {
  try {
    const { filename, duplicate_resolutions, campaign_id, file_base64 } = req.body || {};
    const read = readRootPayrollFile(filename, file_base64);
    if (read.error) return res.status(400).json({ error: read.error });

    const workers = parseExcelToWorkers(read.buffer);
    if (!workers || workers.length === 0) {
      return res.status(400).json({ error: 'No se pudieron leer registros con cédula desde el archivo Excel seleccionado.' });
    }
    const audit = auditDuplicateWorkers(workers, duplicate_resolutions || {});

    // Bloquear importación si hay duplicados sin resolución explícita
    if (audit.has_duplicates && (!duplicate_resolutions || Object.keys(duplicate_resolutions).length === 0)) {
      return res.status(409).json({
        success: false,
        error: `Filtro de Auditoría: se detectaron ${audit.duplicate_count} cédula(s) duplicada(s) en el archivo. Resuelva los conflictos antes de importar.`,
        has_duplicates: true,
        duplicate_count: audit.duplicate_count,
        duplicate_warnings: audit.duplicate_warnings
      });
    }

    const deduped = audit.deduplicated_workers;
    const targetCampaignId = campaign_id || null;

    // Persistir usando el pipeline existente (upsert en workers + sync a nube)
    req.body = {
      ...(req.body || {}),
      workers: deduped,
      source: 'root_excel_file',
      strict_duplicate_audit: false,
      duplicate_resolutions: duplicate_resolutions || {}
    };

    // Hook: al finalizar la persistencia, asignar el padrón aprobado a la jornada indicada
    if (targetCampaignId) {
      const originalJson = res.json.bind(res);
      res.json = function (body) {
        if (!body || !body.success) {
          return originalJson(body);
        }
        (async () => {
          try {
            const campaign = db.prepare('SELECT * FROM delivery_campaigns WHERE id = ?').get(targetCampaignId);
            if (campaign) {
              const docs = deduped.map(w => normalizeDocumentId(w.document_id)).filter(Boolean);
              const members = [];
              for (const doc of docs) {
                const w = db.prepare('SELECT id, document_id, full_name, department_id, worker_type, shift FROM workers WHERE document_id = ?').get(doc);
                if (!w) continue;
                const dept = w.department_id ? db.prepare('SELECT name FROM departments WHERE id = ?').get(w.department_id) : null;
                members.push({
                  id: w.id,
                  document_id: w.document_id,
                  full_name: w.full_name,
                  department_id: w.department_id,
                  department_name: dept ? dept.name : null,
                  worker_type: w.worker_type || 'activo',
                  shift: w.shift || 'jornada_continua'
                });
              }
              rosterService.createRosterVersion(db, campaign, {
                workers: members,
                source: 'root_excel_file',
                sourceFile: read.file.name
              });
              reconcileCampaignEntitlements(targetCampaignId);
              body.roster = { campaign_id: campaign.id, total_beneficiaries: members.length };

              // Persistir padrón activo en Supabase para que cualquier instancia/navegador muestre el conteo correcto
              try {
                const cloudRosterOk = await rosterService.syncRostersToCloud(db);
                const { syncCampaignsToCloud } = require('./campaigns.controller');
                await syncCampaignsToCloud();
                body.roster.cloud_synced = Boolean(cloudRosterOk);
              } catch (syncErr) {
                console.warn('[IMPORT ROOT FILE ROSTER SYNC WARN]', syncErr.message);
                body.roster.cloud_synced = false;
                body.roster.cloud_sync_warning = syncErr.message;
              }
            }
          } catch (e) {
            console.warn('[IMPORT ROOT FILE ROSTER WARN]', e.message);
          }
          return originalJson(body);
        })().catch(asyncErr => {
          console.warn('[IMPORT ROOT FILE ROSTER ASYNC WARN]', asyncErr.message);
          try { return originalJson(body); } catch (e) {}
        });
        return res;
      };
    }

    return handleBatchImport(req, res);
  } catch (err) {
    console.error('[IMPORT ROOT FILE ERROR]', err);
    res.status(500).json({ error: err.message });
  }
};

// Reconciliar las asignaciones pendientes de una jornada usando su padrón activo y sus combos asignados
function reconcileCampaignEntitlements(campaignId) {
  const campaign = db.prepare('SELECT * FROM delivery_campaigns WHERE id = ?').get(campaignId);
  if (!campaign) return;

  let comboIds = db.prepare('SELECT combo_id FROM campaign_combos WHERE campaign_id = ?').all(campaignId).map(r => r.combo_id);
  if (comboIds.length === 0 && campaign.combo_id) comboIds = [campaign.combo_id];
  if (comboIds.length === 0) return;

  const roster = rosterService.getActiveRoster(db, campaignId);
  const members = roster ? rosterService.getActiveRosterMembers(db, campaignId) : [];
  if (members.length === 0) return;

  const validDate = campaign.start_date || new Date().toISOString().slice(0, 10);

  // Eliminar asignaciones PENDIENTES previas de la jornada (se respetan las entregadas/claimed)
  db.prepare("DELETE FROM daily_entitlements WHERE campaign_id = ? AND status = 'pending'").run(campaignId);

  const ins = db.prepare(`
    INSERT OR IGNORE INTO daily_entitlements (id, worker_id, combo_id, valid_date, shift, status, campaign_id, distribution_point_id)
    VALUES (?, ?, ?, ?, 'jornada_continua', 'pending', ?, ?)
  `);

  const tx = db.transaction(() => {
    for (const m of members) {
      for (const cid of comboIds) {
        ins.run(crypto.randomUUID(), m.worker_id, cid, validDate, campaignId, campaign.distribution_point_id || null);
      }
    }
  });
  tx();
}

const handleBatchImport = (req, res) => {
  const parsed = parsePayrollInputPayload(req.body);
  if (parsed.error) {
    return res.status(parsed.errorStatus).json({ error: parsed.error });
  }

  let { batch_id, strict_duplicate_audit, duplicate_resolutions } = req.body;
  let { workers, source } = parsed;

  // Ejecutar Filtro de Auditoría Anti-Duplicidad antes de persistir
  const duplicateAudit = auditDuplicateWorkers(workers, duplicate_resolutions || {});

  if (duplicateAudit.has_duplicates && strict_duplicate_audit === true && (!duplicate_resolutions || Object.keys(duplicate_resolutions).length === 0)) {
    return res.status(409).json({
      success: false,
      error: `Filtro de Auditoría: Se detectaron ${duplicateAudit.duplicate_count} cédula(s) duplicada(s) en la carga. Resuelva los conflictos antes de importar.`,
      has_duplicates: true,
      duplicate_count: duplicateAudit.duplicate_count,
      duplicate_warnings: duplicateAudit.duplicate_warnings
    });
  }

  workers = duplicateAudit.deduplicated_workers;

  let processed = 0;
  let updated = 0;
  let failed = 0;

  // Precarga y mapeo canónico de departamentos para resolución inteligente de discrepancias OCR / ° / acentos
  const existingDepts = db.prepare("SELECT id, code, name, cost_center FROM departments").all();
  const exactDeptMap = new Map();
  const canonicalDeptMap = new Map();

  for (const d of existingDepts) {
    if (d.name) {
      exactDeptMap.set(d.name.trim().toLowerCase(), d);
      const cKey = canonicalizeDepartmentName(d.name);
      if (cKey && (!canonicalDeptMap.has(cKey) || !d.name.includes('°'))) {
        canonicalDeptMap.set(cKey, d);
      }
    }
  }

  const departmentWarnings = [];

  const insertOrUpdate = db.prepare(`
    INSERT INTO workers (
      id, document_id, full_name, email, department_id, ente, job_title, hire_date,
      shift, status, worker_type, has_smartphone, phone_number, contingency_reason, enrollment_status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'precargado')
    ON CONFLICT(document_id) DO UPDATE SET
      full_name = excluded.full_name,
      email = COALESCE(excluded.email, workers.email),
      department_id = excluded.department_id,
      ente = COALESCE(NULLIF(excluded.ente, ''), workers.ente, 'MIPPCI'),
      job_title = COALESCE(NULLIF(excluded.job_title, ''), workers.job_title),
      hire_date = COALESCE(NULLIF(excluded.hire_date, ''), workers.hire_date),
      shift = excluded.shift,
      status = excluded.status,
      worker_type = excluded.worker_type,
      has_smartphone = excluded.has_smartphone,
      phone_number = COALESCE(excluded.phone_number, workers.phone_number),
      contingency_reason = excluded.contingency_reason,
      enrollment_status = CASE WHEN workers.enrollment_status = 'registrado' THEN 'registrado' ELSE 'precargado' END,
      updated_at = CURRENT_TIMESTAMP
  `);

  const tx = db.transaction(() => {
    for (const w of workers) {
      try {
        if (!w.document_id || !String(w.document_id).trim()) {
          failed++;
          continue;
        }

        let deptId = w.department_id || null;
        if (w.department_name && !deptId) {
          const rawDept = String(w.department_name).trim();
          const cleanDisplay = sanitizeDepartmentDisplayName(rawDept);
          const cKey = canonicalizeDepartmentName(rawDept);

          // 1. Coincidencia exacta insensible a mayúsculas
          let matchedDept = exactDeptMap.get(cleanDisplay.toLowerCase());
          if (matchedDept && rawDept !== matchedDept.name) {
            departmentWarnings.push({
              row: processed + failed + 1,
              document_id: String(w.document_id).trim(),
              worker_name: (w.full_name || 'Trabajador ' + w.document_id).trim(),
              raw_department: rawDept,
              resolved_department: matchedDept.name,
              discrepancy_type: /[\xB0\xBA\xAA*~_\"'\`\^]/.test(rawDept) ? 'caracter_parasito_grado' : 'ortografia_o_espaciado',
              message: `Discrepancia tipográfica detectada en "${rawDept}". Normalizado automáticamente al departamento oficial "${matchedDept.name}".`
            });
          }

          // 2. Coincidencia canónica (resuelve errores tipográficos, símbolos °, acentos y espacios)
          if (!matchedDept && cKey) {
            matchedDept = canonicalDeptMap.get(cKey);
            if (matchedDept) {
              departmentWarnings.push({
                row: processed + failed + 1,
                document_id: String(w.document_id).trim(),
                worker_name: (w.full_name || 'Trabajador ' + w.document_id).trim(),
                raw_department: rawDept,
                resolved_department: matchedDept.name,
                discrepancy_type: /[\xB0\xBA\xAA*~_\"'\`\^]/.test(rawDept) ? 'caracter_parasito_grado' : 'ortografia_o_espaciado',
                message: `Discrepancia tipográfica detectada en "${rawDept}". Normalizado automáticamente al departamento oficial "${matchedDept.name}".`
              });
            }
          }

          // 3. Si no existe en catálogo, crear departamento saneado (nunca con ° ni basura OCR)
          if (!matchedDept) {
            deptId = crypto.randomUUID();
            const code = 'DEP_' + crypto.randomBytes(3).toString('hex').toUpperCase();
            db.prepare("INSERT INTO departments (id, code, name, cost_center) VALUES (?, ?, ?, ?)").run(deptId, code, cleanDisplay, 'CC-NOMINA');
            
            matchedDept = { id: deptId, code, name: cleanDisplay, cost_center: 'CC-NOMINA' };
            exactDeptMap.set(cleanDisplay.toLowerCase(), matchedDept);
            if (cKey) canonicalDeptMap.set(cKey, matchedDept);

            if (rawDept !== cleanDisplay) {
              departmentWarnings.push({
                row: processed + failed + 1,
                document_id: String(w.document_id).trim(),
                worker_name: (w.full_name || 'Trabajador ' + w.document_id).trim(),
                raw_department: rawDept,
                resolved_department: cleanDisplay,
                discrepancy_type: 'saneamiento_nuevo_departamento',
                message: `Departamento "${cleanDisplay}" registrado saneando caracteres parásitos de "${rawDept}".`
              });
            }
          } else {
            deptId = matchedDept.id;
          }
        }

        const id = w.id || w.worker_id || crypto.randomUUID();
        const docId = normalizeDocumentId(String(w.document_id).trim());
        const fullName = (w.full_name || 'Trabajador ' + docId).trim();
        const email = (w.email || `${docId.replace(/[^a-zA-Z0-9]/g, '')}@mippci.gob.ve`).trim().toLowerCase();
        const ente = (w.ente || 'MIPPCI').trim().toUpperCase();
        const shift = w.shift || 'jornada_continua';
        const status = w.status || 'active';
        const workerType = w.worker_type || (ente === 'JUBILADOS' ? 'jubilado' : (ente === 'PENSIONADOS' ? 'pensionado' : 'activo'));
        const hasSmart = w.has_smartphone !== undefined ? (w.has_smartphone ? 1 : 0) : 1;
        const phone = w.phone_number || null;
        const contingency = w.contingency_reason || (hasSmart ? null : 'adulto_mayor_sin_smartphone');
        const jobTitle = w.job_title || '';
        const hireDate = w.hire_date || '';

        const existingWorker = db.prepare("SELECT id FROM workers WHERE document_id = ?").get(docId);
        if (existingWorker) {
          updated++;
        }

        insertOrUpdate.run(
          id,
          docId,
          fullName,
          email,
          deptId,
          ente,
          jobTitle,
          hireDate,
          shift,
          status,
          workerType,
          hasSmart,
          phone,
          contingency
        );
        processed++;
      } catch (err) {
        console.error('[BATCH IMPORT WORKER ERROR]', err);
        failed++;
      }
    }

    db.prepare(`
      INSERT INTO payroll_sync_logs (id, batch_id, source, records_processed, records_failed, status, details)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      crypto.randomUUID(),
      batch_id || `batch_${Date.now()}`,
      source || 'manual_batch',
      processed,
      failed,
      failed === 0 ? 'success' : 'partial_failure',
      JSON.stringify({ 
        total: duplicateAudit.total_rows,
        unique_rows: duplicateAudit.unique_rows,
        duplicates_detected: duplicateAudit.duplicate_count,
        duplicates_filtered: duplicateAudit.duplicates_filtered,
        duplicate_warnings: duplicateAudit.duplicate_warnings.slice(0, 50),
        processed, 
        updated, 
        failed, 
        source: source || 'manual_batch',
        warnings_count: departmentWarnings.length,
        department_warnings: departmentWarnings.slice(0, 100)
      })
    );
  });

  tx();

  if (duplicateAudit.has_duplicates) {
    try {
      const { logActivity } = require('../services/logger.service');
      logActivity({
        level: 'WARN',
        source: 'PAYROLL_DUPLICATE_AUDIT',
        action: 'PAYROLL_BATCH_DEDUPLICATED',
        method: req.method,
        endpoint: req.originalUrl,
        statusCode: 200,
        userId: req.user?.id || 'admin',
        userName: req.user?.full_name || 'Administrador Institucional',
        ipAddress: req.ip,
        requestPayload: JSON.stringify({ batch_id, total_rows: duplicateAudit.total_rows }),
        responsePayload: JSON.stringify({ duplicates_filtered: duplicateAudit.duplicates_filtered, duplicate_warnings: duplicateAudit.duplicate_warnings.slice(0, 25) })
      });
    } catch (e) {}
  }

  syncWorkersMetaToCloud().catch(() => {});

  const precargadosCount = db.prepare("SELECT COUNT(*) as c FROM workers WHERE status = 'active' AND (enrollment_status = 'precargado' OR enrollment_status IS NULL)").get()?.c || 0;
  const registradosCount = db.prepare("SELECT COUNT(*) as c FROM workers WHERE status = 'active' AND enrollment_status = 'registrado'").get()?.c || 0;

  res.json({
    success: true,
    status: 'success',
    batch_id: batch_id || `batch_${Date.now()}`,
    source: source || 'manual_batch',
    total_records: duplicateAudit.total_rows,
    unique_records: duplicateAudit.unique_rows,
    processed,
    updated,
    failed,
    duplicates_detected: duplicateAudit.duplicate_count,
    duplicates_filtered: duplicateAudit.duplicates_filtered,
    duplicate_warnings: duplicateAudit.duplicate_warnings,
    precargados: precargadosCount,
    registrados: registradosCount,
    department_warnings: departmentWarnings,
    warnings_count: departmentWarnings.length,
    deadline_date: '2026-11-22',
    campaign_date: '2026-11-27',
    message: duplicateAudit.has_duplicates
      ? `Sincronización auditada: ${processed} trabajadores procesados. El Filtro Anti-Duplicidad depuró ${duplicateAudit.duplicates_filtered} registro(s) duplicado(s).`
      : (departmentWarnings.length > 0
        ? `Sincronización de nómina exitosa: ${processed} trabajadores procesados (${updated} en base de datos, ${departmentWarnings.length} advertencias de discrepancias tipográficas en departamentos normalizadas).`
        : `Sincronización de nómina exitosa: ${processed} trabajadores procesados (${updated} actualizados en base de datos, ${failed} omitidos).`)
  });
};

const getEnrollmentStats = (req, res) => {
  try {
    const totalWorkers = db.prepare("SELECT COUNT(*) as count FROM workers WHERE status = 'active' AND document_id NOT IN ('V-99995001', 'V-18456123', 'V-11123987', 'V-00000000', '00000000')").get().count;
    const precargados = db.prepare("SELECT COUNT(*) as count FROM workers WHERE status = 'active' AND (enrollment_status = 'precargado' OR enrollment_status IS NULL) AND document_id NOT IN ('V-99995001', 'V-18456123', 'V-11123987', 'V-00000000', '00000000')").get().count;
    const registrados = db.prepare("SELECT COUNT(*) as count FROM workers WHERE status = 'active' AND enrollment_status = 'registrado' AND document_id NOT IN ('V-99995001', 'V-18456123', 'V-11123987', 'V-00000000', '00000000')").get().count;
    const pct = totalWorkers > 0 ? Math.round((registrados / totalWorkers) * 100) : 0;

    res.json({
      success: true,
      deadline_date: '2026-11-22',
      campaign_date: '2026-11-27',
      total_workers: totalWorkers,
      precargados,
      registrados,
      progress_pct: pct
    });
  } catch (err) {
    res.status(500).json({ error: 'Error consultando estadísticas de formalización: ' + err.message });
  }
};

const terminateEmployee = (req, res) => {
  const worker_id = req.params.id;
  const { reason, authorized_by } = req.body;

  const worker = db.prepare('SELECT id, full_name FROM workers WHERE id = ?').get(worker_id);
  if (!worker) {
    return res.status(404).json({ error: 'Trabajador no encontrado' });
  }

  const tx = db.transaction(() => {
    db.prepare(`
      UPDATE workers
      SET status = 'terminated', updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(worker_id);

    const passkeyRes = db.prepare(`
      UPDATE passkey_credentials
      SET status = 'revoked'
      WHERE worker_id = ?
    `).run(worker_id);

    const nfcRes = db.prepare(`
      UPDATE nfc_cards
      SET status = 'revoked', revoked_at = CURRENT_TIMESTAMP
      WHERE worker_id = ?
    `).run(worker_id);

    const entRes = db.prepare(`
      UPDATE daily_entitlements
      SET status = 'expired'
      WHERE worker_id = ? AND status = 'pending'
    `).run(worker_id);

    db.prepare(`
      INSERT INTO payroll_sync_logs (id, batch_id, source, records_processed, records_failed, status, details)
      VALUES (?, ?, 'kill_switch', 1, 0, 'success', ?)
    `).run(
      crypto.randomUUID(),
      `kill_${worker_id}_${Date.now()}`,
      JSON.stringify({ worker_id, reason, authorized_by, passkeysRevoked: passkeyRes.changes, nfcRevoked: nfcRes.changes })
    );

    return {
      passkeysRevoked: passkeyRes.changes,
      nfcRevoked: nfcRes.changes,
      entitlementsExpired: entRes.changes
    };
  });

  const summary = tx();
  res.json({
    status: 'success',
    message: `Trabajador ${worker.full_name} dado de baja. Revocación en cascada ejecutada.`,
    worker_id,
    summary,
    timestamp: new Date().toISOString()
  });
};

module.exports = {
  handleWebhook,
  handleBatchImport,
  auditDuplicatesEndpoint,
  auditDuplicateWorkers,
  auditRootFileEndpoint,
  importRootFileEndpoint,
  findRootPayrollFiles,
  terminateEmployee,
  parseCsvToWorkers,
  parseExcelToWorkers,
  getEnrollmentStats,
  canonicalizeDepartmentName,
  sanitizeDepartmentDisplayName
};
