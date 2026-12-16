# Acta de Aceptación y Checklist de Entrega — SGBT MIPPCI

## 1. Información de la entrega

- Sistema: SGBT — Plataforma de Gestión de Beneficios a Trabajadores (MIPPCI)
- Repositorio: `https://github.com/cazadorccs/sgbt.git`
- Fecha de verificación: ____________________
- Responsable técnico: ____________________
- Responsable institucional: ____________________

## 2. Alcance verificado

| Área | Criterio | Evidencia | Estado |
| :--- | :--- | :--- | :---: |
| Arquitectura | Backend Express modular, SQLite local y Supabase configurados | Diagrama `arquitectura-general.html`, `/api/v1/system/status` | ☐ |
| Flujo operador | Búsqueda por cédula y aprobación de entrega registradas | Prueba funcional + `flujo-entrega-operador.html` | ☐ |
| Sincronización | Entregas visibles en otra instancia / `/coseg` | Prueba multinodo + `sincronizacion-multinodo.html` | ☐ |
| Ciclo de entrega | Asignación pasa de `pending` a `claimed` y se bloquea duplicado | Prueba funcional + `ciclo-vida-entrega.html` | ☐ |
| Padrón Excel | Auditoría e importación usan `bd-dic.xlsx` o archivo seleccionado | Modal + respuesta `/payroll/root-file/audit` | ☐ |
| Padrón en jornada | Tarjeta muestra padrón cargado y nómina igual al total aprobado | `/manual-dispatch/jornadas-summary` con `roster_loaded: true` | ☐ |
| Seguridad | Roles, RBAC, sesión, passkeys y protecciones activas | `MANUAL_SEGURIDAD.md`, pruebas de seguridad | ☐ |
| Operación destructiva | Reinicio protegido sin autorización explícita | Respuesta `DELIVERY_RESET_DISABLED` | ☐ |
| Documentación | Hub, manuales y diagramas accesibles desde panel | Subpestaña **📚 Documentación** y `docs/index.html` | ☐ |

## 3. Pruebas mínimas recomendadas

1. Iniciar sesión administrativa en `/coseg`.
2. Registrar una entrega de prueba desde `/operador`.
3. Verificar incremento de contadores en `/coseg`.
4. Verificar entrega desde una segunda instancia/navegador.
5. Auditar e importar `bd-dic.xlsx` desde el modal, resolviendo duplicados.
6. Confirmar que la tarjeta muestra el padrón activo y no el conteo del directorio.
7. Verificar `GET /api/v1/system/status` y cabecera `X-SGBT-Instance`.
8. Confirmar que el reinicio destructivo permanece bloqueado.

## 4. Observaciones

______________________________________________________________________

______________________________________________________________________

## 5. Firmas

| Rol | Nombre | Firma | Fecha |
| :--- | :--- | :--- | :--- |
| Responsable técnico | | | |
| Responsable institucional | | | |
| Testigo / Auditoría | | | |
