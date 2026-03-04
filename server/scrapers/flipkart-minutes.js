import { BaseScraper } from './base.js';

export class FlipkartMinutesScraper extends BaseScraper {
    constructor() {
        super('flipkart', 'https://www.flipkart.com');
    }

    async setLocation(locationInfo) {
        this.locationInfo = locationInfo;
        const { pincode } = locationInfo;

        await this.page.goto(this.baseUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await this._delay(2000);

        // Close login popup if it appears
        await this._safeClick('button[class*="close"], [class*="close-button"], svg[class*="close"]', 2000);
        await this._delay(500);

        // Try to set pincode in delivery field (placeholder: "Search by area, street name, pin code")
        const pincodeInput = await this._safeType('input[placeholder*="pincode"], input[placeholder*="pin code"], input[placeholder*="Enter Delivery Pincode"]', pincode, 3000);
        if (pincodeInput) {
            await this._delay(2000);
            // Click the first suggestion (could be a div or li)
            await this._safeClick('[class*="suggestion"], [class*="result"], [class*="address"], div[class*="Address"]', 4000);

            // Also try to click any "check" or "submit" buttons just in case it's the old style
            await this._delay(1000);
            await this._safeClick('button[class*="check"], span[class*="check"], [class*="pincode-check"]', 2000);
            await this._delay(2000);
        }
        console.log(`[Flipkart Minutes] Location set to pincode: ${pincode}`);
    }

    async scrapeDirectUrl(url) {
        try {
            // Use the URL as-is to preserve the exact variant (pid) specified.
            // Do NOT replace marketplace=FLIPKART with HYPERLOCAL — doing so causes
            // Flipkart to show a different (often much smaller/cheaper) variant than
            // the one identified by the pid in the URL.
            // Only add HYPERLOCAL if no marketplace param exists at all.
            let targetUrl = url;
            if (!targetUrl.includes('marketplace=')) {
                targetUrl += (targetUrl.includes('?') ? '&' : '?') + 'marketplace=HYPERLOCAL';
            }

            await this.page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
            await this._delay(4000);

            // Close login popup if it appears
            await this._safeClick('button[class*="close"], [class*="_30XB9F"], svg[class*="close"]', 2000);

            // Handle the Location popup that appears automatically on direct URLs
            if (this.locationInfo && this.locationInfo.pincode) {
                const pinInput = await this._safeType('input[placeholder*="pincode"], input[placeholder*="pin code"], input[placeholder*="Enter Delivery Pincode"]', this.locationInfo.pincode, 2000);
                if (pinInput) {
                    await this._delay(2000);
                    // Click suggestion containing the pincode
                    try {
                        const suggestion = this.page.locator(`text=${this.locationInfo.pincode}`).first();
                        await suggestion.click({ timeout: 2000 });
                        await this._delay(2000);
                    } catch (e) {
                        console.log(`[Flipkart] Could not click suggestion for ${this.locationInfo.pincode}`);
                    }

                    // Click Confirm on map overlay
                    try {
                        const confirmBtn = this.page.locator('text="Confirm"').first();
                        await confirmBtn.click({ timeout: 3000 });
                        console.log("[Flipkart] Clicked Confirm button on map.");

                        // Wait for the page to navigate/reload after confirming location
                        await this.page.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => { });
                        await this._delay(3000);
                    } catch (e) {
                        console.log("[Flipkart] Confirm button not found or already dismissed.");
                    }
                }
            }

            const data = await this.page.evaluate(() => {
                // Product name
                const nameEl = document.querySelector('h1, span.VU-ZEz, [class*="B_NuCI"], [class*="_35KyD6"], span.B_NuCI');
                const productName = nameEl?.textContent?.trim() || document.title.split('-')[0].trim() || '';

                // Price: Flipkart uses Nx9bqj or hl05eU for selling price
                let priceText = '';
                const priceSelectors = ['div.Nx9bqj', 'div.hl05eU', 'div._30jeq3', 'span._30jeq3', '[class*="sellingPrice"]', 'div[class*="price"]'];
                for (const sel of priceSelectors) {
                    const el = document.querySelector(sel);
                    if (el && el.textContent) {
                        const t = el.textContent.trim();
                        if (t.includes('₹')) { priceText = t; break; }
                    }
                }

                // Look for alternative text patterns if standard selectors fail
                if (!priceText) {
                    const allDivs = Array.from(document.querySelectorAll('div, span'));
                    for (const div of allDivs) {
                        const t = div.textContent?.trim();
                        if (t && t.match(/^₹[\d,.]+$/) && t.length < 15) {
                            priceText = t;
                            break;
                        }
                    }
                }

                // Look for "Buy at ₹"
                if (!priceText) {
                    const buyAt = document.evaluate('//*[contains(text(),"Buy at ₹")]', document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue;
                    if (buyAt) {
                        const t = buyAt.textContent?.trim() || '';
                        const match = t.match(/₹([\d,.]+)/);
                        if (match) priceText = '₹' + match[1];
                    }
                }

                // MRP: yRaY8j or strikethrough
                let mrpText = '';
                const mrpSelectors = ['div.yRaY8j', 'div._3I9_wc', 'del', 's'];
                for (const sel of mrpSelectors) {
                    const el = document.querySelector(sel);
                    if (el && el.textContent) {
                        const t = el.textContent.trim();
                        if (t.includes('₹') && t.length < 15) { mrpText = t; break; }
                    }
                }

                // Weight from variant/size selectors
                let weight = '';
                const weightEls = document.querySelectorAll('[class*="NqpwHC"], [class*="_2kHMtA"], [class*="weight"], [class*="size"]');
                for (const el of weightEls) {
                    const t = el.textContent?.trim() || '';
                    if (t && t.length < 30 && !t.includes('₹')) { weight = t; break; }
                }

                return { product_name: productName, price_text: priceText, mrp_text: mrpText, weight_qty: weight };
            });

            const price = this._parsePrice(data.price_text);
            if (!price) {
                console.error(`[Flipkart] Could not extract price from ${targetUrl}`);
                return null;
            }

            console.log(`[Flipkart] Direct URL scraped: "${data.product_name}" => ₹${price} (MRP: ₹${this._parsePrice(data.mrp_text) || 'N/A'})`);

            return {
                platform: 'flipkart',
                product_name: data.product_name,
                brand: this._extractBrand(data.product_name),
                price,
                mrp: this._parsePrice(data.mrp_text),
                weight_qty: data.weight_qty,
                product_url: targetUrl,
                image_url: '',
                in_stock: 1,
            };
        } catch (err) {
            console.error(`[Flipkart] Error scraping direct URL "${url}":`, err.message);
            return null;
        }
    }

    async searchProduct(searchTerm) {
        const results = [];
        try {
            // Search on Flipkart with grocery filter
            const searchUrl = `${this.baseUrl}/search?q=${encodeURIComponent(searchTerm)}&otracker=search&as-show=on&as=off&marketplace=HYPERLOCAL`;
            await this.page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
            await this._delay(3000);

            await this._waitForContent('[class*="product"], [class*="Product"], [data-id], a[href*="/grocery"]', 8000);

            const products = await this.page.evaluate(() => {
                const items = [];
                const cards = document.querySelectorAll(
                    '[class*="slAVV4"], [class*="tUxRFH"], [class*="_75nlfW"], div[data-id], [class*="product"]'
                );

                cards.forEach((card, i) => {
                    if (i >= 5) return;

                    const nameEl = card.querySelector('[class*="KzDlHZ"], [class*="WKTcLC"], a[class*="wjcEIp"], [class*="title"], h2, h3');
                    const priceEl = card.querySelector('[class*="Nx9bqj"], [class*="hl05eU"], [class*="_30jeq3"], [class*="price"]');
                    const mrpEl = card.querySelector('[class*="yRaY8j"], [class*="_3I9_wc"], del, s');
                    const weightEl = card.querySelector('[class*="NqpwHC"], [class*="_2kHMtA"], [class*="weight"]');
                    const linkEl = card.querySelector('a[href]');
                    const imgEl = card.querySelector('img');

                    const name = nameEl?.textContent?.trim() || '';
                    const priceText = priceEl?.textContent?.trim() || '';
                    const mrpText = mrpEl?.textContent?.trim() || '';
                    const weight = weightEl?.textContent?.trim() || '';
                    const url = linkEl?.href || '';
                    const image = imgEl?.src || '';

                    if (name && priceText) {
                        items.push({
                            product_name: name,
                            price_text: priceText,
                            mrp_text: mrpText,
                            weight_qty: weight,
                            product_url: url,
                            image_url: image,
                        });
                    }
                });
                return items;
            });

            for (const p of products) {
                results.push({
                    platform: 'flipkart',
                    product_name: p.product_name,
                    brand: this._extractBrand(p.product_name),
                    price: this._parsePrice(p.price_text),
                    mrp: this._parsePrice(p.mrp_text),
                    weight_qty: p.weight_qty,
                    product_url: p.product_url ? (p.product_url.startsWith('http') ? p.product_url : `${this.baseUrl}${p.product_url}`) : '',
                    image_url: p.image_url,
                    in_stock: 1,
                });
            }
        } catch (err) {
            console.error(`[Flipkart] Error searching "${searchTerm}":`, err.message);
        }
        return results;
    }

    _extractBrand(name) {
        if (!name) return '';
        const knownBrands = [
            'Fortune', 'Daawat', 'India Gate', 'Charminar', 'Organic Tattva',
            'Aashirvaad', 'Nestlé', 'Nescafe', 'Vim', 'Dettol', 'Fiama',
            'Colgate', 'Tata', 'MDH', 'Everest', 'Patanjali', 'Catch',
        ];
        for (const brand of knownBrands) {
            if (name.toLowerCase().includes(brand.toLowerCase())) return brand;
        }
        return name.split(' ')[0] || '';
    }
}
