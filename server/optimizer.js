import db from './db.js';

/**
 * Optimize the total cost of buying a shopping list across multiple platforms.
 * Considers item prices, delivery fees, platform fees, and free delivery thresholds.
 * @param {number[]} productIds
 * @param {Object} enabledUrls - { [productId]: { [platform]: [{url, variant_label, is_enabled}] } }
 */
export function optimizeCost(productIds, enabledUrls = {}) {
    const products = db
        .prepare('SELECT * FROM products WHERE id IN (' + productIds.map(() => '?').join(',') + ') AND is_active = 1')
        .all(...productIds);

    const platformFees = db.prepare('SELECT * FROM platform_fees').all();
    const feeMap = {};
    for (const f of platformFees) {
        feeMap[f.platform] = f;
    }

    // Get latest prices for each product from each platform
    const priceData = {};
    for (const product of products) {
        const prices = db
            .prepare(`
        SELECT ps.* FROM price_snapshots ps
        INNER JOIN (
          SELECT product_id, platform, product_url, COALESCE(variant_label,'') as variant_label, MAX(scraped_at) as latest
          FROM price_snapshots
          WHERE product_id = ?
          GROUP BY product_id, platform, product_url, COALESCE(variant_label,'')
        ) latest ON ps.product_id = latest.product_id 
          AND ps.platform = latest.platform 
          AND (ps.product_url = latest.product_url OR (ps.product_url IS NULL AND latest.product_url IS NULL))
          AND COALESCE(ps.variant_label,'') = latest.variant_label
          AND ps.scraped_at = latest.latest
        WHERE ps.product_id = ? AND ps.in_stock = 1
        ORDER BY ps.price ASC
      `)
            .all(product.id, product.id);

        // Filter to only enabled URLs and deduplicate.
        // The SQL query fetches the latest price per (platform, url, variant_label).
        // Since old scrapes might have an empty variant_label and new ones have "24g", 
        // the DB might return BOTH. We must filter down to only match current active configs.
        const productEnabledUrls = enabledUrls[product.id] || {};
        const hasAnyUrlConfig = Object.values(productEnabledUrls).some(urls => urls.length > 0);

        let filteredPrices = [];

        if (!hasAnyUrlConfig) {
            // Demo mode (no URLs configured). Just take the latest price per platform overall.
            const platformMap = new Map();
            for (const p of prices) {
                if (!platformMap.has(p.platform) || new Date(p.scraped_at) > new Date(platformMap.get(p.platform).scraped_at)) {
                    platformMap.set(p.platform, p);
                }
            }
            filteredPrices = Array.from(platformMap.values());
        } else {
            // Strict match mode: for each EXACT enabled url config, find the single newest matching row
            for (const [platform, urls] of Object.entries(productEnabledUrls)) {
                if (!urls || urls.length === 0) continue;

                // For this platform, only consider prices from this platform
                const platformPrices = prices.filter(p => p.platform === platform);

                for (const u of urls) {
                    if (u.is_enabled !== 1) continue;

                    // Find rows matching this URL and variant exactly
                    // For non-Blinkit, variant_label might be empty in DB and config.
                    // For Blinkit, both should match the configured auto_click/variant_label.
                    const targetVariant = (u.variant_label || '').toLowerCase().trim();
                    const targetUrl = u.url;

                    const matchingPrices = platformPrices.filter(p => {
                        if (p.product_url !== targetUrl) return false;
                        const dbVariant = (p.variant_label || '').toLowerCase().trim();
                        // If config has no variant, match DB rows with no variant.
                        // If config HAS variant, match DB rows with that variant.
                        return dbVariant === targetVariant;
                    });

                    if (matchingPrices.length > 0) {
                        // The SQL already sorts by price ASC, but we want the absolute newest if there are multiple
                        // Note: Our SQL GROUP BY should already guarantee 1 row per (url, variant), 
                        // but JS sorting by date ensures we get the latest if SQL grouping was loose.
                        matchingPrices.sort((a, b) => new Date(b.scraped_at) - new Date(a.scraped_at));
                        filteredPrices.push(matchingPrices[0]);
                    }
                }
            }
        }

        priceData[product.id] = {
            product,
            prices: filteredPrices, // sorted by price ASC already
        };
    }

    const platforms = Object.keys(feeMap);

    // Strategy 1: Best single platform (cheapest total from one platform)
    const singlePlatformResults = [];
    for (const platform of platforms) {
        let subtotal = 0;
        let itemCount = 0;
        const items = [];
        let allAvailable = true;

        for (const productId of productIds) {
            const data = priceData[productId];
            if (!data) continue;

            // Pick the CHEAPEST variant for this platform (prices already sorted ASC)
            const platformPrices = data.prices.filter(p => p.platform === platform);
            const platformPrice = platformPrices.length > 0 ? platformPrices[0] : null;

            if (platformPrice) {
                subtotal += platformPrice.price;
                itemCount++;
                items.push({
                    product: data.product,
                    price: platformPrice.price,
                    product_name: platformPrice.product_name,
                    product_url: platformPrice.product_url,
                    variant_label: platformPrice.variant_label || '',
                });
            } else {
                allAvailable = false;
                items.push({
                    product: data.product,
                    price: null,
                    unavailable: true,
                });
            }
        }

        const fees = feeMap[platform];
        const deliveryFee = subtotal >= (fees.free_delivery_threshold || Infinity) ? 0 : fees.delivery_fee;
        const platformFee = fees.platform_fee || 0;
        const handlingFee = fees.handling_fee || 0;
        const totalFees = deliveryFee + platformFee + handlingFee;
        const grandTotal = subtotal + totalFees;

        singlePlatformResults.push({
            platform,
            subtotal: Math.round(subtotal * 100) / 100,
            deliveryFee,
            platformFee,
            handlingFee,
            totalFees: Math.round(totalFees * 100) / 100,
            grandTotal: Math.round(grandTotal * 100) / 100,
            items,
            itemCount,
            allAvailable,
        });
    }

    // Sort: complete platforms (all items available) first, then by grand total
    singlePlatformResults.sort((a, b) => {
        if (a.allAvailable !== b.allAvailable) return a.allAvailable ? -1 : 1;
        return a.grandTotal - b.grandTotal;
    });

    // Strategy 2: Smart split — for each product, find the cheapest enabled platform
    const splitAssignment = {}; // platform -> [items]
    for (const productId of productIds) {
        const data = priceData[productId];
        if (!data || data.prices.length === 0) continue;

        // Build per-platform minimums from the filtered (enabled) prices
        const perPlatformMin = {};
        for (const p of data.prices) {
            if (!perPlatformMin[p.platform] || p.price < perPlatformMin[p.platform].price) {
                perPlatformMin[p.platform] = p;
            }
        }

        // Pick the platform where this product is cheapest
        let cheapestPlatform = null;
        let cheapestEntry = null;
        for (const [plat, entry] of Object.entries(perPlatformMin)) {
            if (!cheapestEntry || entry.price < cheapestEntry.price) {
                cheapestPlatform = plat;
                cheapestEntry = entry;
            }
        }

        if (!cheapestPlatform) continue;
        if (!splitAssignment[cheapestPlatform]) splitAssignment[cheapestPlatform] = [];
        splitAssignment[cheapestPlatform].push({
            product: data.product,
            price: cheapestEntry.price,
            product_name: cheapestEntry.product_name,
            product_url: cheapestEntry.product_url,
        });
    }

    // Calculate total for split (with delivery fees per platform)
    const splitResults = [];
    let splitGrandTotal = 0;
    for (const [platform, items] of Object.entries(splitAssignment)) {
        const subtotal = items.reduce((sum, item) => sum + item.price, 0);
        const fees = feeMap[platform];
        const deliveryFee = subtotal >= (fees.free_delivery_threshold || Infinity) ? 0 : fees.delivery_fee;
        const platformFee = fees.platform_fee || 0;
        const handlingFee = fees.handling_fee || 0;
        const totalFees = deliveryFee + platformFee + handlingFee;
        const grandTotal = subtotal + totalFees;
        splitGrandTotal += grandTotal;

        splitResults.push({
            platform,
            subtotal: Math.round(subtotal * 100) / 100,
            deliveryFee,
            platformFee,
            handlingFee,
            totalFees: Math.round(totalFees * 100) / 100,
            grandTotal: Math.round(grandTotal * 100) / 100,
            items,
            meetsThreshold: subtotal >= (fees.free_delivery_threshold || Infinity),
        });
    }
    splitGrandTotal = Math.round(splitGrandTotal * 100) / 100;

    // Strategy 3: Optimized split — try to minimize delivery fees by redistributing
    const optimizedSplit = _optimizeDeliveryFees(splitAssignment, priceData, feeMap, productIds);

    // Calculate savings
    const bestSingle = singlePlatformResults[0]?.grandTotal || 0;
    const savings = {
        splitVsBestSingle: Math.round((bestSingle - splitGrandTotal) * 100) / 100,
        optimizedVsBestSingle: Math.round((bestSingle - optimizedSplit.grandTotal) * 100) / 100,
    };

    return {
        singlePlatform: singlePlatformResults,
        smartSplit: {
            platforms: splitResults,
            grandTotal: splitGrandTotal,
        },
        optimizedSplit,
        savings,
        priceData,
    };
}

/**
 * Try to minimize total cost by moving items between platforms
 * to reduce the number of platforms that incur delivery fees.
 */
function _optimizeDeliveryFees(initialAssignment, priceData, feeMap, productIds) {
    // Start from the greedy cheapest-per-item assignment
    let bestAssignment = JSON.parse(JSON.stringify(initialAssignment));
    let bestTotal = _calcTotal(bestAssignment, feeMap);

    // Try consolidating items from small orders into larger ones
    const platforms = Object.keys(bestAssignment);

    for (let iter = 0; iter < 10; iter++) {
        let improved = false;

        for (const fromPlatform of platforms) {
            if (!bestAssignment[fromPlatform] || bestAssignment[fromPlatform].length === 0) continue;

            const fromFees = feeMap[fromPlatform];
            const fromSubtotal = bestAssignment[fromPlatform].reduce((s, i) => s + i.price, 0);
            const fromDelivery = fromSubtotal >= (fromFees.free_delivery_threshold || Infinity) ? 0 : fromFees.delivery_fee;

            // If this platform already has free delivery, skip
            if (fromDelivery === 0) continue;

            // Try moving each item to another platform
            for (let i = bestAssignment[fromPlatform].length - 1; i >= 0; i--) {
                const item = bestAssignment[fromPlatform][i];
                const productId = item.product.id;
                const altPrices = priceData[productId]?.prices || [];

                for (const alt of altPrices) {
                    if (alt.platform === fromPlatform) continue;
                    if (!bestAssignment[alt.platform]) continue;

                    // Cost of moving: price increase - delivery fee saved
                    const priceIncrease = alt.price - item.price;

                    // Check if moving saves delivery fee
                    const testAssignment = JSON.parse(JSON.stringify(bestAssignment));
                    testAssignment[fromPlatform].splice(i, 1);
                    testAssignment[alt.platform].push({
                        ...item,
                        price: alt.price,
                        product_name: alt.product_name || item.product_name,
                        product_url: alt.product_url || item.product_url,
                    });

                    // Remove empty platforms
                    if (testAssignment[fromPlatform].length === 0) {
                        delete testAssignment[fromPlatform];
                    }

                    const newTotal = _calcTotal(testAssignment, feeMap);
                    if (newTotal < bestTotal) {
                        bestAssignment = testAssignment;
                        bestTotal = newTotal;
                        improved = true;
                        break;
                    }
                }
                if (improved) break;
            }
            if (improved) break;
        }

        if (!improved) break;
    }

    // Build result
    const results = [];
    for (const [platform, items] of Object.entries(bestAssignment)) {
        const subtotal = items.reduce((s, i) => s + i.price, 0);
        const fees = feeMap[platform];
        const deliveryFee = subtotal >= (fees.free_delivery_threshold || Infinity) ? 0 : fees.delivery_fee;
        const platformFee = fees.platform_fee || 0;
        const handlingFee = fees.handling_fee || 0;
        const totalFees = deliveryFee + platformFee + handlingFee;

        results.push({
            platform,
            subtotal: Math.round(subtotal * 100) / 100,
            deliveryFee,
            platformFee,
            handlingFee,
            totalFees: Math.round(totalFees * 100) / 100,
            grandTotal: Math.round((subtotal + totalFees) * 100) / 100,
            items,
            meetsThreshold: subtotal >= (fees.free_delivery_threshold || Infinity),
        });
    }

    return {
        platforms: results,
        grandTotal: Math.round(bestTotal * 100) / 100,
    };
}

function _calcTotal(assignment, feeMap) {
    let total = 0;
    for (const [platform, items] of Object.entries(assignment)) {
        const subtotal = items.reduce((s, i) => s + i.price, 0);
        const fees = feeMap[platform];
        const deliveryFee = subtotal >= (fees.free_delivery_threshold || Infinity) ? 0 : fees.delivery_fee;
        total += subtotal + deliveryFee + (fees.platform_fee || 0) + (fees.handling_fee || 0);
    }
    return total;
}

/**
 * Check price alerts against latest scraped data
 */
export function checkAlerts() {
    const activeAlerts = db
        .prepare(`
      SELECT a.*, p.name as product_name
      FROM alerts a
      JOIN products p ON a.product_id = p.id
      WHERE a.is_active = 1
    `)
        .all();

    const triggered = [];

    for (const alert of activeAlerts) {
        const prices = db
            .prepare(`
        SELECT * FROM price_snapshots
        WHERE product_id = ?
        AND scraped_at = (SELECT MAX(scraped_at) FROM price_snapshots WHERE product_id = ?)
        AND price <= ?
        AND in_stock = 1
        ORDER BY price ASC
      `)
            .all(alert.product_id, alert.product_id, alert.target_price);

        for (const price of prices) {
            // Store match
            db.prepare(`
        INSERT INTO alert_matches (alert_id, platform, found_price, product_url)
        VALUES (?, ?, ?, ?)
      `).run(alert.id, price.platform, price.price, price.product_url);

            triggered.push({
                alert,
                platform: price.platform,
                foundPrice: price.price,
                productUrl: price.product_url,
                savings: Math.round((alert.target_price - price.price) * 100) / 100,
            });
        }

        if (prices.length > 0) {
            db.prepare('UPDATE alerts SET last_triggered_at = datetime("now") WHERE id = ?').run(alert.id);
        }
    }

    return triggered;
}
