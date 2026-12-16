// backend/services/instance.service.js
// Identidad de instancia/proceso y referencia del proyecto Supabase para diagnóstico
// de sincronización entre múltiples servidores, contenedores o laptops.

const crypto = require('crypto');
const os = require('os');
const path = require('path');

const PROCESS_STARTED_AT = new Date().toISOString();
const INSTANCE_ID = String(process.env.BACKEND_INSTANCE_ID || crypto.randomUUID());

function getSupabaseProjectRef() {
  const rawUrl = process.env.SUPABASE_URL || process.env.SUPABASE_SGBT_URL || '';
  if (!rawUrl) return null;
  try {
    const hostname = new URL(rawUrl).hostname;
    return hostname.split('.')[0] || null;
  } catch (e) {
    return null;
  }
}

function getInstanceInfo(dbPath) {
  const resolvedPath = dbPath ? path.resolve(String(dbPath)) : null;
  return {
    id: INSTANCE_ID,
    hostname: os.hostname(),
    pid: process.pid,
    started_at: PROCESS_STARTED_AT,
    db_file: resolvedPath ? path.basename(resolvedPath) : null,
    db_path_hash: resolvedPath
      ? crypto.createHash('sha256').update(resolvedPath).digest('hex').slice(0, 12)
      : null,
    supabase_project_ref: getSupabaseProjectRef()
  };
}

module.exports = {
  INSTANCE_ID,
  getInstanceInfo,
  getSupabaseProjectRef
};
