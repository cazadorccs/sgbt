# Manual del Administrador — SGBT MIPPCI

## 1. Acceso

Ingresar a la consola administrativa `/coseg` con una cuenta con rol `admin` o `director`. La sesión administrativa requiere alcance y PIN institucional configurado.

## 2. Panel principal

Subpestañas disponibles:

- **⚡ Despacho Manual (Cédula)**: búsqueda de beneficiario y registro de entrega.
- **Panel de Indicadores**: métricas generales.
- **Planificación Jornadas**: creación, edición, activación y cierre de jornadas.
- **Directorio Nómina**: consulta y gestión de trabajadores.
- **Catálogo Combos**: combos, pesos, categorías y estado.
- **Auditoría**: entregas y trazabilidad.
- **Identidad & Marca**: configuración del tenant.
- **Lotes Departamentales**: despacho por lotes.
- **Monitor & Auditoría Ministerial**: formalización, actas y cierre.
- **📚 Documentación**: acceso directo a este paquete documental y diagramas interactivos.

## 3. Gestión de combos

- Crear/editar combos en **Catálogo Combos**.
- Cada combo tiene nombre, categoría, icono, peso, conservación y estado activo.
- En una jornada pueden asignarse varios combos y definir una sede única o sede por combo.

## 4. Gestión de jornadas

1. Ir a **Planificación Jornadas**.
2. Crear jornada con nombre, fechas, grupo objetivo, combos y sede.
3. Activar la jornada; solo puede existir una jornada `en_curso`.
4. Desde la tarjeta de la jornada, usar **⚙️ Gestionar combos** para agregar o quitar combos.
5. Al guardar:
   - Se agregan/quitan vínculos en `campaign_combos`.
   - Se generan asignaciones pendientes para los combos nuevos.
   - Se retiran asignaciones pendientes de combos removidos.
   - Se conservan las entregas históricas ya reclamadas.

## 5. Carga y auditoría del padrón Excel

1. Pulsar **📂 Cargar padrón (Excel)** en la tarjeta de la jornada.
2. En el modal **Auditoría del Padrón desde Excel**:
   - Se puede usar el archivo raíz `bd-dic.xlsx` o pulsar **📂 Seleccionar archivo Excel...** para elegir un archivo local.
   - Revisar filas leídas, cédulas únicas y duplicados.
   - Si hay duplicados, seleccionar qué registro preservar.
   - Elegir la jornada destino e importar.
3. El import crea una nueva versión del padrón (`campaign_rosters` y `campaign_roster_members`) y la sincroniza a Supabase.
4. La tarjeta debe mostrar el padrón activo (ej.: `Padrón v5: 1360 beneficiarios`).

## 6. Indicadores de jornada

- **Nómina de esta Jornada**: tamaño del padrón activo; si no hay padrón cargado usa el directorio elegible.
- **Combos en la Jornada**: combinaciones vinculadas.
- **Programados**: nómina × combos.
- **Entregados**: entregas registradas de la jornada.
- **Pendientes**: programados − entregados.

## 7. Contingencia y soporte

Ante contadores inconsistentes:

- No ejecutar el reinicio destructivo sin autorización.
- Consultar [`MANUAL_SOPORTE.md`](MANUAL_SOPORTE.md).
- Verificar `/api/v1/system/status` y la cabecera `X-SGBT-Instance`.
