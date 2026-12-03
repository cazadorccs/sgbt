const { execFile } = require('child_process');
const path = require('path');

const CAPTURE_SCRIPT = path.join(__dirname, '..', '..', 'scripts', 'zkfp_capture.ps1');
const VERIFY_SCRIPT = path.join(__dirname, '..', '..', 'scripts', 'zkfp_verify.ps1');
const POWERSHELL = process.env.ZKFP_POWERSHELL || 'powershell.exe';
const TIMEOUT_MS = Number(process.env.ZKFP_TIMEOUT_MS) || 45000;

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

function run(script, args = []) {
  return new Promise((resolve, reject) => {
    execFile(
      POWERSHELL,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, ...args],
      {
        maxBuffer: 10 * 1024 * 1024,
        timeout: TIMEOUT_MS,
        windowsHide: true
      },
      (err, stdout, stderr) => {
        const payload = parsePayload(stdout);

        if (payload && payload.error) {
          return reject(new Error(payload.error));
        }

        if (err) {
          if (err.killed) {
            return reject(new Error(`Tiempo de espera agotado (${TIMEOUT_MS} ms) al comunicarse con el sensor de huellas.`));
          }
          const detail = String(stderr || '').trim()
            || String(stdout || '').trim().slice(0, 500)
            || err.message;
          return reject(new Error(detail));
        }

        if (!payload) {
          const raw = String(stdout || '').trim().slice(0, 500);
          return reject(new Error(`Salida invalida del SDK de huellas: ${raw || 'sin contenido'}`));
        }

        return resolve(payload);
      }
    );
  });
}

async function capture() {
  return run(CAPTURE_SCRIPT);
}

async function verify(templateBase64) {
  return run(VERIFY_SCRIPT, ['-TemplateBase64', templateBase64]);
}

module.exports = { capture, verify };
