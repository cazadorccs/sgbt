# Manual del Operador — SGBT MIPPCI

## 1. Acceso

Abrir `/operador` en la laptop de mesa. El ingreso se realiza con la cédula del operador autorizado en `operadores_puesto_autorizados`.

## 2. Flujo de entrega

1. Ingresar la cédula del trabajador.
2. El sistema consulta la jornada activa, el padrón y las asignaciones pendientes.
3. Verificar nombre, cédula y departamento.
4. Pulsar **Aprobar y descontar**.
5. El backend:
   - Valida que existan entitlements `pending` de la jornada activa.
   - Deduplica por combo.
   - Registra una fila en `deliveries` por cada combo.
   - Marca las asignaciones como `claimed`.
   - Respalda en Supabase con `persistDeliveries` incluyendo fecha, jornada, sede y operador.

## 3. Reglas importantes

- Solo se entregan derechos de la jornada activa.
- Un trabajador sin combos pendientes recibe rechazo (`400`).
- Un intento duplicado es bloqueado por el índice único anti-fraude.
- La entrega local se confirma aunque el respaldo cloud tarde; el mensaje/estado permite diagnosticar `cloud_persisted`.

## 4. Modo offline

- Si se pierde la conexión, el PWA encola la entrega en IndexedDB.
- Al reconectar, la cola se envía a `/api/v1/operador/sync-batch`.
- El servidor procesa el lote y evita duplicados si la entrega ya fue registrada.
- El paquete offline del padrón se descarga desde `/api/v1/operador/pack-offline`.

## 5. Verificación en administración

La consola `/coseg` consulta `/api/v1/manual-dispatch/today-summary`, hidrata entregas remotas y actualiza los contadores. Si aparece un aviso de sincronización pendiente, ver [`MANUAL_SOPORTE.md`](MANUAL_SOPORTE.md).
