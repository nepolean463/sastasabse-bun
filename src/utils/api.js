const API_BASE = 'http://localhost:3001/api';

async function request(path, options = {}) {
    const res = await fetch(`${API_BASE}${path}`, {
        headers: { 'Content-Type': 'application/json', ...options.headers },
        ...options,
    });
    if (!res.ok) {
        const err = await res.json().catch(() => ({ error: res.statusText }));
        throw new Error(err.error || 'Request failed');
    }
    return res.json();
}

export const api = {
    // Products
    getProducts: () => request('/products'),
    getProductsAll: () => request('/products/all'),
    addProduct: (data) => request('/products', { method: 'POST', body: JSON.stringify(data) }),
    updateProduct: (id, data) => request(`/products/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
    deleteProduct: (id) => request(`/products/${id}`, { method: 'DELETE' }),

    // Product URLs (direct product page links per platform)
    getProductUrls: (id) => request(`/products/${id}/urls`),
    getAllProductUrls: () => request('/product-urls'),
    saveProductUrls: (id, urls) => request(`/products/${id}/urls`, { method: 'PUT', body: JSON.stringify({ urls }) }),
    discoverUrls: (id, platforms) => request('/discover-urls', { method: 'POST', body: JSON.stringify({ product_id: id, platforms }) }),

    // Platform Fees
    getPlatformFees: () => request('/platform-fees'),
    updatePlatformFees: (platform, data) => request(`/platform-fees/${platform}`, { method: 'PUT', body: JSON.stringify(data) }),

    // Scraping
    startScraping: (platforms, pincode, productIds) => request('/scrape', { method: 'POST', body: JSON.stringify({ platforms, pincode, product_ids: productIds }) }),
    getScrapingStatus: () => request('/scrape/status'),

    // Comparison
    getComparison: (productIds) => {
        const params = productIds?.length ? `?product_ids=${productIds.join(',')}` : '';
        return request(`/compare${params}`);
    },

    // Prices
    savePrices: (results) => request('/prices', { method: 'POST', body: JSON.stringify({ results }) }),
    getPriceHistory: (productId, days = 30) => request(`/prices/${productId}?days=${days}`),
    getLatestPrices: () => request('/prices/latest/all'),

    // Alerts
    getAlerts: () => request('/alerts'),
    addAlert: (productId, targetPrice) => request('/alerts', { method: 'POST', body: JSON.stringify({ product_id: productId, target_price: targetPrice }) }),
    updateAlert: (id, data) => request(`/alerts/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
    deleteAlert: (id) => request(`/alerts/${id}`, { method: 'DELETE' }),
    getAlertMatches: () => request('/alerts/matches'),

    // Settings
    getSettings: () => request('/settings'),
    updateSettings: (data) => request('/settings', { method: 'PUT', body: JSON.stringify(data) }),

    // Demo
    generateDemoData: () => request('/demo-data', { method: 'POST' }),

    // Debugging
    getDbLogs: () => request('/debug-db'),
    log: (data) => request('/log', { method: 'POST', body: JSON.stringify(data) }),

    // Export / Import
    exportProducts: () => request('/export'),
    importProducts: (data) => request('/import', { method: 'POST', body: JSON.stringify({ data }) }),
};
