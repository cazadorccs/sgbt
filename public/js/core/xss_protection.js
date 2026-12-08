// ============================================================================
// CORE: MOTOR DE PREVENCIÓN ACTIVA DE CROSS-SITE SCRIPTING (XSS)
// SGBT MIPPCI - Saneamiento de Entradas, Escape Seguro y Renderizado Protegido
// ============================================================================

(function(window) {
  'use strict';

  /**
   * Mapa de caracteres peligrosos a entidades HTML seguras
   */
  const HTML_ESCAPES = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#x27;',
    '/': '&#x2F;',
    '`': '&#x60;',
    '=': '&#x3D;'
  };

  const ESCAPE_REGEX = /[&<>"'`=\/]/g;

  /**
   * Escapa caracteres especiales de HTML en texto no confiable (nombres, cédulas, notas, errores)
   * @param {*} str - Texto a escapar
   * @returns {string} Texto seguro para incrustar en HTML
   */
  function escapeHTML(str) {
    if (str === null || str === undefined) return '';
    return String(str).replace(ESCAPE_REGEX, char => HTML_ESCAPES[char]);
  }

  /**
   * Sanitiza fragmentos HTML eliminando scripts ejecutables y manejadores inline
   * @param {string} dirty - Cadena con potencial código malicioso
   * @returns {string} HTML sanitizado
   */
  function sanitizeHTML(dirty) {
    if (!dirty || typeof dirty !== 'string') return '';

    const allowedTags = new Set([
      'A', 'B', 'BR', 'DIV', 'EM', 'I', 'LI', 'OL', 'P', 'SMALL',
      'SPAN', 'STRONG', 'U', 'UL'
    ]);

    try {
      const template = document.createElement('template');
      template.innerHTML = dirty;
      const elements = Array.from(template.content.querySelectorAll('*'));

      for (const element of elements) {
        if (!allowedTags.has(element.tagName)) {
          element.remove();
          continue;
        }

        for (const attribute of Array.from(element.attributes)) {
          const name = attribute.name.toLowerCase();
          if (name.startsWith('aria-') || name === 'class' || name === 'title') continue;
          if (element.tagName === 'A' && ['href', 'target', 'rel'].includes(name)) {
            if (name === 'href') {
              try {
                const url = new URL(attribute.value, window.location.origin);
                if (!['http:', 'https:', 'mailto:'].includes(url.protocol)) {
                  element.removeAttribute(attribute.name);
                } else {
                  element.setAttribute('rel', 'noopener noreferrer');
                }
              } catch {
                element.removeAttribute(attribute.name);
              }
            }
            continue;
          }
          element.removeAttribute(attribute.name);
        }
      }

      return template.innerHTML;
    } catch {
      return escapeHTML(dirty);
    }
  }

  /**
   * Asigna texto de forma 100% segura mediante textContent
   */
  function safeSetText(element, text) {
    const el = typeof element === 'string' ? document.getElementById(element) : element;
    if (el) {
      el.textContent = text !== null && text !== undefined ? String(text) : '';
    }
  }

  /**
   * Asigna HTML desinfectado de forma segura
   */
  function safeSetHTML(element, dirtyHTML) {
    const el = typeof element === 'string' ? document.getElementById(element) : element;
    if (el) {
      el.innerHTML = sanitizeHTML(dirtyHTML);
    }
  }

  // Exposición global
  window.escapeHTML = escapeHTML;
  window.sanitizeHTML = sanitizeHTML;
  window.safeSetText = safeSetText;
  window.safeSetHTML = safeSetHTML;
  window.DOMUtils = {
    escape: escapeHTML,
    sanitize: sanitizeHTML,
    setText: safeSetText,
    setHTML: safeSetHTML
  };

})(window);
