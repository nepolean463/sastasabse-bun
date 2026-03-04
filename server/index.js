import express from 'express';
import fs from 'fs';
import cors from 'cors';
import db from './db.js';
import { BlinkitScraper } from './scrapers/blinkit.js';
import { ZeptoScraper } from './scrapers/zepto.js';
import { BigBasketScraper } from './scrapers/bigbasket.js';
import { FlipkartMinutesScraper } from './scrapers/flipkart-minutes.js';
import { AmazonFreshScraper } from './scrapers/amazon-fresh.js';
import { findBestMatch, calcUnitPrice } from './matcher.js';
import { optimizeCost, checkAlerts } from './optimizer.js';

const app = express();
app.use(cors());
app.use(express.json());

const PORT = 3001;
const DEFAULT_PINCODE = '110070';
const DEFAULT_LAT = '28.51780153654618';
const DEFAULT_LNG = '77.16487215448826';
const DEFAULT_ADDRESS = 'Pandey Chemist, Kishangarh, Vasant Kunj, New Delhi';

// Track scraping status
let scrapingStatus = { running: false, progress: '', platform: '', startedAt: null };

// ─── Products (Shopping List) ───────────────────────────────────────────────

app.get('/api/products', (req, res) => {
    const products = db.prepare('SELECT * FROM products WHERE is_active = 1 ORDER BY category, name').all();
    res.json(products);
});

app.get('/api/products/all', (req, res) => {
    const products = db.prepare('SELECT * FROM products ORDER BY category, name').all();
    res.json(products);
});

app.post('/api/products', (req, res) => {
    const { name, search_terms, brand_preferences, category, target_price, quantity } = req.body;
    const result = db
        .prepare(
            'INSERT INTO products (name, search_terms, brand_preferences, category, target_price, quantity) VALUES (?, ?, ?, ?, ?, ?)'
        )
        .run(name, search_terms, brand_preferences || null, category || 'grocery', target_price || null, quantity || '1');
    const product = db.prepare('SELECT * FROM products WHERE id = ?').get(result.lastInsertRowid);
    res.json(product);
});

app.put('/api/products/:id', (req, res) => {
    const { name, search_terms, brand_preferences, category, target_price, quantity, is_active } = req.body;
    db.prepare(
        `UPDATE products SET name=?, search_terms=?, brand_preferences=?, category=?, target_price=?, quantity=?, is_active=?, updated_at=datetime('now') WHERE id=?`
    ).run(name, search_terms, brand_preferences || null, category || 'grocery', target_price || null, quantity || '1', is_active ?? 1, req.params.id);
    const product = db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id);
    res.json(product);
});

app.delete('/api/products/:id', (req, res) => {
    const id = req.params.id;
    try {
        const product = db.prepare('SELECT id, name FROM products WHERE id = ?').get(id);
        if (!product) {
            return res.status(404).json({ success: false, error: 'Product not found' });
        }

        db.transaction(() => {
            // 1. Delete alert_matches first (references alerts)
            const alerts = db.prepare('SELECT id FROM alerts WHERE product_id = ?').all(id);
            for (const al of alerts) {
                db.prepare('DELETE FROM alert_matches WHERE alert_id = ?').run(al.id);
            }
            // 2. Delete alerts (references products)
            db.prepare('DELETE FROM alerts WHERE product_id = ?').run(id);
            // 3. Delete price snapshots (references products)
            db.prepare('DELETE FROM price_snapshots WHERE product_id = ?').run(id);
            // 4. Delete product URLs (references products)
            db.prepare('DELETE FROM product_urls WHERE product_id = ?').run(id);
            // 5. Finally delete the product itself
            db.prepare('DELETE FROM products WHERE id = ?').run(id);
        })();

        console.log(`[DELETE] Product "${product.name}" (id=${id}) deleted successfully.`);
        res.json({ success: true, deleted_id: id });
    } catch (err) {
        console.error(`[DELETE] Failed to delete product id=${id}:`, err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// ─── Product URLs (Direct Product Page Links) ───────────────────────────────

app.get('/api/products/:id/urls', (req, res) => {
    const urls = db.prepare('SELECT * FROM product_urls WHERE product_id = ? ORDER BY platform, id').all(req.params.id);
    res.json(urls);
});

app.get('/api/product-urls', (req, res) => {
    const urls = db.prepare('SELECT * FROM product_urls ORDER BY product_id, platform, id').all();
    // Group by product_id
    const grouped = {};
    for (const u of urls) {
        if (!grouped[u.product_id]) grouped[u.product_id] = {};
        if (!grouped[u.product_id][u.platform]) grouped[u.product_id][u.platform] = [];
        grouped[u.product_id][u.platform].push(u);
    }
    res.json(grouped);
});

app.put('/api/products/:id/urls', (req, res) => {
    const { urls } = req.body; // Array of { platform, url, variant_label, is_enabled, auto_click }
    const productId = parseInt(req.params.id);

    const deleteExisting = db.prepare('DELETE FROM product_urls WHERE product_id = ?');
    const insertUrl = db.prepare('INSERT INTO product_urls (product_id, platform, url, variant_label, auto_click, is_enabled) VALUES (?, ?, ?, ?, ?, ?)');

    const update = db.transaction(() => {
        deleteExisting.run(productId);
        for (const u of urls) {
            if (u.url && u.url.trim()) {
                const isEnabled = typeof u.is_enabled === 'undefined' ? 1 : (u.is_enabled ? 1 : 0);
                insertUrl.run(productId, u.platform, u.url.trim(), u.variant_label || '', u.auto_click || '', isEnabled);
            }
        }
    });
    update();

    const saved = db.prepare('SELECT * FROM product_urls WHERE product_id = ? ORDER BY platform, id').all(productId);
    res.json(saved);
});

// ─── Platform Fees ──────────────────────────────────────────────────────────

app.get('/api/platform-fees', (req, res) => {
    const fees = db.prepare('SELECT * FROM platform_fees').all();
    res.json(fees);
});

app.put('/api/platform-fees/:platform', (req, res) => {
    const { delivery_fee, platform_fee, handling_fee, free_delivery_threshold, min_order } = req.body;
    db.prepare(
        `UPDATE platform_fees SET delivery_fee=?, platform_fee=?, handling_fee=?, free_delivery_threshold=?, min_order=?, updated_at=datetime('now') WHERE platform=?`
    ).run(delivery_fee, platform_fee, handling_fee, free_delivery_threshold, min_order, req.params.platform);
    const fee = db.prepare('SELECT * FROM platform_fees WHERE platform = ?').get(req.params.platform);
    res.json(fee);
});

// ─── Scraping ───────────────────────────────────────────────────────────────

const scraperMap = {
    blinkit: BlinkitScraper,
    zepto: ZeptoScraper,
    bigbasket: BigBasketScraper,
    flipkart: FlipkartMinutesScraper,
    amazon: AmazonFreshScraper,
};

app.get('/api/scrape/status', (req, res) => {
    res.json(scrapingStatus);
});

app.post('/api/scrape', async (req, res) => {
    if (scrapingStatus.running) {
        return res.status(409).json({ error: 'Scraping already in progress', status: scrapingStatus });
    }

    const { platforms, pincode, product_ids } = req.body;
    const targetPlatforms = platforms || Object.keys(scraperMap);
    const pin = pincode || DEFAULT_PINCODE;
    const locationInfo = {
        pincode: pin,
        lat: DEFAULT_LAT,
        lng: DEFAULT_LNG,
        address: DEFAULT_ADDRESS,
    };

    let products;
    if (product_ids && product_ids.length > 0) {
        const placeholders = product_ids.map(() => '?').join(',');
        products = db.prepare(`SELECT * FROM products WHERE id IN (${placeholders}) AND is_active = 1`).all(...product_ids);
    } else {
        products = db.prepare('SELECT * FROM products WHERE is_active = 1').all();
    }
    if (products.length === 0) {
        return res.status(400).json({ error: 'No products selected' });
    }

    scrapingStatus = { running: true, progress: 'Starting...', platform: '', startedAt: new Date().toISOString() };
    res.json({ message: 'Scraping started', platforms: targetPlatforms, productCount: products.length });

    // Load all direct URLs for the products being scraped
    const productIds = products.map(p => p.id);
    const allDirectUrls = {};
    if (productIds.length > 0) {
        const placeholders = productIds.map(() => '?').join(',');
        const urls = db.prepare(`SELECT * FROM product_urls WHERE product_id IN (${placeholders})`).all(...productIds);
        for (const u of urls) {
            if (!allDirectUrls[u.product_id]) allDirectUrls[u.product_id] = {};
            if (!allDirectUrls[u.product_id][u.platform]) allDirectUrls[u.product_id][u.platform] = [];
            allDirectUrls[u.product_id][u.platform].push(u);
        }
    }

    // Run scraping in the background
    (async () => {
        for (const platformName of targetPlatforms) {
            const ScraperClass = scraperMap[platformName];
            if (!ScraperClass) continue;

            scrapingStatus.platform = platformName;
            scrapingStatus.progress = `Initializing ${platformName}...`;

            const scraper = new ScraperClass();
            try {
                await scraper.init();
                scrapingStatus.progress = `Setting location on ${platformName}...`;
                await scraper.setLocation(locationInfo);

                for (let i = 0; i < products.length; i++) {
                    const product = products[i];
                    scrapingStatus.progress = `[${platformName}] ${i + 1}/${products.length}: ${product.name}`;

                    // Check if we have direct URLs for this product+platform
                    const directUrls = allDirectUrls[product.id]?.[platformName];

                    let best = null;

                    let anySaved = false;

                    if (directUrls && directUrls.length > 0) {
                        // DIRECT URL SCRAPING — visit and save EACH configured variant individually
                        scrapingStatus.progress = `[${platformName}] ${i + 1}/${products.length}: ${product.name} (direct URLs: ${directUrls.length})`;

                        for (const directUrl of directUrls) {
                            if (!directUrl.is_enabled) continue;
                            console.log(`[${platformName}] Scraping direct URL for "${product.name}" variant "${directUrl.variant_label || 'default'}": ${directUrl.url}`);

                            const result = await scraper.scrapeDirectUrl(directUrl.url, { auto_click: directUrl.auto_click || null });
                            if (result && result.price) {
                                const variantLabel = directUrl.variant_label || result.weight_qty || '';
                                const unitPrice = calcUnitPrice(result.price, result.weight_qty || product.quantity);
                                db.prepare(`
                    INSERT INTO price_snapshots (product_id, platform, product_name, brand, price, mrp, unit_price, weight_qty, in_stock, product_url, variant_label, image_url)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                  `).run(
                                    product.id,
                                    platformName,
                                    result.product_name,
                                    result.brand,
                                    result.price,
                                    result.mrp || null,
                                    unitPrice,
                                    result.weight_qty || product.quantity,
                                    result.in_stock ? 1 : 0,
                                    directUrl.url,
                                    variantLabel,
                                    result.image_url || ''
                                );
                                anySaved = true;
                                console.log(`[${platformName}] Saved: "${product.name}" variant "${variantLabel}" @ ₹${result.price}`);
                            } else {
                                console.warn(`[${platformName}] No result for "${product.name}" at ${directUrl.url}`);
                            }
                        }
                    }

                    if (!anySaved) {
                        // SEARCH-BASED SCRAPING — fallback only if no direct URLs produced results
                        const searchTerms = product.search_terms.split(',').map((t) => t.trim());
                        const brandPrefs = product.brand_preferences ? product.brand_preferences.split(',').map((b) => b.trim()) : [];
                        const results = await scraper.scrapeProducts(searchTerms, brandPrefs);
                        if (results.length > 0) {
                            const best = findBestMatch(product.search_terms, product.brand_preferences, results);
                            if (best && best.price) {
                                const unitPrice = calcUnitPrice(best.price, best.weight_qty || product.quantity);
                                db.prepare(`
                    INSERT INTO price_snapshots (product_id, platform, product_name, brand, price, mrp, unit_price, weight_qty, in_stock, product_url, variant_label, image_url)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                  `).run(
                                    product.id,
                                    platformName,
                                    best.product_name,
                                    best.brand,
                                    best.price,
                                    best.mrp || null,
                                    unitPrice,
                                    best.weight_qty || product.quantity,
                                    best.in_stock ? 1 : 0,
                                    best.product_url || '',
                                    best.variant_label || '',
                                    best.image_url || ''
                                );
                            }
                        }
                    }
                }
            } catch (err) {
                console.error(`[${platformName}] Scraper error:`, err.message);
                scrapingStatus.progress = `[${platformName}] Error: ${err.message}`;
            } finally {
                await scraper.close();
            }
        }

        // Check alerts after scraping
        const triggeredAlerts = checkAlerts();
        scrapingStatus = {
            running: false,
            progress: `Done! Scraped ${targetPlatforms.length} platforms. ${triggeredAlerts.length} alerts triggered.`,
            platform: '',
            startedAt: null,
            completedAt: new Date().toISOString(),
            triggeredAlerts,
        };
    })();
});

app.post('/api/log', (req, res) => {
    const payload = JSON.stringify(req.body, null, 2);
    console.log('[EXTENSION DEBUG LOG]', payload);

    // Write out the raw discovered prices log file to the absolute root directory
    try {
        fs.writeFileSync('/home/nepo/antigravity/latest_scraped_prices.txt', "--- NEW SCRAPE PAYLOAD ---\n" + new Date().toISOString() + "\n\n" + payload + "\n");
    } catch (e) {
        console.error("Could not write debug log file", e);
    }

    res.json({ success: true });
});

app.post('/api/discover-urls', async (req, res) => {
    const { product_id, platforms, pincode } = req.body;
    if (!product_id || !platforms || platforms.length === 0) {
        return res.status(400).json({ error: 'Missing product_id or platforms' });
    }

    const product = db.prepare('SELECT * FROM products WHERE id = ?').get(product_id);
    if (!product) return res.status(404).json({ error: 'Product not found' });

    const pin = pincode || DEFAULT_PINCODE;
    const locationInfo = {
        pincode: pin,
        lat: DEFAULT_LAT,
        lng: DEFAULT_LNG,
        address: DEFAULT_ADDRESS,
    };

    const searchTerms = product.search_terms.split(',').map((t) => t.trim());
    const brandPrefs = product.brand_preferences ? product.brand_preferences.split(',').map((b) => b.trim()) : [];

    // We do NOT want to block the request. We will return immediately and let the client poll for results or we wait.
    // Searching 1-2 platforms headlessly usually takes 5-10 seconds. Let's make it a blocking request for simplicity.
    // However, if the client sets a big timeout, it's fine.

    // Set a very high timeout for the response in Express
    req.setTimeout(120000);

    const discovered = [];

    for (const platformName of platforms) {
        const ScraperClass = scraperMap[platformName];
        if (!ScraperClass) continue;

        const scraper = new ScraperClass();
        try {
            console.log(`[Discovery] Initializing ${platformName} for "${product.name}"...`);
            await scraper.init();
            await scraper.setLocation(locationInfo);

            const results = await scraper.scrapeProducts(searchTerms, brandPrefs);
            if (results && results.length > 0) {
                const best = findBestMatch(product.search_terms, product.brand_preferences, results);
                if (best && best.product_url) {
                    discovered.push({
                        platform: platformName,
                        url: best.product_url,
                        variant_label: best.weight_qty || best.variant_label || '',
                        price: best.price,
                        image_url: best.image_url || ''
                    });
                    console.log(`[Discovery] ${platformName} found: ${best.product_url}`);
                }
            } else {
                console.log(`[Discovery] ${platformName} found 0 results.`);
            }
        } catch (err) {
            console.error(`[Discovery] Error on ${platformName}:`, err.message);
        } finally {
            await scraper.close();
        }
    }

    res.json({ discovered });
});

app.post('/api/prices', (req, res) => {
    const { results } = req.body;
    if (!results || !Array.isArray(results)) {
        return res.status(400).json({ success: false, error: 'Invalid results array' });
    }

    let saved = 0;

    try {
        db.transaction(() => {
            const stmt = db.prepare(`
                INSERT INTO price_snapshots (product_id, platform, product_name, brand, price, mrp, unit_price, weight_qty, in_stock, product_url, variant_label, image_url)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `);
            for (const r of results) {
                // Skip if there's no valid price AND it's not explicitly out of stock
                if ((typeof r.price === 'undefined' || r.price === null) && r.in_stock !== 0) continue;

                stmt.run(
                    r.product_id,
                    r.platform,
                    r.product_name || 'Unknown Product',
                    r.brand || '',
                    r.price,
                    r.mrp || null,
                    calcUnitPrice(r.price, r.weight_qty || '1'),
                    r.weight_qty || '1',
                    r.in_stock ? 1 : 0,
                    r.product_url || '',
                    r.variant_label || '',
                    r.image_url || ''
                );
                saved++;
            }
        })();

        res.json({ success: true, saved });
    } catch (err) {
        console.error("Database save error:", err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// Debug endpoint to view the latest saved prices directly from SQLite
app.get('/api/debug-db', (req, res) => {
    try {
        const stmt = db.prepare(`SELECT * FROM price_snapshots ORDER BY scraped_at DESC LIMIT 50`);
        const rows = stmt.all();
        res.json({ success: true, data: rows });
    } catch (err) {
        console.error("Database view error:", err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// ─── Price Comparison ───────────────────────────────────────────────────────

app.get('/api/compare', (req, res) => {
    const productIdsParam = req.query.product_ids;
    let products;
    if (productIdsParam) {
        const ids = productIdsParam.split(',').map(Number).filter(Boolean);
        if (ids.length > 0) {
            const placeholders = ids.map(() => '?').join(',');
            products = db.prepare(`SELECT * FROM products WHERE id IN (${placeholders}) AND is_active = 1`).all(...ids);
        } else {
            products = db.prepare('SELECT * FROM products WHERE is_active = 1').all();
        }
    } else {
        products = db.prepare('SELECT * FROM products WHERE is_active = 1').all();
    }
    const productIds = products.map((p) => p.id);

    if (productIds.length === 0) {
        return res.json({ products: [], singlePlatform: [], smartSplit: null, optimizedSplit: null, savings: {} });
    }

    // Build enabled URL map: { [productId]: { [platform]: [{url, is_enabled}] } }
    const allEnabledUrls = db.prepare(
        `SELECT product_id, platform, url, variant_label, is_enabled FROM product_urls WHERE product_id IN (${productIds.map(() => '?').join(',')}) AND is_enabled = 1`
    ).all(...productIds);

    const enabledUrlsMap = {};
    for (const u of allEnabledUrls) {
        if (!enabledUrlsMap[u.product_id]) enabledUrlsMap[u.product_id] = {};
        if (!enabledUrlsMap[u.product_id][u.platform]) enabledUrlsMap[u.product_id][u.platform] = [];
        enabledUrlsMap[u.product_id][u.platform].push({ url: u.url, is_enabled: u.is_enabled, variant_label: u.variant_label });
    }

    const result = optimizeCost(productIds, enabledUrlsMap);
    res.json(result);
});

// ─── Price History ──────────────────────────────────────────────────────────

app.get('/api/prices/:productId', (req, res) => {
    const days = parseInt(req.query.days) || 30;
    const prices = db
        .prepare(
            `SELECT * FROM price_snapshots 
       WHERE product_id = ? 
       AND scraped_at >= datetime('now', '-' || ? || ' days')
       ORDER BY scraped_at ASC`
        )
        .all(req.params.productId, days);
    res.json(prices);
});

app.get('/api/prices/latest/all', (req, res) => {
    const prices = db
        .prepare(`
      SELECT ps.* FROM price_snapshots ps
      INNER JOIN (
        SELECT product_id, platform, product_url, MAX(scraped_at) as latest
        FROM price_snapshots
        GROUP BY product_id, platform, product_url
      ) latest ON ps.product_id = latest.product_id 
        AND ps.platform = latest.platform 
        AND (ps.product_url = latest.product_url OR (ps.product_url IS NULL AND latest.product_url IS NULL))
        AND ps.scraped_at = latest.latest
      ORDER BY ps.product_id, ps.price ASC
    `)
        .all();
    res.json(prices);
});

// ─── Alerts ─────────────────────────────────────────────────────────────────

app.get('/api/alerts', (req, res) => {
    const alerts = db
        .prepare(`
      SELECT a.*, p.name as product_name, p.quantity
      FROM alerts a
      JOIN products p ON a.product_id = p.id
      ORDER BY a.created_at DESC
    `)
        .all();
    res.json(alerts);
});

app.post('/api/alerts', (req, res) => {
    const { product_id, target_price } = req.body;
    const result = db
        .prepare('INSERT INTO alerts (product_id, target_price) VALUES (?, ?)')
        .run(product_id, target_price);
    const alert = db.prepare('SELECT a.*, p.name as product_name FROM alerts a JOIN products p ON a.product_id = p.id WHERE a.id = ?').get(result.lastInsertRowid);
    res.json(alert);
});

app.put('/api/alerts/:id', (req, res) => {
    const { target_price, is_active } = req.body;
    db.prepare('UPDATE alerts SET target_price = ?, is_active = ? WHERE id = ?').run(
        target_price,
        is_active ?? 1,
        req.params.id
    );
    const alert = db.prepare('SELECT a.*, p.name as product_name FROM alerts a JOIN products p ON a.product_id = p.id WHERE a.id = ?').get(req.params.id);
    res.json(alert);
});

app.delete('/api/alerts/:id', (req, res) => {
    db.prepare('DELETE FROM alerts WHERE id = ?').run(req.params.id);
    res.json({ success: true });
});

app.get('/api/alerts/matches', (req, res) => {
    const matches = db
        .prepare(`
      SELECT am.*, a.target_price, p.name as product_name
      FROM alert_matches am
      JOIN alerts a ON am.alert_id = a.id
      JOIN products p ON a.product_id = p.id
      ORDER BY am.matched_at DESC
      LIMIT 50
    `)
        .all();
    res.json(matches);
});

// ─── Settings ───────────────────────────────────────────────────────────────

app.get('/api/settings', (req, res) => {
    const settings = db.prepare('SELECT * FROM settings').all();
    const map = {};
    for (const s of settings) map[s.key] = s.value;
    res.json(map);
});

app.put('/api/settings', (req, res) => {
    const upsert = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
    const updates = db.transaction(() => {
        for (const [key, value] of Object.entries(req.body)) {
            upsert.run(key, String(value));
        }
    });
    updates();
    res.json({ success: true });
});

// ─── Demo data (for testing without live scraping) ──────────────────────────

app.post('/api/demo-data', (req, res) => {
    const products = db.prepare('SELECT * FROM products WHERE is_active = 1').all();
    const platforms = ['blinkit', 'zepto', 'bigbasket', 'flipkart', 'amazon'];

    // Load all stored direct URLs
    const directUrls = {};
    const allUrls = db.prepare('SELECT * FROM product_urls').all();
    for (const u of allUrls) {
        if (!directUrls[u.product_id]) directUrls[u.product_id] = {};
        directUrls[u.product_id][u.platform] = u.url;
    }

    // Fallback search URL patterns
    const searchUrlBuilders = {
        blinkit: (q) => `https://blinkit.com/s/?q=${encodeURIComponent(q)}`,
        zepto: (q) => `https://www.zeptonow.com/search?query=${encodeURIComponent(q)}`,
        bigbasket: (q) => `https://www.bigbasket.com/ps/?q=${encodeURIComponent(q)}`,
        flipkart: (q) => `https://www.flipkart.com/search?q=${encodeURIComponent(q)}&marketplace=HYPERLOCAL`,
        amazon: (q) => `https://www.amazon.in/s?k=${encodeURIComponent(q)}&i=nowstore`,
    };

    const insertPrice = db.prepare(`
    INSERT INTO price_snapshots (product_id, platform, product_name, brand, price, mrp, unit_price, weight_qty, in_stock, product_url)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
  `);

    const demoData = db.transaction(() => {
        for (const product of products) {
            for (const platform of platforms) {
                const basePrice = product.target_price || (20 + Math.random() * 300);
                const variation = 0.85 + Math.random() * 0.3;
                const price = Math.round(basePrice * variation * 100) / 100;
                const mrp = Math.round(price * (1.1 + Math.random() * 0.2) * 100) / 100;
                const brands = product.brand_preferences ? product.brand_preferences.split(',')[0].trim() : '';
                const searchQuery = product.search_terms || `${brands} ${product.name} ${product.quantity || ''}`.trim();

                // Prefer stored direct URL, fallback to search URL
                const productUrl = directUrls[product.id]?.[platform] || searchUrlBuilders[platform](searchQuery);

                insertPrice.run(
                    product.id,
                    platform,
                    `${brands} ${product.name}`.trim(),
                    brands,
                    price,
                    mrp,
                    calcUnitPrice(price, product.quantity),
                    product.quantity,
                    productUrl
                );
            }
        }
    });
    demoData();

    res.json({ success: true, message: `Generated demo prices for ${products.length} products across ${platforms.length} platforms` });
});

// ─── Export / Import ───────────────────────────────────────────────────────

app.get('/api/export', (req, res) => {
    try {
        const products = db.prepare('SELECT * FROM products').all();
        const urls = db.prepare('SELECT * FROM product_urls').all();

        // Nest URLs under products for a convenient JSON package
        const data = products.map(p => ({
            ...p,
            variants: urls.filter(u => u.product_id === p.id)
        }));

        res.json({
            version: '1.0',
            exported_at: new Date().toISOString(),
            data
        });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/import', (req, res) => {
    const { data } = req.body;
    if (!data || !Array.isArray(data)) {
        return res.status(400).json({ success: false, error: 'Invalid import data format' });
    }

    try {
        db.transaction(() => {
            // Clear existing data in dependency order (leaf tables first) to avoid FK violations
            db.prepare('DELETE FROM alert_matches').run();
            db.prepare('DELETE FROM alerts').run();
            db.prepare('DELETE FROM product_urls').run();
            db.prepare('DELETE FROM price_snapshots').run();
            db.prepare('DELETE FROM products').run();

            const insertProduct = db.prepare(`
                INSERT INTO products (name, search_terms, brand_preferences, category, target_price, quantity, is_active)
                VALUES (?, ?, ?, ?, ?, ?, ?)
            `);
            const insertUrl = db.prepare(`
                INSERT INTO product_urls (product_id, platform, url, variant_label, auto_click, is_enabled)
                VALUES (?, ?, ?, ?, ?, ?)
            `);

            for (const p of data) {
                const result = insertProduct.run(
                    p.name,
                    p.search_terms,
                    p.brand_preferences || null,
                    p.category || 'grocery',
                    p.target_price || null,
                    p.quantity || '1',
                    p.is_active ?? 1
                );
                const newProductId = result.lastInsertRowid;

                if (p.variants && Array.isArray(p.variants)) {
                    for (const u of p.variants) {
                        insertUrl.run(
                            newProductId,
                            u.platform,
                            u.url,
                            u.variant_label || '',
                            u.auto_click || '',
                            u.is_enabled ?? 1
                        );
                    }
                }
            }
        })();

        res.json({ success: true, message: `Successfully imported ${data.length} products.` });
    } catch (err) {
        console.error("Import error:", err);
        res.status(500).json({ success: false, error: err.message });
    }
});

app.listen(PORT, () => {
    console.log(`\n🛒 SastaSabse API running on http://localhost:${PORT}`);
    console.log(`   Products: ${db.prepare('SELECT COUNT(*) as c FROM products').get().c}`);
    console.log(`   Price snapshots: ${db.prepare('SELECT COUNT(*) as c FROM price_snapshots').get().c}`);
    console.log(`   Alerts: ${db.prepare('SELECT COUNT(*) as c FROM alerts WHERE is_active=1').get().c}\n`);
});
