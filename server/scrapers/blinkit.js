import { BaseScraper } from './base.js';

export class BlinkitScraper extends BaseScraper {
    constructor() {
        super('blinkit', 'https://blinkit.com');
    }

    async setLocation(locationInfo) {
        const { pincode, lat, lng, address } = locationInfo;

        // Inject location cookies
        await this.context.addCookies([
            { name: 'gr_1_lat', value: lat, domain: '.blinkit.com', path: '/' },
            { name: 'gr_1_lon', value: lng, domain: '.blinkit.com', path: '/' },
            { name: 'gr_1_locality', value: pincode, domain: '.blinkit.com', path: '/' },
            { name: 'city', value: 'Delhi', domain: '.blinkit.com', path: '/' },
        ]);

        // Navigate to set localStorage
        await this.page.goto(this.baseUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await this._delay(2000);

        // Inject location into localStorage
        await this.page.evaluate((loc) => {
            localStorage.setItem('location', JSON.stringify({
                coords: { lat: parseFloat(loc.lat), lon: parseFloat(loc.lng) },
                locality: loc.pincode,
                cityName: 'Delhi',
                landmark: loc.address,
            }));
        }, { lat, lng, pincode, address });

        // Reload to apply location
        await this.page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
        await this._delay(2000);

        console.log(`[Blinkit] Location set via cookies/localStorage: ${lat}, ${lng} (${pincode})`);
    }

    async scrapeDirectUrl(url, options = {}) {
        try {
            const { auto_click } = options;

            await this.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
            await this._delay(4000); // Wait for React to render variant pills

            // Click the variant pill if specified (e.g. "24 g", "45 g", "1 kg")
            if (auto_click) {
                console.log(`[Blinkit] Clicking variant pill: "${auto_click}"`);
                const clicked = await this.page.evaluate((label) => {
                    const labelLower = label.toLowerCase().trim();
                    const selectors = [
                        '[class*="VariantItem"]',
                        '[class*="variant-pill"]',
                        '[class*="tw-cursor-pointer"][class*="tw-rounded"]',
                        'div[class*="tw-flex"] div[class*="tw-cursor"]',
                    ];
                    for (const sel of selectors) {
                        for (const el of document.querySelectorAll(sel)) {
                            const text = (el.innerText || el.textContent || '').toLowerCase().trim();
                            if (text === labelLower || text.includes(labelLower) || labelLower.includes(text)) {
                                el.click();
                                el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
                                el.style.outline = '3px solid #10b981';
                                return true;
                            }
                        }
                    }
                    return false;
                }, auto_click);

                if (clicked) {
                    await this._delay(1500);
                    console.log(`[Blinkit] Variant pill clicked: "${auto_click}"`);
                } else {
                    console.warn(`[Blinkit] Could not find variant pill for: "${auto_click}"`);
                }
            }

            const data = await this.page.evaluate(() => {
                const title = document.title || '';
                const productName = title.split(' Price')[0]?.trim() || title.split(' - ')[0]?.trim() || title;

                let priceText = '';
                const boldPrice = document.querySelector('div.tw-text-400.tw-font-bold');
                if (boldPrice) {
                    const t = boldPrice.textContent?.trim() || '';
                    if (t.includes('₹')) priceText = t;
                }
                if (!priceText) {
                    const extrabold = document.querySelector('div.tw-text-300.tw-font-extrabold');
                    if (extrabold) {
                        const t = extrabold.textContent?.trim() || '';
                        if (t.includes('₹')) priceText = t;
                    }
                }
                if (!priceText) {
                    const m = title.match(/₹([\d,.]+)/);
                    if (m) priceText = '₹' + m[1];
                }

                let mrpText = '';
                const mediumEls = document.querySelectorAll('div.tw-text-300.tw-font-medium, span.tw-font-medium');
                for (const el of mediumEls) {
                    const t = el.textContent?.trim() || '';
                    if (t.includes('₹') && (t.includes('MRP') || t.length < 10)) {
                        mrpText = t;
                        break;
                    }
                }

                return { product_name: productName, price_text: priceText, mrp_text: mrpText };
            });

            const price = this._parsePrice(data.price_text);
            if (!price) {
                console.error(`[Blinkit] Could not extract price from ${url}`);
                return null;
            }

            console.log(`[Blinkit] Scraped: "${data.product_name}" => ₹${price}` + (auto_click ? ` (variant: ${auto_click})` : ''));

            return {
                platform: 'blinkit',
                product_name: data.product_name,
                brand: this._extractBrand(data.product_name),
                price,
                mrp: this._parsePrice(data.mrp_text),
                weight_qty: auto_click || '',
                product_url: url,
                image_url: '',
                in_stock: 1,
            };
        } catch (err) {
            console.error(`[Blinkit] Error scraping direct URL "${url}":`, err.message);
            return null;
        }
    }


    async searchProduct(searchTerm) {
        const results = [];
        try {
            // Navigate to search URL directly
            const searchUrl = `${this.baseUrl}/s/?q=${encodeURIComponent(searchTerm)}`;
            await this.page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
            await this._delay(3000);

            // Wait for product cards to load
            await this._waitForContent('[class*="Product__UpdatedPlpProductContainer"], [class*="product"], [class*="Product"], a[href*="/prn/"]', 8000);

            // Extract product data from the page
            const products = await this.page.evaluate(() => {
                const items = [];
                // Try multiple selectors for product cards
                const cards = document.querySelectorAll(
                    '[class*="Product__UpdatedPlpProductContainer"], [class*="plp-product"], div[class*="product"]'
                );

                cards.forEach((card, i) => {
                    if (i >= 5) return; // Limit to top 5 results

                    const nameEl = card.querySelector('[class*="Product__UpdatedTitle"], [class*="product-name"], h3, h4, [role="heading"]');
                    const priceEl = card.querySelector('[class*="Product__UpdatedPriceAndAtc498"], [class*="price"], [class*="Price"]');
                    const mrpEl = card.querySelector('[class*="Product__MRPStrikeThrough"], [class*="mrp"], del, s');
                    const weightEl = card.querySelector('[class*="Product__UpdatedSizeText"], [class*="weight"], [class*="quantity"], [class*="variant"]');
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
                    platform: 'blinkit',
                    product_name: p.product_name,
                    brand: this._extractBrand(p.product_name),
                    price: this._parsePrice(p.price_text),
                    mrp: this._parsePrice(p.mrp_text),
                    weight_qty: p.weight_qty,
                    product_url: p.product_url,
                    image_url: p.image_url,
                    in_stock: 1,
                });
            }
        } catch (err) {
            console.error(`[Blinkit] Error searching "${searchTerm}":`, err.message);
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
