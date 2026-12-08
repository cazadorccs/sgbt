require('dotenv').config({ quiet: true });

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const { encryptFingerprintTemplate, ENCRYPTED_PREFIX } = require('../backend/services/fingerprint_crypto.service');

async function main() {
  const apply = process.argv.includes('--apply');
  const backupArg = process.argv.find(arg => arg.startsWith('--backup='));
  const dbPath = process.env.SGBT_DB_PATH
    ? path.resolve(process.env.SGBT_DB_PATH)
    : path.join(__dirname, '..', 'backend', 'combos_platform.sqlite');
  const key = process.env.FINGERPRINT_TEMPLATE_ENCRYPTION_KEY;

  if (!fs.existsSync(dbPath)) {
    throw new Error(`Local SQLite database not found: ${dbPath}`);
  }
  if (apply && !key) {
    throw new Error('Set FINGERPRINT_TEMPLATE_ENCRYPTION_KEY before applying this migration.');
  }
  if (apply && !backupArg) {
    throw new Error('Applying requires --backup=<secure-backup-path> so the original database is preserved.');
  }

  const db = new Database(dbPath);
  try {
    const pending = db.prepare(`
      SELECT id, template_base64
      FROM fingerprint_templates
      WHERE template_base64 NOT LIKE ?
    `).all(`${ENCRYPTED_PREFIX}%`);

    if (!apply) {
      console.log(JSON.stringify({
        mode: 'dry-run',
        plaintextTemplates: pending.length,
        database: path.basename(dbPath),
        changed: false
      }));
      return;
    }

    const backupPath = path.resolve(backupArg.slice('--backup='.length));
    if (path.resolve(dbPath) === backupPath || fs.existsSync(backupPath)) {
      throw new Error('Choose a new backup path distinct from the database file.');
    }

    await db.backup(backupPath);

    const updateTemplate = db.prepare(
      'UPDATE fingerprint_templates SET template_base64 = ? WHERE id = ? AND template_base64 = ?'
    );
    const migrateTransaction = db.transaction(rows => {
      let updated = 0;
      for (const row of rows) {
        const encrypted = encryptFingerprintTemplate(row.template_base64, key);
        updated += updateTemplate.run(encrypted, row.id, row.template_base64).changes;
      }
      return updated;
    });

    const updated = migrateTransaction(pending);
    console.log(JSON.stringify({
      mode: 'applied',
      plaintextTemplatesFound: pending.length,
      encryptedTemplates: updated,
      backupCreated: true,
      changedDeliveryRows: 0
    }));
  } finally {
    db.close();
  }
}

main().catch(error => {
  console.error(`[FINGERPRINT MIGRATION ERROR] ${error.message}`);
  process.exitCode = 1;
});
