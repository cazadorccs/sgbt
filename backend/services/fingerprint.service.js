const { execFile } = require('child_process');
const path = require('path');

const CAPTURE_SCRIPT = path.join(__dirname, '..', '..', 'scripts', 'zkfp_capture.ps1');
const VERIFY_SCRIPT = path.join(__dirname, '..', '..', 'scripts', 'zkfp_verify.ps1');

function run(script, args = []) {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, ...args], { maxBuffer: 1024 * 1024 * 10 }, (err, stdout) => {
      if (err) return reject(err);
      try { resolve(JSON.parse(stdout.trim())); } catch (e) { reject(new Error('Invalid output: ' + stdout)); }
    });
  });
}

async function capture() { return run(CAPTURE_SCRIPT); }
async function verify(templateBase64) { return run(VERIFY_SCRIPT, ['-TemplateBase64', templateBase64]); }

module.exports = { capture, verify };