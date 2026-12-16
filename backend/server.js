// ============================================================================
// SERVIDOR RESTful BACKEND & GATEWAY FIDO2 / WEBAUTHN / OFFLINE-SYNC
// Arquitectura Modular v2.0 (Rutas, Controladores y Middleware Desacoplados)
// ============================================================================

require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const { readyPromise } = require('./db');
const { errorHandler, rfc7807Middleware } = require('./middleware/error.middleware');
const { idempotencyMiddleware } = require('./middleware/idempotency.middleware');
const { securityHardening, cookieParserMiddleware, xssSanitizerMiddleware } = require('./middleware/security.middleware');
const { authenticate } = require('./middleware/auth.middleware');
const { DEFAULT_PRODUCTION_ORIGIN, getAllowedOrigins, isAllowedOrigin } = require('./services/origin_policy.service');
const { INSTANCE_ID } = require('./services/instance.service');
const apiRoutes = require('./routes');

const app = express();
const PORT = process.env.PORT || 3000;

// Identificador de instancia en todas las respuestas para diagnóstico de sincronización multi-nodo
app.use((req, res, next) => {
  res.setHeader('X-SGBT-Instance', INSTANCE_ID);
  next();
});

// Soporte de formato estándar de errores RFC 7807
app.use(rfc7807Middleware);

// Parser nativo de cookies de sesión HttpOnly
app.use(cookieParserMiddleware);

// Middleware de seguridad y mitigación de ataques de compresión (CVE-2026-111497) y CSP
app.use(securityHardening);

// Redirección forzada a HTTPS en entornos de producción (Mitigación MitM / SSL Stripping)
const canonicalHost = (() => {
  try {
    return new URL(process.env.APP_URL || DEFAULT_PRODUCTION_ORIGIN).host;
  } catch {
    return new URL(DEFAULT_PRODUCTION_ORIGIN).host;
  }
})();
if (process.env.NODE_ENV === 'production') {
  app.use((req, res, next) => {
    const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
    if (!isHttps) {
      const host = req.headers.host || canonicalHost;
      return res.redirect(301, `https://${host}${req.originalUrl}`);
    }
    next();
  });
}

// Configuración de CORS segura con lista blanca y credenciales (Mitigación CWE-942)
const allowedOrigins = getAllowedOrigins(process.env);

app.use(cors({
  credentials: true,
  origin: (origin, callback) => {
    // Los clientes nativos/curl pueden carecer de Origin; los navegadores usan lista exacta.
    if (isAllowedOrigin(origin, allowedOrigins, process.env)) {
      return callback(null, true);
    }
    return callback(new Error('Bloqueado por política CORS: origen no autorizado.'));
  }
}));

// Límite de carga para rutas específicas que requieren envío de fotos o ingesta masiva (50MB)
const largePayloadPaths = [
  '/api/v1/payroll/batch-import',
  '/api/v1/payroll/root-file/audit',
  '/api/v1/payroll/root-file/import',
  '/api/v1/admin/workers/batch',
  '/api/v1/auth/enroll'
];
app.use(largePayloadPaths, express.json({
  limit: '50mb',
  verify: (req, res, buf) => {
    req.rawBody = buf.toString();
  }
}));
app.use(largePayloadPaths, express.urlencoded({ limit: '50mb', extended: true }));

// Límite seguro predeterminado de 2MB para el resto de endpoints de la API (Mitigación DoS)
app.use(express.json({
  limit: '2mb',
  verify: (req, res, buf) => {
    req.rawBody = buf.toString();
  }
}));
app.use(express.urlencoded({ limit: '2mb', extended: true }));

// Sanitización activa contra Cross-Site Scripting (XSS) en payloads JSON y formularios
app.use(xssSanitizerMiddleware);

// Ruta segura de acceso a la consola de administración institucional (/coseg)
app.get(/^\/coseg(\/.*)?$/, (req, res) => {
  res.sendFile(path.join(__dirname, '../public/index.html'));
});

// Ruta para la vista independiente de Registro y Auditoría de Entregas en Vivo (/entregas)
app.get(/^\/entregas(\/.*)?$/, (req, res) => {
  res.sendFile(path.join(__dirname, '../public/entregas/index.html'));
});

// Ruta para el Puesto de Operador de Despacho (/operador)
app.get(/^\/operador(\/.*)?$/, (req, res) => {
  res.sendFile(path.join(__dirname, '../public/operador.html'));
});

// Ruta para la Estación Dedicada de Supervisión y Despacho Manual por Laptop (/supervisor)
app.get(/^\/supervisor(\/.*)?$/, (req, res) => {
  res.sendFile(path.join(__dirname, '../public/supervisor/index.html'));
});

// Ruta para el Simulador Dual de Despacho (Beneficiario / Mesa de Despacho) (/simulador)
app.get(/^\/simulador(\/.*)?$/, (req, res) => {
  res.sendFile(path.join(__dirname, '../public/simulador/index.html'));
});

// Opciones de almacenamiento en caché HTTP y Edge CDN para activos estáticos (Fase 1: Escalabilidad Horizontal)
const staticCacheOptions = {
  maxAge: '1d',
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html')) {
      res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
    } else if (filePath.match(/\.(css|js|woff2?|ttf|eot|svg|png|jpe?g|webp|ico|mp4)$/i)) {
      res.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
    }
  }
};

// Servidor de estáticos (PWA, CSS, JS, Assets)
app.use(express.static(path.join(__dirname, '../public'), staticCacheOptions));
app.use('/diagrams', express.static(path.join(__dirname, '../public/diagrams'), staticCacheOptions));
app.use('/docs/diagrams', express.static(path.join(__dirname, '../public/diagrams'), staticCacheOptions));
app.use('/docs', express.static(path.join(__dirname, '../public/docs'), staticCacheOptions));
app.use('/docs', express.static(path.join(__dirname, '../docs'), staticCacheOptions));

const { auditLoggerMiddleware } = require('./middleware/audit_logger.middleware');
const { sanitizeEndpoint } = require('./services/logger.service');

// Middleware de auditoría universal y traza de peticiones HTTP
app.use(auditLoggerMiddleware);
app.use((req, res, next) => {
  if (req.path.startsWith('/api/')) {
    const t0 = Date.now();
    res.on('finish', () => {
      const dur = Date.now() - t0;
      console.log(`[HTTP ${res.statusCode}] ${req.method} ${sanitizeEndpoint(req.originalUrl)} - ${dur}ms`);
    });
  }
  next();
});

// Middleware de sincronización para Vercel Serverless / SQLite en frío
app.use(async (req, res, next) => {
  try {
    if (readyPromise) {
      await readyPromise;
    }
    next();
  } catch (err) {
    console.error('[DB WAIT ERROR]', err);
    const isProd = process.env.NODE_ENV === 'production';
    res.status(500).json({
      error: isProd
        ? 'La base de datos se está inicializando o no está disponible temporalmente. Intente nuevamente en unos instantes.'
        : ('La base de datos se está inicializando: ' + err.message)
    });
  }
});

// Redirecciones amigables a la documentación interactiva OpenAPI 3.1
app.get('/docs', (req, res) => res.redirect('/api/v1/docs'));
app.get('/api/docs', (req, res) => res.redirect('/api/v1/docs'));

// Rutas amigables para los manuales interactivos WebGL 3D
app.get('/docs/manual_usuario_interactivo', (req, res) => {
  res.sendFile(path.join(__dirname, '../public/docs/manual_usuario_interactivo.html'));
});
app.get('/docs/manual_sistema_interactivo', (req, res) => {
  res.sendFile(path.join(__dirname, '../public/docs/manual_sistema_interactivo.html'));
});
app.get('/docs/manual_administracion_interactivo', (req, res) => {
  res.sendFile(path.join(__dirname, '../public/docs/manual_administracion_interactivo.html'));
});

// Cabeceras Anti-Caché para endpoints de la API (Evita retención indebida en CDN/Edge y navegadores)
app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});

// Soporte de idempotencia en peticiones mutadoras de la API (RFC / Idempotency-Key)
// Autenticar antes de leer/escribir respuestas idempotentes evita replay cacheado sin sesión.
app.use('/api', authenticate);
app.use('/api', idempotencyMiddleware);

// Montaje de rutas de la API REST v1
app.use('/api/v1', apiRoutes);

// Captura de 404 para rutas de API en formato RFC 7807 (Problem Details)
app.use('/api', (req, res) => {
  res.status(404).problem({
    type: 'https://tools.ietf.org/html/rfc7807',
    title: 'Endpoint No Encontrado',
    status: 404,
    detail: `La ruta solicitada [${req.method}] ${req.originalUrl} no existe en este servidor.`
  });
});

// Manejador centralizado de errores
app.use(errorHandler);

// Iniciar servidor local o exportar para Vercel Serverless
if (process.env.NODE_ENV !== 'test' && !process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(`================================================================`);
    console.log(`🚀 Plataforma Combos Alimenticios con Passkeys & Offline-First`);
    console.log(`📡 Servidor RESTful activo en: http://localhost:${PORT}`);
    console.log(`🔒 Motor Criptográfico: ECDSA P-256 (ES256) / FIDO2 Relying Party`);
    console.log(`💾 Base de datos: SQLite/PostgreSQL con índice estricto idx_unique_daily_claim`);
    console.log(`🧱 Arquitectura: 100% Modular (Routes, Controllers, Middleware)`);
    console.log(`================================================================`);
  });
}

module.exports = app;
module.exports.app = app;
