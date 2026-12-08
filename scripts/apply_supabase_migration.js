// Aplica de forma idempotente la migración aditiva de Supabase.
// No borra, actualiza ni rellena entregas existentes.

require('dotenv').config({ quiet: true });

const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

const MIGRATION_PATH = path.join(
  __dirname,
  '..',
  'backend',
  'supabase_migrations',
  '2026_12_07_add_campaign_id.sql'
);
const ADVISORY_LOCK_NAME = 'sgbt:add_campaign_id_v1';
const REQUIRED_COLUMNS = [
  ['daily_entitlements', 'campaign_id'],
  ['deliveries', 'campaign_id']
];

function splitSqlStatements(sql) {
  return sql
    .split(/\r?\n/)
    .filter(line => !/^\s*--/.test(line))
    .join('\n')
    .split(';')
    .map(statement => statement.trim())
    .filter(Boolean);
}

async function getDeliveryCount(client) {
  const result = await client.query('SELECT COUNT(*)::bigint AS count FROM public.deliveries');
  return Number(result.rows[0].count);
}

async function getCampaignColumns(client) {
  const result = await client.query(`
    SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name IN ('daily_entitlements', 'deliveries')
      AND column_name = 'campaign_id'
    ORDER BY table_name
  `);
  return result.rows;
}

async function getEnumValues(client) {
  const exists = await client.query("SELECT to_regtype('public.verification_method_enum') AS type_name");
  if (!exists.rows[0].type_name) return null;
  const result = await client.query(`
    SELECT e.enumlabel AS value
    FROM pg_type t
    JOIN pg_enum e ON e.enumtypid = t.oid
    WHERE t.typname = 'verification_method_enum'
    ORDER BY e.enumsortorder
  `);
  return result.rows.map(row => row.value);
}

function stripSslQuery(rawValue) {
  const parsed = new URL(rawValue);
  parsed.searchParams.delete('sslmode');
  parsed.searchParams.delete('ssl');
  return parsed.toString();
}

function resolveDatabaseUrl() {
  const candidates = [
    ['POSTGRES_URL_NON_POOLING', process.env.POSTGRES_URL_NON_POOLING],
    ['DATABASE_URL', process.env.DATABASE_URL],
    ['POSTGRES_URL', process.env.POSTGRES_URL]
  ];

  for (const [source, rawValue] of candidates) {
    const value = String(rawValue || '').trim();
    if (!value) continue;
    if (!/^postgres(?:ql)?:\/\//i.test(value)) {
      throw new Error(
        `${source} debe ser una cadena PostgreSQL (postgresql://...), no la URL REST de Supabase (https://...).`
      );
    }
    return { source, value: stripSslQuery(value) };
  }

  throw new Error(
    'No hay una cadena PostgreSQL disponible. Define DATABASE_URL o POSTGRES_URL_NON_POOLING en el .env.'
  );
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const resolvedDatabaseUrl = resolveDatabaseUrl();
  const databaseUrl = resolvedDatabaseUrl.value;

  const sql = fs.readFileSync(MIGRATION_PATH, 'utf8');
  const statements = splitSqlStatements(sql);
  if (statements.length === 0) throw new Error('La migración está vacía.');

  const client = new Client({
    connectionString: databaseUrl,
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 15000
  });

  try {
    await client.connect();
    const identity = await client.query(
      'SELECT current_database() AS database, current_user AS db_user'
    );
    const beforeCount = await getDeliveryCount(client);
    const beforeColumns = await getCampaignColumns(client);
    const beforeEnumValues = await getEnumValues(client);

    console.log(JSON.stringify({
      mode: dryRun ? 'dry-run' : 'apply',
      connectionSource: resolvedDatabaseUrl.source,
      database: identity.rows[0].database,
      user: identity.rows[0].db_user,
      deliveriesBefore: beforeCount,
      campaignColumnsBefore: beforeColumns,
      hasFingerprintEnum: beforeEnumValues ? beforeEnumValues.includes('fingerprint_zk4500') : null,
      statementsToRun: statements.length
    }, null, 2));

    if (dryRun) {
      console.log('Dry-run completado. No se modificó el esquema ni los datos.');
      return;
    }

    await client.query('SELECT pg_advisory_lock(hashtext($1))', [ADVISORY_LOCK_NAME]);
    try {
      for (const statement of statements) {
        await client.query(statement);
      }

      const afterCount = await getDeliveryCount(client);
      const afterColumns = await getCampaignColumns(client);
      const afterEnumValues = await getEnumValues(client);

      if (afterCount !== beforeCount) {
        throw new Error(
          'El conteo de entregas cambió durante la migración. Revisa el estado del esquema antes de continuar.'
        );
      }

      const missingColumns = REQUIRED_COLUMNS.filter(([table, column]) =>
        !afterColumns.some(row => row.table_name === table && row.column_name === column)
      );
      if (missingColumns.length > 0) {
        throw new Error(`Faltan columnas después de la migración: ${JSON.stringify(missingColumns)}`);
      }

      console.log(JSON.stringify({
        mode: 'applied',
        database: identity.rows[0].database,
        deliveriesBefore: beforeCount,
        deliveriesAfter: afterCount,
        campaignColumns: afterColumns,
        hasFingerprintEnum: afterEnumValues ? afterEnumValues.includes('fingerprint_zk4500') : null,
        dataRowsChanged: 0
      }, null, 2));
    } finally {
      await client.query('SELECT pg_advisory_unlock(hashtext($1))', [ADVISORY_LOCK_NAME]).catch(() => {});
    }
  } finally {
    await client.end().catch(() => {});
  }
}

main().catch(error => {
  console.error(`[SUPABASE MIGRATION ERROR] ${error.message}`);
  process.exitCode = 1;
});
