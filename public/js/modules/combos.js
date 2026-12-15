// ============================================================================
// MODULE: COMBOS, LOGISTICS, CAMPAIGNS & DISTRIBUTION POINTS
// ============================================================================

let cachedDistributionPoints = [];
let cachedCombos = [];
let cachedCombosList = [];
let cachedCampaignsList = [];
let currentCombosGrouping = 'campaign'; // 'campaign' | 'flat'
let currentCombosCampaignFilter = 'all'; // 'all' | 'unassigned' | <uuid>
let currentCombosSortOrder = 'campaign_desc';
const escapeCampaignHTML = value => window.escapeHTML
  ? window.escapeHTML(value)
  : String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));

window.populateComboCampaignModalSelect = async function(selectedId = '') {
  const select = document.getElementById('comboCampaignSelect');
  if (!select) return;

  if (!cachedCampaignsList || cachedCampaignsList.length === 0) {
    try {
      const res = await API.get('/api/v1/admin/campaigns');
      cachedCampaignsList = Array.isArray(res) ? res : (res && res.campaigns ? res.campaigns : []);
    } catch (e) {
      console.warn('No se pudieron precargar jornadas para modal:', e);
    }
  }

  select.innerHTML = '<option value="">🌐 Sin Jornada Fija (Beneficio Permanente / Multijornada)</option>';
  cachedCampaignsList.forEach(camp => {
    const opt = document.createElement('option');
    opt.value = camp.id;
    const statusText = camp.status === 'en_curso' || camp.status === 'active' ? 'EN CURSO' : (camp.status === 'suspendida' ? 'SUSPENDIDA' : (camp.status === 'scheduled' || camp.status === 'programada' ? 'PROGRAMADA' : 'FINALIZADA'));
    opt.textContent = `📅 ${camp.name} [${statusText}]`;
    if (camp.id === selectedId) opt.selected = true;
    select.appendChild(opt);
  });
  if (selectedId) {
    select.value = selectedId;
  }
};

function updateCombosToolbarCampaignFilter() {
  const filterSelect = document.getElementById('filterCombosCampaignSelect');
  if (!filterSelect) return;

  const currentVal = filterSelect.value || currentCombosCampaignFilter || 'all';
  filterSelect.innerHTML = `
    <option value="all">🌐 Todas las Jornadas</option>
    <option value="unassigned">🌐 Combos Permanentes / Sin Jornada</option>
  `;

  cachedCampaignsList.forEach(camp => {
    const opt = document.createElement('option');
    opt.value = camp.id;
    const statusText = camp.status === 'en_curso' || camp.status === 'active' ? 'En Curso' : (camp.status === 'suspendida' ? 'Suspendida' : (camp.status === 'scheduled' || camp.status === 'programada' ? 'Programada' : 'Finalizada'));
    opt.textContent = `📅 ${camp.name} (${statusText})`;
    filterSelect.appendChild(opt);
  });

  if ([...filterSelect.options].some(o => o.value === currentVal)) {
    filterSelect.value = currentVal;
  } else {
    filterSelect.value = 'all';
    currentCombosCampaignFilter = 'all';
  }
}

function buildComboCardElement(c) {
  const card = document.createElement('div');
  
  let cardClass = 'package-card';
  let icon = '⭐';
  let tagClass = 'badge-viveres';
  let categoryLabel = (c.category || '').replace('_', ' ').toUpperCase();

  switch (c.category) {
    case 'bolsa_viveres':
      cardClass += ' viveres-card';
      icon = '📦';
      tagClass = 'badge-viveres';
      categoryLabel = 'VÍVERES SECOS';
      break;
    case 'combo_proteico':
    case 'proteico':
      cardClass += ' proteina-card';
      icon = '🍗';
      tagClass = 'badge-proteina';
      categoryLabel = 'PROTEÍNA FRESCA';
      break;
    case 'utiles_escolares':
      cardClass += ' escolar-card';
      icon = '🎒';
      tagClass = 'badge-escolar';
      categoryLabel = 'ÚTILES ESCOLARES';
      break;
    case 'combo_higienico':
      cardClass += ' higienico-card';
      icon = '🧼';
      tagClass = 'badge-higienico';
      categoryLabel = 'HIGIENE & ASEO';
      break;
    case 'dotacion_uniformes':
      cardClass += ' dotacion-card';
      icon = '🦺';
      tagClass = 'badge-dotacion';
      categoryLabel = 'DOTACIÓN & UNIFORME';
      break;
    case 'combo_navideno':
      cardClass += ' especial-card';
      icon = '🎁';
      tagClass = 'badge-proteina';
      categoryLabel = 'EDICIÓN NAVIDEÑA';
      break;
    case 'combo_salud':
      cardClass += ' higienico-card';
      icon = '💊';
      tagClass = 'badge-higienico';
      categoryLabel = 'BOTIQUÍN & SALUD';
      break;
    default:
      cardClass += ' especial-card';
      icon = '⭐';
      tagClass = 'badge-viveres';
      break;
  }

  if (!c.is_active) {
    cardClass += ' combo-card-inactive';
  }

  const rubrosText = c.items_detail || c.description || '';
  const rubros = rubrosText.split(/,|\n/).map(r => r.trim()).filter(Boolean);
  const rubrosHtml = rubros.length > 0 
    ? `<div style="margin: 0.6rem 0; font-size: 0.76rem; color: #334155; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; padding: 0.5rem 0.75rem;">
         <strong style="color: #0284c7; display: block; margin-bottom: 0.25rem;">📋 Rubros Incluidos:</strong>
         <ul style="margin: 0; padding-left: 1.1rem; line-height: 1.4;">
            ${rubros.slice(0, 5).map(item => `<li>${escapeCampaignHTML(item)}</li>`).join('')}
           ${rubros.length > 5 ? `<li style="color: #64748b; font-style: italic;">... y ${rubros.length - 5} rubros más</li>` : ''}
         </ul>
       </div>`
     : `<p style="font-size: 0.8rem; color: #64748b; margin-bottom: 0.6rem;">${escapeCampaignHTML(c.description || 'Sin descripción')}</p>`;

  const isCold = (c.conservation || '').includes('Frío');

  // Badge de Jornada Institucional
  let campaignBadgeHtml = '';
  if (c.campaign_name) {
    const isAct = c.campaign_status === 'en_curso' || c.campaign_status === 'active';
    const isSusp = c.campaign_status === 'suspendida';
    const isSched = c.campaign_status === 'programada' || c.campaign_status === 'scheduled';
    const bg = isAct ? '#dcfce7' : (isSusp ? '#fef3c7' : (isSched ? '#fef9c3' : '#f1f5f9'));
    const color = isAct ? '#15803d' : (isSusp ? '#b45309' : (isSched ? '#854d0e' : '#475569'));
    const border = isAct ? '#bbf7d0' : (isSusp ? '#fde68a' : (isSched ? '#fef08a' : '#cbd5e1'));
    const dot = isAct ? '🟢' : (isSusp ? '⏸️' : (isSched ? '🟡' : '⚪'));
    const label = isAct ? 'EN CURSO (ACTIVA)' : (isSusp ? 'SUSPENDIDA' : (isSched ? 'PROGRAMADA' : 'FINALIZADA'));
    campaignBadgeHtml = `
      <div style="margin: 0.35rem 0 0.5rem 0; display: flex; align-items: center; justify-content: space-between; gap: 0.4rem; font-size: 0.72rem; background: ${bg}; color: ${color}; border: 1px solid ${border}; padding: 0.25rem 0.55rem; border-radius: 6px; font-weight: 700;">
        <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 200px;" title="Jornada: ${escapeCampaignHTML(c.campaign_name)}">
          📅 ${escapeCampaignHTML(c.campaign_name)}
        </span>
        <span style="font-size: 0.65rem; white-space: nowrap;">${dot} ${label}</span>
      </div>
    `;
  } else {
    campaignBadgeHtml = `
      <div style="margin: 0.35rem 0 0.5rem 0; display: flex; align-items: center; gap: 0.4rem; font-size: 0.7rem; background: #f8fafc; color: #64748b; border: 1px dashed #cbd5e1; padding: 0.2rem 0.55rem; border-radius: 6px; font-weight: 600;">
        <span>🌐</span>
        <span>Beneficio Permanente / Multijornada</span>
      </div>
    `;
  }

  card.className = cardClass;
  card.style.opacity = c.is_active ? '1' : '0.78';
  card.style.border = c.is_active ? '1px solid rgba(2, 132, 199, 0.25)' : '1px dashed #cbd5e1';

  card.innerHTML = `
    <div class="package-card-header" style="display: flex; justify-content: space-between; align-items: flex-start; gap: 0.5rem;">
      <div class="package-card-title">
        <span style="font-size: 1.05rem; font-weight: 800;">${escapeCampaignHTML(c.icon || icon)} ${escapeCampaignHTML(c.name)}</span>
      </div>
      <div style="display: flex; gap: 0.35rem; align-items: center;">
        <span class="package-card-badge ${tagClass}">${categoryLabel}</span>
        <span class="badge" style="background: ${c.is_active ? '#dcfce7' : '#fee2e2'}; color: ${c.is_active ? '#15803d' : '#991b1b'}; font-weight: 800; font-size: 0.68rem; padding: 0.2rem 0.5rem; border-radius: 999px; border: 1px solid ${c.is_active ? '#bbf7d0' : '#fecaca'};">
          ${c.is_active ? '● Activo' : '○ Inactivo'}
        </span>
      </div>
    </div>
    ${campaignBadgeHtml}
    ${c.mesa_name ? `
      <div style="display: flex; gap: 0.35rem; align-items: center; margin: 0.25rem 0 0.5rem 0; flex-wrap: wrap;">
        <span style="font-size: 0.72rem; font-weight: 800; background: #f1f5f9; color: #1e293b; padding: 0.15rem 0.5rem; border-radius: 4px; border: 1px solid #cbd5e1;">📍 ${escapeCampaignHTML(c.mesa_name)}</span>
        <span style="font-size: 0.72rem; font-weight: 700; background: ${isCold ? '#e0f2fe' : '#f0fdf4'}; color: ${isCold ? '#0369a1' : '#166534'}; padding: 0.15rem 0.5rem; border-radius: 4px; border: 1px solid ${isCold ? '#bae6fd' : '#bbf7d0'};">
          ${isCold ? '❄️ Cadena de Frío' : '🌡️ Ambiente'}
        </span>
        ${c.weight_kg ? `<span style="font-size: 0.7rem; color: #475569; font-weight: 700;">⚖️ ~${c.weight_kg} kg</span>` : ''}
        ${c.target_qty ? `<span style="font-size: 0.7rem; color: #64748b; font-weight: 600;">(Cuota: ${c.target_qty})</span>` : ''}
      </div>
    ` : ''}
    ${rubrosHtml}
    
    <!-- BARRA DE GESTIÓN: ACTIVAR/DESACTIVAR, EDITAR Y ELIMINAR -->
    <div class="combo-meta" style="font-size: 0.75rem; border-top: 1px solid #f1f5f9; padding-top: 0.65rem; margin-top: 0.5rem; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 0.4rem;">
      <span style="color: #64748b; font-size: 0.72rem;">📦 ${escapeCampaignHTML(c.dietary_info || (c.conservation ? c.conservation : 'Almacén Estándar'))}</span>
      <div style="display: flex; gap: 0.35rem; align-items: center; margin-left: auto;">
        <!-- BOTÓN ACTIVAR / DESACTIVAR -->
        <button class="btn btn-outline btn-toggle-combo" data-id="${escapeCampaignHTML(c.id)}" data-name="${escapeCampaignHTML(c.name)}" style="padding: 0.22rem 0.6rem; font-size: 0.72rem; font-weight: 700; border-radius: 6px; ${c.is_active ? 'border-color: #fde047; color: #854d0e; background: #fefce8;' : 'border-color: #86efac; color: #166534; background: #f0fdf4;'}" title="${c.is_active ? 'Desactivar este combo' : 'Activar este combo'}">
          ${c.is_active ? '⏸️ Desactivar' : '▶️ Activar'}
        </button>

        <!-- BOTÓN EDITAR -->
        <button class="btn btn-outline btn-edit-combo" data-id="${escapeCampaignHTML(c.id)}" style="padding: 0.22rem 0.6rem; font-size: 0.72rem; font-weight: 700; border-color: #bae6fd; color: #0284c7; background: #f0f9ff; border-radius: 6px;" title="Editar datos y rubros del combo">
          ✏️ Editar
        </button>

        <!-- BOTÓN ELIMINAR -->
        <button class="btn btn-outline btn-delete-combo" data-id="${escapeCampaignHTML(c.id)}" style="padding: 0.22rem 0.5rem; font-size: 0.72rem; border-color: #fca5a5; color: #dc2626; border-radius: 6px;" title="Eliminar del catálogo">
          🗑️
        </button>
      </div>
    </div>
  `;
  return card;
}

function attachComboCardActionListeners() {
  document.querySelectorAll('.btn-toggle-combo').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (btn.dataset.busy === '1') return;
      btn.dataset.busy = '1';
      const id = btn.getAttribute('data-id');
      btn.disabled = true;
      try {
        let res;
        if (window.API && typeof window.API.patch === 'function') {
          res = await window.API.patch(`/api/v1/admin/combos/${id}/toggle-status`, {});
        } else {
          const resp = await fetch(`/api/v1/admin/combos/${id}/toggle-status`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' }
          });
          res = await resp.json();
        }

        // Actualización optimista inmediata de la ficha con el estado devuelto
        if (res && typeof res.is_active !== 'undefined') {
          const idx = cachedCombos.findIndex(item => item.id === id);
          if (idx !== -1) {
            cachedCombos[idx].is_active = res.is_active ? 1 : 0;
            if (typeof renderCombosView === 'function') renderCombosView();
          }
        }

        const isPartial = !!(res && res.cloud_synced === false);
        if (window.Toast && typeof window.Toast[isPartial ? 'warning' : 'success'] === 'function') {
          window.Toast[isPartial ? 'warning' : 'success'](res.message);
        } else if (typeof window.showToast === 'function') {
          window.showToast(res.message, isPartial ? 'warning' : 'success');
        }
        if (!isPartial && typeof SoundManager !== 'undefined' && SoundManager.playSuccess) SoundManager.playSuccess();
        await loadCombosCatalog();
        if (typeof window.refreshPortalData === 'function') await window.refreshPortalData();
        if (window.ManualDispatch && typeof window.ManualDispatch.loadTodaySummary === 'function') {
          await window.ManualDispatch.loadTodaySummary();
        }
        window.dispatchEvent(new CustomEvent('combos:updated', { detail: res }));
      } catch (err) {
        console.error('[TOGGLE COMBO ERROR]', err);
        if (window.Toast && typeof window.Toast.error === 'function') {
          window.Toast.error('Error al cambiar estado: ' + err.message);
        } else if (typeof window.showToast === 'function') {
          window.showToast('Error al cambiar estado: ' + err.message, 'error');
        }
      } finally {
        btn.disabled = false;
        delete btn.dataset.busy;
      }
    });
  });

  document.querySelectorAll('.btn-edit-combo').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.getAttribute('data-id');
      const combo = cachedCombos.find(item => item.id === id);
      if (combo && typeof window.openEditComboModal === 'function') {
        window.openEditComboModal(combo);
      }
    });
  });

  document.querySelectorAll('.btn-delete-combo').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = btn.getAttribute('data-id');
      await handleComboDelete(id, btn);
    });
  });
}

// Handler unificado para eliminar combo con lógica de soft/hard delete
async function handleComboDelete(id, btn) {
  if (btn.dataset.busy === '1') return;
  btn.dataset.busy = '1';
  btn.disabled = true;
  try {
    let delData;
    const deleteUrl = `/api/v1/admin/combos/${id}`;
    if (window.API && typeof window.API.delete === 'function') {
      delData = await window.API.delete(deleteUrl);
    } else {
      const resp = await fetch(deleteUrl, { method: 'DELETE' });
      delData = await resp.json();
    }

    console.log('[DELETE COMBO RESPONSE]', delData);

    // Si el combo tenía historial y se hizo soft delete, preguntar si forzar hard delete
    if (delData.hasHistory && delData.action === 'deactivated') {
      const forceConfirm = confirm(
        '⚠️ Este combo tiene historial de entregas/jornadas.\n\n' +
        'Se ha desactivado (soft delete) para conservar la trazabilidad.\n\n' +
        '¿Desea ELIMINARLO DEFINITIVAMENTE (hard delete)?\n' +
        'Esto borrará el combo y sus vínculos a jornadas permanentemente.'
      );
      if (forceConfirm) {
        // Segunda llamada con force=true
        const forceUrl = `/api/v1/admin/combos/${id}?force=true`;
        if (window.API && typeof window.API.delete === 'function') {
          delData = await window.API.delete(forceUrl);
        } else {
          const resp = await fetch(forceUrl, { method: 'DELETE' });
          delData = await resp.json();
        }
      }
    }

    const isPartial = !!(delData && delData.cloud_synced === false);
    if (window.Toast && typeof window.Toast[isPartial ? 'warning' : 'info'] === 'function') {
      window.Toast[isPartial ? 'warning' : 'info'](delData.message || 'Beneficio procesado');
    } else if (typeof window.showToast === 'function') {
      window.showToast(delData.message || 'Beneficio procesado', isPartial ? 'warning' : 'info');
    }
    await loadCombosCatalog();
    if (typeof window.refreshPortalData === 'function') await window.refreshPortalData();
    if (window.ManualDispatch && typeof window.ManualDispatch.loadTodaySummary === 'function') {
      await window.ManualDispatch.loadTodaySummary();
    }
    window.dispatchEvent(new CustomEvent('combos:updated', { detail: delData }));
  } catch (err) {
    console.error('[DELETE COMBO ERROR]', err);
    if (window.Toast && typeof window.Toast.error === 'function') {
      window.Toast.error('Error al eliminar beneficio: ' + err.message);
    } else if (typeof window.showToast === 'function') {
      window.showToast('Error al eliminar beneficio: ' + err.message, 'error');
    }
  } finally {
    btn.disabled = false;
    delete btn.dataset.busy;
  }
}

window.renderCombosView = function() {
  const grid = document.getElementById('combosCatalogGrid');
  if (!grid) return;

  grid.innerHTML = '';

  // 1. Filtrado
  let filtered = [...cachedCombos];
  if (currentCombosCampaignFilter === 'unassigned') {
    filtered = filtered.filter(c => !c.campaign_id);
  } else if (currentCombosCampaignFilter !== 'all') {
    filtered = filtered.filter(c => c.campaign_id === currentCombosCampaignFilter);
  }

  // Actualizar contador
  const badgeCounter = document.getElementById('combosCatalogCounterBadge');
  if (badgeCounter) {
    badgeCounter.textContent = `${filtered.length} ${filtered.length === 1 ? 'combo' : 'combos'}`;
  }

  // Si está vacío
  if (filtered.length === 0) {
    grid.innerHTML = `
      <div style="text-align: center; padding: 2.5rem 1.5rem; color: #475569; background: #ffffff; border: 2px dashed #cbd5e1; border-radius: var(--radius-md); box-shadow: 0 2px 8px rgba(0,0,0,0.03);">
        <div style="font-size: 2.2rem; margin-bottom: 0.5rem;">📦</div>
        <div style="font-size: 1.05rem; font-weight: 800; color: #0f172a; margin-bottom: 0.35rem;">No se encontraron beneficios con los filtros aplicados</div>
        <p style="font-size: 0.82rem; color: #64748b; margin-bottom: 1.25rem; max-width: 480px; margin-left: auto; margin-right: auto; line-height: 1.45;">
          ${currentCombosCampaignFilter !== 'all' ? 'No hay combos asociados a la jornada seleccionada.' : 'Configure los combos institucionales para las jornadas de despacho.'}
        </p>
        <button type="button" class="btn btn-primary" onclick="if(typeof openCreateComboModal === 'function') openCreateComboModal();" style="font-size: 0.85rem; font-weight: 700; padding: 0.65rem 1.4rem; display: inline-flex; align-items: center; gap: 0.45rem;">
          <svg class="icon-svg icon-xs" viewBox="0 0 24 24"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
          <span>Crear Nuevo Beneficio Institucional</span>
        </button>
      </div>
    `;
    return;
  }

  // 2. Ordenamiento
  filtered.sort((a, b) => {
    switch (currentCombosSortOrder) {
      case 'campaign_desc': {
        if (a.campaign_id && !b.campaign_id) return -1;
        if (!a.campaign_id && b.campaign_id) return 1;
        const dateA = a.campaign_start_date || a.created_at || '';
        const dateB = b.campaign_start_date || b.created_at || '';
        if (dateB !== dateA) return dateB.localeCompare(dateA);
        return (a.name || '').localeCompare(b.name || '');
      }
      case 'campaign_asc': {
        if (a.campaign_id && !b.campaign_id) return -1;
        if (!a.campaign_id && b.campaign_id) return 1;
        const dateA = a.campaign_start_date || a.created_at || '';
        const dateB = b.campaign_start_date || b.created_at || '';
        if (dateA !== dateB) return dateA.localeCompare(dateB);
        return (a.name || '').localeCompare(b.name || '');
      }
      case 'name_asc':
        return (a.name || '').localeCompare(b.name || '');
      case 'name_desc':
        return (b.name || '').localeCompare(a.name || '');
      case 'weight_desc':
        return (parseFloat(b.weight_kg) || 0) - (parseFloat(a.weight_kg) || 0);
      case 'status_active': {
        const actA = a.is_active ? 1 : 0;
        const actB = b.is_active ? 1 : 0;
        if (actB !== actA) return actB - actA;
        return (a.name || '').localeCompare(b.name || '');
      }
      default:
        return 0;
    }
  });

  // 3. Renderizado según modo de agrupación
  if (currentCombosGrouping === 'campaign') {
    const groups = new Map();
    filtered.forEach(c => {
      const key = c.campaign_id || '__unassigned__';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(c);
    });

    const sortedGroupKeys = Array.from(groups.keys()).sort((k1, k2) => {
      if (k1 === '__unassigned__') return 1;
      if (k2 === '__unassigned__') return -1;
      const c1 = groups.get(k1)[0];
      const c2 = groups.get(k2)[0];
      if (currentCombosSortOrder === 'campaign_asc') {
        const d1 = c1.campaign_start_date || '';
        const d2 = c2.campaign_start_date || '';
        return d1.localeCompare(d2);
      } else {
        const d1 = c1.campaign_start_date || '';
        const d2 = c2.campaign_start_date || '';
        return d2.localeCompare(d1);
      }
    });

    sortedGroupKeys.forEach(key => {
      const combosInGroup = groups.get(key);
      const isUnassigned = key === '__unassigned__';
      const sample = combosInGroup[0];

      const groupSection = document.createElement('div');
      groupSection.className = 'campaign-combos-group-block';
      groupSection.style.cssText = `
        background: #ffffff;
        border: 1px solid #e2e8f0;
        border-radius: var(--radius-md);
        box-shadow: 0 2px 6px rgba(0,0,0,0.03);
        padding: 1.25rem;
        display: flex;
        flex-direction: column;
        gap: 1rem;
      `;

      let headerHtml = '';
      if (isUnassigned) {
        headerHtml = `
          <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 2px dashed #e2e8f0; padding-bottom: 0.75rem; flex-wrap: wrap; gap: 0.5rem;">
            <div style="display: flex; align-items: center; gap: 0.5rem;">
              <span style="font-size: 1.4rem;">🌐</span>
              <div>
                <h4 style="margin: 0; font-size: 1rem; font-weight: 800; color: #1e293b;">Combos Permanentes & Multijornada</h4>
                <div style="font-size: 0.74rem; color: #64748b;">Disponibles para asignación libre o despachos generales en cualquier punto</div>
              </div>
            </div>
            <span class="badge" style="background: #f1f5f9; color: #475569; font-weight: 700; font-size: 0.74rem; padding: 0.3rem 0.65rem; border-radius: 999px; border: 1px solid #cbd5e1;">
              📦 ${combosInGroup.length} ${combosInGroup.length === 1 ? 'combo disponible' : 'combos disponibles'}
            </span>
          </div>
        `;
      } else {
        const isAct = sample.campaign_status === 'en_curso' || sample.campaign_status === 'active';
        const isSusp = sample.campaign_status === 'suspendida';
        const isSched = sample.campaign_status === 'programada' || sample.campaign_status === 'scheduled';
        const statusBadge = isAct
          ? '<span class="badge" style="background: #dcfce7; color: #15803d; font-weight: 800; font-size: 0.72rem; padding: 0.25rem 0.6rem; border-radius: 999px; border: 1px solid #bbf7d0;">🟢 En Curso (Activa)</span>'
          : (isSusp
             ? '<span class="badge" style="background: #fef3c7; color: #b45309; font-weight: 800; font-size: 0.72rem; padding: 0.25rem 0.6rem; border-radius: 999px; border: 1px solid #fde68a;">⏸️ Suspendida</span>'
             : (isSched
                ? '<span class="badge" style="background: #fef9c3; color: #854d0e; font-weight: 800; font-size: 0.72rem; padding: 0.25rem 0.6rem; border-radius: 999px; border: 1px solid #fef08a;">🟡 Programada</span>'
                : '<span class="badge" style="background: #f1f5f9; color: #475569; font-weight: 700; font-size: 0.72rem; padding: 0.25rem 0.6rem; border-radius: 999px; border: 1px solid #cbd5e1;">⚪ Finalizada</span>'));

        const dateRangeText = (sample.campaign_start_date || sample.campaign_end_date)
          ? `🗓️ ${sample.campaign_start_date || ''} ${sample.campaign_end_date ? '→ ' + sample.campaign_end_date : ''}`
          : '';

        headerHtml = `
          <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid #f1f5f9; padding-bottom: 0.75rem; flex-wrap: wrap; gap: 0.5rem;">
            <div style="display: flex; align-items: center; gap: 0.6rem;">
              <span style="font-size: 1.4rem;">📅</span>
              <div>
                <div style="display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap;">
          <h4 style="margin: 0; font-size: 1.05rem; font-weight: 800; color: #0f172a;">${escapeCampaignHTML(sample.campaign_name || 'Jornada Institucional')}</h4>
                  ${statusBadge}
                </div>
                ${dateRangeText ? `<div style="font-size: 0.74rem; color: #64748b; margin-top: 0.15rem; font-weight: 600;">${dateRangeText}</div>` : ''}
              </div>
            </div>
            <div style="display: flex; align-items: center; gap: 0.5rem;">
              <span class="badge" style="background: #e0f2fe; color: #0369a1; font-weight: 800; font-size: 0.74rem; padding: 0.3rem 0.65rem; border-radius: 999px; border: 1px solid #bae6fd;">
                🍱 ${combosInGroup.length} ${combosInGroup.length === 1 ? 'combo asignado' : 'combos asignados'}
              </span>
            </div>
          </div>
        `;
      }

      groupSection.innerHTML = headerHtml;

      const subGrid = document.createElement('div');
      subGrid.className = 'combos-group-subgrid';
      subGrid.style.cssText = 'display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 1rem;';

      combosInGroup.forEach(c => {
        subGrid.appendChild(buildComboCardElement(c));
      });

      groupSection.appendChild(subGrid);
      grid.appendChild(groupSection);
    });
  } else {
    // Cuadrícula plana continua
    const flatGrid = document.createElement('div');
    flatGrid.className = 'combos-flat-grid';
    flatGrid.style.cssText = 'display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 1.25rem;';

    filtered.forEach(c => {
      flatGrid.appendChild(buildComboCardElement(c));
    });

    grid.appendChild(flatGrid);
  }

  // Delegar eventos de botones
  attachComboCardActionListeners();
};

window.loadCombosCatalog = async function() {
  const grid = document.getElementById('combosCatalogGrid');
  if (!grid) return;

  try {
    const [combosRes, campaignsRes] = await Promise.allSettled([
      API.get('/api/v1/admin/combos?_t=' + Date.now()),
      API.get('/api/v1/admin/campaigns')
    ]);

    if (combosRes.status === 'fulfilled') {
      const combos = combosRes.value;
      cachedCombos = Array.isArray(combos) ? combos : (combos && combos.combos ? combos.combos : []);
    } else {
      console.warn('Error cargando combos:', combosRes.reason);
    }

    if (campaignsRes.status === 'fulfilled') {
      const camps = campaignsRes.value;
      cachedCampaignsList = Array.isArray(camps) ? camps : (camps && camps.campaigns ? camps.campaigns : []);
    }

    updateCombosToolbarCampaignFilter();
    renderCombosView();
  } catch (err) {
    console.error('[LOAD COMBOS ERROR]', err);
  }
};

window.openCreateComboModal = async function(preset = null) {
  if (!document.getElementById('createComboModalBackdrop') && typeof loadTemplates === 'function') {
    await loadTemplates();
  }
  const modal = document.getElementById('createComboModalBackdrop');
  if (!modal) {
    console.error('Modal #createComboModalBackdrop no encontrado');
    return;
  }

  const form = document.getElementById('createComboForm');
  if (form) form.reset();

  const idInput = document.getElementById('comboIdInput');
  if (idInput) idInput.value = '';

  const modalTitle = document.getElementById('comboModalTitle');
  if (modalTitle) modalTitle.textContent = '⚙️ Configurar Nuevo Beneficio Institucional';

  const submitBtn = document.getElementById('btnSubmitCreateCombo');
  if (submitBtn) {
    submitBtn.disabled = false;
    submitBtn.textContent = '💾 Guardar e Incorporar al Catálogo';
  }

  const activeCheckbox = document.getElementById('comboActiveCheckbox');
  const activeLabel = document.getElementById('comboActiveLabel');
  if (activeCheckbox) activeCheckbox.checked = true;
  if (activeLabel) {
    activeLabel.textContent = 'ACTIVO';
    activeLabel.style.color = '#16a34a';
  }

  // Establecer icono por defecto para nuevo combo
  const iconSelect = document.getElementById('comboIconSelect');
  if (iconSelect) iconSelect.value = '🍱';

  if (typeof populateComboCampaignModalSelect === 'function') {
    await populateComboCampaignModalSelect('');
  }

  if (preset === 'escolares') {
    const nameInput = document.getElementById('comboNameInput');
    const catSelect = document.getElementById('comboCategorySelect');
    const iconSelect = document.getElementById('comboIconSelect');
    const logSelect = document.getElementById('comboLogisticSelect');
    const itemsInput = document.getElementById('comboItemsInput');
    const mesaInput = document.getElementById('comboMesaInput');
    const weightInput = document.getElementById('comboWeightInput');
    const groupSelect = document.getElementById('comboTargetGroupSelect');
    const caloriesInput = document.getElementById('comboCaloriesInput');

    if (nameInput) nameInput.value = 'Combo Escolar "Paso a Clases" MIPPCI';
    if (catSelect) catSelect.value = 'utiles_escolares';
    if (iconSelect) iconSelect.value = '🎒';
    if (logSelect) logSelect.value = 'Almacén Seco / Logística Estándar';
    if (itemsInput) itemsInput.value = '6 Cuadernos engrapados, 1 Morral tricolor impermeable, 1 Caja de lápices grafito 2B, 1 Juego de geometría, 1 Caja de creyones de madera, 1 Pega blanca líquida, 1 Tijera escolar, 1 Sacapuntas';
    if (mesaInput) mesaInput.value = 'Mesa 3 - Educación & Familia';
    if (weightInput) weightInput.value = 3.5;
    if (groupSelect) groupSelect.value = 'Personal con Hijos / Cargas Familiares';
    if (caloriesInput) caloriesInput.value = '0';
  } else if (preset === 'higienico') {
    const nameInput = document.getElementById('comboNameInput');
    const catSelect = document.getElementById('comboCategorySelect');
    const iconSelect = document.getElementById('comboIconSelect');
    const logSelect = document.getElementById('comboLogisticSelect');
    const itemsInput = document.getElementById('comboItemsInput');
    const mesaInput = document.getElementById('comboMesaInput');
    const weightInput = document.getElementById('comboWeightInput');
    const groupSelect = document.getElementById('comboTargetGroupSelect');
    const caloriesInput = document.getElementById('comboCaloriesInput');

    if (nameInput) nameInput.value = 'Combo Higiénico y Aseo Personal Institucional';
    if (catSelect) catSelect.value = 'combo_higienico';
    if (iconSelect) iconSelect.value = '🧼';
    if (logSelect) logSelect.value = 'Almacén Seco / Logística Estándar';
    if (itemsInput) itemsInput.value = '4 Jabones de tocador en barra, 2 Cremas dentales con flúor, 2 Champús hidratantes, 2 Desodorantes en roll-on, 4 Rollos de papel higiénico, 1 Jabón lavaplatos líquido, 1 Detergente en polvo multiuso';
    if (mesaInput) mesaInput.value = 'Mesa 2 - Higiene & Aseo';
    if (weightInput) weightInput.value = 5.2;
    if (groupSelect) groupSelect.value = 'Todos los Trabajadores (Universal)';
    if (caloriesInput) caloriesInput.value = '0';
  }

  modal.classList.add('active');
};

window.openEditComboModal = async function(combo) {
  if (!combo) return;

  if (!document.getElementById('createComboModalBackdrop') && typeof loadTemplates === 'function') {
    await loadTemplates();
  }
  const modal = document.getElementById('createComboModalBackdrop');
  if (!modal) return;

  const idInput = document.getElementById('comboIdInput');
  const nameInput = document.getElementById('comboNameInput');
  const catSelect = document.getElementById('comboCategorySelect');
  const iconSelect = document.getElementById('comboIconSelect');
  const logSelect = document.getElementById('comboLogisticSelect');
  const itemsInput = document.getElementById('comboItemsInput');
  const mesaInput = document.getElementById('comboMesaInput');
  const weightInput = document.getElementById('comboWeightInput');
  const groupSelect = document.getElementById('comboTargetGroupSelect');
  const caloriesInput = document.getElementById('comboCaloriesInput');
  const modalTitle = document.getElementById('comboModalTitle');
  const submitBtn = document.getElementById('btnSubmitCreateCombo');
  const activeCheckbox = document.getElementById('comboActiveCheckbox');
  const activeLabel = document.getElementById('comboActiveLabel');

  if (idInput) idInput.value = combo.id;
  if (nameInput) nameInput.value = combo.name || '';
  if (catSelect) catSelect.value = combo.category || 'bolsa_viveres';
  if (iconSelect) iconSelect.value = combo.icon || '🍱';
  if (logSelect) logSelect.value = combo.dietary_info || 'Almacén Seco / Logística Estándar';
  if (itemsInput) itemsInput.value = combo.items_detail || combo.description || '';
  if (mesaInput) mesaInput.value = combo.mesa_name || '';
  if (weightInput) weightInput.value = combo.weight_kg !== undefined ? combo.weight_kg : 14.0;
  if (groupSelect) groupSelect.value = combo.target_group || 'Todos los Trabajadores (Universal)';
  if (caloriesInput) caloriesInput.value = combo.calories || 0;

  if (typeof populateComboCampaignModalSelect === 'function') {
    await populateComboCampaignModalSelect(combo.campaign_id || '');
  }

  const isActive = combo.is_active === 1 || combo.is_active === true;
  if (activeCheckbox) activeCheckbox.checked = isActive;
  if (activeLabel) {
    activeLabel.textContent = isActive ? 'ACTIVO' : 'INACTIVO';
    activeLabel.style.color = isActive ? '#16a34a' : '#dc2626';
  }

  if (modalTitle) modalTitle.textContent = `✏️ Editar Beneficio: ${combo.name}`;
  if (submitBtn) {
    submitBtn.disabled = false;
    submitBtn.textContent = '💾 Actualizar Beneficio';
  }

  modal.classList.add('active');
};

window.initCombosManagement = function() {
  const modal = document.getElementById('createComboModalBackdrop');
  const btnOpen = document.getElementById('btnOpenCreateComboModal');
  const btnClose = document.getElementById('btnCloseCreateComboModal');
  const btnCancel = document.getElementById('btnCancelCreateCombo');
  const form = document.getElementById('createComboForm');
  const btnPresetEscolares = document.getElementById('btnPresetEscolares');
  const btnPresetHigienico = document.getElementById('btnPresetHigienico');
  const activeCheckbox = document.getElementById('comboActiveCheckbox');
  const activeLabel = document.getElementById('comboActiveLabel');

  // Toolbar de Agrupación, Filtro y Ordenamiento por Jornadas
  const btnGroupByCampaign = document.getElementById('btnGroupCombosByCampaign');
  const btnUngroup = document.getElementById('btnUngroupCombos');
  const filterCampaignSelect = document.getElementById('filterCombosCampaignSelect');
  const sortSelect = document.getElementById('sortCombosSelect');

  const setGroupingMode = (mode) => {
    currentCombosGrouping = mode;
    if (btnGroupByCampaign && btnUngroup) {
      if (mode === 'campaign') {
        btnGroupByCampaign.style.background = '#0284c7';
        btnGroupByCampaign.style.color = '#ffffff';
        btnUngroup.style.background = 'transparent';
        btnUngroup.style.color = '#475569';
      } else {
        btnUngroup.style.background = '#0284c7';
        btnUngroup.style.color = '#ffffff';
        btnGroupByCampaign.style.background = 'transparent';
        btnGroupByCampaign.style.color = '#475569';
      }
    }
    if (typeof renderCombosView === 'function') renderCombosView();
  };

  btnGroupByCampaign?.addEventListener('click', (e) => {
    e.preventDefault();
    setGroupingMode('campaign');
  });

  btnUngroup?.addEventListener('click', (e) => {
    e.preventDefault();
    setGroupingMode('flat');
  });

  filterCampaignSelect?.addEventListener('change', (e) => {
    currentCombosCampaignFilter = e.target.value;
    if (typeof renderCombosView === 'function') renderCombosView();
  });

  sortSelect?.addEventListener('change', (e) => {
    currentCombosSortOrder = e.target.value;
    if (typeof renderCombosView === 'function') renderCombosView();
  });

  const closeModal = () => {
    if (modal) modal.classList.remove('active');
    form?.reset();
    const idInput = document.getElementById('comboIdInput');
    if (idInput) idInput.value = '';
    const modalTitle = document.getElementById('comboModalTitle');
    if (modalTitle) modalTitle.textContent = '⚙️ Configurar Beneficio Institucional';
    const submitBtn = document.getElementById('btnSubmitCreateCombo');
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = '💾 Guardar Beneficio';
    }
  };

  btnOpen?.addEventListener('click', (e) => {
    e.preventDefault();
    window.openCreateComboModal();
  });

  btnPresetEscolares?.addEventListener('click', (e) => {
    e.preventDefault();
    window.openCreateComboModal('escolares');
  });

  btnPresetHigienico?.addEventListener('click', (e) => {
    e.preventDefault();
    window.openCreateComboModal('higienico');
  });

  btnClose?.addEventListener('click', closeModal);
  btnCancel?.addEventListener('click', closeModal);

  // Escuchar cambio del checkbox de estado en el modal
  activeCheckbox?.addEventListener('change', (e) => {
    if (activeLabel) {
      if (e.target.checked) {
        activeLabel.textContent = 'ACTIVO';
        activeLabel.style.color = '#16a34a';
      } else {
        activeLabel.textContent = 'INACTIVO';
        activeLabel.style.color = '#dc2626';
      }
    }
  });

  form?.addEventListener('submit', async (e) => {
    e.preventDefault();

    const comboId = document.getElementById('comboIdInput')?.value;
    const name = document.getElementById('comboNameInput')?.value?.trim();
    const category = document.getElementById('comboCategorySelect')?.value;
    const icon = document.getElementById('comboIconSelect')?.value || '🍱';
    const logistic = document.getElementById('comboLogisticSelect')?.value;
    const items = document.getElementById('comboItemsInput')?.value?.trim();
    const mesa = document.getElementById('comboMesaInput')?.value?.trim();
    const weight = parseFloat(document.getElementById('comboWeightInput')?.value) || 14.0;
    const targetGroup = document.getElementById('comboTargetGroupSelect')?.value;
    const calories = parseInt(document.getElementById('comboCaloriesInput')?.value, 10) || 0;
    const isActive = document.getElementById('comboActiveCheckbox')?.checked ? 1 : 0;
    const campaignId = document.getElementById('comboCampaignSelect')?.value || null;

    if (!name) {
      Toast.error('Debe ingresar el nombre del beneficio o combo.');
      return;
    }

    const payload = {
      name,
      category,
      icon,
      description: items,
      items_detail: items,
      dietary_info: logistic,
      mesa_name: mesa,
      weight_kg: weight,
      target_group: targetGroup,
      calories,
      is_active: isActive,
      campaign_id: campaignId
    };

    const submitBtn = document.getElementById('btnSubmitCreateCombo');
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Guardando...';
    }

    try {
      if (comboId) {
        // MODO EDICIÓN (PUT)
        const data = await API.put(`/api/v1/admin/combos/${comboId}`, payload);
        Toast.success(data.message || 'Combo actualizado exitosamente');
      } else {
        // MODO CREACIÓN (POST)
        const data = await API.post('/api/v1/admin/combos', payload);
        const comboName = (data && data.combo && data.combo.name) ? data.combo.name : name;
        Toast.success(`¡Combo "${comboName}" incorporado al catálogo exitosamente!`);
      }
      
      if (typeof SoundManager !== 'undefined' && SoundManager.playSuccess) SoundManager.playSuccess();
      closeModal();
      await loadCombosCatalog();
      if (typeof window.refreshPortalData === 'function') await window.refreshPortalData();
      if (window.ManualDispatch && typeof window.ManualDispatch.loadTodaySummary === 'function') {
        await window.ManualDispatch.loadTodaySummary();
      }
      window.dispatchEvent(new CustomEvent('combos:updated', { detail: { action: comboId ? 'updated' : 'created' } }));
    } catch (err) {
      console.error('[COMBO SAVE ERROR]', err);
      Toast.error(`Error al procesar combo: ${err.message}`);
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = comboId ? '💾 Actualizar Beneficio' : '💾 Guardar e Incorporar al Catálogo';
      }
    }
  });
};

window.populateCampaignCombosSelect = async function(selectedId = null) {
  const comboSelect = document.getElementById('campaignComboSelect');
  if (!comboSelect) return;

  try {
    let combosList = [];
    try {
      const res = await API.get('/api/v1/admin/combos');
      combosList = Array.isArray(res) ? res : (res && res.combos ? res.combos : []);
    } catch (e) {
      console.warn('Advertencia obteniendo combos para jornada:', e.message);
    }

    if (combosList.length === 0) {
      combosList = [
        { id: 'c1a2b3c4-1111-2222-3333-444455556666', name: 'Combo de Víveres Secos (Canasta Básica)', icon: '🌾', category: 'bolsa_viveres' },
        { id: '3df50537-3333-4fce-8bdc-f4ecbb567adf', name: 'Combo de Higiene Personal', icon: '🧼', category: 'combo_higienico' },
        { id: '2e39c4a5-0611-4a03-b10c-08ef7e270684', name: 'Combo de Limpieza', icon: '🧹', category: 'combo_limpieza' },
        { id: 'c1a2b3c4-1111-2222-3333-444455557777', name: 'Combo de Charcutería', icon: '🧀', category: 'combo_proteico' }
      ];
    }

    cachedCombosList = combosList;

    const isAllFourSelected = !selectedId || selectedId === 'all_four_combos';
    comboSelect.replaceChildren(new Option(
      '✨ Despacho Integral: Cuatro Combos (Víveres, Higiene, Limpieza y Charcutería)',
      'all_four_combos',
      isAllFourSelected,
      isAllFourSelected
    ));

    combosList.forEach(cb => {
      const isSelected = Boolean(selectedId && cb.id === selectedId);
      comboSelect.appendChild(new Option(
        `${cb.icon || '🍱'} ${cb.name} (${cb.category || 'general'})`,
        cb.id,
        isSelected,
        isSelected
      ));
    });

    if (selectedId) {
      comboSelect.value = selectedId;
    }

    if (typeof window.renderComboPointsAssignment === 'function') {
      window.renderComboPointsAssignment();
    }
  } catch (err) {
    console.error('Error poblando combos select:', err);
    comboSelect.innerHTML = `
      <option value="all_four_combos" selected>✨ Despacho Integral: Cuatro Combos (Víveres, Higiene, Limpieza y Charcutería)</option>
      <option value="c1a2b3c4-1111-2222-3333-444455556666">🌾 Combo de Víveres Secos (Canasta Básica)</option>
    `;
    if (typeof window.renderComboPointsAssignment === 'function') {
      window.renderComboPointsAssignment();
    }
  }
};

window.reloadDistributionPoints = async function(selectedId = null) {
  const pointSelect = document.getElementById('campaignPointSelect');
  if (!pointSelect) return;

  try {
    let points = [];
    try {
      const data = await API.get('/api/v1/distribution-points');
      if (data && data.success && Array.isArray(data.distributionPoints)) {
        points = data.distributionPoints;
      }
    } catch (e) {
      console.warn('Advertencia obteniendo puntos de distribución:', e.message);
    }

    if (points.length === 0) {
      points = [
        { id: 'b12f492f-ebb3-430f-bc20-26ca4aa5b865', name: 'Almacén Central - Sede Principal MIPPCI', location_code: 'ALM-MIPPCI' },
        { id: '550e8400-e29b-41d4-a716-446655440000', name: 'Almacén Central - Sótano 1 (Sede Principal)', location_code: 'ALM-S1' },
        { id: 'f641deb9-9123-415e-8cd1-ea01b8a7d367', name: 'Mesa 1 - Víveres Secos (Sótano 1)', location_code: 'MESA-01' },
        { id: '94df5c9d-0eb8-4603-859d-447309a0e9ca', name: 'Mesa 2 - Proteína y Aseo (Sótano 1)', location_code: 'MESA-02' }
      ];
    }

    cachedDistributionPoints = points;
    pointSelect.replaceChildren();
    points.forEach(p => {
      const isSelected = selectedId ? (p.id === selectedId) : false;
      pointSelect.appendChild(new Option(`${p.name} (${p.location_code || 'SEDE'})`, p.id, isSelected, isSelected));
    });
    if (selectedId) pointSelect.value = selectedId;

    if (typeof window.renderComboPointsAssignment === 'function') {
      window.renderComboPointsAssignment();
    }
  } catch (err) {
    console.warn('Error al recargar sedes de despacho:', err);
    pointSelect.innerHTML = '<option value="b12f492f-ebb3-430f-bc20-26ca4aa5b865">Almacén Central - Sede Principal MIPPCI (ALM-MIPPCI)</option>';
    if (typeof window.renderComboPointsAssignment === 'function') {
      window.renderComboPointsAssignment();
    }
  }
};

window.renderComboPointsAssignment = function() {
  const comboSelect = document.getElementById('campaignComboSelect');
  const pointSelect = document.getElementById('campaignPointSelect');
  const defaultNotice = document.getElementById('comboPointsDefaultNotice');
  const defaultNameEl = document.getElementById('comboPointsDefaultName');
  const listContainer = document.getElementById('comboPointsListContainer');
  const customCheck = document.getElementById('toggleCustomComboPointsCheck');

  if (!comboSelect || !pointSelect) return;

  const currentPointId = pointSelect.value || (cachedDistributionPoints[0] ? cachedDistributionPoints[0].id : '');
  const selectedPointOption = pointSelect.options[pointSelect.selectedIndex];
  const pointName = selectedPointOption ? selectedPointOption.textContent : (cachedDistributionPoints[0] ? cachedDistributionPoints[0].name : 'Almacén Central');

  if (defaultNameEl) {
    defaultNameEl.textContent = pointName;
  }

  // Identificar qué combos aplican según la selección
  const comboVal = comboSelect.value;
  const safeCombosList = (typeof cachedCombosList !== 'undefined' && Array.isArray(cachedCombosList))
    ? cachedCombosList
    : [];
  let activeCombos = [];
  if (comboVal === 'all_four_combos') {
    activeCombos = (safeCombosList.length > 0)
      ? safeCombosList
      : [
          { id: 'c1a2b3c4-1111-2222-3333-444455556666', name: 'Combo de Víveres Secos (Canasta Básica)', icon: '🌾', category: 'bolsa_viveres' },
          { id: '3df50537-3333-4fce-8bdc-f4ecbb567adf', name: 'Combo de Higiene Personal', icon: '🧼', category: 'combo_higienico' },
          { id: '2e39c4a5-0611-4a03-b10c-08ef7e270684', name: 'Combo de Limpieza', icon: '🧹', category: 'combo_limpieza' },
          { id: 'c1a2b3c4-1111-2222-3333-444455557777', name: 'Combo de Charcutería', icon: '🧀', category: 'combo_proteico' }
        ];
  } else {
    const single = safeCombosList.find(cb => cb.id === comboVal);
    if (single) {
      activeCombos = [single];
    } else {
      activeCombos = [{ id: comboVal, name: 'Combo Institucional', icon: '🍱', category: 'general' }];
    }
  }

  const isCustom = customCheck ? customCheck.checked : false;

  if (isCustom) {
    if (defaultNotice) defaultNotice.style.display = 'none';
    if (listContainer) listContainer.style.display = 'flex';
  } else {
    if (defaultNotice) defaultNotice.style.display = 'flex';
    if (listContainer) listContainer.style.display = 'none';
  }

  if (!listContainer) return;

  // Preservar selecciones previas por combo si el usuario ya había interactuado
  const previousSelections = {};
  listContainer.querySelectorAll('.combo-point-select').forEach(sel => {
    const cId = sel.getAttribute('data-combo-id');
    if (cId) previousSelections[cId] = sel.value;
  });

  const pointsList = (cachedDistributionPoints && cachedDistributionPoints.length > 0)
    ? cachedDistributionPoints
    : [{ id: currentPointId || 'b12f492f-ebb3-430f-bc20-26ca4aa5b865', name: 'Almacén Central - Sede Principal MIPPCI', location_code: 'ALM-MIPPCI' }];

  listContainer.innerHTML = activeCombos.map(cb => {
    const selectedPointForCombo = previousSelections[cb.id] || currentPointId;
    return `
      <div class="combo-point-row">
        <div class="combo-point-info">
          <span style="font-size: 1.15rem; flex-shrink: 0;">${escapeCampaignHTML(cb.icon || '📦')}</span>
          <div style="min-width: 0;">
            <div class="combo-point-name">
              ${escapeCampaignHTML(String(cb.name || '').replace(/^(Combo de |Bolsa de )/i, ''))}
            </div>
            <div class="combo-point-category">${escapeCampaignHTML(cb.category || 'general')}</div>
          </div>
        </div>
        <div class="combo-point-select-wrapper">
          <select class="form-select combo-point-select" data-combo-id="${escapeCampaignHTML(cb.id)}" style="font-size: 0.76rem; padding: 0.4rem 0.6rem; font-weight: 600;">
            ${pointsList.map(p => `
              <option value="${escapeCampaignHTML(p.id)}" ${p.id === selectedPointForCombo ? 'selected' : ''}>
                📍 ${escapeCampaignHTML(p.name)} (${escapeCampaignHTML(p.location_code || 'SEDE')})
              </option>
            `).join('')}
          </select>
        </div>
      </div>
    `;
  }).join('');
};

window.openCreateCampaignModal = async function() {
  if (!document.getElementById('createCampaignModalBackdrop') && typeof loadTemplates === 'function') {
    await loadTemplates();
  }

  const modal = document.getElementById('createCampaignModalBackdrop');
  if (!modal) {
    console.error('Modal #createCampaignModalBackdrop no encontrado');
    return;
  }

  // Asegurar que los componentes y manejadores del modal estén inicializados
  if (typeof window.setupCampaignsManagement === 'function') {
    window.setupCampaignsManagement();
  }
  if (typeof window.setupDistributionPointsManagement === 'function') {
    window.setupDistributionPointsManagement();
  }
  if (typeof window.setupCampaignInlineComboManagement === 'function') {
    window.setupCampaignInlineComboManagement();
  }

  const form = document.getElementById('createCampaignForm');
  if (form) form.reset();

  const editIdInput = document.getElementById('editCampaignId');
  if (editIdInput) editIdInput.value = '';

  const titleEl = document.getElementById('campaignModalTitleText');
  if (titleEl) titleEl.textContent = 'Programar Nueva Jornada de Despacho';

  const btnText = document.getElementById('btnSubmitCampaignText');
  if (btnText) btnText.textContent = 'Publicar Jornada';

  const notifyCheck = document.getElementById('campaignNotifyCheck');
  if (notifyCheck) notifyCheck.checked = true;

  const panel = document.getElementById('distributionPointFormPanel');
  if (panel) panel.style.display = 'none';

  const comboPanel = document.getElementById('comboFormPanelFromCampaign');
  if (comboPanel) comboPanel.style.display = 'none';

  // Asegurar que el modo predeterminado sea Sede Única para todos los combos
  const customCheck = document.getElementById('toggleCustomComboPointsCheck');
  if (customCheck) customCheck.checked = false;
  const defaultNotice = document.getElementById('comboPointsDefaultNotice');
  if (defaultNotice) defaultNotice.style.display = 'flex';
  const listContainer = document.getElementById('comboPointsListContainer');
  if (listContainer) listContainer.style.display = 'none';

  const today = new Date().toISOString().split('T')[0];
  const startInput = document.getElementById('campaignStartDateInput');
  const endInput = document.getElementById('campaignEndDateInput');
  if (startInput) startInput.value = today;
  if (endInput) endInput.value = today;

  const alertBox = document.getElementById('campaignAlertBox');
  if (alertBox) alertBox.style.display = 'none';

  await Promise.allSettled([
    window.populateCampaignCombosSelect(),
    window.reloadDistributionPoints()
  ]);

  if (typeof window.renderComboPointsAssignment === 'function') {
    window.renderComboPointsAssignment();
  }

  modal.classList.add('active');
};

window.openEditCampaignModal = async function(campaignId) {
  if (!campaignId) return;

  if (!document.getElementById('createCampaignModalBackdrop') && typeof loadTemplates === 'function') {
    await loadTemplates();
  }

  const modal = document.getElementById('createCampaignModalBackdrop');
  if (!modal) {
    console.error('Modal #createCampaignModalBackdrop no encontrado');
    return;
  }

  // Asegurar inicialización de manejadores
  if (typeof window.setupCampaignsManagement === 'function') {
    window.setupCampaignsManagement();
  }
  if (typeof window.setupDistributionPointsManagement === 'function') {
    window.setupDistributionPointsManagement();
  }
  if (typeof window.setupCampaignInlineComboManagement === 'function') {
    window.setupCampaignInlineComboManagement();
  }

  // Buscar datos de la jornada en caché o API
  let camp = null;
  if (window.cachedCampaignsList && Array.isArray(window.cachedCampaignsList)) {
    camp = window.cachedCampaignsList.find(c => c.id === campaignId);
  }

  if (!camp) {
    try {
      const res = await API.get(`/api/v1/admin/campaigns/${campaignId}`);
      camp = res.campaign || res;
    } catch (err) {
      console.warn('Error al consultar jornada individual:', err.message);
    }
  }

  if (!camp) {
    Toast.error('No se encontró la información de la jornada seleccionada.');
    return;
  }

  const form = document.getElementById('createCampaignForm');
  if (form) form.reset();

  const panel = document.getElementById('distributionPointFormPanel');
  if (panel) panel.style.display = 'none';

  const comboPanel = document.getElementById('comboFormPanelFromCampaign');
  if (comboPanel) comboPanel.style.display = 'none';

  const alertBox = document.getElementById('campaignAlertBox');
  if (alertBox) alertBox.style.display = 'none';

  // Configurar modo edición
  const editIdInput = document.getElementById('editCampaignId');
  if (editIdInput) editIdInput.value = camp.id;

  const titleEl = document.getElementById('campaignModalTitleText');
  if (titleEl) titleEl.textContent = 'Editar Jornada de Despacho';

  const btnText = document.getElementById('btnSubmitCampaignText');
  if (btnText) btnText.textContent = 'Guardar Cambios';

  // Precargar campos de formulario
  const nameInput = document.getElementById('campaignNameInput');
  if (nameInput) nameInput.value = camp.name || '';

  const startInput = document.getElementById('campaignStartDateInput');
  if (startInput) startInput.value = camp.start_date || '';

  const endInput = document.getElementById('campaignEndDateInput');
  if (endInput) endInput.value = camp.end_date || '';

  const targetSelect = document.getElementById('campaignTargetSelect');
  if (targetSelect) targetSelect.value = camp.target_group || 'all';

  const descInput = document.getElementById('campaignDescriptionInput');
  if (descInput) descInput.value = camp.description || '';

  const notifyCheck = document.getElementById('campaignNotifyCheck');
  if (notifyCheck) notifyCheck.checked = false;

  await Promise.allSettled([
    window.populateCampaignCombosSelect(),
    window.reloadDistributionPoints(camp.distribution_point_id)
  ]);

  const comboSelect = document.getElementById('campaignComboSelect');
  if (comboSelect) {
    if (camp.combos && camp.combos.length > 1) {
      comboSelect.value = 'all_four_combos';
    } else if (camp.combos && camp.combos.length === 1) {
      comboSelect.value = camp.combos[0].id;
    } else if (camp.combo_id) {
      comboSelect.value = camp.combo_id;
    }
  }

  const pointSelect = document.getElementById('campaignPointSelect');
  if (pointSelect && camp.distribution_point_id) {
    pointSelect.value = camp.distribution_point_id;
  }

  const customCheck = document.getElementById('toggleCustomComboPointsCheck');
  const defaultNotice = document.getElementById('comboPointsDefaultNotice');
  const listContainer = document.getElementById('comboPointsListContainer');

  const hasCustomPoints = Boolean(
    camp.combos && camp.combos.length > 1 && 
    camp.combos.some(cb => cb.distribution_point_id && cb.distribution_point_id !== camp.distribution_point_id)
  );

  if (customCheck) customCheck.checked = hasCustomPoints;
  if (defaultNotice) defaultNotice.style.display = hasCustomPoints ? 'none' : 'flex';
  if (listContainer) listContainer.style.display = hasCustomPoints ? 'flex' : 'none';

  if (typeof window.renderComboPointsAssignment === 'function') {
    window.renderComboPointsAssignment();
  }

  if (hasCustomPoints && listContainer && camp.combos) {
    camp.combos.forEach(cb => {
      if (cb.distribution_point_id) {
        const sel = listContainer.querySelector(`.combo-point-select[data-combo-id="${cb.id}"]`);
        if (sel) sel.value = cb.distribution_point_id;
      }
    });
  }

  modal.classList.add('active');
};

window.currentCampaignsView = 'active';

window.switchCampaignsView = function(view) {
  window.currentCampaignsView = view;
  const tabActive = document.getElementById('tabCampaignsActive');
  const tabHistory = document.getElementById('tabCampaignsHistory');
  const infoText = document.getElementById('campaignsInfoText');

  if (view === 'history') {
    if (tabActive) {
      tabActive.className = 'btn btn-outline';
      tabActive.style.background = '#ffffff';
    }
    if (tabHistory) {
      tabHistory.className = 'btn btn-primary';
      tabHistory.style.background = '';
    }
    if (infoText) {
      infoText.innerHTML = '<strong>Histórico de Jornadas Realizadas:</strong> Registro documental definitivo de jornadas concluidas, balance de despachos al 100%, volumen métrico distribuido y actas ministeriales de cierre.';
    }
  } else {
    if (tabActive) {
      tabActive.className = 'btn btn-primary';
      tabActive.style.background = '';
    }
    if (tabHistory) {
      tabHistory.className = 'btn btn-outline';
      tabHistory.style.background = '#ffffff';
    }
    if (infoText) {
      infoText.innerHTML = '<strong>Planificación Operativa:</strong> Al programar una jornada puede convocar a la nómina institucional, asignar los combos de Víveres, Higiene, Limpieza y Charcutería, y monitorear el avance en tiempo real.';
    }
  }

  window.loadCampaigns();
};

window.viewCampaignActa = async function(campaignId) {
  try {
    const res = await API.get(`/api/v1/admin/campaigns/${campaignId}/acta`);
    if (!res || !res.summary) {
      throw new Error('No se pudo recuperar la información del acta');
    }

    // Si MinisterialAudit existe en la ventana, abrir el modal oficial
    if (window.MinisterialAudit && typeof window.MinisterialAudit.openActaModal === 'function') {
      await window.MinisterialAudit.openActaModal(res.summary.acta_number);
      return;
    }

    // Modal alternativo o inyección directa en el DOM
    const modalBackdrop = document.getElementById('ministerialActaModalBackdrop');
    if (modalBackdrop) {
      const numElem = document.getElementById('ministerialActaNumber');
      if (numElem) numElem.textContent = res.summary.acta_number;
      const dateElem = document.getElementById('ministerialActaDateStamp');
      if (dateElem) dateElem.textContent = res.summary.date;
      const hashElem = document.getElementById('ministerialActaHashLabel');
      if (hashElem) hashElem.textContent = res.summary.digital_hash;
      const censusElem = document.getElementById('ministerialActaTotalCensus');
      if (censusElem) censusElem.textContent = Number(res.summary.total_workers).toLocaleString();
      const formElem = document.getElementById('ministerialActaTotalFormalized');
      if (formElem) formElem.textContent = Number(res.summary.total_workers).toLocaleString();
      const combosElem = document.getElementById('ministerialActaTotalCombos');
      if (combosElem) combosElem.textContent = Number(res.summary.total_combos_delivered).toLocaleString();
      const tonsElem = document.getElementById('ministerialActaGrossWeightTons');
      if (tonsElem) tonsElem.textContent = Number(res.summary.total_tons).toFixed(2);
      modalBackdrop.classList.add('active');
    } else {
      window.showToast(`📜 ${res.summary.acta_number} - Conciliada 100% (${res.summary.total_combos_delivered} combos entregados)`, 'info');
    }
  } catch (err) {
    console.error('Error al abrir acta de jornada:', err);
    window.showToast('Error al visualizar acta: ' + err.message, 'error');
  }
};

window.loadCampaigns = async function() {
  const grid = document.getElementById('campaignsGrid');
  if (!grid) return;

  window.populateCampaignCombosSelect().catch(() => {});
  window.reloadDistributionPoints().catch(() => {});

  try {
    let campaigns = [];
    try {
      const res = await API.get('/api/v1/admin/campaigns');
      campaigns = Array.isArray(res) ? res : (res && res.campaigns ? res.campaigns : []);
      window.cachedCampaignsList = campaigns;
    } catch (e) {
      console.warn('Error al consultar jornadas:', e.message);
    }

    // Actualizar contadores en pestañas
    const activeCampaigns = campaigns.filter(c => c.status !== 'finalizada');
    const historyCampaigns = campaigns.filter(c => c.status === 'finalizada');

    const badgeActive = document.getElementById('badgeCountActiveCampaigns');
    if (badgeActive) badgeActive.textContent = activeCampaigns.length;

    const badgeHistory = document.getElementById('badgeCountHistoryCampaigns');
    if (badgeHistory) badgeHistory.textContent = historyCampaigns.length;

    grid.innerHTML = '';

    const isHistoryView = window.currentCampaignsView === 'history';
    const displayList = isHistoryView ? historyCampaigns : activeCampaigns;

    // Si es vista de histórico, renderizar primero el panel de métricas consolidadas
    if (isHistoryView) {
      const totalHistWorkers = historyCampaigns.reduce((acc, c) => acc + (c.claimed_count || 0), 0);
      const totalHistCombos = historyCampaigns.reduce((acc, c) => acc + (c.total_combos_delivered || 0), 0);
      const totalHistTons = historyCampaigns.reduce((acc, c) => acc + (Number(c.total_weight_tons) || 0), 0).toFixed(2);

      const summaryCard = document.createElement('div');
      summaryCard.style.cssText = 'grid-column: 1 / -1; background: linear-gradient(135deg, #0f172a 0%, #1e293b 100%); color: #ffffff; border-radius: 12px; padding: 1.25rem 1.5rem; margin-bottom: 0.75rem; border: 1px solid #334155; box-shadow: 0 4px 15px rgba(0,0,0,0.08);';
      summaryCard.innerHTML = `
        <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 0.75rem; margin-bottom: 1rem; border-bottom: 1px solid rgba(255,255,255,0.12); padding-bottom: 0.75rem;">
          <div>
            <div style="font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.1em; color: #38bdf8; font-weight: 800;">
              Consolidado Oficial de Auditoría
            </div>
            <div style="font-size: 1.1rem; font-weight: 800; color: #ffffff;">
              Histórico de Jornadas Institucionales Ejecutadas
            </div>
          </div>
          <div style="display: flex; gap: 0.5rem; align-items: center;">
            <span class="badge" style="background: rgba(16, 185, 129, 0.2); color: #34d399; border: 1px solid #10b981; font-weight: 700; font-size: 0.78rem;">
              ✓ 100% Conciliado sin Rezagos
            </span>
          </div>
        </div>
        <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 0.75rem; text-align: center;">
          <div style="background: rgba(255,255,255,0.05); padding: 0.75rem; border-radius: 8px; border: 1px solid rgba(255,255,255,0.08);">
            <div style="font-size: 1.45rem; font-weight: 900; color: #38bdf8;">${historyCampaigns.length}</div>
            <div style="font-size: 0.72rem; color: #cbd5e1; font-weight: 600;">Jornadas Concluidas</div>
          </div>
          <div style="background: rgba(255,255,255,0.05); padding: 0.75rem; border-radius: 8px; border: 1px solid rgba(255,255,255,0.08);">
            <div style="font-size: 1.45rem; font-weight: 900; color: #34d399;">${Number(totalHistWorkers).toLocaleString()}</div>
            <div style="font-size: 0.72rem; color: #cbd5e1; font-weight: 600;">Beneficiarios Atendidos</div>
          </div>
          <div style="background: rgba(255,255,255,0.05); padding: 0.75rem; border-radius: 8px; border: 1px solid rgba(255,255,255,0.08);">
            <div style="font-size: 1.45rem; font-weight: 900; color: #fbbf24;">${Number(totalHistCombos).toLocaleString()}</div>
            <div style="font-size: 0.72rem; color: #cbd5e1; font-weight: 600;">Combos Despachados</div>
          </div>
          <div style="background: rgba(255,255,255,0.05); padding: 0.75rem; border-radius: 8px; border: 1px solid rgba(255,255,255,0.08);">
            <div style="font-size: 1.45rem; font-weight: 900; color: #a78bfa;">${totalHistTons} Ton</div>
            <div style="font-size: 0.72rem; color: #cbd5e1; font-weight: 600;">Volumen Bruto Despachado</div>
          </div>
        </div>
      `;
      grid.appendChild(summaryCard);
    }

    if (!displayList || displayList.length === 0) {
      const emptyCard = document.createElement('div');
      emptyCard.style.cssText = 'grid-column: 1 / -1; text-align: center; padding: 2.5rem 1.5rem; color: #475569; background: #ffffff; border: 2px dashed #cbd5e1; border-radius: var(--radius-md); box-shadow: 0 2px 8px rgba(0,0,0,0.03);';
      emptyCard.innerHTML = `
        <div style="font-size: 2.2rem; margin-bottom: 0.5rem;">${isHistoryView ? '📜' : '📅'}</div>
        <div style="font-size: 1.05rem; font-weight: 800; color: #0f172a; margin-bottom: 0.35rem;">
          ${isHistoryView ? 'No hay jornadas en el archivo histórico' : 'No hay jornadas de entrega programadas'}
        </div>
        <p style="font-size: 0.82rem; color: #64748b; margin-bottom: 1.25rem; max-width: 480px; margin-left: auto; margin-right: auto; line-height: 1.45;">
          ${isHistoryView 
            ? 'Las jornadas finalizadas y conciliadas se archivarán automáticamente en esta sección con sus correspondientes actas oficiales de cierre.' 
            : 'Planifique fechas de entrega institucional, asigne combos del catálogo y organice las estaciones de despacho.'}
        </p>
        ${!isHistoryView ? `
          <button type="button" class="btn btn-primary" onclick="if(typeof openCreateCampaignModal === 'function') openCreateCampaignModal();" style="font-size: 0.85rem; font-weight: 700; padding: 0.65rem 1.4rem; display: inline-flex; align-items: center; gap: 0.45rem;">
            <svg class="icon-svg icon-xs" viewBox="0 0 24 24"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
            <span>Programar Nueva Jornada Ahora</span>
          </button>
        ` : ''}
      `;
      grid.appendChild(emptyCard);
      return;
    }

    displayList.forEach(c => {
      const card = document.createElement('div');
      const safeStatus = ['programada', 'en_curso', 'suspendida', 'finalizada'].includes(c.status)
        ? c.status
        : 'programada';
      card.className = `campaign-card status-${safeStatus}`;

      const pct = c.assigned_count > 0 ? Math.round((c.claimed_count / c.assigned_count) * 100) : 0;

      let statusBadge = '<span class="badge badge-activo">Programada</span>';
      if (c.status === 'en_curso') {
        statusBadge = '<span class="badge badge-passkey" style="background:#10b981; color:#fff; font-weight:700;">● En Curso (Activa)</span>';
      } else if (c.status === 'suspendida') {
        statusBadge = '<span class="badge" style="background:#f59e0b; color:#fff; font-weight:700;">⏸️ Suspendida (Pausada)</span>';
      } else if (c.status === 'finalizada') {
        statusBadge = '<span class="badge" style="background:#059669; color:#fff; font-weight:700;">● Finalizada y Conciliada (100%)</span>';
      }

      let targetLabel = 'Universal (Todos)';
      if (c.target_group === 'activo') targetLabel = 'Solo Personal Activo';
      else if (c.target_group === 'jubilado') targetLabel = 'Solo Jubilados y Pensionados';
      else if (c.target_group === 'contratado') targetLabel = 'Solo Personal Contratado';

      // Renderizar badges de combos vinculados (los 4 combos o los asignados)
      const combosList = (c.combos && c.combos.length > 0) ? c.combos : [
        { name: c.combo_name || 'Bolsa de Beneficios', icon: c.combo_icon || '🍱', weight_kg: 14.0, point_name: c.point_name }
      ];

      // Evaluar si todos los combos se entregan en una única sede (forma predeterminada)
      const distinctPoints = new Set(combosList.map(cb => cb.point_name || c.point_name || 'Almacén Central'));
      const isSinglePoint = c.is_single_point !== undefined ? c.is_single_point : (distinctPoints.size <= 1);
      const mainPointName = c.point_name || Array.from(distinctPoints)[0] || 'Almacén Central';

      const combosPillsHtml = combosList.map(cb => `
        <span class="badge" style="background: #ffffff; border: 1px solid #cbd5e1; color: #1e293b; font-size: 0.72rem; padding: 0.25rem 0.55rem; display: inline-flex; align-items: center; gap: 0.35rem; box-shadow: 0 1px 3px rgba(0,0,0,0.03);">
          <span>${escapeCampaignHTML(cb.icon || '📦')}</span>
          <strong>${escapeCampaignHTML(String(cb.name || '').replace(/^(Combo de |Bolsa de )/i, ''))}</strong>
          ${!isSinglePoint && cb.point_name ? `<span style="background: #e0f2fe; color: #0369a1; padding: 1px 5px; border-radius: 4px; font-size: 0.68rem; font-weight: 700;">📍 ${escapeCampaignHTML(cb.point_name)}</span>` : ''}
          ${cb.weight_kg ? `<span style="color: #64748b; font-size: 0.68rem;">(${cb.weight_kg}kg)</span>` : ''}
          ${cb.remaining_qty !== undefined ? `<span style="background: ${cb.remaining_qty === 0 ? 'rgba(5, 150, 105, 0.15)' : 'rgba(2, 132, 199, 0.12)'}; color: ${cb.remaining_qty === 0 ? '#059669' : '#0284c7'}; font-weight: 800; padding: 1px 6px; border-radius: 4px; font-size: 0.68rem;" title="Saldo restante descontado automáticamente con cada entrega aprobada">Saldo: ${Number(cb.remaining_qty).toLocaleString()}</span>` : ''}
        </span>
      `).join('');

      card.innerHTML = `
        <div>
          <div class="campaign-header-row">
            <div>
              <div class="campaign-title-text" style="font-size: 0.98rem; font-weight: 800; color: #0f172a;">${escapeCampaignHTML(c.name)}</div>
              <div class="campaign-dates-row" style="margin-top: 0.25rem;">
                <span>🗓️ ${escapeCampaignHTML(c.start_date === c.end_date ? c.start_date : `${c.start_date} al ${c.end_date}`)}</span>
                <span>&middot;</span>
                <span>📍 ${escapeCampaignHTML(isSinglePoint ? `${mainPointName} (Sede única)` : `Multisede (${distinctPoints.size} sedes)`)}</span>
              </div>
            </div>
            <div>${statusBadge}</div>
          </div>

          <!-- BLOQUE DE COMBOS INCLUIDOS -->
          <div style="margin: 0.85rem 0; font-size: 0.8rem; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: var(--radius-sm); padding: 0.75rem 0.85rem;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.5rem;">
              <span style="font-size: 0.75rem; text-transform: uppercase; font-weight: 800; color: #475569; letter-spacing: 0.05em;">
                ${combosList.length > 1 ? `Despacho Conjunto (${combosList.length} Combos)` : 'Combo Asignado'}:
              </span>
              <span class="badge" style="font-size: 0.68rem; background: #e0f2fe; color: #0369a1;">${escapeCampaignHTML(targetLabel)}</span>
            </div>
            <div style="display: flex; gap: 0.35rem; flex-wrap: wrap; margin-bottom: 0.4rem;">
              ${combosPillsHtml}
            </div>
            <div style="margin-top:0.35rem;">
              <button type="button" class="btn btn-outline" data-combo-name="${escapeCampaignHTML((combosList[0] || {}).name || '')}" style="padding:0.2rem 0.5rem;font-size:0.7rem;" onclick="if(window.openEditComboModal){const cb=cachedCombos.find(x=>x.name===this.dataset.comboName); if(cb) window.openEditComboModal(cb);}">✏️ Editar combo</button>
            </div>
            <div style="font-size: 0.72rem; color: #64748b; line-height: 1.35;">
              ${escapeCampaignHTML(c.description || 'Despacho institucional conforme al cronograma programado.')}
            </div>
            ${c.roster_loaded ? `
              <div style="margin-top:0.5rem; font-size:0.7rem; color:#047857; background:#ecfdf5; border:1px solid #a7f3d0; border-radius:6px; padding:0.32rem 0.5rem; font-weight:700;">
                📋 Padrón utilizado: v${escapeCampaignHTML(String(c.roster_version))} · ${Number(c.roster_total || c.total_eligible || 0).toLocaleString()} beneficiarios${c.roster_source === 'root_excel_file' ? ' (bd-dic.xlsx)' : ''}
              </div>` : ''}
          </div>

          <!-- CUADRO DE MÉTRICAS CON DESCUENTO AUTOMÁTICO -->
          <div class="campaign-stats-grid" style="grid-template-columns: repeat(auto-fit, minmax(105px, 1fr));">
            <div class="campaign-stat-item">
              <div class="stat-num">${Number(c.total_eligible || c.assigned_count || 0).toLocaleString()}</div>
              <div class="stat-lbl">Convocados</div>
            </div>
            <div class="campaign-stat-item">
              <div class="stat-num" style="color: ${c.status === 'finalizada' ? '#059669' : '#0284c7'};">
                ${Number(c.claimed_count || 0).toLocaleString()}
              </div>
              <div class="stat-lbl">Beneficiarios Atendidos</div>
            </div>
            <div class="campaign-stat-item">
              <div class="stat-num" style="color: #059669;">
                ${Number(c.total_combos_delivered || (c.claimed_count * combosList.length) || 0).toLocaleString()}
              </div>
              <div class="stat-lbl">Combos Entregados</div>
            </div>
            <div class="campaign-stat-item">
              <div class="stat-num" style="color: ${c.total_combos_remaining === 0 ? '#059669' : '#d97706'};">
                ${Number(c.total_combos_remaining !== undefined ? c.total_combos_remaining : Math.max(0, ((c.total_eligible || c.assigned_count || 0) * combosList.length) - (c.total_combos_delivered || 0))).toLocaleString()}
              </div>
              <div class="stat-lbl" title="Saldo restante descontado automáticamente en vivo">Saldo Disponible</div>
            </div>
            <div class="campaign-stat-item">
              <div class="stat-num" style="color: #7c3aed;">
                ${c.total_weight_tons || ((c.claimed_count * 28.6) / 1000).toFixed(2)}t
              </div>
              <div class="stat-lbl">Toneladas</div>
            </div>
          </div>

          <div style="margin-top: 0.75rem;">
            <div style="display: flex; justify-content: space-between; font-size: 0.72rem; margin-bottom: 0.2rem; color: #64748b;">
              <span>Conciliación de Entrega:</span>
              <strong>${c.status === 'finalizada' ? '100% Conciliado' : `${pct}% completado`}</strong>
            </div>
            <div class="progress-track" style="height: 6px;">
              <div class="progress-fill fill-emerald" style="width: ${c.status === 'finalizada' ? 100 : pct}%;"></div>
            </div>
          </div>
        </div>

        <!-- ACCIONES Y ACTA DE CIERRE -->
        <div style="display: flex; gap: 0.5rem; justify-content: space-between; align-items: center; border-top: 1px solid #f1f5f9; padding-top: 0.75rem; flex-wrap: wrap;">
          ${c.status === 'finalizada' ? `
            <div style="font-size: 0.72rem; color: #475569; display: flex; align-items: center; gap: 0.35rem;">
              <span style="font-size: 0.9rem;">📜</span>
              <span><strong>Acta:</strong> ${escapeCampaignHTML(c.acta ? c.acta.acta_number : 'ACTA-20261023-MIPPCI-001')}</span>
            </div>
            <div style="display: flex; gap: 0.35rem; align-items: center;">
              <button type="button" class="btn btn-primary btn-view-acta" data-id="${escapeCampaignHTML(c.id)}" style="font-size: 0.75rem; padding: 0.35rem 0.85rem; display: inline-flex; align-items: center; gap: 0.35rem;">
                <svg class="icon-svg icon-xs" viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line></svg>
                <span>Ver Acta Oficial de Cierre</span>
              </button>
              <button type="button" class="btn btn-outline btn-delete-campaign" data-id="${escapeCampaignHTML(c.id)}" data-name="${escapeCampaignHTML(c.name || '')}" style="font-size: 0.75rem; padding: 0.35rem 0.65rem; color: #ef4444; border-color: rgba(239, 68, 68, 0.4); background: rgba(239, 68, 68, 0.04); display: inline-flex; align-items: center; gap: 0.25rem;" title="Eliminar jornada (requiere clave de administrador)">
                <svg class="icon-svg icon-xs" viewBox="0 0 24 24" style="color: #ef4444;"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
                <span>Eliminar</span>
              </button>
            </div>
          ` : `
            <div style="display: flex; gap: 0.35rem;">
              <button class="btn btn-outline btn-notify-campaign" data-id="${escapeCampaignHTML(c.id)}" style="font-size: 0.75rem; padding: 0.3rem 0.65rem; background: #fff; display: inline-flex; align-items: center; gap: 0.35rem;" title="Enviar notificación a la app de los beneficiarios">
                <svg class="icon-svg icon-xs" viewBox="0 0 24 24"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"></path><path d="M13.73 21a2 2 0 0 1-3.46 0"></path></svg>
                <span>${c.notification_sent ? 'Reenviar Aviso' : 'Notificar'}</span>
              </button>
            </div>
            
            <div style="display: flex; gap: 0.35rem; align-items: center; flex-wrap: wrap;">
              <button type="button" class="btn btn-outline btn-edit-campaign" data-id="${escapeCampaignHTML(c.id)}" style="font-size: 0.75rem; padding: 0.3rem 0.65rem; color: var(--primary); border-color: rgba(2, 132, 199, 0.4); background: rgba(2, 132, 199, 0.05); display: inline-flex; align-items: center; gap: 0.25rem;" title="Editar programación y datos de la jornada">
                <svg class="icon-svg icon-xs" viewBox="0 0 24 24"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>
                <span>Editar</span>
              </button>
              ${c.status === 'programada' ? `
                <button type="button" class="btn btn-primary btn-status-campaign" data-id="${escapeCampaignHTML(c.id)}" data-name="${escapeCampaignHTML(c.name || '')}" data-status="en_curso" style="font-size: 0.75rem; padding: 0.3rem 0.65rem;" title="Activar esta jornada (suspenderá cualquier otra activa)">
                  ▶️ Activar e Iniciar
                </button>
              ` : c.status === 'suspendida' ? `
                <button type="button" class="btn btn-success btn-status-campaign" data-id="${escapeCampaignHTML(c.id)}" data-name="${escapeCampaignHTML(c.name || '')}" data-status="en_curso" style="font-size: 0.75rem; padding: 0.3rem 0.65rem; background: #10b981; border-color: #059669; color: #fff;" title="Reanudar y activar esta jornada (suspenderá cualquier otra activa)">
                  ▶️ Activar Jornada
                </button>
                <button type="button" class="btn btn-outline btn-status-campaign" data-id="${escapeCampaignHTML(c.id)}" data-name="${escapeCampaignHTML(c.name || '')}" data-status="finalizada" style="font-size: 0.75rem; padding: 0.3rem 0.65rem; border-color: #64748b;" title="Finalizar definitivamente y conciliar acta">
                  Finalizar y Conciliar
                </button>
              ` : `
                <button type="button" class="btn btn-warning btn-status-campaign" data-id="${escapeCampaignHTML(c.id)}" data-name="${escapeCampaignHTML(c.name || '')}" data-status="suspendida" style="font-size: 0.75rem; padding: 0.3rem 0.65rem; background: #f59e0b; border-color: #d97706; color: #fff;" title="Pausar y suspender esta jornada temporalmente">
                  ⏸️ Suspender
                </button>
                <button type="button" class="btn btn-outline btn-status-campaign" data-id="${escapeCampaignHTML(c.id)}" data-name="${escapeCampaignHTML(c.name || '')}" data-status="finalizada" style="font-size: 0.75rem; padding: 0.3rem 0.65rem; border-color: #64748b;" title="Finalizar definitivamente y conciliar acta">
                  Finalizar y Conciliar
                </button>
              `}
              <button type="button" class="btn btn-outline btn-delete-campaign" data-id="${escapeCampaignHTML(c.id)}" data-name="${escapeCampaignHTML(c.name || '')}" style="font-size: 0.75rem; padding: 0.3rem 0.65rem; color: #ef4444; border-color: rgba(239, 68, 68, 0.4); background: rgba(239, 68, 68, 0.04); display: inline-flex; align-items: center; gap: 0.25rem;" title="Eliminar jornada (requiere clave de administrador)">
                <svg class="icon-svg icon-xs" viewBox="0 0 24 24" style="color: #ef4444;"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
                <span>Eliminar</span>
              </button>
            </div>
          `}
        </div>
      `;

      grid.appendChild(card);
    });

    // Eventos para ver acta oficial
    document.querySelectorAll('.btn-view-acta').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-id');
        window.viewCampaignActa(id);
      });
    });

    document.querySelectorAll('.btn-notify-campaign').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-id');
        btn.disabled = true;
        btn.textContent = '⏳ Notificando...';

        try {
          const nData = await API.post(`/api/v1/admin/campaigns/${id}/notify`, {});
          window.showToast(`📢 ${nData.message}`, 'success');
          playAudioFeedback('success');
          if (typeof sendBrowserNotification === 'function') {
            sendBrowserNotification(nData.notification.title, nData.notification.message);
          }
          if (typeof loadNotifications === 'function') await loadNotifications();
          await loadCampaigns();
          if (typeof loadCombosCatalog === 'function') await loadCombosCatalog();
          if (typeof window.refreshPortalData === 'function') await window.refreshPortalData();
          try { localStorage.removeItem('sgbt_cached_combos'); } catch (e) {}
          window.dispatchEvent(new CustomEvent('campaign:status_changed', { detail: { id, status } }));
        } catch (err) {
          window.showToast('Error al emitir notificación: ' + err.message, 'error');
          btn.disabled = false;
          btn.textContent = '📢 Notificar';
        }
      });
    });

    document.querySelectorAll('.btn-status-campaign').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-id');
        const status = btn.getAttribute('data-status');
        const name = btn.getAttribute('data-name') || 'esta jornada';

        if (status === 'en_curso') {
          const activeOther = activeCampaigns.find(c => c.status === 'en_curso' && c.id !== id);
          if (activeOther) {
            const ok = confirm(
              '⚠️ REGLA DE JORNADA ÚNICA ACTIVA:\n\n' +
              `Actualmente la jornada "${activeOther.name}" está ACTIVA.\n\n` +
              `Al activar "${name}", la jornada "${activeOther.name}" pasará automáticamente a estado SUSPENDIDA, ya que no pueden haber 2 jornadas activas simultáneamente.\n\n` +
              '¿Deseas activar esta jornada ahora?'
            );
            if (!ok) return;
          }
        } else if (status === 'suspendida') {
          const ok = confirm(
            '⏸️ SUSPENDER JORNADA:\n\n' +
            `¿Deseas pausar y suspender temporalmente la jornada "${name}"?\n\n` +
            'Las entregas y despachos quedarán pausados hasta que la jornada sea activada nuevamente.'
          );
          if (!ok) return;
        } else if (status === 'finalizada') {
          const ok = confirm(
            '🏁 FINALIZAR Y CONCILIAR:\n\n' +
            `¿Confirmas la culminación oficial de la jornada "${name}"?\n\n` +
            'Esta acción archivará la jornada en el Histórico de Auditoría Ministerial con conciliación al 100%.'
          );
          if (!ok) return;
        }

        try {
          btn.disabled = true;
          const res = await API.put(`/api/v1/admin/campaigns/${id}/status`, { status });
          if (res && res.message) {
            window.showToast(res.message, 'success');
          } else {
            window.showToast(`Estado actualizado: ${status}`, 'success');
          }
          await loadCampaigns();
          if (typeof loadCombosCatalog === 'function') await loadCombosCatalog();
          if (typeof window.refreshPortalData === 'function') await window.refreshPortalData();
          try { localStorage.removeItem('sgbt_cached_combos'); } catch (e) {}
          window.dispatchEvent(new CustomEvent('campaign:status_changed', { detail: { id, status } }));
        } catch (err) {
          window.showToast('Error actualizando estado: ' + err.message, 'error');
        } finally {
          btn.disabled = false;
        }
      });
    });

    document.querySelectorAll('.btn-delete-campaign').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-id');
        const name = btn.getAttribute('data-name') || 'esta jornada';

        const key = prompt(
          '🔒 AUTORIZACIÓN DE SEGURIDAD REQUERIDA:\n\n' +
          `¿Está seguro de que desea eliminar permanentemente la jornada:\n"${name}"?\n\n` +
          'Esta acción se registrará formalmente en los registros de auditoría del sistema.\n\n' +
          'Ingrese la clave de seguridad de administrador para autorizar:'
        );

        if (key === null) return; // Usuario canceló

        if (!key.trim()) {
          if (window.Toast && typeof window.Toast.error === 'function') {
            window.Toast.error('Debe ingresar la clave de seguridad de administrador.');
          } else if (typeof window.showToast === 'function') {
            window.showToast('Debe ingresar la clave de seguridad de administrador.', 'error');
          }
          return;
        }

        btn.disabled = true;
        const originalContent = btn.innerHTML;
        btn.innerHTML = '⏳ Eliminando...';

        try {
          const res = await API.post(`/api/v1/admin/campaigns/${id}/delete`, {
            admin_key: key.trim(),
            name: name,
            reason: 'Eliminación administrativa por duplicidad'
          });

          if (res && res.success) {
            if (window.Toast && typeof window.Toast.success === 'function') {
              window.Toast.success(res.message || 'Jornada eliminada exitosamente.');
            } else if (typeof window.showToast === 'function') {
              window.showToast(res.message || 'Jornada eliminada exitosamente.', 'success');
            }
            if (typeof window.playAudioFeedback === 'function') window.playAudioFeedback('success');
            await loadCampaigns();
          if (typeof loadCombosCatalog === 'function') await loadCombosCatalog();
          if (typeof window.refreshPortalData === 'function') await window.refreshPortalData();
          try { localStorage.removeItem('sgbt_cached_combos'); } catch (e) {}
          window.dispatchEvent(new CustomEvent('campaign:status_changed', { detail: { id, status } }));
          } else {
            throw new Error(res?.error || 'No se pudo eliminar la jornada.');
          }
        } catch (err) {
          console.error('[CAMPAIGN DELETE ERROR]', err);
          if (window.Toast && typeof window.Toast.error === 'function') {
            window.Toast.error(err.message || 'Error al eliminar la jornada.');
          } else if (typeof window.showToast === 'function') {
            window.showToast(err.message || 'Error al eliminar la jornada.', 'error');
          }
          btn.disabled = false;
          btn.innerHTML = originalContent;
        }
      });
    });

    // Eventos para editar jornada programada o suspendida
    document.querySelectorAll('.btn-edit-campaign').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-id');
        window.openEditCampaignModal(id);
      });
    });

  } catch (err) {
    console.error('Error cargando jornadas:', err);
  }
};

window.setupCampaignsManagement = function() {
  const modal = document.getElementById('createCampaignModalBackdrop');
  // Las plantillas de modales se inyectan de forma asíncrona: esperar a que existan antes de enlazar.
  if (!modal) return;
  // Evitar configuración múltiple que causa event listeners duplicados
  if (modal.dataset.campaignsSetupDone === '1') return;
  modal.dataset.campaignsSetupDone = '1';

  const btnOpen = document.getElementById('btnOpenCreateCampaignModal');
  const btnClose = document.getElementById('btnCloseCreateCampaignModal');
  const btnCancel = document.getElementById('btnCancelCreateCampaign');
  const form = document.getElementById('createCampaignForm');
  const submitBtn = document.getElementById('btnSubmitCreateCampaign');
  const alertBox = document.getElementById('campaignAlertBox');

  const startInput = document.getElementById('campaignStartDateInput');
  const endInput = document.getElementById('campaignEndDateInput');
  const comboSelect = document.getElementById('campaignComboSelect');
  const pointSelect = document.getElementById('campaignPointSelect');
  const customCheck = document.getElementById('toggleCustomComboPointsCheck');

  const handlePointChange = () => {
    if (typeof window.renderComboPointsAssignment === 'function') {
      window.renderComboPointsAssignment();
    }
  };

  const handleComboChange = () => {
    if (typeof window.renderComboPointsAssignment === 'function') {
      window.renderComboPointsAssignment();
    }
  };

  const handleCustomCheckChange = () => {
    if (typeof window.renderComboPointsAssignment === 'function') {
      window.renderComboPointsAssignment();
    }
  };

  const handleOpenClick = (e) => {
    e.preventDefault();
    window.openCreateCampaignModal();
  };

  const closeModal = () => {
    const editIdInput = document.getElementById('editCampaignId');
    if (editIdInput) editIdInput.value = '';
    const titleEl = document.getElementById('campaignModalTitleText');
    if (titleEl) titleEl.textContent = 'Programar Nueva Jornada de Despacho';
    const btnText = document.getElementById('btnSubmitCampaignText');
    if (btnText) btnText.textContent = 'Publicar Jornada';
    const notifyCheck = document.getElementById('campaignNotifyCheck');
    if (notifyCheck) notifyCheck.checked = true;
    const ptPanel = document.getElementById('distributionPointFormPanel');
    if (ptPanel) ptPanel.style.display = 'none';
    const cbPanel = document.getElementById('comboFormPanelFromCampaign');
    if (cbPanel) cbPanel.style.display = 'none';
    modal?.classList.remove('active');
  };

  // Registrar event listeners usando funciones nombradas
  pointSelect?.addEventListener('change', handlePointChange);
  comboSelect?.addEventListener('change', handleComboChange);
  customCheck?.addEventListener('change', handleCustomCheckChange);
  btnOpen?.addEventListener('click', handleOpenClick);
  btnClose?.addEventListener('click', closeModal);
  btnCancel?.addEventListener('click', closeModal);

  async function handleCampaignSubmit(e) {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }

    const editId = document.getElementById('editCampaignId')?.value;
    const isEditing = Boolean(editId);

    const originalBtnContent = submitBtn ? submitBtn.innerHTML : (isEditing ? 'Guardar Cambios' : 'Publicar Jornada');
    const name = document.getElementById('campaignNameInput')?.value.trim();
    const start_date = startInput?.value;
    const end_date = endInput?.value;
    const comboSelectValue = document.getElementById('campaignComboSelect')?.value;
    const distribution_point_id = document.getElementById('campaignPointSelect')?.value;
    const target_group = document.getElementById('campaignTargetSelect')?.value;
    const description = document.getElementById('campaignDescriptionInput')?.value.trim();
    const auto_generate_entitlements = document.getElementById('campaignAutoEntitlementsCheck')?.checked !== false;
    const notify_workers = document.getElementById('campaignNotifyCheck')?.checked === true;

    if (!name) {
      if (alertBox) {
        alertBox.textContent = 'Por favor indique el nombre o título de la jornada.';
        alertBox.style.display = 'block';
      }
      Toast.error('Por favor indique el título de la jornada.');
      document.getElementById('campaignNameInput')?.focus();
      return;
    }

    if (!start_date || !end_date) {
      if (alertBox) {
        alertBox.textContent = 'Debe indicar fecha de inicio y fecha de cierre.';
        alertBox.style.display = 'block';
      }
      Toast.error('Debe indicar fecha de inicio y fecha de cierre.');
      return;
    }

    if (alertBox) alertBox.style.display = 'none';
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.innerHTML = isEditing ? '⏳ <span>Guardando Cambios...</span>' : '⏳ <span>Publicando Jornada...</span>';
    }

    try {
      const payload = {
        name,
        start_date,
        end_date,
        distribution_point_id: distribution_point_id || null,
        target_group: target_group || 'all',
        description: description || '',
        auto_generate_entitlements
      };

      if (comboSelectValue === 'all_four_combos') {
        payload.combo_ids = [
          'c1a2b3c4-1111-2222-3333-444455556666',
          '3df50537-3333-4fce-8bdc-f4ecbb567adf',
          '2e39c4a5-0611-4a03-b10c-08ef7e270684',
          'c1a2b3c4-1111-2222-3333-444455557777'
        ];
      } else {
        payload.combo_id = comboSelectValue || null;
      }

      // Asignación de Punto / Sede por Combo (Predeterminado: todos a la misma sede única)
      const customCheck = document.getElementById('toggleCustomComboPointsCheck');
      const isCustomPoints = customCheck && customCheck.checked;
      const combo_point_assignments = {};

      const activeComboIds = (comboSelectValue === 'all_four_combos')
        ? (payload.combo_ids || [])
        : [comboSelectValue];

      if (isCustomPoints) {
        document.querySelectorAll('.combo-point-select').forEach(sel => {
          const cId = sel.getAttribute('data-combo-id');
          if (cId && sel.value) {
            combo_point_assignments[cId] = sel.value;
          }
        });
      } else {
        // Forma predeterminada: Todos los combos se entregan en el único Punto/Sede seleccionado
        activeComboIds.forEach(cId => {
          if (cId) combo_point_assignments[cId] = distribution_point_id || null;
        });
      }

      payload.combo_point_assignments = combo_point_assignments;

      let data;
      if (isEditing) {
        data = await API.put(`/api/v1/admin/campaigns/${editId}`, payload, { timeout: 35000 });
      } else {
        data = await API.post('/api/v1/admin/campaigns', payload, { timeout: 35000 });
      }

      const targetCampaignId = data?.campaign?.id || editId;

      if (notify_workers && targetCampaignId) {
        try {
          await API.post(`/api/v1/admin/campaigns/${targetCampaignId}/notify`, {});
        } catch (notifErr) {
          console.warn('Aviso de notificación opcional:', notifErr.message);
        }
      }

      closeModal();
      
      // Conmutar a la vista activa para garantizar visualización inmediata de la jornada
      if (typeof window.switchCampaignsView === 'function') {
        window.switchCampaignsView('active');
      } else {
        window.currentCampaignsView = 'active';
        await loadCampaigns();
      }

      if (typeof loadNotifications === 'function') await loadNotifications();
      playAudioFeedback('success');
      Toast.success(isEditing 
        ? `¡Jornada "${name}" actualizada con éxito!` 
        : `¡Jornada "${name}" planificada y agregada al cronograma exitosamente!`);

    } catch (err) {
      console.error('[CAMPAIGN ERROR]', err);
      if (alertBox) {
        alertBox.textContent = err.message || (isEditing ? 'Error al actualizar la jornada.' : 'Error al programar la jornada.');
        alertBox.style.display = 'block';
      }
      Toast.error(err.message || (isEditing ? 'Error al actualizar la jornada.' : 'Error al programar la jornada.'));
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.innerHTML = originalBtnContent;
      }
    }
  }

  if (form) {
    form.onsubmit = handleCampaignSubmit;
  }

  submitBtn?.addEventListener('click', (e) => {
    if (form && !form.checkValidity()) {
      form.reportValidity();
      return;
    }
    handleCampaignSubmit(e);
  });

  // Inicializar sub-módulos del modal
  if (typeof window.setupCampaignInlineComboManagement === 'function') {
    window.setupCampaignInlineComboManagement();
  }
};

window.setupCampaignInlineComboManagement = function() {
  const modal = document.getElementById('createCampaignModalBackdrop');
  if (!modal) return;
  // Evitar configuración múltiple que causa event listeners duplicados
  if (modal.dataset.campaignInlineSetupDone === '1') return;
  modal.dataset.campaignInlineSetupDone = '1';

  const btnAdd = document.getElementById('btnAddComboFromCampaign');
  const panel = document.getElementById('comboFormPanelFromCampaign');
  const btnCancel = document.getElementById('btnCancelComboPanelFromCampaign');
  const btnClose = document.getElementById('btnCloseComboPanelFromCampaign');
  const btnSave = document.getElementById('btnSaveComboFromCampaign');
  const alertBox = document.getElementById('comboFormAlertFromCampaign');

  const nameInput = document.getElementById('newComboNameInput');
  const categorySelect = document.getElementById('newComboCategorySelect');
  const iconInput = document.getElementById('newComboIconInput');
  const weightInput = document.getElementById('newComboWeightInput');
  const itemsInput = document.getElementById('newComboItemsInput');

  const closePanel = () => {
    if (panel) panel.style.display = 'none';
    if (alertBox) alertBox.style.display = 'none';
    if (nameInput) nameInput.value = '';
    if (itemsInput) itemsInput.value = '';
    if (weightInput) weightInput.value = '12.0';
  };

  // Usar funciones nombradas para poder remover listeners si es necesario
  const handleCancel = () => closePanel();
  const handleClose = () => closePanel();
  
  const handleAdd = (e) => {
    e.preventDefault();
    closePanel();
    const ptPanel = document.getElementById('distributionPointFormPanel');
    if (ptPanel) ptPanel.style.display = 'none';
    if (panel) {
      panel.style.display = 'block';
      nameInput?.focus();
    }
  };

  const handleSave = async (e) => {
    e.preventDefault();
    const name = nameInput?.value?.trim();
    const category = categorySelect?.value || 'bolsa_viveres';
    const icon = iconInput?.value || '🍱';
    const weight_kg = parseFloat(weightInput?.value) || 12.0;
    const items = itemsInput?.value?.trim() || '';

    if (!name) {
      if (alertBox) {
        alertBox.textContent = 'Por favor indique el nombre del combo / beneficio.';
        alertBox.style.display = 'block';
      }
      nameInput?.focus();
      return;
    }

    if (alertBox) alertBox.style.display = 'none';
    if (btnSave) {
      btnSave.disabled = true;
      btnSave.textContent = 'Guardando...';
    }

    try {
      const payload = {
        name,
        category,
        icon,
        description: items,
        items_detail: items,
        weight_kg,
        calories: 0,
        is_active: 1
      };

      const res = await API.post('/api/v1/admin/combos', payload);
      const newCombo = res?.combo || { id: res?.id, name };

      // Actualizar el selector de combos de la jornada y seleccionar el nuevo
      await window.populateCampaignCombosSelect(newCombo.id);
      const comboSelect = document.getElementById('campaignComboSelect');
      if (comboSelect && newCombo.id) {
        comboSelect.value = newCombo.id;
      }

      if (typeof window.renderComboPointsAssignment === 'function') {
        window.renderComboPointsAssignment();
      }

      closePanel();
      if (typeof window.playAudioFeedback === 'function') window.playAudioFeedback('success');
      if (window.Toast && typeof window.Toast.success === 'function') {
        window.Toast.success(`¡Combo "${newCombo.name}" creado e incorporado a la jornada!`);
      } else if (typeof window.showToast === 'function') {
        window.showToast(`¡Combo "${newCombo.name}" creado e incorporado a la jornada!`, 'success');
      }

      // Refrescar catálogo general en background
      if (typeof loadCombosCatalog === 'function') loadCombosCatalog().catch(() => {});
    } catch (err) {
      console.error('[INLINE COMBO CREATE ERROR]', err);
      if (alertBox) {
        alertBox.textContent = err.message || 'Error al guardar el nuevo combo.';
        alertBox.style.display = 'block';
      }
      if (window.Toast && typeof window.Toast.error === 'function') {
        window.Toast.error(err.message || 'Error al registrar el nuevo combo.');
      }
    } finally {
      if (btnSave) {
        btnSave.disabled = false;
        btnSave.textContent = 'Guardar y Asignar a la Jornada';
      }
    }
  };

  // Registrar event listeners usando las funciones nombradas
  btnCancel?.addEventListener('click', handleCancel);
  btnClose?.addEventListener('click', handleClose);
  btnAdd?.addEventListener('click', handleAdd);
  btnSave?.addEventListener('click', handleSave);
};

window.setupDistributionPointsManagement = function() {
  const modal = document.getElementById('createCampaignModalBackdrop');
  if (!modal) return;
  // Evitar configuración múltiple que causa event listeners duplicados
  if (modal.dataset.distributionPointsSetupDone === '1') return;
  modal.dataset.distributionPointsSetupDone = '1';

  const btnAdd = document.getElementById('btnAddDistributionPoint');
  const btnEdit = document.getElementById('btnEditDistributionPoint');
  const panel = document.getElementById('distributionPointFormPanel');
  const btnCancel = document.getElementById('btnCancelDistributionPointForm');
  const btnClose = document.getElementById('btnClosePointPanel');
  const btnSave = document.getElementById('btnSaveDistributionPoint');
  const btnSaveText = document.getElementById('btnSavePointText');
  const titleText = document.getElementById('distributionPointFormTitleText');
  const alertBox = document.getElementById('pointFormAlert');
  const select = document.getElementById('campaignPointSelect');

  const idInput = document.getElementById('editPointId');
  const nameInput = document.getElementById('pointNameInput');
  const codeInput = document.getElementById('pointCodeInput');
  const addressInput = document.getElementById('pointAddressInput');

  const closePanel = () => {
    if (panel) panel.style.display = 'none';
    if (alertBox) alertBox.style.display = 'none';
    if (idInput) idInput.value = '';
    if (nameInput) nameInput.value = '';
    if (codeInput) codeInput.value = '';
    if (addressInput) addressInput.value = '';
  };

  const handleCancel = () => closePanel();
  const handleClose = () => closePanel();

  const handleAdd = () => {
    closePanel();
    if (titleText) titleText.textContent = 'Nueva Sede de Despacho';
    if (btnSaveText) btnSaveText.textContent = 'Guardar y Asignar Sede';
    if (panel) {
      panel.style.display = 'block';
      nameInput?.focus();
    }
  };

  const handleEdit = () => {
    const currentId = select?.value;
    if (!currentId) {
      window.showToast('Seleccione una sede de despacho de la lista para editarla.', 'warning');
      return;
    }

    const currentPoint = cachedDistributionPoints.find(p => p.id === currentId);
    if (!currentPoint) return;

    if (idInput) idInput.value = currentPoint.id;
    if (nameInput) nameInput.value = currentPoint.name;
    if (codeInput) codeInput.value = currentPoint.location_code;
    if (addressInput) addressInput.value = currentPoint.address || '';

    if (titleText) titleText.textContent = 'Editar Sede de Despacho';
    if (btnSaveText) btnSaveText.textContent = 'Actualizar Cambios';
    if (panel) {
      panel.style.display = 'block';
      nameInput?.focus();
    }
  };

  const handleSave = async () => {
    const editId = idInput?.value.trim();
    const name = nameInput?.value.trim();
    const location_code = codeInput?.value.trim();
    const address = addressInput?.value.trim();

    if (!name || !location_code) {
      if (alertBox) {
        alertBox.textContent = 'El nombre de la sede y el código de ubicación son obligatorios.';
        alertBox.style.display = 'block';
      }
      return;
    }

    btnSave.disabled = true;
    try {
      const url = editId ? `/api/v1/distribution-points/${editId}` : '/api/v1/distribution-points';
      const data = editId 
        ? await API.put(url, { name, location_code, address })
        : await API.post(url, { name, location_code, address });

      await reloadDistributionPoints(data.point?.id);
      closePanel();
      window.showToast('Sede de despacho guardada con éxito', 'success');
    } catch (err) {
      if (alertBox) {
        alertBox.textContent = err.message;
        alertBox.style.display = 'block';
      }
    } finally {
      btnSave.disabled = false;
    }
  };

  // Registrar event listeners usando funciones nombradas
  btnCancel?.addEventListener('click', handleCancel);
  btnClose?.addEventListener('click', handleClose);
  btnAdd?.addEventListener('click', handleAdd);
  btnEdit?.addEventListener('click', handleEdit);
  btnSave?.addEventListener('click', handleSave);
};

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      if (typeof initCombosManagement === 'function') initCombosManagement();
      if (typeof setupCampaignsManagement === 'function') setupCampaignsManagement();
      if (typeof setupCampaignInlineComboManagement === 'function') setupCampaignInlineComboManagement();
      if (typeof setupDistributionPointsManagement === 'function') setupDistributionPointsManagement();
    });
  } else {
    setTimeout(() => {
      if (typeof initCombosManagement === 'function') initCombosManagement();
      if (typeof setupCampaignsManagement === 'function') setupCampaignsManagement();
      if (typeof setupCampaignInlineComboManagement === 'function') setupCampaignInlineComboManagement();
      if (typeof setupDistributionPointsManagement === 'function') setupDistributionPointsManagement();
    }, 100);
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('templates:loaded', () => {
    if (typeof setupCampaignsManagement === 'function') setupCampaignsManagement();
    if (typeof setupCampaignInlineComboManagement === 'function') setupCampaignInlineComboManagement();
    if (typeof setupDistributionPointsManagement === 'function') setupDistributionPointsManagement();
  });

  window.addEventListener('delivery:completed', () => {
    if (typeof window.loadCampaigns === 'function') {
      window.loadCampaigns().catch(() => {});
    }
  });
}
