# Diccionario de Datos del Sistema
## Sistema de Gestión de Beneficios a Trabajadores (SGBT) — MIPPCI

> **Última regeneración:** 2026-12-16
> **Fuente de verdad:** `backend/db.js`, `migrations/001..004*.sql`, `backend/services/outbox.service.js`, `backend/services/logger.service.js`, `backend/middleware/idempotency.middleware.js`, `backend/migrator.js` y volcado real de `backend/combos_platform.sqlite` (29 tablas).
> **Motor:** SQLite (`better-sqlite3` / `sql.js` WASM) replicado hacia Supabase PostgreSQL (tablas de negocio principales). Las tablas marcadas como **[Local]** no se sincronizan con la nube.

---

## 1. Resumen de Entidades

| # | Tabla | Dominio | Propósito | Clave Primaria |
| :-: | :--- | :--- | :--- | :--- |
| 1 | `departments` | Identidad | Catálogo de direcciones generales, viceministerios y entes adscritos. | `id` |
| 2 | `workers` | Identidad | Padrón único de beneficiarios, operadores, supervisores y administradores. | `id` |
| 3 | `operadores_puesto_autorizados` | Identidad | Operadores autorizados en mesas de supervisión y despacho manual. **[Local]** | `id` |
| 4 | `passkey_credentials` | Seguridad | Credenciales biométricas FIDO2 / WebAuthn (ECDSA P-256) por trabajador. | `id` |
| 5 | `fingerprint_templates` | Seguridad | Plantillas de huella dactilar (lector ZK4500) asociadas a cada trabajador. | `id` |
| 6 | `nfc_cards` | Seguridad | Tarjetas físicas NFC/RFID de contingencia. | `id` |
| 7 | `user_mfa` | Seguridad | Factor de autenticación adicional (TOTP RFC 6238 y códigos de respaldo). | `worker_id` |
| 8 | `user_device_sessions` | Seguridad | Sesiones institucionales vinculadas a dispositivo (device-bound). | `id` |
| 9 | `login_security_tracker` | Seguridad | Control de intentos fallidos y bloqueo por fuerza bruta. | `id` |
| 10 | `device_locks` | Seguridad | Candado de hardware por dispositivo para evitar préstamo de teléfonos. | `id` |
| 11 | `revoked_tokens` | Seguridad | Lista negra de JWT revocados (logout/revocación). | `jti` |
| 12 | `push_subscriptions` | Notificaciones | Suscripciones Web Push (VAPID / Service Worker). | `id` |
| 13 | `idempotency_keys` | Infraestructura | Almacén de respuestas idempotentes para peticiones HTTP con `Idempotency-Key`. **[Local]** | `key` |
| 14 | `combos` | Beneficios | Catálogo de combos alimenticios e insumos institucionales. | `id` |
| 15 | `distribution_points` | Beneficios | Puntos físicos de distribución (sedes, depósitos, comedores). | `id` |
| 16 | `delivery_campaigns` | Beneficios | Jornadas planificadas de entrega. | `id` |
| 17 | `campaign_combos` | Beneficios | Unión multi-combo por jornada, con sede opcional por combo. | `(campaign_id, combo_id)` |
| 18 | `campaign_rosters` | Beneficios | Padrón institucional versionado por jornada. | `id` |
| 19 | `campaign_roster_members` | Beneficios | Snapshot de beneficiarios que integran un padrón. | `(roster_id, worker_id)` |
| 20 | `daily_entitlements` | Beneficios | Asignaciones individuales de retiro emitidas por beneficiario. | `id` |
| 21 | `deliveries` | Beneficios | Registro inmutable de entregas físicas efectuadas. | `id` |
| 22 | `department_batch_orders` | Operación | Órdenes de despacho por lote a delegados autorizados. | `id` |
| 23 | `ministerial_actas` | Operación | Actas digitales de cierre y auditoría con sello criptográfico. | `id` |
| 24 | `system_notifications` | Operación | Notificaciones in-app dirigidas al personal y operadores. | `id` |
| 25 | `payroll_sync_logs` | Operación | Bitácora de ingesta y carga de nómina desde archivos Excel. | `id` |
| 26 | `tenant_settings` | Operación | Configuración institucional de marca blanca y parámetros del tenant. | `id` |
| 27 | `outbox_events` | Infraestructura | Patrón Transactional Outbox para sincronización SQLite → Supabase. **[Local]** | `id` |
| 28 | `system_activity_logs` | Auditoría | Bitácora forense de actividad, escaneo QR y peticiones HTTP. **[Local]** | `id` |
| 29 | `schema_migrations` | Infraestructura | Control de migraciones SQL aplicadas y checksum SHA-256. **[Local]** | `version` |

---

## 2. Convenciones de Tipos y Campos Comunes

| Convención | Significado |
| :--- | :--- |
| `TEXT` (UUID) | Identificador único generado con `crypto.randomUUID()`. |
| `TEXT` (ISO-8601) | Fecha/hora UTC en formato `YYYY-MM-DD` o `YYYY-MM-DDTHH:MM:SS`. |
| `TEXT` (JSON) | Cadena JSON serializada. |
| `INTEGER` (booleano) | `1` = verdadero, `0` = falso. |
| `CURRENT_TIMESTAMP` | Marca de tiempo UTC asignada por SQLite al insertar/actualizar. |
| **[Local]** | Tabla que permanece solo en la base local y no se hidrata/sincroniza con Supabase Cloud. |

---

## 3. Especificación Detallada de Tablas

### 3.1 Identidad y Organización

#### Tabla: `departments`
Catálogo de direcciones generales, viceministerios y entes adscritos.

| Columna | Tipo | Nulo | Default | Descripción y Reglas de Negocio |
| :--- | :--- | :---: | :--- | :--- |
| `id` | TEXT (UUID) | No | — | PK. Identificador único del departamento. |
| `code` | TEXT | No | — | Código institucional único (ej. `DGTIC`, `RRHH`, `VTV`). `UNIQUE`. |
| `name` | TEXT | No | — | Denominación de la dirección general u organismo. |
| `cost_center` | TEXT | Sí | `NULL` | Centro de costos contable. |
| `created_at` | TEXT | Sí | `CURRENT_TIMESTAMP` | Fecha/hora de creación del registro. |

#### Tabla: `workers`
Padrón unificado de beneficiarios, operadores, supervisores y administradores.

| Columna | Tipo | Nulo | Default | Descripción y Reglas de Negocio |
| :--- | :--- | :---: | :--- | :--- |
| `id` | TEXT (UUID) | No | — | PK. Identificador único del trabajador. |
| `document_id` | TEXT | No | — | Cédula de identidad única con prefijo (`V-12345678`). Índice único. |
| `full_name` | TEXT | No | — | Nombres y apellidos completos según cédula. |
| `email` | TEXT | No | — | Correo electrónico institucional. Índice único. |
| `department_id` | TEXT | Sí | `NULL` | FK → `departments(id)` (`ON DELETE SET NULL`). |
| `shift` | TEXT | No | `'jornada_continua'` | Turno laboral: `mañana`, `tarde`, `jornada_continua`. |
| `status` | TEXT | No | `'active'` | Condición laboral: `active`, `suspended`, `terminated`. |
| `worker_type` | TEXT | No | `'activo'` | Clasificación: `activo`, `jubilado`, `pensionado`, `contratado`. |
| `role` | TEXT | No | `'worker'` | Nivel de acceso: `worker`, `operator`, `supervisor`, `admin`. |
| `has_smartphone` | INTEGER | No | `1` | `1` si posee teléfono propio con biometría; `0` para contingencia. |
| `contingency_reason` | TEXT | Sí | `NULL` | Justificación administrativa en régimen asistido. |
| `phone_number` | TEXT | Sí | `NULL` | Teléfono celular de contacto para alertas institucionales. |
| `avatar_url` | TEXT | Sí | `NULL` | Fotografía o avatar del funcionario (Base64 o URL). |
| `created_at` | TEXT | Sí | `CURRENT_TIMESTAMP` | Fecha/hora de creación. |
| `updated_at` | TEXT | Sí | `CURRENT_TIMESTAMP` | Fecha/hora de última actualización. |
| `job_title` | TEXT | Sí | `''` | Cargo o denominación del puesto de trabajo. |
| `hire_date` | TEXT | Sí | `''` | Fecha de ingreso a la institución. |
| `enrollment_status` | TEXT | Sí | `'precargado'` | Estado de formalización: `precargado`, `registrado`. |
| `password_hash` | TEXT | Sí | `''` | Hash de la contraseña institucional. |
| `bound_device_id` | TEXT | Sí | `''` | Identificador de hardware del dispositivo vinculado formalmente. |
| `enrolled_at` | TEXT | Sí | `NULL` | Fecha/hora UTC de formalización del trabajador. |
| `admin_pin_hash` | TEXT | Sí | `''` | Hash del PIN administrativo de operación. |
| `ente` | TEXT | Sí | `'MIPPCI'` | Ente al que pertenece el trabajador (soporte multi-ente). |

**Índices:** `idx_workers_document_id` (`document_id`), `idx_workers_full_name` (`full_name`), `idx_workers_status` (`status`), `idx_workers_ente` (`ente`), `idx_workers_department` (`department_id`).

#### Tabla: `operadores_puesto_autorizados` **[Local]**
Operadores habilitados para iniciar sesión en supervisión y despacho manual (no sincroniza con Supabase).

| Columna | Tipo | Nulo | Default | Descripción y Reglas de Negocio |
| :--- | :--- | :---: | :--- | :--- |
| `id` | TEXT | No | — | PK. Identificador del registro local. |
| `document_id` | TEXT | No | — | Cédula del operador. `UNIQUE`. |
| `full_name` | TEXT | No | — | Nombre completo del operador. |
| `mesa` | TEXT | No | `''` | Mesa o puesto asignado (ej. `Mesa 1`). |
| `role` | TEXT | No | `'operator'` | Rol local: `operator`, `supervisor`. |
| `status` | TEXT | No | `'active'` | Estado: `active`, `inactive`. |
| `created_at` | TEXT | Sí | `CURRENT_TIMESTAMP` | Fecha/hora de registro. |

---

### 3.2 Credenciales y Seguridad

#### Tabla: `passkey_credentials`
Credenciales FIDO2 / WebAuthn (ECDSA P-256) de cada trabajador.

| Columna | Tipo | Nulo | Default | Descripción y Reglas de Negocio |
| :--- | :--- | :---: | :--- | :--- |
| `id` | TEXT (UUID) | No | — | PK. Identificador de la credencial. |
| `worker_id` | TEXT | No | — | FK → `workers(id)` (`ON DELETE CASCADE`). |
| `credential_id` | TEXT | No | — | Identificador WebAuthn (Base64URL) o `formalized_pwd_{worker_id}`. `UNIQUE`. |
| `public_key` | TEXT | No | — | Clave pública ECDSA P-256 (PEM) o hash de contraseña. |
| `sign_count` | INTEGER | No | `0` | Contador incremental anti-clonación. |
| `device_name` | TEXT | No | `'Dispositivo Móvil'` | Modelo del dispositivo o navegador vinculado. |
| `status` | TEXT | No | `'active'` | Estado: `active`, `revoked`. |
| `aaguid` | TEXT | Sí | `NULL` | Identificador de atestación del autenticador. |
| `enrolled_at` | TEXT | Sí | `CURRENT_TIMESTAMP` | Fecha/hora de emisión de la credencial. |
| `last_used_at` | TEXT | Sí | `NULL` | Fecha/hora de último uso. |

**Índice:** `idx_passkey_credentials_worker` (`worker_id`, `status`).

#### Tabla: `fingerprint_templates`
Plantillas de huella dactilar capturadas con lector ZK4500.

| Columna | Tipo | Nulo | Default | Descripción y Reglas de Negocio |
| :--- | :--- | :---: | :--- | :--- |
| `id` | TEXT (UUID) | No | — | PK. Identificador de la plantilla. |
| `worker_id` | TEXT | No | — | FK → `workers(id)` (`ON DELETE CASCADE`). |
| `template_base64` | TEXT | No | — | Plantilla dactilar serializada en Base64. |
| `finger_index` | INTEGER | No | `1` | Dedo registrado (1–10). Parte de `UNIQUE(worker_id, finger_index)`. |
| `quality_score` | INTEGER | Sí | `0` | Puntaje de calidad de captura (0–100). |
| `status` | TEXT | No | `'active'` | Estado: `active`, `revoked`. |
| `enrolled_at` | TEXT | Sí | `CURRENT_TIMESTAMP` | Fecha/hora de enrolamiento. |
| `last_used_at` | TEXT | Sí | `NULL` | Fecha/hora de último uso. |

#### Tabla: `nfc_cards`
Tarjetas físicas NFC/RFID para régimen de contingencia.

| Columna | Tipo | Nulo | Default | Descripción y Reglas de Negocio |
| :--- | :--- | :---: | :--- | :--- |
| `id` | TEXT (UUID) | No | — | PK. Identificador de la tarjeta. |
| `worker_id` | TEXT | No | — | FK → `workers(id)` (`ON DELETE CASCADE`). |
| `card_uid` | TEXT | No | — | UID único de fábrica del tag NFC. `UNIQUE`. |
| `status` | TEXT | No | `'active'` | Estado: `active`, `revoked`, `lost`. |
| `issued_by` | TEXT | Sí | `NULL` | FK → `workers(id)`. Operador o supervisor que asignó la tarjeta. |
| `issued_at` | TEXT | Sí | `CURRENT_TIMESTAMP` | Fecha de expedición. |
| `revoked_at` | TEXT | Sí | `NULL` | Fecha de revocación o anulación por extravío. |

**Índice:** `idx_nfc_cards_worker` (`worker_id`, `status`).

#### Tabla: `user_mfa`
Segundo factor de autenticación (TOTP RFC 6238 y códigos de respaldo).

| Columna | Tipo | Nulo | Default | Descripción y Reglas de Negocio |
| :--- | :--- | :---: | :--- | :--- |
| `worker_id` | TEXT | No | — | PK y FK → `workers(id)` (`ON DELETE CASCADE`). |
| `mfa_enabled` | INTEGER | No | `0` | `1` si el MFA está activo para el trabajador. |
| `totp_secret` | TEXT | Sí | `NULL` | Secreto TOTP del usuario. |
| `backup_codes` | TEXT (JSON) | Sí | `NULL` | Códigos de respaldo de un solo uso. |
| `enrolled_at` | TEXT | Sí | `NULL` | Fecha/hora de enrolamiento MFA. |
| `last_used_at` | TEXT | Sí | `NULL` | Fecha/hora de último uso. |

#### Tabla: `user_device_sessions`
Sesiones institucionales vinculadas a un dispositivo específico.

| Columna | Tipo | Nulo | Default | Descripción y Reglas de Negocio |
| :--- | :--- | :---: | :--- | :--- |
| `id` | TEXT (UUID) | No | — | PK. Identificador de la sesión. |
| `worker_id` | TEXT | No | — | FK → `workers(id)` (`ON DELETE CASCADE`). |
| `device_id` | TEXT | No | — | Identificador único del dispositivo. |
| `device_name` | TEXT | Sí | `NULL` | Nombre legible del dispositivo. |
| `ip_address` | TEXT | Sí | `NULL` | Dirección IP de origen de la sesión. |
| `user_agent` | TEXT | Sí | `NULL` | Navegador / cliente HTTP. |
| `is_active` | INTEGER | No | `1` | `1` si la sesión sigue vigente. |
| `created_at` | TEXT | Sí | `CURRENT_TIMESTAMP` | Fecha/hora de creación de la sesión. |
| `last_active_at` | TEXT | Sí | `CURRENT_TIMESTAMP` | Fecha/hora de última actividad. |
| `expires_at` | INTEGER | No | — | Expiración en epoch (segundos). |

**Índices:** `idx_device_sessions_worker` (`worker_id`, `is_active`), `idx_device_sessions_dev` (`device_id`, `is_active`).

#### Tabla: `login_security_tracker`
Control de intentos fallidos y bloqueo por fuerza bruta (account lockout).

| Columna | Tipo | Nulo | Default | Descripción y Reglas de Negocio |
| :--- | :--- | :---: | :--- | :--- |
| `id` | TEXT (UUID) | No | — | PK. Identificador del registro. |
| `identifier` | TEXT | No | — | Usuario, cédula o correo del intento. |
| `ip_address` | TEXT | No | — | Dirección IP de origen. |
| `failed_attempts` | INTEGER | No | `0` | Contador de intentos fallidos consecutivos. |
| `first_failed_at` | INTEGER | Sí | `NULL` | Epoch del primer fallo de la ventana. |
| `last_failed_at` | INTEGER | Sí | `NULL` | Epoch del último fallo. |
| `locked_until` | INTEGER | Sí | `0` | Epoch hasta el cual la cuenta está bloqueada (`0` = sin bloqueo). |

**Índice:** `idx_login_tracker_lookup` (`identifier`, `ip_address`).

#### Tabla: `device_locks`
Amarre de hardware por dispositivo para impedir el préstamo de teléfonos.

| Columna | Tipo | Nulo | Default | Descripción y Reglas de Negocio |
| :--- | :--- | :---: | :--- | :--- |
| `id` | TEXT (UUID) | No | — | PK. Identificador del candado. |
| `device_id` | TEXT | No | — | Identificador de hardware del dispositivo. |
| `worker_id` | TEXT | No | — | FK → `workers(id)` (`ON DELETE CASCADE`). |
| `valid_date` | TEXT | No | — | Fecha de validez del candado (`YYYY-MM-DD`). |
| `claim_key` | TEXT | No | — | Clave del reto/claim asociado al candado. |
| `status` | TEXT | No | `'active'` | Estado: `active`, `completed`, `released`. |
| `created_at` | TEXT | Sí | `CURRENT_TIMESTAMP` | Fecha/hora de creación. |
| `completed_at` | TEXT | Sí | `NULL` | Fecha/hora de finalización del retiro. |
| `released_at` | TEXT | Sí | `NULL` | Fecha/hora de liberación manual. |
| `released_by` | TEXT | Sí | `NULL` | FK → `workers(id)`. Supervisor que liberó el candado. |
| `release_reason` | TEXT | Sí | `NULL` | Motivo de la liberación (contingencia). |

**Índices:** `idx_device_locks_active` (`device_id`, `status`), `idx_device_locks_worker` (`worker_id`, `status`), `idx_device_locks_date` (`valid_date`, `status`).

#### Tabla: `revoked_tokens`
Lista negra de JWT revocados en logout o revocación explícita.

| Columna | Tipo | Nulo | Default | Descripción y Reglas de Negocio |
| :--- | :--- | :---: | :--- | :--- |
| `jti` | TEXT | No | — | PK. Identificador único del token (`jti` del JWT). |
| `revoked_at` | INTEGER | No | — | Epoch (segundos) de revocación. |
| `expires_at` | INTEGER | No | — | Epoch (segundos) de expiración original del token. |

**Índice:** `idx_revoked_tokens_exp` (`expires_at`).

#### Tabla: `push_subscriptions`
Suscripciones a Web Push (VAPID / Service Worker) para notificaciones en segundo plano.

| Columna | Tipo | Nulo | Default | Descripción y Reglas de Negocio |
| :--- | :--- | :---: | :--- | :--- |
| `id` | TEXT (UUID) | No | — | PK. Identificador de la suscripción. |
| `worker_id` | TEXT | Sí | `NULL` | FK → `workers(id)` (`ON DELETE CASCADE`). |
| `endpoint` | TEXT | No | — | URL única del Push Service (FCM, Mozilla, Apple). `UNIQUE`. |
| `p256dh` | TEXT | No | — | Clave pública de curva elíptica P-256 en Base64URL (RFC 8291). |
| `auth` | TEXT | No | — | Secreto de autenticación compartido de 16 bytes. |
| `user_agent` | TEXT | Sí | `NULL` | Información de navegador y plataforma cliente. |
| `created_at` | TEXT | Sí | `CURRENT_TIMESTAMP` | Fecha/hora de suscripción inicial. |
| `updated_at` | TEXT | Sí | `CURRENT_TIMESTAMP` | Fecha/hora de renovación del canal push. |

**Índices:** `idx_push_sub_worker` (`worker_id`), `idx_push_sub_endpoint` (`endpoint`).

#### Tabla: `idempotency_keys` **[Local]**
Respuestas HTTP almacenadas para reintentos seguros con cabecera `Idempotency-Key`.

| Columna | Tipo | Nulo | Default | Descripción y Reglas de Negocio |
| :--- | :--- | :---: | :--- | :--- |
| `key` | TEXT | No | — | PK. Clave idempotente compuesta (`scope:ruta:hash`). |
| `user_id` | TEXT | Sí | `NULL` | Usuario autenticado que originó la petición. |
| `endpoint` | TEXT | No | — | Ruta HTTP de la petición. |
| `request_hash` | TEXT | Sí | `NULL` | Hash del cuerpo de la petición; agregado dinámicamente por el middleware si la columna no existe. |
| `status_code` | INTEGER | No | — | Código HTTP de la respuesta original. |
| `response_headers` | TEXT (JSON) | Sí | `NULL` | Cabeceras de la respuesta original. |
| `response_body` | TEXT | No | — | Cuerpo de la respuesta original. |
| `created_at` | TEXT | Sí | `CURRENT_TIMESTAMP` | Fecha/hora de registro. |

**Índice:** `idx_idempotency_created` (`created_at`). TTL lógico: 1 día.

---

### 3.3 Beneficios y Distribución

#### Tabla: `combos`
Catálogo de combos alimenticios e insumos institucionales.

| Columna | Tipo | Nulo | Default | Descripción y Reglas de Negocio |
| :--- | :--- | :---: | :--- | :--- |
| `id` | TEXT (UUID) | No | — | PK. Identificador del combo. |
| `name` | TEXT | No | — | Nombre oficial del combo. |
| `description` | TEXT | Sí | `NULL` | Descripción resumida del combo. |
| `category` | TEXT | No | `'almuerzo'` | Categoría: `almuerzo`, `desayuno`, `cena`, `snack`, `bolsa_viveres`, `combo_higienico`, `combo_limpieza`, `proteico`, `utiles_escolares`. |
| `calories` | INTEGER | Sí | `650` | Aporte calórico estimado (kcal). |
| `dietary_info` | TEXT | Sí | `'Estándar'` | Información dietética / restricciones. |
| `is_active` | INTEGER | No | `1` | `1` = disponible para asignación. |
| `created_at` | TEXT | Sí | `CURRENT_TIMESTAMP` | Fecha/hora de creación. |
| `items_detail` | TEXT | Sí | `''` | Detalle textual de artículos que integran el combo. |
| `icon` | TEXT | Sí | `'🍱'` | Emoji identificador para la UI. |
| `mesa_number` | INTEGER | Sí | `1` | Número de mesa de despacho asociada. |
| `mesa_name` | TEXT | Sí | `''` | Nombre descriptivo de la mesa de despacho. |
| `conservation` | TEXT | Sí | `'Ambiente'` | Condición de conservación (`Ambiente`, `Refrigerado`, etc.). |
| `target_qty` | TEXT | Sí | `'1'` | Cantidad/unidad objetivo de entrega. |
| `weight_kg` | REAL | Sí | `14.0` | Peso bruto estimado del combo en kilogramos. |
| `stock` | INTEGER | Sí | `5000` | Existencias disponibles de referencia. |
| `campaign_id` | TEXT | Sí | `NULL` | FK → `delivery_campaigns(id)`. Jornada propia del combo, si aplica. |

#### Tabla: `distribution_points`
Puntos físicos donde se entregan los combos.

| Columna | Tipo | Nulo | Default | Descripción y Reglas de Negocio |
| :--- | :--- | :---: | :--- | :--- |
| `id` | TEXT (UUID) | No | — | PK. Identificador del punto. |
| `name` | TEXT | No | — | Nombre del punto de distribución (ej. `Almacén Central`). |
| `location_code` | TEXT | No | — | Código único de ubicación. `UNIQUE`. |
| `address` | TEXT | Sí | `NULL` | Dirección física del punto. |
| `is_active` | INTEGER | No | `1` | `1` = punto habilitado. |
| `created_at` | TEXT | Sí | `CURRENT_TIMESTAMP` | Fecha/hora de creación. |

#### Tabla: `delivery_campaigns`
Jornadas planificadas de entrega masiva.

| Columna | Tipo | Nulo | Default | Descripción y Reglas de Negocio |
| :--- | :--- | :---: | :--- | :--- |
| `id` | TEXT (UUID) | No | — | PK. Identificador de la jornada. |
| `name` | TEXT | No | — | Nombre oficial de la jornada. |
| `description` | TEXT | Sí | `NULL` | Justificación o motivo de la entrega. |
| `start_date` | TEXT | No | — | Fecha de inicio de retiro (`YYYY-MM-DD`). |
| `end_date` | TEXT | No | — | Fecha de culminación formal de la jornada. |
| `combo_id` | TEXT | Sí | `NULL` | FK → `combos(id)` (`ON DELETE SET NULL`). Combo primario heredado (compatibilidad). |
| `target_group` | TEXT | No | `'all'` | Población convocada: `all`, `activo`, `jubilado`, `contratado` o código de departamento. |
| `distribution_point_id` | TEXT | Sí | `NULL` | FK → `distribution_points(id)` (`ON DELETE SET NULL`). Sede principal. |
| `status` | TEXT | No | `'programada'` | Estado: `programada`, `en_curso`, `finalizada`, `cancelada`. |
| `notification_sent` | INTEGER | No | `0` | `1` si se notificó al personal; `0` pendiente. |
| `created_at` | TEXT | Sí | `CURRENT_TIMESTAMP` | Fecha/hora de registro de la jornada. |

#### Tabla: `campaign_combos`
Tabla de unión multi-combo por jornada, con sede opcional por combo.

| Columna | Tipo | Nulo | Default | Descripción y Reglas de Negocio |
| :--- | :--- | :---: | :--- | :--- |
| `campaign_id` | TEXT | No | — | PK compuesta y FK → `delivery_campaigns(id)` (`ON DELETE CASCADE`). |
| `combo_id` | TEXT | No | — | PK compuesta y FK → `combos(id)` (`ON DELETE CASCADE`). |
| `distribution_point_id` | TEXT | Sí | `NULL` | FK → `distribution_points(id)` (`ON DELETE SET NULL`). Sede específica del combo en la jornada. |
| `created_at` | TEXT | Sí | `CURRENT_TIMESTAMP` | Fecha/hora de vinculación. |

**Índice:** `idx_campaign_combos_camp` (`campaign_id`).

#### Tabla: `campaign_rosters`
Padrón institucional versionado por jornada (snapshot de beneficiarios convocados).

| Columna | Tipo | Nulo | Default | Descripción y Reglas de Negocio |
| :--- | :--- | :---: | :--- | :--- |
| `id` | TEXT (UUID) | No | — | PK. Identificador del padrón. |
| `campaign_id` | TEXT | No | — | FK → `delivery_campaigns(id)` (`ON DELETE CASCADE`). |
| `version` | INTEGER | No | `1` | Número de versión incremental del padrón. |
| `source` | TEXT | No | `'census_load'` | Origen: `census_load`, `manual`, `sync`. |
| `source_file` | TEXT | Sí | `NULL` | Nombre/ruta del archivo de carga original. |
| `status` | TEXT | No | `'active'` | Estado: `draft`, `active`, `closed`. |
| `total_beneficiaries` | INTEGER | No | `0` | Cantidad total de beneficiarios del padrón. |
| `loaded_by` | TEXT | Sí | `NULL` | Usuario/operador que cargó el padrón. |
| `loaded_at` | TEXT | Sí | `CURRENT_TIMESTAMP` | Fecha/hora de carga. |
| `notes` | TEXT | Sí | `NULL` | Observaciones del padrón. |

**Índices:** `idx_rosters_campaign` (`campaign_id`, `version DESC`), `idx_rosters_status` (`campaign_id`, `status`).

#### Tabla: `campaign_roster_members`
Miembros (snapshot) que integran cada padrón de jornada.

| Columna | Tipo | Nulo | Default | Descripción y Reglas de Negocio |
| :--- | :--- | :---: | :--- | :--- |
| `roster_id` | TEXT | No | — | PK compuesta y FK → `campaign_rosters(id)` (`ON DELETE CASCADE`). |
| `worker_id` | TEXT | No | — | PK compuesta. Identificador del trabajador (`workers.id`). |
| `document_id` | TEXT | No | — | Cédula del beneficiario al momento de la carga. |
| `full_name` | TEXT | Sí | `NULL` | Nombre completo congelado en el padrón. |
| `department_id` | TEXT | Sí | `NULL` | Departamento del beneficiario al momento de la carga. |
| `department_name` | TEXT | Sí | `NULL` | Nombre del departamento. |
| `worker_type` | TEXT | Sí | `NULL` | Tipo de trabajador (`activo`, `jubilado`, `pensionado`, `contratado`). |
| `shift` | TEXT | Sí | `NULL` | Turno del beneficiario. |

**Índices:** `idx_roster_members_roster` (`roster_id`), `idx_roster_members_worker` (`worker_id`).

#### Tabla: `daily_entitlements`
Derechos individuales de retiro emitidos a cada beneficiario para una jornada.

| Columna | Tipo | Nulo | Default | Descripción y Reglas de Negocio |
| :--- | :--- | :---: | :--- | :--- |
| `id` | TEXT (UUID) | No | — | PK. Identificador del derecho. |
| `worker_id` | TEXT | No | — | Referencia a `workers.id`. |
| `combo_id` | TEXT | No | — | Referencia a `combos.id`. |
| `valid_date` | TEXT | No | — | Fecha asignada para el retiro (`YYYY-MM-DD`). |
| `shift` | TEXT | No | `'jornada_continua'` | Turno habilitado. |
| `status` | TEXT | No | `'pending'` | Estado: `pending`, `claimed`, `expired`. |
| `created_at` | TEXT | Sí | `CURRENT_TIMESTAMP` | Fecha/hora de generación. |
| `campaign_id` | TEXT | Sí | `NULL` | FK → `delivery_campaigns(id)`. Jornada a la que pertenece. |
| `batch_order_id` | TEXT | Sí | `NULL` | FK → `department_batch_orders(id)`. Orden de despacho por lote asociada. |
| `distribution_point_id` | TEXT | Sí | `NULL` | FK → `distribution_points(id)`. Sede asignada para el retiro. |

**Restricción única:** `UNIQUE (worker_id, valid_date, combo_id)`.
**Índices:** `idx_daily_entitlements_worker_date` (`worker_id`, `valid_date`), `idx_daily_entitlements_combo` (`combo_id`).
**Trigger:** `trg_mark_entitlement_claimed` (ver sección 6).

> **Nota:** En instalaciones migradas desde la versión anterior de `daily_entitlements`, la tabla se reconstruyó como `daily_entitlements_v2` y renombró; en ese caso las relaciones con `workers`/`combos` se validan en la capa de aplicación.

#### Tabla: `deliveries`
Registro inmutable de las entregas físicas efectuadas.

| Columna | Tipo | Nulo | Default | Descripción y Reglas de Negocio |
| :--- | :--- | :---: | :--- | :--- |
| `id` | TEXT (UUID) | No | — | PK. Identificador del evento de entrega. |
| `entitlement_id` | TEXT | No | — | FK → `daily_entitlements(id)` (`ON DELETE RESTRICT`). |
| `worker_id` | TEXT | No | — | FK → `workers(id)` (`ON DELETE RESTRICT`). |
| `distribution_point_id` | TEXT | No | — | FK → `distribution_points(id)` (`ON DELETE RESTRICT`). |
| `delivered_by_user_id` | TEXT | Sí | `NULL` | FK → `workers(id)`. Operador responsable de la entrega. |
| `verification_method` | TEXT | No | `'passkey_qr'` | Método: `passkey_qr`, `nfc_card`, `supervisor_override`, `fingerprint_zk4500`. |
| `signature_proof` | TEXT | Sí | `NULL` | Firma criptográfica ECDSA P-256 verificada en servidor. |
| `challenge_nonce` | TEXT | Sí | `NULL` | Reto de un solo uso (anti-replay). |
| `supervisor_id` | TEXT | Sí | `NULL` | FK → `workers(id)`. Supervisor interviniente en contingencia. |
| `override_reason` | TEXT | Sí | `NULL` | Causa justificada de la contingencia. |
| `is_offline_sync` | INTEGER | No | `0` | `1` si ocurrió offline y se sincronizó después; `0` en línea. |
| `delivered_at` | TEXT | No | `CURRENT_TIMESTAMP` | Fecha/hora exacta de la entrega física. |
| `synced_at` | TEXT | No | `CURRENT_TIMESTAMP` | Fecha/hora de sincronización con la base central. |
| `campaign_id` | TEXT | Sí | `NULL` | FK → `delivery_campaigns(id)`. Jornada asociada. |
| `batch_order_id` | TEXT | Sí | `NULL` | FK → `department_batch_orders(id)`. Lote/orden asociada. |

**Índice único anti-fraude:** `idx_unique_daily_claim` (`worker_id`, `entitlement_id`) — impide doble entrega y ataques de repetición.
**Índice:** `idx_deliveries_delivered_at` (`delivered_at`).

---

### 3.4 Operación Institucional, Infraestructura y Auditoría

#### Tabla: `department_batch_orders`
Órdenes de despacho masivo por departamento o lote institucional a delegados autorizados.

| Columna | Tipo | Nulo | Default | Descripción y Reglas de Negocio |
| :--- | :--- | :---: | :--- | :--- |
| `id` | TEXT (UUID) | No | — | PK. Identificador de la orden. |
| `order_number` | TEXT | No | — | Número de orden institucional único. `UNIQUE`. |
| `department_id` | TEXT | No | — | FK → `departments(id)`. Departamento solicitante. |
| `combo_id` | TEXT | Sí | `NULL` | FK → `combos(id)`. Combo despachado. |
| `total_beneficiaries` | INTEGER | No | — | Total de beneficiarios incluidos. |
| `total_combos` | INTEGER | No | — | Total de combos a entregar. |
| `total_weight_kg` | REAL | Sí | `0` | Peso total estimado en kilogramos. |
| `delegate_name` | TEXT | No | — | Nombre del delegado autorizado. |
| `delegate_document_id` | TEXT | No | — | Cédula del delegado. |
| `delegate_phone` | TEXT | Sí | `NULL` | Teléfono de contacto del delegado. |
| `delegate_claim_token` | TEXT | Sí | `NULL` | Token único para el retiro por delegado. `UNIQUE`. |
| `status` | TEXT | No | `'pending_review'` | Estado: `pending_review`, `approved`, `rejected`, `dispatched`. |
| `requested_by` | TEXT | Sí | `NULL` | FK → `workers(id)`. Solicitante. |
| `requested_at` | TEXT | Sí | `CURRENT_TIMESTAMP` | Fecha/hora de solicitud. |
| `reviewed_by` | TEXT | Sí | `NULL` | FK → `workers(id)`. Revisor. |
| `reviewed_at` | TEXT | Sí | `NULL` | Fecha/hora de revisión. |
| `review_notes` | TEXT | Sí | `NULL` | Observaciones de la revisión. |
| `dispatched_by` | TEXT | Sí | `NULL` | FK → `workers(id)`. Responsable del despacho. |
| `dispatched_at` | TEXT | Sí | `NULL` | Fecha/hora de despacho. |
| `digital_acta_hash` | TEXT | Sí | `NULL` | Sello/hash del acta digital de despacho. |
| `digital_acta_data` | TEXT (JSON) | Sí | `NULL` | Contenido firmado del acta. |

**Índices:** `idx_batch_orders_dept` (`department_id`, `status`), `idx_batch_orders_status` (`status`), `idx_batch_orders_token` (`delegate_claim_token`).

#### Tabla: `ministerial_actas`
Actas digitales de cierre y auditoría institucional con sello criptográfico.

| Columna | Tipo | Nulo | Default | Descripción y Reglas de Negocio |
| :--- | :--- | :---: | :--- | :--- |
| `id` | TEXT (UUID) | No | — | PK. Identificador del acta. |
| `acta_number` | TEXT | No | — | Número único de acta. `UNIQUE`. |
| `acta_type` | TEXT | No | `'cierre_censo_y_despacho'` | Tipo de acta. |
| `title` | TEXT | No | — | Título oficial del acta. |
| `institution` | TEXT | No | — | Institución emisora. |
| `campaign_date` | TEXT | No | — | Fecha de la jornada reportada. |
| `census_cutoff_date` | TEXT | No | — | Fecha de corte del censo. |
| `total_workers_census` | INTEGER | No | — | Total de trabajadores en el censo. |
| `total_formalized` | INTEGER | No | — | Total de trabajadores formalizados. |
| `total_rezagados` | INTEGER | No | — | Total de rezagados. |
| `formalization_pct` | REAL | No | — | Porcentaje de formalización. |
| `total_combos_assigned` | INTEGER | No | — | Total de combos asignados. |
| `total_gross_weight_tons` | REAL | No | — | Peso bruto total en toneladas. |
| `passkey_adoption_pct` | REAL | No | — | Porcentaje de adopción de passkeys. |
| `security_incidents_blocked` | INTEGER | No | `0` | Incidentes de seguridad bloqueados. |
| `digital_acta_hash` | TEXT | No | — | Hash criptográfico del acta. |
| `digital_acta_data` | TEXT (JSON) | No | — | Contenido íntegro firmado del acta. |
| `generated_by` | TEXT | Sí | `NULL` | FK → `workers(id)`. Usuario generador. |
| `generated_at` | TEXT | Sí | `CURRENT_TIMESTAMP` | Fecha/hora de generación. |
| `signatories` | TEXT (JSON) | Sí | `NULL` | Firmantes y metadatos de firma. |

**Índices:** `idx_ministerial_actas_date` (`campaign_date`), `idx_ministerial_actas_hash` (`digital_acta_hash`).

#### Tabla: `system_notifications`
Notificaciones in-app emitidas al personal y operadores.

| Columna | Tipo | Nulo | Default | Descripción y Reglas de Negocio |
| :--- | :--- | :---: | :--- | :--- |
| `id` | TEXT (UUID) | No | — | PK. Identificador de la notificación. |
| `campaign_id` | TEXT | Sí | `NULL` | FK → `delivery_campaigns(id)` (`ON DELETE CASCADE`). |
| `title` | TEXT | No | — | Título de la notificación. |
| `message` | TEXT | No | — | Cuerpo del mensaje. |
| `target_group` | TEXT | No | `'all'` | Destinatarios: `all`, tipo de nómina o departamento. |
| `notification_type` | TEXT | No | `'jornada'` | Tipo: `jornada`, `alerta`, `recordatorio`. |
| `created_at` | TEXT | Sí | `CURRENT_TIMESTAMP` | Fecha/hora de emisión. |

#### Tabla: `payroll_sync_logs`
Bitácora de ingesta y carga de nómina desde archivos Excel.

| Columna | Tipo | Nulo | Default | Descripción y Reglas de Negocio |
| :--- | :--- | :---: | :--- | :--- |
| `id` | TEXT (UUID) | No | — | PK. Identificador del lote de ingesta. |
| `batch_id` | TEXT | No | — | Identificador del lote procesado. |
| `source` | TEXT | No | — | Origen de la carga (archivo, webhook, SFTP). |
| `records_processed` | INTEGER | No | `0` | Registros procesados correctamente. |
| `records_failed` | INTEGER | No | `0` | Registros con error. |
| `status` | TEXT | No | `'success'` | Resultado: `success`, `partial`, `failed`. |
| `details` | TEXT | Sí | `NULL` | Detalle de errores o resumen de la carga. |
| `executed_at` | TEXT | Sí | `CURRENT_TIMESTAMP` | Fecha/hora de ejecución. |

#### Tabla: `tenant_settings`
Configuración institucional de marca blanca y parámetros globales del tenant.

| Columna | Tipo | Nulo | Default | Descripción y Reglas de Negocio |
| :--- | :--- | :---: | :--- | :--- |
| `id` | TEXT | No | `'current_tenant'` | PK. Identificador fijo del tenant actual. |
| `entity_name` | TEXT | No | `'Ministerio del Poder Popular para la Comunicación y la Información'` | Nombre completo de la institución. |
| `entity_short_name` | TEXT | No | `'MIPPCI'` | Siglas institucionales. |
| `slogan` | TEXT | No | `'Bienestar y Soberanía Alimentaria Institucional'` | Lema institucional. |
| `logo_url` | TEXT | Sí | `NULL` | URL/Data URI del logotipo. |
| `primary_color` | TEXT | Sí | `'#0284c7'` | Color primario de la interfaz (hex). |
| `secondary_color` | TEXT | Sí | `'#0ea5e9'` | Color secundario de la interfaz (hex). |
| `updated_at` | TEXT | Sí | `CURRENT_TIMESTAMP` | Última actualización de la configuración. |
| `is_initialized` | INTEGER | Sí | `1` | `1` si el tenant fue inicializado. |
| `is_demo_mode` | INTEGER | Sí | `0` | `1` si el modo demostración está activo. |
| `supervisor_qr_mode` | INTEGER | Sí | `0` | `1` si se usa QR impreso de supervisor. |
| `dispatch_mode` | TEXT | Sí | `'total'` | Modo de despacho configurado (`total`, etc.). |
| `is_census_locked` | INTEGER | Sí | `0` | `1` si el censo está bloqueado. |
| `census_cutoff_date` | TEXT | Sí | `'2026-11-22T23:59:59'` | Fecha de corte del censo. |
| `census_locked_at` | TEXT | Sí | `NULL` | Fecha/hora del bloqueo del censo. |
| `census_locked_by` | TEXT | Sí | `NULL` | Usuario que bloqueó el censo. |
| `census_lock_reason` | TEXT | Sí | `NULL` | Motivo del bloqueo del censo. |

#### Tabla: `outbox_events` **[Local]**
Cola transaccional de eventos para sincronización resiliente SQLite → Supabase Cloud.

| Columna | Tipo | Nulo | Default | Descripción y Reglas de Negocio |
| :--- | :--- | :---: | :--- | :--- |
| `id` | TEXT (UUID) | No | — | PK. Identificador del evento. |
| `event_type` | TEXT | No | — | Tipo de evento (ej. `delivery.created`). |
| `aggregate_type` | TEXT | No | — | Tipo de agregado afectado (ej. `delivery`, `campaign`). |
| `aggregate_id` | TEXT | No | — | Identificador del agregado. |
| `payload` | TEXT (JSON) | No | — | Carga completa del evento. |
| `status` | TEXT | No | `'pending'` | Estado: `pending`, `processed`, `failed`. |
| `retry_count` | INTEGER | No | `0` | Número de reintentos realizados. |
| `last_error` | TEXT | Sí | `NULL` | Último mensaje de error al procesar. |
| `created_at` | TEXT | No | `CURRENT_TIMESTAMP` | Fecha/hora de encolado. |
| `processed_at` | TEXT | Sí | `NULL` | Fecha/hora de procesamiento exitoso. |

**Índice:** `idx_outbox_status` (`status`, `created_at`).

#### Tabla: `system_activity_logs` **[Local]**
Bitácora forense de actividad, peticiones HTTP, escaneo QR y errores.

| Columna | Tipo | Nulo | Default | Descripción y Reglas de Negocio |
| :--- | :--- | :---: | :--- | :--- |
| `id` | TEXT (UUID) | No | — | PK. Identificador del evento. |
| `timestamp` | TEXT | No | — | Marca de tiempo ISO-8601 del evento. |
| `level` | TEXT | No | — | Severidad: `INFO`, `WARN`, `ERROR`, `SECURITY`. |
| `source` | TEXT | No | — | Módulo o servicio emisor. |
| `action` | TEXT | No | — | Acción registrada (ej. `SCAN_QR`). |
| `method` | TEXT | Sí | `NULL` | Verbo HTTP (`GET`, `POST`, etc.). |
| `endpoint` | TEXT | Sí | `NULL` | Ruta del endpoint (saneada). |
| `status_code` | INTEGER | Sí | `NULL` | Código de respuesta HTTP. |
| `duration_ms` | INTEGER | Sí | `NULL` | Duración de la petición en milisegundos. |
| `user_id` | TEXT | Sí | `NULL` | Identificador del usuario autenticado. |
| `user_name` | TEXT | Sí | `NULL` | Nombre del usuario. |
| `ip_address` | TEXT | Sí | `NULL` | Dirección IP del cliente. |
| `request_payload` | TEXT (JSON) | Sí | `NULL` | Payload de entrada (saneado/redactado). |
| `response_payload` | TEXT (JSON) | Sí | `NULL` | Payload de salida (saneado/redactado). |
| `error_message` | TEXT | Sí | `NULL` | Mensaje de error si aplica. |
| `created_at` | DATETIME | Sí | `CURRENT_TIMESTAMP` | Fecha/hora de inserción. |

**Índices:** `idx_logs_timestamp` (`timestamp`), `idx_logs_level` (`level`), `idx_logs_action` (`action`).

#### Tabla: `schema_migrations` **[Local]**
Control de versiones de migraciones SQL declarativas y su integridad.

| Columna | Tipo | Nulo | Default | Descripción y Reglas de Negocio |
| :--- | :--- | :---: | :--- | :--- |
| `version` | TEXT | No | — | PK. Versión de la migración (ej. `004`). |
| `name` | TEXT | No | — | Nombre descriptivo del archivo de migración. |
| `checksum` | TEXT | No | — | Hash SHA-256 del contenido para detectar alteraciones. |
| `applied_at` | TEXT | Sí | `CURRENT_TIMESTAMP` | Fecha/hora de aplicación. |

---

## 4. Relaciones Principales (FK)

```text
departments (1) ──< workers (department_id)
departments (1) ──< department_batch_orders (department_id)

workers (1) ──< passkey_credentials (worker_id)            [CASCADE]
workers (1) ──< fingerprint_templates (worker_id)          [CASCADE]
workers (1) ──< nfc_cards (worker_id)                      [CASCADE]
workers (1) ──< user_mfa (worker_id)                       [CASCADE]
workers (1) ──< user_device_sessions (worker_id)           [CASCADE]
workers (1) ──< device_locks (worker_id)                   [CASCADE]
workers (1) ──< push_subscriptions (worker_id)             [CASCADE]
workers (1) ──< daily_entitlements (worker_id)
workers (1) ──< deliveries (worker_id)                     [RESTRICT]
workers (1) ──< deliveries (delivered_by_user_id)
workers (1) ──< deliveries (supervisor_id)
workers (1) ──< department_batch_orders (requested_by | reviewed_by | dispatched_by)
workers (1) ──< ministerial_actas (generated_by)
workers (1) ──< device_locks (released_by)
workers (1) ──< nfc_cards (issued_by)

distribution_points (1) ──< delivery_campaigns (distribution_point_id)   [SET NULL]
distribution_points (1) ──< campaign_combos (distribution_point_id)      [SET NULL]
distribution_points (1) ──< daily_entitlements (distribution_point_id)
distribution_points (1) ──< deliveries (distribution_point_id)           [RESTRICT]

combos (1) ──< delivery_campaigns (combo_id)               [SET NULL]
combos (1) ──< campaign_combos (combo_id)                  [CASCADE]
combos (1) ──< daily_entitlements (combo_id)
combos (1) ──< department_batch_orders (combo_id)

delivery_campaigns (1) ──< campaign_combos (campaign_id)           [CASCADE]
delivery_campaigns (1) ──< campaign_rosters (campaign_id)          [CASCADE]
delivery_campaigns (1) ──< system_notifications (campaign_id)      [CASCADE]
delivery_campaigns (1) ──< daily_entitlements (campaign_id)
delivery_campaigns (1) ──< deliveries (campaign_id)
delivery_campaigns (1) ──< combos (campaign_id)

campaign_rosters (1) ──< campaign_roster_members (roster_id)       [CASCADE]

daily_entitlements (1) ──< deliveries (entitlement_id)             [RESTRICT]

department_batch_orders (1) ──< daily_entitlements (batch_order_id)
department_batch_orders (1) ──< deliveries (batch_order_id)
```

---

## 5. Restricciones Únicas e Índices Anti-Fraude

| Elemento | Tabla | Definición | Propósito |
| :--- | :--- | :--- | :--- |
| `idx_unique_daily_claim` | `deliveries` | `UNIQUE (worker_id, entitlement_id)` | Impide doble entrega y ataques de repetición (anti-replay). |
| `UNIQUE (worker_id, valid_date, combo_id)` | `daily_entitlements` | Restricción única de tabla | Evita duplicar el derecho de un beneficiario para el mismo combo y fecha. |
| `UNIQUE (campaign_id, combo_id)` | `campaign_combos` | PK compuesta | Un combo aparece una sola vez por jornada. |
| `UNIQUE (worker_id, finger_index)` | `fingerprint_templates` | Restricción única de tabla | Una plantilla por dedo registrado por trabajador. |
| `UNIQUE (roster_id, worker_id)` | `campaign_roster_members` | PK compuesta | Un trabajador aparece una sola vez por padrón. |
| `document_id`, `email` | `workers` | `UNIQUE` | Identidad inequívoca del trabajador. |
| `credential_id` | `passkey_credentials` | `UNIQUE` | Credencial WebAuthn irrepetible. |
| `card_uid` | `nfc_cards` | `UNIQUE` | UID NFC irrepetible. |
| `code` | `departments` | `UNIQUE` | Código departamental irrepetible. |
| `location_code` | `distribution_points` | `UNIQUE` | Código de sede irrepetible. |
| `endpoint` | `push_subscriptions` | `UNIQUE` | Un solo registro por endpoint push. |
| `order_number`, `delegate_claim_token` | `department_batch_orders` | `UNIQUE` | Órdenes y tokens de retiro únicos. |
| `acta_number` | `ministerial_actas` | `UNIQUE` | Numeración de acta única. |

---

## 6. Triggers

| Trigger | Tabla | Evento | Acción |
| :--- | :--- | :--- | :--- |
| `trg_mark_entitlement_claimed` | `deliveries` | `AFTER INSERT` | Actualiza `daily_entitlements.status = 'claimed'` para el `entitlement_id` insertado. |

---

## 7. Enumeraciones y Dominios de Valores

| Campo | Tabla(s) | Valores permitidos |
| :--- | :--- | :--- |
| `shift` | `workers`, `daily_entitlements`, `campaign_roster_members` | `mañana`, `tarde`, `jornada_continua` |
| `status` (laboral) | `workers` | `active`, `suspended`, `terminated` |
| `worker_type` | `workers`, `campaign_roster_members` | `activo`, `jubilado`, `pensionado`, `contratado` |
| `role` | `workers` | `worker`, `operator`, `supervisor`, `admin` |
| `enrollment_status` | `workers` | `precargado`, `registrado` |
| `status` (credencial) | `passkey_credentials`, `fingerprint_templates`, `nfc_cards` | `active`, `revoked` (`nfc_cards` además `lost`) |
| `category` | `combos` | `almuerzo`, `desayuno`, `cena`, `snack`, `bolsa_viveres`, `combo_higienico`, `combo_limpieza`, `proteico`, `utiles_escolares` |
| `status` (jornada) | `delivery_campaigns` | `programada`, `en_curso`, `finalizada`, `cancelada` |
| `target_group` | `delivery_campaigns`, `system_notifications` | `all`, `activo`, `jubilado`, `contratado` o código de departamento |
| `status` (derecho) | `daily_entitlements` | `pending`, `claimed`, `expired` |
| `verification_method` | `deliveries` | `passkey_qr`, `nfc_card`, `supervisor_override`, `fingerprint_zk4500` |
| `status` (candado) | `device_locks` | `active`, `completed`, `released` |
| `status` (orden lote) | `department_batch_orders` | `pending_review`, `approved`, `rejected`, `dispatched` |
| `source` | `campaign_rosters` | `census_load`, `manual`, `sync` |
| `status` (padrón) | `campaign_rosters` | `draft`, `active`, `closed` |
| `status` (outbox) | `outbox_events` | `pending`, `processed`, `failed` |
| `level` | `system_activity_logs` | `INFO`, `WARN`, `ERROR`, `SECURITY` |

---

## 8. Notas de Migración y Sincronización

1. **Migraciones versionadas (`migrations/`):** `001_initial_schema.sql` (esquema base), `002_add_extended_combo_fields.sql` (campos extendidos de `combos`), `003_add_idempotency_keys.sql` (idempotencia HTTP), `004_add_campaign_rosters.sql` (padrón institucional versionado). El control se registra en `schema_migrations` con checksum SHA-256.
2. **Migraciones embebidas (`backend/db.js`):** además de los `CREATE TABLE IF NOT EXISTS`, se aplican `ALTER TABLE ... ADD COLUMN` seguros para columnas agregadas con el tiempo (`workers.ente`, `job_title`, `hire_date`, `enrollment_status`, `password_hash`, `admin_pin_hash`, `bound_device_id`, `enrolled_at`; `combos.items_detail`, `icon`, `mesa_number`, `mesa_name`, `conservation`, `target_qty`, `weight_kg`, `stock`, `campaign_id`; `deliveries.campaign_id`, `batch_order_id`; `daily_entitlements.distribution_point_id`, `batch_order_id`; `tenant_settings.*`).
3. **Reconstrucción de `daily_entitlements`:** si el esquema antiguo contenía `UNIQUE (worker_id, valid_date, shift)`, la base se migra automáticamente mediante `daily_entitlements_v2` al `UNIQUE (worker_id, valid_date, combo_id)` actual, recreando el trigger `trg_mark_entitlement_claimed`.
4. **Tablas locales:** `operadores_puesto_autorizados`, `idempotency_keys`, `outbox_events`, `system_activity_logs` y `schema_migrations` permanecen solo en la base local. El resto se sincroniza/hidrata con Supabase PostgreSQL (`backend/supabase_schema.sql`, `backend/supabase_migrations/`).
5. **Outbox transaccional:** `outbox_events` desacopla la escritura local de la réplica en Supabase, con reintentos (`retry_count`, `last_error`, `processed_at`).
6. **Seguridad de logs:** los payloads en `system_activity_logs` se sanean y redactan antes de persistirse (`audit_redaction.service.js`).

---

## 9. Referencias

- `docs/03_ESQUEMA_BASE_DATOS_Y_MODELO.md` — modelo relacional por dominios y diagrama ERD.
- `docs/diagrams/modelo-datos-erd.html` / `.json` — ERD interactivo (Archify).
- `docs/openapi.yaml` — contrato de la API REST.
- `schema_combos_passkeys.sql`, `migrations/001..004*.sql`, `backend/supabase_schema.sql` — DDL de referencia.
