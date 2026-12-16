# Índice de Documentación — SGBT MIPPCI

Este documento es el mapa de entrada del paquete documental de entrega. La documentación se organiza en cuatro roles para evitar duplicaciones: **Constitución**, **Mapa**, **Estado** e **Historia**.

## Acceso rápido

- Centro documental HTML: [`docs/index.html`](index.html)
- Centro de diagramas interactivo: [`docs/diagrams/index.html`](diagrams/index.html)
- Contrato API OpenAPI 3.1: [`docs/openapi.yaml`](openapi.yaml) / Swagger UI `/api/v1/docs`
- Diccionario de datos: [`docs/07_DICCIONARIO_DE_DATOS.md`](07_DICCIONARIO_DE_DATOS.md)
- Esquema y modelo relacional: [`docs/03_ESQUEMA_BASE_DATOS_Y_MODELO.md`](03_ESQUEMA_BASE_DATOS_Y_MODELO.md)
- Decisiones de arquitectura: [`docs/adr/README.md`](adr/README.md)

## Mapa documental

| Rol | Documento canónico | Propósito |
| :--- | :--- | :--- |
| Constitución | `README.md`, `AGENTS.md`/reglas del repositorio, `docs/05_GUIA_SEGURIDAD_Y_PERMISOS.md` | Reglas técnicas, seguridad y criterios de operación. |
| Mapa | `docs/INDICE_DOCUMENTACION.md`, `docs/02_ARQUITECTURA_Y_FLUJO_USUARIO.md`, `docs/03_ESQUEMA_BASE_DATOS_Y_MODELO.md`, `docs/diagrams/` | Qué existe, dónde vive y cómo se relaciona. |
| Estado | `docs/INDICE_DOCUMENTACION.md` (sección Estado actual), `docs/manuals/MANUAL_SOPORTE.md` | Salud, riesgos, bloqueos y diagnóstico operativo. |
| Historia | `docs/adr/`, commits de Git y `docs/11_BITACORA_AUDITORIA_Y_PROMPTS_SDD.md` | Decisiones y cambios relevantes. |

## Diagramas Archify de entrega

| Diagrama | Tipo | HTML interactivo | Especificación JSON | Fuente principal |
| :--- | :--- | :--- | :--- | :--- |
| Arquitectura general SGBT | `architecture` | [arquitectura-general.html](diagrams/arquitectura-general.html) | [arquitectura-general.json](diagrams/arquitectura-general.json) | `backend/server.js`, `backend/routes/index.js`, `backend/db.js`, servicios de sincronización |
| Flujo de entrega del operador | `workflow` | [flujo-entrega-operador.html](diagrams/flujo-entrega-operador.html) | [flujo-entrega-operador.json](diagrams/flujo-entrega-operador.json) | `backend/controllers/operador.controller.js`, `public/operador.html` |
| Sincronización multinodo | `sequence` | [sincronizacion-multinodo.html](diagrams/sincronizacion-multinodo.html) | [sincronizacion-multinodo.json](diagrams/sincronizacion-multinodo.json) | `backend/services/delivery_hydration.service.js`, `backend/services/cloud_sync.service.js`, `manual_dispatch.controller.js` |
| Ciclo de vida de la entrega | `lifecycle` | [ciclo-vida-entrega.html](diagrams/ciclo-vida-entrega.html) | [ciclo-vida-entrega.json](diagrams/ciclo-vida-entrega.json) | `operador.controller.js`, `payroll.controller.js`, `db.js`, `campaigns.controller.js` |

Diagramas disponibles en el mismo centro: C4 de contenedores, user journey con passkeys y distribución móvil PWA/TWA.

## Diagramas de base de datos (DER)

| Nivel | Diagrama | Archivo HTML | Especificación JSON | Propósito |
| :--- | :--- | :--- | :--- | :--- |
| **Conceptual** | DER conceptual — “qué existe” | [modelo-conceptual-erd.html](diagrams/modelo-conceptual-erd.html) | [modelo-conceptual-erd.json](diagrams/modelo-conceptual-erd.json) | Entidades y relaciones de alto nivel sin tipos de datos ni detalles técnicos. |
| **Lógico** | DER lógico — “cómo se organiza” | [modelo-logico-erd.html](diagrams/modelo-logico-erd.html) | [modelo-logico-erd.json](diagrams/modelo-logico-erd.json) | Tablas lógicas, columnas principales, PK/FK y cardinalidades 1:1, 1:N y N:M. |
| **Físico** | DER físico — 29 tablas SQLite/Supabase | [modelo-datos-erd.html](diagrams/modelo-datos-erd.html) | [modelo-datos-erd.json](diagrams/modelo-datos-erd.json) | Tipos SQL exactos, índices, restricciones, trigger y dominios de persistencia. |

### ¿Cómo leer un diagrama de base de datos?

- **Entidades / tablas:** objetos o conceptos del sistema (`workers`, `combos`, `delivery_campaigns`, `deliveries`).
- **PK (clave primaria):** identificador único de cada fila (`workers.id`, `combos.id`).
- **FK (clave foránea):** referencia a otra tabla para mantener integridad referencial (`deliveries.worker_id → workers.id`, `deliveries.entitlement_id → daily_entitlements.id`).
- **Cardinalidad:**
  - **1:1** — una fila con una sola fila.
  - **1:N** — una fila con muchas filas (`departments 1:N workers`).
  - **N:M** — muchas filas con muchas filas mediante tabla puente (`delivery_campaigns N:M combos` vía `campaign_combos`).
- **Notación Crow’s Foot / pata de gallo:** `|` uno, `O` cero u opcional, `<` muchos. El lado con la pata de gallo marca el extremo “muchos”.

## Manuales de entrega

| Manual | Contenido |
| :--- | :--- |
| [Manual de instalación](manuals/MANUAL_INSTALACION.md) | Requisitos, variables de entorno, base de datos, migraciones, Supabase y arranque. |
| [Manual del administrador](manuals/MANUAL_ADMINISTRADOR.md) | Trabajadores, combos, jornadas, padrón Excel, reportes y actas. |
| [Manual del operador](manuals/MANUAL_OPERADOR.md) | Login, búsqueda por cédula, aprobación de entrega, contingencia offline y sincronización. |
| [Manual de soporte](manuals/MANUAL_SOPORTE.md) | Diagnóstico de contadores, caché PWA, sincronización multinodo, logs y recuperación segura. |
| [Manual de seguridad](manuals/MANUAL_SEGURIDAD.md) | Roles, passkeys, MFA, NFC, huella, idempotencia, auditoría y secretos. |
| [Acta de aceptación de entrega](ACEPTACION_ENTREGA.md) | Criterios funcionales, técnicos y checklist de verificación para firma. |

## Estado actual

- Motor de persistencia: SQLite local (`better-sqlite3`/`sql.js` WASM) con réplica/reconciliación hacia Supabase PostgreSQL.
- El backend expone `GET /api/v1/system/status` con `instance_id` y cabecera `X-SGBT-Instance` para diagnóstico multinodo.
- La importación de padrón usa exclusivamente `bd-dic.xlsx` o un Excel seleccionado desde el modal; `bd.xlsx` no se usa como fallback.
- Los padrones activos (`campaign_rosters` + `campaign_roster_members`) se sincronizan a Supabase mediante el almacén `__SYSTEM_ROSTERS_STORE__`.
- El reinicio destructivo de entregas permanece bloqueado salvo configuración explícita de `ALLOW_DESTRUCTIVE_DELIVERY_RESET=true` y secreto válido.
- El resumen de `/coseg` expone `cloud_sync_ok` y `cloud_sync_warning`; ante fallo de hidratación remota se muestra aviso y se reintenta.

## Historia reciente

- Migración a arquitectura modular Express + SQLite/Supabase y sincronización offline-first.
- Incorporación de selección múltiple de combos por jornada y gestión directa desde el cronograma.
- Hidratación robusta de entitlements y entregas con resolución por clave natural.
- Sincronización del padrón activo a Supabase para consistencia multinodo.
- Adopción de Archify para diagramas interactivos verificados contra el código fuente.
