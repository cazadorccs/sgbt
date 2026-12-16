# Manual de Soporte y Runbook — SGBT MIPPCI

## 1. Diagnóstico rápido

### Verificar instancia y conectividad

```http
GET /api/v1/system/status
```

Revisar:

- `status`
- `instance_id`
- `instance`
- `supabase_configured`
- `supabase_details.connected`
- cabecera de respuesta `X-SGBT-Instance`

Si `instance_id` está vacío en la respuesta, el servidor está ejecutando una versión anterior al despliegue actual.

## 2. Problemas frecuentes

### A. /coseg muestra 1370 en vez de 1360

1. Confirmar que el navegador usa `manual_dispatch.js?v=4.8` o superior.
2. Limpiar Service Worker y caché del sitio:
   - DevTools → Application → Service Workers → Unregister.
   - Storage → Clear site data.
   - Recargar con `Ctrl+Shift+R`.
3. Confirmar respuesta de `/api/v1/manual-dispatch/jornadas-summary`:
   - `roster_loaded: true`
   - `roster_version`
   - `total_eligible` igual al total del padrón (ej. 1360).
4. Verificar en Supabase el almacén `c0000000-ca11-4000-8000-000000000005` (`__SYSTEM_ROSTERS_STORE__`).
5. El backend hidrata el roster automáticamente desde ese almacén en `syncCampaignsFromCloud` y en `today-summary`.

### B. Aviso “Contadores pendientes de sincronizar”

Significa que `today-summary` no pudo completar la consulta/hidratación con Supabase y devolvió `cloud_sync_warning`.

- Revisar conectividad del servidor hacia Supabase.
- Revisar logs `[SUMMARY CLOUD SYNC WARN]`, `[SUMMARY CLOUD HYDRATION WARN]`.
- Confirmar que la consulta de `deliveries` no supera el timeout o el límite de páginas.
- El frontend reintenta automáticamente a los 3 segundos y cada 5 segundos.
- No ejecutar reinicio destructivo como medida de sincronización.

### C. Entrega no aparece en otra laptop o en /coseg

1. Confirmar que `/operador/deliver` respondió `200` y `cloud_persisted: true`.
2. Verificar en Supabase la fila en `deliveries` por `campaign_id` o fecha.
3. Verificar en `daily_entitlements` el estado `claimed` y el `valid_date`.
4. El monitor hidrata entitlements remotos faltantes y resuelve asignaciones por ID o clave natural (`worker_id`, `combo_id`, `valid_date`, `campaign_id`).

### D. Modal de auditoría lee archivo incorrecto

- El backend usa exclusivamente `bd-dic.xlsx` o el archivo seleccionado en el modal.
- No hay fallback a `bd.xlsx`.
- Archivos permitidos: `.xlsx` o `.xls`; tamaño máximo 15 MB.

### E. Error “El reinicio destructivo de entregas está deshabilitado”

Es una protección intencional. Requiere autorización explícita (`ALLOW_DESTRUCTIVE_DELIVERY_RESET=true`, secreto válido y entorno permitido). No habilitar en producción sin respaldo/ventana aprobada.

## 3. Logs y auditoría

- Logs de actividad en `system_activity_logs` y `backend/logs/activity.log`.
- Eventos SSE en vivo para paneles conectados.
- Tabla `outbox_events` para reintentos de persistencia.
- El estado de instancia permite detectar si distintas laptops están golpeando nodos distintos.

## 4. Recuperación segura

1. No borrar entregas ni reiniciar la base como primera acción.
2. Hacer respaldo de SQLite y/o consultar Supabase.
3. Verificar estados en `daily_entitlements` y `deliveries`.
4. Si se requiere intervención destructiva, documentar autorización y ejecutar en ventana controlada.
