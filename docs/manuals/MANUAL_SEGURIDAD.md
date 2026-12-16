# Manual de Seguridad — SGBT MIPPCI

## 1. Roles y alcance

| Rol | Uso |
| :--- | :--- |
| `worker` | Beneficiario / consulta de su beneficio y formalización. |
| `operator` / `distributor` | Puesto de operador `/operador` y mesa de despacho. |
| `supervisor` | Supervisión, contingencia y padrón. |
| `admin` / `director` | Consola `/coseg`, jornadas, nómina, combos y auditoría. |

Las rutas administrativas exigen `requireRole` y alcance de sesión adecuado.

## 2. Autenticación

- Passkeys FIDO2 / WebAuthn con ECDSA P-256.
- Formalización con contraseña institucional y hash seguro.
- JWT en cookies HttpOnly + lista de revocación (`revoked_tokens`).
- Sesiones vinculadas a dispositivo (`user_device_sessions`).
- MFA TOTP RFC 6238 y códigos de respaldo (`user_mfa`).
- Huella dactilar ZK4500 (`fingerprint_templates`) y NFC (`nfc_cards`) como mecanismos de contingencia.
- Bloqueo por fuerza bruta en `login_security_tracker`.

## 3. Protecciones de entrega

- Índice único anti-fraude `idx_unique_daily_claim` en `deliveries(worker_id, entitlement_id)`.
- Idempotencia HTTP mediante `Idempotency-Key` / `X-Idempotency-Key`.
- Transacciones atómicas de entrega y marcado `claimed`.
- Separación estricta de credenciales administrativas y de beneficiario.
- Validación de jornada activa, padrón, sede y combos antes de registrar.

## 4. Auditoría

- Bitácora `system_activity_logs` con redacción de datos sensibles.
- Árbol Merkle SHA-256 para sellado de jornadas y comprobantes.
- Actas ministeriales con hash y contenido firmado.
- Registro de eventos y reintentos de sincronización (`outbox_events`).

## 5. Secretos y operación destructiva

- No versionar `.env` ni claves de servicio.
- `SYSTEM_RESET_SECRET` protege operaciones destructivas.
- El reinicio de entregas permanece deshabilitado por defecto.
- Producción exige HTTPS y política CORS de lista blanca.
- Ante incidentes, preservar logs y respaldos antes de cualquier acción correctiva.
