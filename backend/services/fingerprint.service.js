const { spawn } = require('child_process');
const path = require('path');

const CAPTURE_SCRIPT = path.join(__dirname, '..', '..', 'scripts', 'zkfp_capture.ps1');
const VERIFY_SCRIPT = path.join(__dirname, '..', '..', 'scripts', 'zkfp_verify.ps1');
const IDENTIFY_SCRIPT = path.join(__dirname, '..', '..', 'scripts', 'zkfp_identify.ps1');
const POWERSHELL = process.env.ZKFP_POWERSHELL || 'powershell.exe';
const TIMEOUT_MS = Number(process.env.ZKFP_TIMEOUT_MS) || 45000;
const MAX_OUTPUT_BYTES = 10 * 1024 * 1024;

/**
 * El SDK escribe un unico objeto JSON en stdout. Algunos drivers pueden
 * agregar lineas de diagnostico, por eso se busca el ultimo JSON valido.
 */
function parsePayload(stdout) {
  const lines = String(stdout || '')
    .trim()
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);

  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      const parsed = JSON.parse(lines[i]);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      // Continuar con la linea anterior.
    }
  }
  return null;
}

function run(script, args = [], input = null) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      POWERSHELL,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, ...args],
      { windowsHide: true }
    );

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill(); } catch { /* ignorar */ }
    }, TIMEOUT_MS);

    child.stdout.on('data', chunk => {
      stdout += chunk.toString();
      if (stdout.length > MAX_OUTPUT_BYTES) {
        try { child.kill(); } catch { /* ignorar */ }
      }
    });

    child.stderr.on('data', chunk => {
      stderr += chunk.toString();
    });

    child.on('error', err => {
      settle(reject, new Error(`No se pudo ejecutar PowerShell: ${err.message}`));
    });

    child.on('close', code => {
      const payload = parsePayload(stdout);

      if (payload && payload.error) {
        return settle(reject, new Error(payload.error));
      }

      if (timedOut) {
        return settle(reject, new Error(`Tiempo de espera agotado (${TIMEOUT_MS} ms) al comunicarse con el sensor de huellas.`));
      }

      if (stdout.length > MAX_OUTPUT_BYTES) {
        return settle(reject, new Error('La salida del SDK de huellas excedio el tamano permitido.'));
      }

      if (code !== 0) {
        const detail = String(stderr || '').trim()
          || String(stdout || '').trim().slice(0, 500)
          || `El SDK finalizo con codigo ${code}.`;
        return settle(reject, new Error(detail));
      }

      if (!payload) {
        const raw = String(stdout || '').trim().slice(0, 500);
        return settle(reject, new Error(`Salida invalida del SDK de huellas: ${raw || 'sin contenido'}`));
      }

      return settle(resolve, payload);
    });

    child.stdin.on('error', () => { /* el proceso pudo cerrar stdin */ });
    if (input !== null && input !== undefined) {
      child.stdin.end(input);
    } else {
      child.stdin.end();
    }
  });
}

async function capture() {
  return run(CAPTURE_SCRIPT);
}

async function verify(templateBase64) {
  return run(VERIFY_SCRIPT, ['-TemplateBase64', templateBase64]);
}

/**
 * Captura una huella una sola vez y la compara contra el lote de plantillas
 * activas. Devuelve solo el identificador de la plantilla y del trabajador;
 * nunca devuelve la plantilla biométrica.
 */
async function identify(templates, options = {}) {
  const threshold = Number(options.threshold ?? process.env.ZKFP_MATCH_THRESHOLD) || 100;
  const margin = Number(options.margin ?? process.env.ZKFP_MATCH_MARGIN) || 20;

  const safeTemplates = (Array.isArray(templates) ? templates : []).map(t => ({
    id: t.id,
    worker_id: t.worker_id,
    template_base64: t.template_base64
  }));

  const payload = JSON.stringify({
    templates: safeTemplates,
    min_score: threshold,
    margin
  });

  return run(IDENTIFY_SCRIPT, [], payload);
}

module.exports = { capture, verify, identify };
