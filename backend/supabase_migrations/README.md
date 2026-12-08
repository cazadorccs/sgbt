# Supabase migrations

Apply these SQL files manually through the Supabase SQL Editor after taking a
project backup, or use the idempotent migration runner from an environment
where `DATABASE_URL` or `POSTGRES_URL_NON_POOLING` points to the Supabase
Postgres database:

```bash
npm run db:supabase:migrate:dry   # revisa conexión, columnas y entregas
npm run db:supabase:migrate       # aplica solo DDL aditivo
```

The runner compares the delivery count before and after the migration and
aborts if it changes. These files are separate from the SQLite migrations in
`/migrations` and are **not** executed by application startup.

`2026_12_07_add_campaign_id.sql` is additive:

- Adds nullable `campaign_id` columns to `daily_entitlements` and `deliveries`.
- Adds indexes and the `fingerprint_zk4500` verification method.
- Does not update, delete, or backfill existing delivery records.

Historical rows remain unchanged and continue to be counted by the campaign
date-window fallback. Set `SUPABASE_FINGERPRINT_ENUM_ENABLED=true` only after
the enum migration has been applied successfully.
