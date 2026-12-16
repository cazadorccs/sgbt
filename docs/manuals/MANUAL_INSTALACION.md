# Manual de Instalación y Despliegue — SGBT MIPPCI

## 1. Requisitos

- Node.js 20 o 22 LTS.
- npm.
- Acceso a la base local SQLite (`backend/combos_platform.sqlite`) o permiso para crearla.
- Proyecto Supabase configurado para persistencia y sincronización multinodo.

## 2. Instalación

```bash
npm install
```

## 3. Variables de entorno

Crear `.env` en la raíz del proyecto. Nunca versionar secretos reales.

| Variable | Uso |
| :--- | :--- |
| `PORT` | Puerto HTTP del backend (por defecto `3000`). |
| `NODE_ENV` | Entorno (`development`, `production`, `test`). |
| `SGBT_DB_PATH` | Ruta alternativa opcional de la base SQLite. |
| `SUPABASE_URL` / `SUPABASE_SGBT_URL` | URL del proyecto Supabase. |
| `SUPABASE_SERVICE_ROLE_KEY` / `SUPABASE_ANON_KEY` | Credenciales del proyecto Supabase. |
| `DATABASE_URL` | Conexión PostgreSQL directa opcional. |
| `ADMIN_ACCESS_SECRET` | PIN administrativo de la consola `/coseg`. |
| `SYSTEM_RESET_SECRET` | Clave de protección de operaciones destructivas. |
| `ALLOW_DESTRUCTIVE_DELIVERY_RESET` | Solo `true` autoriza reinicio de entregas en ventana aprobada. |
| `ROOT_PAYROLL_FILE` | Nombre alterno del padrón raíz (por defecto `bd-dic.xlsx`). |

## 4. Base de datos

1. SQLite local se inicializa automáticamente en el arranque.
2. Las migraciones declarativas se aplican con:

```bash
npm run db:migrate
```

3. En Supabase deben existir las tablas del esquema (`backend/supabase_schema.sql`) y las migraciones correspondientes.
4. El arranque ejecuta hidratación en segundo plano de jornadas, combos, trabajadores, passkeys, entitlements, entregas y padrones activos.

## 5. Arranque local

```bash
npm start
```

Servidor: `http://localhost:3000`

Rutas principales:

- `/coseg` — consola administrativa
- `/operador` — puesto de operador
- `/supervisor` — estación de supervisión
- `/entregas` — monitor en vivo
- `/docs` — documentación

## 6. Verificación de salud

```http
GET /api/v1/system/status
```

Debe reportar `status: online`, motor de base de datos, `supabase_configured`, configuración de Supabase e `instance_id`. Todas las respuestas incluyen la cabecera `X-SGBT-Instance`.

## 7. Despliegue en producción

1. Hacer `git pull` del commit aprobado.
2. Instalar dependencias si cambiaron (`npm ci`).
3. Verificar `.env` productivo.
4. Reiniciar el servicio Node.js detrás del proxy HTTPS.
5. Confirmar que `/api/v1/system/status` devuelve el `instance_id` esperado.
6. Recargar clientes con `Ctrl+Shift+R` y, si hay cambios de PWA, limpiar Service Worker.

## 8. Archivo de padrón

- El archivo oficial raíz debe llamarse `bd-dic.xlsx` en la raíz del proyecto.
- Desde la consola administrativa también puede seleccionarse un Excel local (`.xlsx`/`.xls`) desde el modal de auditoría.
- No se utiliza `bd.xlsx` como fallback.
