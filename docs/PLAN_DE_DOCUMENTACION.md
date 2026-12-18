# Plan de Documentación Institucional

**Sistema destino:** `<NOMBRE_SISTEMA>`  
**Siglas:** `<SIGLAS>`  
**Institución:** `<INSTITUCION>`  
**Repositorio:** `<RUTA_REPO>`  
**URL de producción:** `<URL_PRODUCCION>`  
**Estándar de referencia:** corpus documental SGBT/MIPPCI  
**Estado:** Planificado — pendiente de ejecución en el repositorio destino

> Este documento define el plan para construir o replicar el corpus documental institucional de un sistema de información. Sustituya todos los valores entre `<...>` por los datos del sistema destino antes de ejecutarlo.

---

## 1. Objetivo

Construir un corpus documental completo, trazable y navegable para `<NOMBRE_SISTEMA>`, equivalente al estándar documental de SGBT/MIPPCI, utilizando las mismas skills, estructura de documentos, convenciones de seguridad y validaciones.

La documentación debe cubrir:

- Qué hace el sistema, para quién existe y qué problema resuelve.
- Cómo está diseñado arquitectónicamente y cómo fluyen los datos.
- Cómo se modelan, protegen, migran y respaldan sus datos.
- Cómo operan los usuarios, administradores, operadores y soporte.
- Cómo se verifica la calidad, la seguridad y el despliegue.
- Qué decisiones arquitectónicas se tomaron y por qué.

---

## 2. Alcance

### Incluido

- Documentación estratégica: SRS, arquitectura, modelo de datos, seguridad, operaciones y hoja de ruta.
- Manuales operativos: instalación, administrador, operador, soporte y seguridad.
- Registro de decisiones arquitectónicas (ADRs).
- Contrato de API OpenAPI 3.1.
- Diccionario de datos completo.
- Portal HTML de documentación.
- Diagramas interactivos Archify en JSON y HTML.
- Bitácora de auditoría, prompts clave y evidencia de pruebas.
- Acta de aceptación y checklist de entrega.
- Documentación de negocio y audiovisual solo si el proyecto la requiere.

### Fuera de alcance

- Cambiar la lógica funcional de la aplicación.
- Refactorizar código fuente.
- Modificar la base de datos productiva.
- Crear documentación sin evidencia en el repositorio.
- Incluir secretos, tokens reales, claves privadas o datos personales.

---

## 3. Principios rectores

1. **Evidencia primero:** toda afirmación debe poder trazarse a código, esquema SQL, migraciones, rutas, pruebas o configuración real.
2. **Sin invenciones:** lo no demostrado se marca como `TBD` o `SUPUESTO A CONFIRMAR`.
3. **Documentación viva por roles:** separar Constitución, Mapa, Estado e Historia.
4. **Trazabilidad total:** cada requisito debe relacionarse con endpoint, tabla o prueba.
5. **Seguridad desde el diseño:** redactar con mínimo privilegio y sin exponer secretos.
6. **Diseño institucional:** lenguaje formal, claro, consistente y orientado a operación pública.
7. **Navegabilidad:** índice central, enlaces cruzados y portal HTML.
8. **Validación automatizada:** JSON, OpenAPI, enlaces, cobertura documental y consistencia.

---

## 4. Parámetros de entrada

Antes de iniciar la ejecución deben completarse los siguientes parámetros del sistema destino:

| Parámetro | Valor |
| :--- | :--- |
| Nombre del sistema | `<NOMBRE_SISTEMA>` |
| Siglas | `<SIGLAS>` |
| Institución | `<INSTITUCION>` |
| Propósito | `<PROPOSITO>` |
| Usuarios y roles | `<USUARIOS_ROLES>` |
| Dominio principal | `<DOMINIO>` |
| Stack tecnológico | `<STACK>` |
| Motores de datos | `<MOTORES_DATOS>` |
| Integraciones | `<INTEGRACIONES>` |
| Seguridad y autenticación | `<SEGURIDAD_AUTENTICACION>` |
| Estrategia offline/sincronización | `<OFFLINE_SYNC>` |
| Estrategia de despliegue | `<DESPLIEGUE>` |
| Comando de migraciones | `<COMANDO_MIGRACIONES>` |
| Comando de pruebas | `<COMANDO_TEST>` |
| Paleta institucional | `<PALETA_PRIMARIA>` / `<PALETA_SECUNDARIA>` |
| Idioma de salida | Español institucional |

Si un dato no existe en el repositorio, debe registrarse como `TBD` y continuar con lo que sí esté demostrado.

---

## 5. Gobernanza documental

La documentación se organizará bajo cuatro roles canónicos:

| Rol | Propósito | Documentos |
| :--- | :--- | :--- |
| **Constitución** | Reglas técnicas, seguridad y operación | `README.md`, reglas del repositorio, `docs/GUIA_DE_DESARROLLO_Y_BUENAS_PRACTICAS.md`, `docs/05_GUIA_SEGURIDAD_Y_PERMISOS.md` |
| **Mapa** | Qué existe, dónde está y cómo se relaciona | `docs/INDICE_DOCUMENTACION.md`, `docs/02_ARQUITECTURA_Y_FLUJO_USUARIO.md`, `docs/03_ESQUEMA_BASE_DATOS_Y_MODELO.md`, `docs/diagrams/` |
| **Estado** | Salud, riesgos, bloqueos y operación | Sección **Estado actual** del índice, `docs/manuals/MANUAL_SOPORTE.md`, `docs/ACEPTACION_ENTREGA.md` |
| **Historia** | Decisiones y cambios relevantes | `docs/adr/`, `docs/11_BITACORA_AUDITORIA_Y_PROMPTS_SDD.md`, historial Git |

---

## 6. Skills por entregable

| Skill | Entregables que produce |
| :--- | :--- |
| `living-docs-governance` | Índice, roles documentales, reglas de no duplicación y mapa canónico |
| `architecture-decision-records` | `docs/adr/README.md`, plantilla y ADRs numerados |
| `archify` | Diagramas interactivos HTML y JSON verificados contra código |
| `api-design` | `docs/openapi.yaml` OpenAPI 3.1 y contrato RFC 7807 |
| `database-migrations` | Modelo relacional, diccionario de datos y estrategia de migraciones |
| `codebase-onboarding` | Manual del sistema y guía de onboarding técnico |
| `code-tour` | Recorridos guiados por arquitectura y flujos |
| `intent-driven-development` | SRS con requisitos verificables y criterios Dado/Cuando/Entonces |
| `ui-ux-pro-max`, `accessibility`, `frontend-design` | Matriz de roles/vistas, ergonomía, modales y accesibilidad WCAG 2.2 AA |
| `trailofbits` | Guía de seguridad, RBAC, secretos y superficie de ataque |
| `verification-loop` | Checklist de validación documental y técnica |
| `agent-self-evaluation` | Informe de cierre con brechas y nivel de confianza |
| `hyperframes`, `media-use` | Guiones audiovisuales o material de difusión, si aplica |
| `frontend-slides`, `design-taste-frontend` | Portal HTML, brochure o presentación institucional, si aplica |

---

## 7. Inventario documental planificado

### 7.1 Núcleo documental

| ID | Documento | Propósito |
| :--- | :--- | :--- |
| D-01 | `docs/INDICE_DOCUMENTACION.md` | Puerta de entrada, mapa documental y estado |
| D-02 | `docs/01_ESPECIFICACION_REQUISITOS_SRS.md` | Problema, alcance, RF, RNF, historias y criterios |
| D-03 | `docs/02_ARQUITECTURA_Y_FLUJO_USUARIO.md` | Arquitectura, capas, flujos e integraciones |
| D-04 | `docs/03_ESQUEMA_BASE_DATOS_Y_MODELO.md` | Modelo relacional, integridad y persistencia |
| D-05 | `docs/04_INVENTARIO_PROMPTS_CLAVE.md` | Directivas y prompts de gobernanza de IA |
| D-06 | `docs/05_GUIA_SEGURIDAD_Y_PERMISOS.md` | RBAC, autenticación, secretos y endurecimiento |
| D-07 | `docs/06_MANUAL_OPERACIONES_Y_CHECKLIST.md` | Go-live, SOP, contingencia y rollback |
| D-08 | `docs/07_DICCIONARIO_DE_DATOS.md` | Diccionario completo de tablas y campos |
| D-09 | `docs/08_MANUAL_DEL_SISTEMA.md` | Stack, estructura, entorno, comandos y ciclo de vida |
| D-10 | `docs/09_MANUAL_DE_ADMINISTRACION.md` | Operación administrativa y gobernanza |
| D-11 | `docs/10_MANUAL_DE_USUARIO.md` | Guías por perfil y resolución de errores |
| D-12 | `docs/11_BITACORA_AUDITORIA_Y_PROMPTS_SDD.md` | Auditoría, cambios, pruebas y evidencia |
| D-13 | `docs/12_SEPARACION_ROLES_Y_SIMPLIFICACION_UI.md` | Matriz de vistas, roles, ergonomía y accesibilidad |
| D-14 | `docs/13_PLAN_DE_MEJORAS_Y_HOJA_DE_RUTA_TECNICA.md` | Pilares, prioridades y evolución |
| D-15 | `docs/ACEPTACION_ENTREGA.md` | Checklist de aceptación y firmas |
| D-16 | `README.md` | Presentación, ejecución local y navegación rápida |
| D-17 | `docs/GUIA_DE_DESARROLLO_Y_BUENAS_PRACTICAS.md` | Estándar de ingeniería para futuros desarrollos |

### 7.2 Manuales operativos

| ID | Documento |
| :--- | :--- |
| M-01 | `docs/manuals/MANUAL_INSTALACION.md` |
| M-02 | `docs/manuals/MANUAL_ADMINISTRADOR.md` |
| M-03 | `docs/manuals/MANUAL_OPERADOR.md` |
| M-04 | `docs/manuals/MANUAL_SOPORTE.md` |
| M-05 | `docs/manuals/MANUAL_SEGURIDAD.md` |

### 7.3 Arquitectura, API y decisiones

| ID | Entregable |
| :--- | :--- |
| A-01 | `docs/openapi.yaml` OpenAPI 3.1 |
| A-02 | `docs/adr/README.md` |
| A-03 | `docs/adr/template.md` |
| A-04 | ADRs `0001...` por decisión relevante |
| A-05 | `docs/diagrams/README.md` |

### 7.4 Diagramas Archify

| ID | Diagrama | Tipo |
| :--- | :--- | :--- |
| G-01 | Arquitectura general | `architecture` |
| G-02 | Flujo operativo principal | `workflow` |
| G-03 | Sincronización multinodo | `sequence` |
| G-04 | Ciclo de vida de la entidad principal | `lifecycle` |
| G-05 | C4 de contenedores | `architecture` |
| G-06 | Recorrido de usuario | `sequence` |
| G-07 | Modelo conceptual | `erd` |
| G-08 | Modelo lógico | `erd` |
| G-09 | Modelo físico de datos | `erd` |
| G-10 | Distribución móvil/PWA/TWA | `architecture` |

Cada diagrama tendrá su archivo `.json` y `.html` autocontenido, con tema claro/oscuro, navegación, leyenda y metadatos.

### 7.5 Portal y documentos opcionales

| ID | Entregable | Condición |
| :--- | :--- | :--- |
| P-01 | `docs/index.html` | Obligatorio |
| O-01 | `docs/Propuesta de Comercialización.md` | Si aplica |
| O-02 | `docs/Plan_de_Financiamiento_SGBT.md` | Si aplica |
| O-03 | `docs/STORYLINES.md` | Si aplica video |
| O-04 | Guion / video HyperFrames | Si aplica |

---

## 8. Fases de ejecución

### Fase 0 — Descubrimiento y mapa de fuentes

**Objetivo:** conocer el sistema antes de documentarlo.

**Actividades:**

- Inventariar carpetas, rutas, controladores, servicios, frontend, schemas y migraciones.
- Identificar roles reales y matriz de permisos.
- Revisar tests, comandos y configuración.
- Detectar contradicciones, deuda técnica y vacíos.
- Construir matriz de fuentes por documento.

**Salida:** inventario técnico, mapa de evidencia y lista de `TBD` y supuestos.

### Fase 1 — Gobernanza y estructura documental

**Objetivo:** definir el mapa canónico y evitar duplicidad.

**Actividades:**

- Crear `docs/INDICE_DOCUMENTACION.md`.
- Definir roles Constitución, Mapa, Estado e Historia.
- Establecer convenciones de nombres, enlaces y estados.
- Preparar el esqueleto de `docs/` y `docs/adr/`.
- Crear `docs/diagrams/README.md`.

**Salida:** índice navegable, estructura base de carpetas y convenciones documentales.

### Fase 2 — Documentos estratégicos

**Objetivo:** fijar qué hace el sistema y cómo se estructura.

**Actividades:**

- Redactar SRS.
- Redactar arquitectura y flujos.
- Redactar guía de seguridad y permisos.
- Redactar manual del sistema.
- Redactar guía de desarrollo y buenas prácticas.

**Salida:** SRS, arquitectura, seguridad y manual técnico.

### Fase 3 — Datos, API y decisiones

**Objetivo:** documentar la fuente de verdad técnica.

**Actividades:**

- Crear modelo relacional.
- Crear diccionario de datos.
- Documentar migraciones, restricciones e índices.
- Redactar `openapi.yaml`.
- Crear ADRs y actualizar su índice.
- Documentar estrategia de persistencia, sincronización y respaldo.

**Salida:** modelo de datos, diccionario, OpenAPI, ADRs y política de migraciones.

### Fase 4 — Operación, manuales y auditoría

**Objetivo:** hacer la documentación usable por personas y equipos de soporte.

**Actividades:**

- Redactar manuales de instalación, administrador, operador, soporte y seguridad.
- Redactar manual de operaciones y checklist.
- Redactar bitácora de auditoría y prompts SDD.
- Redactar separación de roles y simplificación UI.
- Redactar plan de mejoras y hoja de ruta.
- Redactar acta de aceptación.

**Salida:** manuales operativos, checklist de entrega, bitácora de auditoría y plan de evolución.

### Fase 5 — Diagramas y portal HTML

**Objetivo:** transformar la documentación en una experiencia navegable y visual.

**Actividades:**

- Crear diagramas Archify desde fuentes verificadas.
- Generar HTML autocontenido por diagrama.
- Crear portal `docs/index.html`.
- Enlazar todos los documentos desde el portal.
- Revisar accesibilidad, contraste y responsividad.

**Salida:** 10 diagramas JSON/HTML, portal documental institucional y navegación completa.

### Fase 6 — Validación y cierre

**Objetivo:** garantizar que la documentación es consistente y está lista para entrega.

**Actividades:**

- Validar enlaces internos.
- Validar JSON de diagramas.
- Validar OpenAPI.
- Descubrir secretos o datos personales.
- Verificar cobertura de tablas y endpoints.
- Ejecutar pruebas del proyecto.
- Emitir informe final de cierre.

**Salida:** reporte de validación, lista de brechas y documentación aprobada para entrega.

---

## 9. Matriz de evidencia documental

| Documento | Fuente principal | Verificación |
| :--- | :--- | :--- |
| SRS | Requisitos, rutas, UI, tests | Criterios verificables y trazabilidad |
| Arquitectura | Servidor, rutas, servicios, DB, frontend | Contraste con código y diagramas |
| Modelo de datos | Schema SQL y migraciones | `PRAGMA table_info`, `foreign_key_check` |
| Diccionario | Schema y restricciones | Cobertura de todas las tablas y campos |
| Seguridad | Middlewares, auth, RBAC, configuración | Revisión contra superficie de ataque |
| API | Rutas y controladores | Validación OpenAPI 3.1 |
| Manuales | UI, flujos, tests, operación | Revisión funcional |
| ADRs | Decisiones e historial Git | Alternativas y consecuencias documentadas |
| Diagramas | Código real | Coincidencia con fuentes y enlaces |
| Portal HTML | Todos los documentos | Enlaces, accesibilidad y responsividad |

---

## 10. Criterios de aceptación

La entrega documental se considera completa cuando:

- [ ] Existe `docs/INDICE_DOCUMENTACION.md` con mapa completo.
- [ ] Todos los documentos del núcleo existen y están enlazados.
- [ ] Cada tabla del sistema aparece en el diccionario de datos.
- [ ] Cada requisito crítico tiene trazabilidad a endpoint, tabla o prueba.
- [ ] `docs/openapi.yaml` es válido y refleja endpoints reales.
- [ ] Existe al menos un ADR por decisión arquitectónica relevante.
- [ ] Todos los diagramas JSON parsean y sus HTML son autocontenidos.
- [ ] El portal `docs/index.html` es responsivo y accesible.
- [ ] No hay secretos ni datos personales reales.
- [ ] No hay afirmaciones sin evidencia.
- [ ] Los enlaces internos funcionan.
- [ ] Las pruebas del proyecto continúan pasando.
- [ ] Existe informe final con brechas, supuestos y estado.

---

## 11. Riesgos y mitigaciones

| Riesgo | Mitigación |
| :--- | :--- |
| Documentar funcionalidades inexistentes | Verificación obligatoria contra código y tests |
| Duplicar información entre documentos | Gobernanza por roles y enlaces canónicos |
| Exponer secretos | Revisión de redacción y uso de placeholders |
| Diagramas desactualizados | Generarlos desde código y registrar su fuente |
| Documentos demasiado largos sin navegación | Índice, secciones y enlaces cruzados |
| Cambios de código no reflejados | Checklist de actualización y validación final |
| Ambigüedad de negocio | Marcar `TBD` y no inventar reglas |

---

## 12. Entregables finales

1. Núcleo documental de 13 documentos.
2. Manuales operativos de 5 perfiles.
3. Contrato OpenAPI 3.1.
4. ADRs y plantilla.
5. 10 diagramas Archify en JSON/HTML.
6. Portal HTML de documentación.
7. Acta de aceptación.
8. Informe de validación y cierre.

---

## 13. Próximo paso

Para ejecutar este plan y crear los archivos en el repositorio destino, completar los parámetros de entrada y entregar este documento junto con el prompt maestro de documentación al agente de implementación.
