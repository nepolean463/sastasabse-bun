import './styles/index.css';
import { api } from './utils/api.js';

// ─── STATE ────────────────────────────────────────────────────────────────────
const state = {
  products: [],
  productUrls: {},
  comparisonData: null,
  activeTab: 'products',
  activeStrategy: 'optimized', // 'single' | 'smart' | 'optimized'
  scrapingStatus: { running: false, progress: '' },
  selectedVariants: {},
  extensionConnected: false,
  dbLogs: [],
  dbLogsModalOpen: false,
  settings: { enabled_platforms: 'blinkit,zepto,bigbasket,flipkart,amazon', pincode: '', location_name: '' },
  alerts: [],
  editingProductId: null,
};

const ALL_PLATFORMS = ['blinkit', 'zepto', 'bigbasket', 'flipkart', 'amazon'];
const dom = { app: document.getElementById('app') };

// ─── INIT ─────────────────────────────────────────────────────────────────────
async function init() {
  try {
    await Promise.all([fetchProducts(), fetchAllUrls(), fetchCompare(), fetchSettings()]);
  } catch (err) { console.error('[SS] init error:', err); }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    if (event.data?.type === 'SASTASABSE_EXTENSION_READY') {
      console.log('[SastaSabse] Extension connected!');
      state.extensionConnected = true;
      renderApp();
    }
    else if (event.data?.type === 'SASTASABSE_SCRAPE_RESPONSE') handleScrapeComplete(event.data.payload);
    else if (event.data?.type === 'SASTASABSE_CART_TOTALS_RESPONSE') handleCartTotalsResponse(event.data.payload);
  });

  // Ping the extension in case it's already loaded
  window.postMessage({ type: 'SASTASABSE_EXTENSION_PING' }, '*');
  renderApp();
}

// ─── FETCHERS ─────────────────────────────────────────────────────────────────
async function fetchProducts() { state.products = await api.getProductsAll(); }
async function fetchAllUrls() { state.productUrls = await api.getAllProductUrls() || {}; }
async function fetchCompare() {
  state.comparisonData = await api.getComparison();
  if (state.comparisonData?.priceData) {
    for (const [pId, pData] of Object.entries(state.comparisonData.priceData)) {
      state.selectedVariants[pId] = state.selectedVariants[pId] || {};
      for (const price of (pData.prices || [])) {
        if (price.price == null) continue;
        const plat = price.platform;
        if (state.selectedVariants[pId][plat] === undefined)
          state.selectedVariants[pId][plat] = price.variant_label || '';
      }
    }
  }
}
async function fetchSettings() {
  const s = await api.getSettings();
  if (s) state.settings = { ...state.settings, ...s };
}
async function fetchDbLogs() {
  const res = await api.getDbLogs();
  state.dbLogs = res?.data || [];
}
async function fetchAlerts() {
  state.alerts = await api.getAlerts();
}

// ─── HELPERS ──────────────────────────────────────────────────────────────────
function getEnabledPlatforms() {
  return (state.settings.enabled_platforms || '').split(',').map(s => s.trim()).filter(Boolean);
}

function toIST(utcStr) {
  if (!utcStr) return '—';
  // SQLite datetime('now') returns 'YYYY-MM-DD HH:MM:SS'. 
  // JS Date needs 'YYYY-MM-DDTHH:MM:SSZ' for reliable UTC parsing.
  let iso = utcStr.replace(' ', 'T');
  if (!iso.includes('Z') && !iso.includes('+')) iso += 'Z';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return 'Invalid Date';
  return d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: true });
}

function calcDynamicSubtotals(platforms, priceData) {
  const result = {};
  platforms.forEach(plat => {
    result[plat] = 0;
    state.products.filter(p => p.is_active).forEach(prod => {
      const prices = (priceData[prod.id]?.prices || []).filter(x => x.platform === plat && x.price != null);
      if (!prices.length) return;
      const selLabel = (state.selectedVariants[prod.id] || {})[plat] ?? '';
      const chosen = prices.find(p => (p.variant_label || '') === selLabel) || prices[0];
      result[plat] += chosen.price;
    });
  });
  return result;
}

// ─── RENDER APP ───────────────────────────────────────────────────────────────
function renderApp() {
  const activeCount = state.products.filter(p => p.is_active).length;
  const totalCount = state.products.length;

  dom.app.innerHTML = `
    <header class="app-header">
      <div class="header-inner">
        <div class="logo">
          <div class="logo-icon">🛒</div>
          <div>
            <div class="logo-text">SastaSabse</div>
            <div class="logo-subtitle">Smart Grocery Savings</div>
          </div>
        </div>
        <div class="header-actions" style="gap:8px;">
          ${state.settings.location_name ? `
            <span style="font-size:0.78rem;color:var(--text-muted);display:flex;align-items:center;gap:4px;">
              📍 ${state.settings.location_name}
            </span>` : ''}
          <span style="padding:4px 10px;background:var(--bg-glass);border:1px solid var(--border-color);border-radius:var(--radius-sm);font-size:0.8rem;color:var(--text-secondary);">
            🛍️ ${activeCount}/${totalCount}
          </span>
          ${state.extensionConnected
      ? `<span class="alert-badge triggered" style="cursor:default;">✅ Ext Connected</span>`
      : `<span class="alert-badge pending" style="cursor:default;">⚠️ Ext Not Found</span>`}
          <button class="btn btn-secondary btn-sm" onclick="window.openDbLogsModal()">📋 View DB Logs</button>
          <button class="btn btn-secondary btn-sm" onclick="window.runDemoData()">🎭 Demo Data</button>
          <button class="btn btn-compare" onclick="window.startScrapingExtension()"
            ${state.scrapingStatus.running || !state.extensionConnected ? 'disabled' : ''}>
            ${state.scrapingStatus.running ? '⏳ Scraping...' : '🔍 Compare Selected'}
          </button>
        </div>
      </div>
    </header>

    <main class="app-container">
      <div class="nav-tabs">
        <button class="nav-tab ${state.activeTab === 'products' ? 'active' : ''}" onclick="window.handleTabChange('products')">🛍️ Shopping List</button>
        <button class="nav-tab ${state.activeTab === 'compare' ? 'active' : ''}" onclick="window.handleTabChange('compare')">📊 Price Comparison</button>
        <button class="nav-tab ${state.activeTab === 'split' ? 'active' : ''}" onclick="window.handleTabChange('split')">✂️ Optimal Split</button>
        <button class="nav-tab ${state.activeTab === 'alerts' ? 'active' : ''}" onclick="window.handleTabChange('alerts')">🔔 Price Alerts</button>
        <button class="nav-tab ${state.activeTab === 'settings' ? 'active' : ''}" onclick="window.handleTabChange('settings')">⚙️ Settings</button>
      </div>

      ${state.scrapingStatus.running ? `
        <div class="scraping-status card" style="margin-top:16px;">
          <div style="font-weight:600;color:var(--emerald-400);">Scraping in progress…</div>
          <div style="font-size:0.8rem;color:var(--text-muted);margin-top:4px;">${state.scrapingStatus.progress}</div>
        </div>` : ''}

      <div class="tab-content active" id="tab-content">
        ${state.activeTab === 'products' ? renderProductsTab() : ''}
        ${state.activeTab === 'compare' ? renderCompareTab() : ''}
        ${state.activeTab === 'split' ? renderSplitTab() : ''}
        ${state.activeTab === 'alerts' ? renderAlertsTab() : ''}
        ${state.activeTab === 'settings' ? renderSettingsTab() : ''}
      </div>
    </main>

    <div id="modal-container">
      ${state.dbLogsModalOpen ? renderDbLogsModal() : ''}
    </div>
  `;
}

// ─── SHOPPING LIST TAB ────────────────────────────────────────────────────────
function renderProductsTab() {
  const activeCount = state.products.filter(p => p.is_active).length;
  return `
    <div class="card" style="margin-bottom:20px;">
      <div class="card-header"><div class="card-title">Add New Product</div></div>
      <form onsubmit="window.handleAddProduct(event)" style="display:flex;gap:10px;align-items:flex-end;">
        <div class="input-group" style="flex:2;"><label class="input-label">Product Name</label>
          <input id="new-prod-name" class="input" placeholder="e.g. Fortune Mustard Oil" required /></div>
        <div class="input-group" style="flex:1;"><label class="input-label">Category</label>
          <input id="new-prod-cat" class="input" placeholder="e.g. Oils" /></div>
        <button type="submit" class="btn btn-primary">Add</button>
      </form>
    </div>

    <div class="card">
      <div class="card-header">
        <div>
          <div class="card-title">Shopping List</div>
          <div class="card-subtitle">${activeCount} of ${state.products.length} selected for next compare</div>
        </div>
        <div style="display:flex;gap:6px;">
          <button class="btn btn-secondary btn-sm" onclick="window.selectAllProducts(true)">☑ All</button>
          <button class="btn btn-secondary btn-sm" onclick="window.selectAllProducts(false)">☐ None</button>
        </div>
      </div>
      <div class="product-list">
        ${state.products.map(p => {
    const isEditing = state.editingProductId === p.id;
    return `
          <div class="product-row ${isEditing ? 'editing' : ''}">
            <div class="product-info">
              <div class="product-name" style="display:flex;align-items:center;gap:8px;">
                <input type="checkbox" title="Include in next scrape" ${p.is_active ? 'checked' : ''}
                       onchange="window.toggleProductActive(${p.id}, this.checked)" />
                ${isEditing ? `
                  <input id="edit-prod-name-${p.id}" class="input" style="height:28px;padding:2px 8px;font-weight:600;flex:1;" 
                         value="${p.name}" onkeydown="if(event.key==='Enter') window.saveRename(${p.id}); if(event.key==='Escape') window.cancelRename();" />
                  <button class="btn btn-primary btn-sm" style="padding:2px 8px;height:28px;" onclick="window.saveRename(${p.id})">💾</button>
                  <button class="btn btn-secondary btn-sm" style="padding:2px 8px;height:28px;" onclick="window.cancelRename()">✕</button>
                ` : `
                  <strong style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:300px;">${p.name}</strong>
                  <button class="btn-icon" style="width:24px;height:24px;font-size:0.75rem;flex-shrink:0;" 
                          onclick="window.renameProduct(${p.id})" title="Rename product">✏️</button>
                `}
                ${p.quantity ? `<span style="font-size:0.72rem;color:var(--text-muted);flex-shrink:0;">${p.quantity}</span>` : ''}
              </div>
              <div class="product-meta">
                <span class="category-tag">${p.category}</span>
                ${renderPlatformUrlBadges(p.id)}
              </div>
            </div>
            <div class="product-actions">
              <button class="btn btn-secondary btn-sm" onclick="window.openUrlModal(${p.id})">🔗 Manage URLs</button>
              <button class="btn btn-danger btn-sm" onclick="window.deleteProduct(${p.id})">🗑️</button>
            </div>
          </div>`;
  }).join('')}
        ${state.products.length === 0 ? `<div style="padding:32px;text-align:center;color:var(--text-muted);">No products yet — add one above.</div>` : ''}
      </div>
    </div>`;
}

function renderPlatformUrlBadges(pId) {
  const pUrls = state.productUrls[pId] || {};
  const platforms = Object.keys(pUrls).filter(p => pUrls[p]?.length > 0);
  if (!platforms.length) return `<span style="color:var(--rose-400);font-size:0.7rem;">⚠️ No URLs</span>`;
  return platforms.map(p => `<span class="platform-badge ${p}">${p}</span>`).join('');
}

// ─── URL MODAL ─────────────────────────────────────────────────────────────────
function openUrlModal(productId) {
  const product = state.products.find(p => p.id === productId);
  if (!product) return;
  const currentUrls = JSON.parse(JSON.stringify(state.productUrls[productId] || {}));
  ALL_PLATFORMS.forEach(p => { if (!currentUrls[p]) currentUrls[p] = []; });
  window.__modalState = { productId, currentUrls };

  document.getElementById('modal-container').innerHTML = `
    <div style="position:fixed;inset:0;background:rgba(0,0,0,0.75);backdrop-filter:blur(4px);z-index:1000;display:flex;align-items:center;justify-content:center;padding:16px;">
      <div class="card" style="width:980px;max-width:96vw;max-height:92vh;overflow-y:auto;position:relative;">
        <button onclick="window.closeModal()" style="position:absolute;top:14px;right:16px;background:none;border:none;color:var(--text-muted);cursor:pointer;font-size:1.4rem;">✕</button>
        <div class="card-header">
          <div>
            <div class="card-title">🔗 Variant URLs — ${product.name}</div>
            <div class="card-subtitle">One row per package size per platform. Enable checkbox to include in scraping. Auto-Click text is used by the extension to select the variant on the page.</div>
          </div>
        </div>
        <div id="modal-urls-list">${renderModalContent(window.__modalState.currentUrls)}</div>
        
        <!-- Auto-Discover Overrides Section -->
        <div style="margin-top:20px;padding:12px;background:var(--bg-glass);border:1px solid var(--border-color);border-radius:var(--radius-sm);">
          <div style="font-size:0.8rem;font-weight:600;margin-bottom:8px;color:var(--text-secondary);">Auto-Discover Overrides (Optional)</div>
          <div style="display:flex;gap:12px;align-items:flex-end;">
            <div style="flex:2;">
              <label style="display:block;font-size:0.7rem;color:var(--text-muted);margin-bottom:4px;">Keyword Override (e.g. "Fortune Mustard Oil Pouch")</label>
              <input id="discover-keyword-override" type="text" class="input" placeholder="Leave blank to use default search terms" style="width:100%;font-size:0.8rem;" />
            </div>
            <div style="flex:1;">
              <label style="display:block;font-size:0.7rem;color:var(--text-muted);margin-bottom:4px;">Size Hint (e.g. "1L", "500g")</label>
              <input id="discover-size-hint" type="text" class="input" placeholder="Boosts matching variant" style="width:100%;font-size:0.8rem;" />
            </div>
            <button id="auto-discover-btn" class="btn btn-secondary" style="height:36px;white-space:nowrap;" onclick="window.autoDiscoverUrls()">🔍 Auto-Discover Missing Links</button>
          </div>
        </div>

        <div style="margin-top:16px;display:flex;justify-content:flex-end;">
          <div style="display:flex;gap:10px;">
            <button class="btn btn-secondary" onclick="window.closeModal()">Cancel</button>
            <button class="btn btn-primary" onclick="window.saveUrlsModal()">💾 Save URLs</button>
          </div>
        </div>
      </div>
    </div>`;
}

function renderModalContent(urlsMap) {
  return ALL_PLATFORMS.map(plat => `
    <div style="border:1px solid var(--border-color);border-radius:var(--radius-sm);padding:12px 14px;margin-bottom:10px;background:rgba(0,0,0,0.18);">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
        <span class="platform-badge ${plat}">${plat}</span>
        <button class="btn btn-secondary btn-sm" onclick="window.__addVariantRow('${plat}')">+ Add Variant</button>
      </div>
      <div style="display:flex;padding:0 2px 6px;gap:6px;font-size:0.68rem;color:var(--text-muted);">
        <div style="width:24px;"></div>
        <div style="flex:3;">Direct Product URL</div>
        <div style="width:130px;">Variant Label</div>
        <div style="width:120px;">Auto-Click Text</div>
        <div style="width:26px;"></div>
      </div>
      <div id="rows-${plat}" style="display:flex;flex-direction:column;gap:5px;">
        ${urlsMap[plat].map((u, idx) => `
          <div style="display:grid;grid-template-columns:24px 3fr 130px 120px 26px;gap:5px;align-items:center;background:var(--bg-glass);padding:7px 8px;border-radius:4px;">
            <input type="checkbox" title="Enabled" ${u.is_enabled !== 0 ? 'checked' : ''}
                   onchange="window.__modalState.currentUrls['${plat}'][${idx}].is_enabled=this.checked?1:0;" />
            <input class="input" style="font-size:0.75rem;" placeholder="https://..." value="${u.url || ''}"
                   onchange="window.__modalState.currentUrls['${plat}'][${idx}].url=this.value;" />
            <input class="input" style="font-size:0.75rem;" placeholder="e.g. 1 L" value="${u.variant_label || ''}"
                   onchange="window.__modalState.currentUrls['${plat}'][${idx}].variant_label=this.value;" />
            <input class="input" style="font-size:0.75rem;" placeholder="e.g. 1 Litre" value="${u.auto_click || ''}"
                   onchange="window.__modalState.currentUrls['${plat}'][${idx}].auto_click=this.value;" />
            <button class="btn btn-danger btn-sm" style="padding:3px 5px;" onclick="window.__removeVariantRow('${plat}',${idx})">✕</button>
          </div>`).join('')}
        ${urlsMap[plat].length === 0 ? `<div style="font-size:0.75rem;color:var(--text-dim);padding:4px;">No URLs configured.</div>` : ''}
      </div>
    </div>`).join('');
}

window.autoDiscoverUrls = async () => {
  const pId = window.__modalState.productId;
  const product = state.products.find(p => p.id === pId);
  const currentUrls = window.__modalState.currentUrls;
  const missingPlatforms = ALL_PLATFORMS.filter(p => !currentUrls[p] || currentUrls[p].length === 0 || !currentUrls[p][0].url);

  if (missingPlatforms.length === 0) return alert('All platforms already have at least one URL configured.');
  if (!state.extensionConnected) return alert('Extension not connected! The extension is required to search for URLs securely.');

  const keywordOverride = document.getElementById('discover-keyword-override')?.value.trim() || null;
  const sizeHint = document.getElementById('discover-size-hint')?.value.trim() || null;

  const btn = document.getElementById('auto-discover-btn');
  if (btn) { btn.disabled = true; btn.innerText = '🔍 Searching... (takes ~10s)'; }

  try {
    const res = await new Promise((resolve, reject) => {
      const timeoutId = setTimeout(() => reject(new Error("Discover request timed out. Please try again.")), 60000); // 60s timeout

      const listener = (event) => {
        if (event.source !== window || event.data.type !== 'SASTASABSE_DISCOVER_RESPONSE') return;
        window.removeEventListener('message', listener);
        clearTimeout(timeoutId);
        resolve(event.data.payload);
      };

      window.addEventListener('message', listener);
      window.postMessage({
        type: 'SASTASABSE_DISCOVER_REQUEST',
        payload: {
          product_id: pId,
          product_name: product.name,
          search_terms: product.search_terms,
          brand_preferences: product.brand_preferences,
          platforms: missingPlatforms,
          keyword_override: keywordOverride,
          size_hint: sizeHint
        }
      }, '*');
    });

    if (res && res.discovered && res.discovered.length > 0) {
      let count = 0;
      res.discovered.forEach(d => {
        if (!currentUrls[d.platform]) currentUrls[d.platform] = [];
        if (currentUrls[d.platform].length === 0 || !currentUrls[d.platform][0].url) {
          currentUrls[d.platform] = [{
            platform: d.platform,
            url: d.url,
            variant_label: d.variant_label || '',
            auto_click: d.variant_label || '',
            is_enabled: 1
          }];
          count++;
        }
      });
      document.getElementById('modal-urls-list').innerHTML = renderModalContent(currentUrls);
      if (count > 0) {
        alert(`Auto-discovered ${count} URLs! Please review them and click "Save URLs" when ready.`);
      } else {
        alert('Could not find any new matches for this product.');
      }
    } else {
      alert('Could not auto-discover any new matches for this product on the missing platforms.');
    }
  } catch (e) {
    alert('Auto-discover failed: ' + e.message);
  } finally {
    if (btn) { btn.disabled = false; btn.innerText = '🔍 Auto-Discover Missing Links'; }
  }
};

window.__addVariantRow = (plat) => {
  window.__modalState.currentUrls[plat].push({ url: '', variant_label: '', is_enabled: 1, auto_click: '' });
  document.getElementById('modal-urls-list').innerHTML = renderModalContent(window.__modalState.currentUrls);
};
window.__removeVariantRow = (plat, idx) => {
  window.__modalState.currentUrls[plat].splice(idx, 1);
  document.getElementById('modal-urls-list').innerHTML = renderModalContent(window.__modalState.currentUrls);
};
function closeModal() { document.getElementById('modal-container').innerHTML = ''; window.__modalState = null; state.dbLogsModalOpen = false; }

async function saveUrlsModal() {
  const { productId, currentUrls } = window.__modalState;
  const flat = [];
  for (const plat of ALL_PLATFORMS) {
    for (const u of currentUrls[plat]) {
      if (u.url?.trim()) flat.push({ platform: plat, url: u.url.trim(), variant_label: u.variant_label?.trim() || null, is_enabled: u.is_enabled ?? 1, auto_click: u.auto_click?.trim() || '' });
    }
  }
  try { await api.saveProductUrls(productId, flat); await fetchAllUrls(); closeModal(); renderApp(); }
  catch (e) { alert('Save failed: ' + e.message); }
}

// ─── PRICE COMPARISON TAB ─────────────────────────────────────────────────────
function renderCompareTab() {
  if (!state.comparisonData?.singlePlatform?.length) {
    return `<div class="card" style="text-align:center;padding:48px;">
      <div style="font-size:3rem;margin-bottom:12px;">📊</div>
      <div class="card-title">No price data yet</div>
      <div class="card-subtitle" style="margin-top:8px;">Add URLs via "Manage URLs", then click "🔍 Compare Selected".</div>
    </div>`;
  }
  const { singlePlatform, priceData } = state.comparisonData;
  const platforms = singlePlatform.map(p => p.platform);
  const dynamicSubtotals = calcDynamicSubtotals(platforms, priceData);
  const lowestSub = Math.min(...Object.values(dynamicSubtotals).filter(v => v > 0));
  const activeProducts = state.products.filter(p => p.is_active);

  let tbody = '';
  activeProducts.forEach(product => {
    const pData = priceData[product.id];
    tbody += `<tr>
      <td>
        <div style="font-weight:500;font-size:0.9rem;">${product.name}</div>
        <div style="font-size:0.72rem;color:var(--text-muted);">${product.quantity || product.category}</div>
      </td>`;
    platforms.forEach(plat => {
      const prices = pData ? pData.prices.filter(x => x.platform === plat) : [];
      if (!prices.length) {
        tbody += `<td style="color:var(--text-dim);font-size:0.8rem;">—</td>`;
      } else {
        tbody += `<td><div style="display:flex;flex-direction:column;gap:4px;">`;
        prices.forEach(opt => {
          const vLabel = opt.variant_label || '';
          const isSelected = (state.selectedVariants[product.id] || {})[plat] === vLabel;
          const isUnavail = opt.price == null || opt.in_stock === 0;
          // Build click URL from productUrls
          const pUrls = (state.productUrls[product.id] || {})[plat] || [];
          const matchedUrl = pUrls.find(u => (u.variant_label || '') === vLabel)?.url;
          tbody += `
            <label style="display:flex;align-items:flex-start;gap:5px;cursor:pointer;padding:3px;border-radius:4px;${isSelected ? 'background:rgba(99,102,241,0.12);border:1px solid rgba(99,102,241,0.35);' : ''}">
              <input type="radio" name="${product.id}-${plat}" value="${vLabel}"
                     ${isSelected ? 'checked' : ''} style="margin-top:3px;"
                     onchange="window.__selectVariant(${product.id},'${plat}','${vLabel}')" />
              <div>
                ${isUnavail
              ? `<span style="color:var(--rose-400);font-size:0.8rem;">Unavailable</span>`
              : matchedUrl
                ? `<a href="${matchedUrl}" target="_blank" style="color:var(--emerald-400);font-weight:600;font-size:0.88rem;text-decoration:none;">₹${opt.price.toFixed(2)}</a>`
                : `<span style="color:var(--emerald-400);font-weight:600;font-size:0.88rem;">₹${opt.price.toFixed(2)}</span>`}
                ${vLabel ? `<div style="font-size:0.65rem;color:var(--text-muted);">🔖 ${vLabel}</div>` : ''}
              </div>
            </label>`;
        });
        tbody += `</div></td>`;
      }
    });
    tbody += `</tr>`;
  });

  // Subtotal row
  tbody += `<tr style="background:rgba(255,255,255,0.03);border-top:1px solid var(--border-color);">
    <td style="font-size:0.82rem;color:var(--text-muted);">Subtotal <span style="font-size:0.7rem;">(items selected)</span></td>
    ${platforms.map(plat => {
    const st = dynamicSubtotals[plat];
    const isCheap = st === lowestSub && st > 0;
    return `<td><span style="font-size:0.88rem;color:${isCheap ? 'var(--emerald-400)' : 'inherit'};">₹${st.toFixed(2)}</span></td>`;
  }).join('')}
  </tr>`;

  return `
    <div class="card">
      <div class="card-header">
        <div>
          <div class="card-title">Price Comparison Grid</div>
          <div class="card-subtitle">Click any price to open the exact product on that platform. Use radio buttons to choose which packet size counts in totals.</div>
        </div>
      </div>
      <div class="comparison-table-wrapper">
        <table class="comparison-table">
          <thead><tr>
            <th style="min-width:200px;">PRODUCT</th>
            ${platforms.map(p => `<th><span class="platform-badge ${p}">${p.toUpperCase()}</span></th>`).join('')}
          </tr></thead>
          <tbody>${tbody}</tbody>
        </table>
      </div>
    </div>`;
}

window.__selectVariant = (pId, plat, label) => {
  if (!state.selectedVariants[pId]) state.selectedVariants[pId] = {};
  state.selectedVariants[pId][plat] = label;
  renderApp();
};

// ─── OPTIMAL SPLIT TAB ────────────────────────────────────────────────────────
function renderSplitTab() {
  if (!state.comparisonData?.optimizedSplit) {
    return `<div class="card" style="text-align:center;padding:48px;">
      <div style="font-size:3rem;margin-bottom:12px;">✂️</div>
      <div class="card-title">No split data yet</div>
      <div class="card-subtitle" style="margin-top:8px;">Run "🔍 Compare Selected" first to generate split recommendations.</div>
    </div>`;
  }

  const { singlePlatform, smartSplit, optimizedSplit } = state.comparisonData;
  const bestSingle = singlePlatform[0];
  const strategies = [
    { key: 'single', label: 'BEST SINGLE PLATFORM', total: bestSingle?.subtotal || 0 },
    { key: 'smart', label: 'SMART SPLIT', total: smartSplit?.grandTotal || 0 },
    { key: 'optimized', label: '⭐ OPTIMIZED SPLIT', total: optimizedSplit?.grandTotal || 0 },
  ];

  const activeSplit = state.activeStrategy === 'single'
    ? [bestSingle || null].filter(Boolean)
    : state.activeStrategy === 'smart' ? (smartSplit?.platforms || [])
      : (optimizedSplit?.platforms || []);

  return `
    <div class="card" style="margin-bottom:20px;background:rgba(16,185,129,0.04);border-color:rgba(16,185,129,0.12);">
      <div style="font-size:0.85rem;color:var(--text-secondary);">
        💡 <strong>How to use the split</strong>
      </div>
      <ol style="padding-left:20px;margin:8px 0 0;font-size:0.8rem;color:var(--text-muted);line-height:1.8;">
        <li>Review the split below — it shows which items to buy from which platform.</li>
        <li>Click <strong>"🔗 Open All Products"</strong> on each platform card to open all product links at once.</li>
        <li>Add them to your cart on that platform, pay, and get delivery!</li>
      </ol>
      <div style="margin-top:8px;font-size:0.75rem;color:var(--rose-400);">
        ⚠️ Currently you add items to carts manually on each platform. Full cart automation requires login sessions on each platform, which can be added as a future upgrade.
      </div>
    </div>

    <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-bottom:24px;">
      ${strategies.map(s => `
        <button onclick="window.setActiveStrategy('${s.key}')"
          style="padding:18px;border-radius:var(--radius-md);border:1px solid ${state.activeStrategy === s.key ? 'var(--emerald-500)' : 'var(--border-color)'};
                 background:${state.activeStrategy === s.key ? 'rgba(16,185,129,0.08)' : 'var(--bg-glass)'};
                 cursor:pointer;text-align:center;transition:all 0.2s;">
          <div style="font-size:0.68rem;text-transform:uppercase;letter-spacing:0.5px;color:var(--text-muted);margin-bottom:6px;">${s.label}</div>
          <div style="font-family:var(--font-heading);font-size:1.35rem;font-weight:700;color:${state.activeStrategy === s.key ? 'var(--emerald-400)' : 'var(--text-primary)'};">₹${s.total.toFixed(2)}</div>
        </button>`).join('')}
    </div>

    <div class="split-container">
      ${activeSplit.map(platData => renderSplitCard(platData)).join('')}
    </div>`;
}

window.setActiveStrategy = (key) => { state.activeStrategy = key; renderApp(); };

function renderSplitCard(platData) {
  if (!platData) return '';
  const subtotal = (platData.items || []).reduce((sum, i) => sum + (i.price || 0), 0);
  return `
    <div class="split-card">
      <div class="split-card-header">
        <span class="platform-badge ${platData.platform}">${platData.platform.toUpperCase()}</span>
        <div class="split-card-total">₹${subtotal.toFixed(2)}</div>
      </div>
      <div style="display:flex;flex-direction:column;gap:6px;margin-bottom:12px;">
        ${(platData.items || []).map(item => {
    const pId = item.product?.id;
    const pUrls = pId ? ((state.productUrls[pId] || {})[platData.platform] || []) : [];
    const selLabel = pId ? (state.selectedVariants[pId] || {})[platData.platform] : '';
    const matchedUrl = pUrls.find(u => (u.variant_label || '') === selLabel)?.url || pUrls[0]?.url;
    return `
            <div class="split-item">
              <div>
                <div class="split-item-name">${item.product_name || item.product?.name || '—'}</div>
                ${item.exact_name ? `<div style="font-size:0.68rem;color:var(--text-dim);max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${item.exact_name}</div>` : ''}
              </div>
              <div style="display:flex;align-items:center;gap:6px;">
                <span class="split-item-price">₹${(item.price || 0).toFixed(2)}</span>
                ${matchedUrl ? `<a href="${matchedUrl}" target="_blank" class="btn btn-secondary btn-sm" style="padding:2px 6px;font-size:0.7rem;">🔗</a>` : ''}
              </div>
            </div>`;
  }).join('')}
      </div>

      <div style="padding:10px 0;border-top:1px solid var(--border-color);font-size:0.82rem;">
        <div style="display:flex;justify-content:space-between;color:var(--text-muted);margin-bottom:4px;">
          <span>Items Subtotal (${(platData.items || []).length})</span>
          <span>₹${subtotal.toFixed(2)}</span>
        </div>
        <div style="display:flex;justify-content:space-between;margin-bottom:4px;">
          <span style="color:var(--text-muted);">Delivery</span>
          <span style="color:var(--emerald-400);font-size:0.78rem;" id="delivery-real-${platData.platform}">Use "Refresh Real Charges"</span>
        </div>
      </div>

      <div style="display:flex;gap:6px;margin-top:8px;">
        <button class="btn btn-secondary btn-sm" style="flex:1;" onclick="window.refreshCartTotals('${platData.platform}')">🔄 Refresh Real Charges</button>
      </div>
      <button class="btn btn-primary btn-sm" style="width:100%;margin-top:6px;" onclick="window.addToCartExtension('${platData.platform}')">
        ⚡ Add to Cart via Extension (${(platData.items || []).length})
      </button>
    </div>`;
}

// ─── PRICE ALERTS TAB ─────────────────────────────────────────────────────────
function renderAlertsTab() {
  return `
    <div class="card">
      <div class="card-header">
        <div class="card-title">🔔 Price Alerts</div>
        <div class="card-subtitle">Set a target price — get notified when any platform hits it.</div>
      </div>
      <div style="display:flex;gap:10px;align-items:flex-end;margin-bottom:20px;">
        <div class="input-group" style="flex:2;"><label class="input-label">Product</label>
          <select id="alert-product" class="input">
            ${state.products.map(p => `<option value="${p.id}">${p.name}</option>`).join('')}
          </select></div>
        <div class="input-group" style="flex:1;"><label class="input-label">Target Price (₹)</label>
          <input id="alert-price" type="number" class="input" placeholder="e.g. 150" min="0" step="0.5" /></div>
        <button class="btn btn-primary" onclick="window.addAlert()">+ Add Alert</button>
      </div>
      ${state.alerts.length === 0
      ? `<div style="text-align:center;padding:24px;color:var(--text-muted);">No alerts set.</div>`
      : `<div class="product-list">
            ${state.alerts.map(a => `
              <div class="product-row">
                <div class="product-info">
                  <div class="product-name"><strong>${a.product_name}</strong></div>
                  <div class="product-meta">Target: <span style="color:var(--emerald-400);">₹${a.target_price}</span>
                    <span class="category-tag" style="margin-left:6px;">${a.is_active ? 'Active' : 'Paused'}</span>
                  </div>
                </div>
                <div class="product-actions">
                  <button class="btn btn-danger btn-sm" onclick="window.deleteAlert(${a.id})">🗑️</button>
                </div>
              </div>`).join('')}
          </div>`}
    </div>`;
}

window.addAlert = async () => {
  const pid = parseInt(document.getElementById('alert-product').value);
  const price = parseFloat(document.getElementById('alert-price').value);
  if (!pid || isNaN(price)) return alert('Please select a product and enter a price.');
  try { await api.addAlert(pid, price); await fetchAlerts(); renderApp(); }
  catch (e) { alert(e.message); }
};
window.deleteAlert = async (id) => {
  if (!confirm('Delete this alert?')) return;
  try { await api.deleteAlert(id); await fetchAlerts(); renderApp(); }
  catch (e) { alert(e.message); }
};

// ─── SETTINGS TAB ─────────────────────────────────────────────────────────────
function renderSettingsTab() {
  const enabled = getEnabledPlatforms();
  return `
    <div class="card">
      <div class="card-header"><div class="card-title">⚙️ Platform Settings</div>
        <div class="card-subtitle">Choose which platforms to include in price scraping.</div></div>
      <div style="display:flex;flex-direction:column;gap:10px;margin-bottom:20px;">
        ${ALL_PLATFORMS.map(plat => `
          <label style="display:flex;align-items:center;gap:14px;padding:12px 16px;background:var(--bg-glass);border:1px solid var(--border-color);border-radius:var(--radius-sm);cursor:pointer;">
            <input type="checkbox" id="plat-${plat}" ${enabled.includes(plat) ? 'checked' : ''} style="width:18px;height:18px;" />
            <span class="platform-badge ${plat}">${plat}</span>
            <span style="color:var(--text-secondary);font-size:0.85rem;">${{ 'blinkit': 'Blinkit — quick commerce', 'zepto': 'Zepto — ultra-fast delivery', 'bigbasket': 'BigBasket — large grocery', 'flipkart': 'Flipkart Minutes', 'amazon': 'Amazon Fresh / Now' }[plat]}</span>
          </label>`).join('')}
      </div>
      <div style="display:flex;gap:10px;align-items:flex-end;margin-bottom:16px;border-top:1px solid var(--border-color);padding-top:16px;">
        <div class="input-group" style="flex:1;"><label class="input-label">Location / Store Name</label>
          <input id="loc-name" class="input" placeholder="e.g. Pandey Chemist, Kishanganj" value="${state.settings.location_name || ''}" /></div>
        <div class="input-group" style="flex:1;"><label class="input-label">Pincode</label>
          <input id="loc-pin" class="input" placeholder="e.g. 110001" value="${state.settings.pincode || ''}" /></div>
      </div>
      <div style="display:flex;justify-content:flex-end;">
        <button class="btn btn-primary" onclick="window.saveSettings()">💾 Save Settings</button>
      </div>
    </div>
    <div class="card" style="margin-top:20px;">
      <div class="card-header"><div class="card-title">📦 Data Management</div>
        <div class="card-subtitle">Back up your shopping list or share it with a friend.</div></div>
      <div style="display:flex;gap:12px;margin-top:10px;">
        <button class="btn btn-secondary" onclick="window.exportData()">📤 Export List (JSON)</button>
        <button class="btn btn-secondary" onclick="window.importData()">📥 Import List (JSON)</button>
        <input type="file" id="import-picker" style="display:none;" accept=".json" onchange="window.handleImportFile(event)" />
      </div>
    </div>`;
}

window.saveSettings = async () => {
  const enabled = ALL_PLATFORMS.filter(p => document.getElementById('plat-' + p)?.checked);
  const locName = document.getElementById('loc-name')?.value || '';
  const pin = document.getElementById('loc-pin')?.value || '';
  state.settings.enabled_platforms = enabled.join(',');
  state.settings.location_name = locName;
  state.settings.pincode = pin;
  try { await api.updateSettings({ enabled_platforms: state.settings.enabled_platforms, location_name: locName, pincode: pin }); renderApp(); }
  catch (e) { alert('Failed to save: ' + e.message); }
};

window.exportData = async () => {
  try {
    const data = await api.exportProducts();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sastasabse_list_${new Date().toISOString().split('T')[0]}.json`;
    a.click();
    URL.revokeObjectURL(url);
  } catch (e) {
    alert('Export failed: ' + e.message);
  }
};

window.importData = () => {
  document.getElementById('import-picker').click();
};

window.handleImportFile = async (event) => {
  const file = event.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = async (e) => {
    try {
      const json = JSON.parse(e.target.result);
      if (!json.data || !Array.isArray(json.data)) {
        throw new Error('Invalid file format. Expected SastaSabse JSON.');
      }
      if (confirm(`This will REPLACE your current shopping list with ${json.data.length} products. Continue?`)) {
        await api.importProducts(json.data);
        await init(); // Re-fetch everything
        alert('Import successful!');
      }
    } catch (err) {
      alert('Import failed: ' + err.message);
    }
    event.target.value = ''; // Reset picker
  };
  reader.readAsText(file);
};

// ─── DB LOGS MODAL ────────────────────────────────────────────────────────────
function renderDbLogsModal() {
  return `
    <div style="position:fixed;inset:0;background:rgba(0,0,0,0.8);backdrop-filter:blur(4px);z-index:2000;display:flex;align-items:center;justify-content:center;padding:16px;">
      <div class="card" style="width:1100px;max-width:97vw;max-height:90vh;overflow-y:auto;position:relative;">
        <button onclick="window.closeModal()" style="position:absolute;top:14px;right:16px;background:none;border:none;color:var(--text-muted);cursor:pointer;font-size:1.4rem;">✕</button>
        <div class="card-header">
          <div>
            <div class="card-title">📋 Price Fetch Logs (DB)</div>
            <div class="card-subtitle">Last 50 price entries. Timestamps in IST (Indian Standard Time).</div>
          </div>
          <button class="btn btn-secondary btn-sm" onclick="window.refreshDbLogs()">🔄 Refresh</button>
        </div>
        ${state.dbLogs.length === 0
      ? `<div style="text-align:center;padding:32px;color:var(--text-muted);">No data yet — run a scrape first.</div>`
      : `<div style="overflow-x:auto;">
              <table class="comparison-table">
                <thead><tr>
                  <th>Product</th><th>Platform</th><th>Price</th><th>MRP</th><th>In Stock</th><th>Variant</th><th>Scraped At (IST)</th><th>URL</th>
                </tr></thead>
                <tbody>
                  ${state.dbLogs.map(row => {
        const prodName = state.products.find(p => p.id === row.product_id)?.name || '#' + row.product_id;
        return `<tr>
                      <td style="font-size:0.8rem;">${prodName}</td>
                      <td><span class="platform-badge ${row.platform}">${row.platform}</span></td>
                      <td style="color:${row.in_stock ? 'var(--emerald-400)' : 'var(--rose-400)'};font-weight:600;">
                        ${row.price != null ? '₹' + parseFloat(row.price).toFixed(2) : '—'}</td>
                      <td style="color:var(--text-dim);font-size:0.8rem;">${row.mrp != null ? '₹' + parseFloat(row.mrp).toFixed(2) : '—'}</td>
                      <td style="font-size:0.78rem;">${row.in_stock ? '✅' : '❌'}</td>
                      <td style="font-size:0.75rem;color:var(--text-muted);">${row.variant_label || '—'}</td>
                      <td style="font-size:0.72rem;white-space:nowrap;">${toIST(row.scraped_at)}</td>
                      <td>${row.product_url ? `<a href="${row.product_url}" target="_blank" style="color:var(--blue-400);font-size:0.75rem;">🔗 Open</a>` : '—'}</td>
                    </tr>`;
      }).join('')}
                </tbody>
              </table>
            </div>`}
      </div>
    </div>`;
}

window.openDbLogsModal = async () => {
  await fetchDbLogs();
  state.dbLogsModalOpen = true;
  renderApp();
};
window.refreshDbLogs = async () => {
  await fetchDbLogs();
  renderApp();
};

// ─── EXTENSION ────────────────────────────────────────────────────────────────
function startScrapingExtension() {
  if (!state.extensionConnected) return alert('Extension not connected! Load the /extension folder in Chrome at chrome://extensions.');
  const enabledPlatforms = getEnabledPlatforms();
  const activeProducts = state.products.filter(p => p.is_active);
  if (!activeProducts.length) return alert('No products selected! Use the checkboxes in Shopping List.');

  const payload = activeProducts.map(p => {
    const directUrls = [];
    for (const plat of enabledPlatforms) {
      for (const u of (state.productUrls[p.id] || {})[plat] || []) {
        if (u.is_enabled !== 0 && u.url) directUrls.push({ ...u, platform: plat });
      }
    }
    return { id: p.id, name: p.name, directUrls };
  });

  state.scrapingStatus = { running: true, progress: `Fetching prices for ${activeProducts.length} products…` };
  renderApp();
  window.postMessage({ type: 'SASTASABSE_SCRAPE_REQUEST', payload: { products: payload, platforms: enabledPlatforms } }, '*');
}

async function handleScrapeComplete({ success, results = [], debugLogs = [] }) {
  state.scrapingStatus = { running: false, progress: '' };
  if (!success) { renderApp(); return alert('Scraping failed.'); }
  try {
    await api.log({ results, debugLogs, timestamp: new Date().toISOString() });
    await api.savePrices(results);
    await fetchCompare();
    await fetchDbLogs();
    state.activeTab = 'compare';
    renderApp();
  }
  catch (e) { alert('Failed to save prices: ' + e.message); renderApp(); }
}

window.addToCartExtension = (platform) => {
  if (!state.extensionConnected) return alert('Extension not connected!');
  const platData = (state.comparisonData?.optimizedSplit?.platforms || []).find(p => p.platform === platform);
  if (!platData) return;
  const urlsToOpen = (platData.items || []).map(item => {
    const pId = item.product?.id;
    if (!pId) return null;
    const pUrls = (state.productUrls[pId] || {})[platform] || [];
    const selLabel = (state.selectedVariants[pId] || {})[platform] || '';
    return pUrls.find(u => (u.variant_label || '') === selLabel) || pUrls[0];
  }).filter(Boolean);
  window.postMessage({ type: 'SASTASABSE_ADD_TO_CART_REQUEST', payload: { platform, urls: urlsToOpen } }, '*');
};

window.refreshCartTotals = (platform) => {
  if (!state.extensionConnected) return alert('Extension not connected!');
  const cartUrls = { blinkit: 'https://blinkit.com/cn/basket/', zepto: 'https://www.zepto.com/cart', bigbasket: 'https://www.bigbasket.com/basket/', flipkart: 'https://www.flipkart.com/viewcart', amazon: 'https://www.amazon.in/gp/cart/view.html' };
  window.postMessage({ type: 'SASTASABSE_CART_TOTALS_REQUEST', payload: { platform, cartUrl: cartUrls[platform] } }, '*');
};

function handleCartTotalsResponse(data) {
  if (!data?.platform) return;
  const el = document.getElementById('delivery-real-' + data.platform);
  if (el) el.innerHTML = data.deliveryFee != null ? `₹${data.deliveryFee.toFixed(2)}` : 'Could not fetch';
}

// ─── PRODUCT ACTIONS ──────────────────────────────────────────────────────────
window.handleTabChange = async (tab) => {
  state.activeTab = tab;
  if (tab === 'alerts') await fetchAlerts();
  renderApp();
};

window.renameProduct = (id) => {
  state.editingProductId = id;
  renderApp();
  // Auto-focus the input
  setTimeout(() => {
    const input = document.getElementById(`edit-prod-name-${id}`);
    if (input) {
      input.focus();
      input.select();
    }
  }, 10);
};

window.cancelRename = () => {
  state.editingProductId = null;
  renderApp();
};

window.saveRename = async (id) => {
  const input = document.getElementById(`edit-prod-name-${id}`);
  const newName = input?.value.trim();
  const product = state.products.find(p => p.id === id);

  if (!newName || newName === product.name) {
    state.editingProductId = null;
    renderApp();
    return;
  }

  try {
    await api.updateProduct(id, {
      ...product,
      name: newName
    });
    product.name = newName;
    state.editingProductId = null;
    renderApp();
  } catch (err) {
    alert('Failed to rename: ' + err.message);
  }
};

window.handleAddProduct = async (e) => {
  e.preventDefault();
  const name = document.getElementById('new-prod-name').value.trim();
  const cat = document.getElementById('new-prod-cat').value.trim() || 'Grocery';
  if (!name) return;
  try { await api.addProduct({ name, category: cat, search_terms: name, target_price: 0, brand_preferences: '', quantity: '' }); await fetchProducts(); renderApp(); }
  catch (err) { alert(err.message); }
};

window.toggleProductActive = async (id, isActive) => {
  const p = state.products.find(x => x.id === id);
  try { await api.updateProduct(id, { ...p, is_active: isActive ? 1 : 0 }); await fetchProducts(); renderApp(); }
  catch (err) { alert(err.message); }
};

window.selectAllProducts = async (select) => {
  await Promise.all(state.products.map(p => {
    if (p.is_active !== (select ? 1 : 0)) return api.updateProduct(p.id, { ...p, is_active: select ? 1 : 0 });
  }));
  await fetchProducts(); renderApp();
};

window.deleteProduct = async (id) => {
  if (!confirm('Delete this product and all its price history?')) return;
  try {
    await api.deleteProduct(id);
    // Clean up local state for the deleted product
    delete state.productUrls[id];
    delete state.selectedVariants[id];
    // Refresh products, URLs and comparison data
    await Promise.all([fetchProducts(), fetchAllUrls(), fetchCompare()]);
    renderApp();
  } catch (err) {
    alert('Delete failed: ' + err.message);
  }
};

window.runDemoData = async () => {
  try { await api.generateDemoData(); await fetchCompare(); state.activeTab = 'compare'; renderApp(); }
  catch (e) { alert('Demo data failed: ' + e.message); }
};

window.openUrlModal = openUrlModal;
window.closeModal = closeModal;
window.saveUrlsModal = saveUrlsModal;
window.startScrapingExtension = startScrapingExtension;

init();
