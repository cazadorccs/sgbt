-- migrations/005_fix_deliveries_timezone_2026_12_16.sql
-- Corrección puntual de la jornada del 16/12/2026:
-- el reloj del servidor de producción estaba adelantado 4 horas.
-- Se ajustan únicamente las entregas del lote afectado (rango UTC observado:
-- 2026-12-16 20:00:00 a 2026-12-17 04:00:00) y se conserva el formato ISO UTC.

UPDATE deliveries
SET delivered_at = strftime('%Y-%m-%dT%H:%M:%f+00:00', delivered_at, '-4 hours'),
    synced_at = CASE
      WHEN synced_at IS NOT NULL AND TRIM(synced_at) <> ''
        THEN strftime('%Y-%m-%dT%H:%M:%f+00:00', synced_at, '-4 hours')
      ELSE synced_at
    END
WHERE datetime(delivered_at) >= '2026-12-16 20:00:00'
  AND datetime(delivered_at) < '2026-12-17 04:00:00';
