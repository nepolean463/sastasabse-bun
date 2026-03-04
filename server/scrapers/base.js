import { chromium } from 'playwright';

export class BaseScraper {
    constructor(platformName, baseUrl) {
        this.platformName = platformName;
        this.baseUrl = baseUrl;
        this.browser = null;
        this.context = null;
        this.page = null;
    }

    async init() {
        this.browser = await chromium.launch({
            headless: false,   // Foreground browser — uses real session/cookies for accurate prices
            args: [
                '--no-sandbox',
                '--disable-setuid-sandbox',
                '--disable-dev-shm-usage',
            ],
        });
        this.context = await this.browser.newContext({
            userAgent:
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            viewport: { width: 1366, height: 768 },
            locale: 'en-IN',
        });
        this.page = await this.context.newPage();
        // Block images, fonts, and other media to speed up scraping
        await this.page.route('**/*.{png,jpg,jpeg,gif,svg,webp,woff,woff2,ttf,eot}', (route) =>
            route.abort()
        );
    }

    async setLocation(pincode) {
        // Override in each scraper
        throw new Error('setLocation must be implemented by subclass');
    }

    async searchProduct(searchTerm) {
        // Override in each scraper
        throw new Error('searchProduct must be implemented by subclass');
    }

    /**
     * Scrape price directly from a specific product page URL.
     * Subclasses can override this for platform-specific selectors.
     */
    async scrapeDirectUrl(url) {
        try {
            await this.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
            await this._delay(3000);

            const data = await this.page.evaluate(() => {
                // Generic price extraction — tries common e-commerce selectors
                const priceSelectors = [
                    '[class*="selling-price"]', '[class*="sellingPrice"]', '[class*="sale-price"]',
                    '[class*="offer-price"]', '[class*="special-price"]', '[class*="discounted"]',
                    '[class*="Nx9bqj"]', '[class*="price"]', '[class*="Price"]',
                    'span[class*="price"]', 'div[class*="price"]',
                ];
                const mrpSelectors = [
                    '[class*="mrp"]', '[class*="MRP"]', '[class*="original-price"]',
                    '[class*="strike"]', 'del', 's', '[class*="yRaY8j"]',
                ];
                const nameSelectors = [
                    'h1', '[class*="product-name"]', '[class*="ProductName"]',
                    '[class*="product-title"]', '[class*="ProductTitle"]',
                    'h1[class*="title"]', '[class*="name"]',
                ];
                const weightSelectors = [
                    '[class*="variant"]', '[class*="weight"]', '[class*="size"]',
                    '[class*="quantity"]', '[class*="pack-size"]',
                ];

                function getText(selectors) {
                    for (const sel of selectors) {
                        const el = document.querySelector(sel);
                        if (el?.textContent?.trim()) return el.textContent.trim();
                    }
                    return '';
                }

                return {
                    product_name: getText(nameSelectors),
                    price_text: getText(priceSelectors),
                    mrp_text: getText(mrpSelectors),
                    weight_qty: getText(weightSelectors),
                };
            });

            const price = this._parsePrice(data.price_text);
            if (!price) return null;

            return {
                platform: this.platformName,
                product_name: data.product_name,
                brand: this._extractBrand ? this._extractBrand(data.product_name) : '',
                price,
                mrp: this._parsePrice(data.mrp_text),
                weight_qty: data.weight_qty,
                product_url: url,
                image_url: '',
                in_stock: 1,
            };
        } catch (err) {
            console.error(`[${this.platformName}] Error scraping direct URL "${url}":`, err.message);
            return null;
        }
    }

    async scrapeProducts(searchTerms, brandPreferences) {
        const results = [];
        for (const term of searchTerms) {
            try {
                const products = await this.searchProduct(term);
                // Filter by brand preference if specified
                const filtered = this._filterByBrand(products, brandPreferences);
                results.push(...filtered);
            } catch (err) {
                console.error(`[${this.platformName}] Error searching "${term}":`, err.message);
            }
            // Rate limiting — wait between searches
            await this._delay(1500 + Math.random() * 1000);
        }
        return results;
    }

    _filterByBrand(products, brandPreferences) {
        if (!brandPreferences || brandPreferences.length === 0) return products;

        const prefs = brandPreferences.map((b) => b.toLowerCase().trim());

        // First try to find products matching preferred brands
        const branded = products.filter((p) => {
            const name = (p.product_name || '').toLowerCase();
            const brand = (p.brand || '').toLowerCase();
            return prefs.some((pref) => name.includes(pref) || brand.includes(pref));
        });

        // If we found branded matches, return them; otherwise return all
        return branded.length > 0 ? branded : products;
    }

    async _delay(ms) {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }

    async _safeClick(selector, timeout = 5000) {
        try {
            await this.page.waitForSelector(selector, { timeout });
            await this.page.click(selector);
            return true;
        } catch {
            return false;
        }
    }

    async _safeType(selector, text, timeout = 5000) {
        try {
            await this.page.waitForSelector(selector, { timeout });
            await this.page.fill(selector, text);
            return true;
        } catch {
            return false;
        }
    }

    async _waitForContent(selector, timeout = 10000) {
        try {
            await this.page.waitForSelector(selector, { timeout });
            return true;
        } catch {
            return false;
        }
    }

    _parsePrice(priceStr) {
        if (!priceStr) return null;
        const cleaned = priceStr.replace(/[^\d.]/g, '');
        const price = parseFloat(cleaned);
        return isNaN(price) ? null : price;
    }

    async close() {
        if (this.browser) {
            await this.browser.close();
            this.browser = null;
        }
    }
}
