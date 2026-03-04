import { BaseScraper } from './base.js';

export class AmazonFreshScraper extends BaseScraper {
    constructor() {
        super('amazon', 'https://www.amazon.in');
    }

    async setLocation(locationInfo) {
        const { pincode } = locationInfo;
        await this.page.goto(`${this.baseUrl}/fresh`, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await this._delay(2000);

        // Try to set delivery location via pincode
        const locationBtn = await this._safeClick('#nav-global-location-popover-link, #glow-ingress-block, [data-csa-c-type="widget"][data-csa-c-slot-id="nav-global-location-popover-link"]', 3000);
        if (locationBtn) {
            await this._delay(1000);
            const typed = await this._safeType('input#GLUXZipUpdateInput, input[data-action="GLUXPostalInputAction"]', pincode, 3000);
            if (typed) {
                await this._delay(500);
                await this._safeClick('#GLUXZipUpdate input[type="submit"], input[aria-labelledby="GLUXZipUpdate-announce"]', 3000);
                await this._delay(2000);
                // Close the popup
                await this._safeClick('.a-popover-footer button, #GLUXConfirmClose, button[name="glowDoneButton"]', 2000);
                await this._delay(1000);
            }
        }
        console.log(`[Amazon Fresh] Location set to pincode: ${pincode}`);
    }

    async searchProduct(searchTerm) {
        const results = [];
        try {
            // Search with Amazon Fresh context
            const searchUrl = `${this.baseUrl}/s?k=${encodeURIComponent(searchTerm)}&i=nowstore`;
            await this.page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
            await this._delay(3000);

            await this._waitForContent('[data-component-type="s-search-result"], [class*="product"], .s-result-item', 8000);

            const products = await this.page.evaluate(() => {
                const items = [];
                const cards = document.querySelectorAll(
                    '[data-component-type="s-search-result"], .s-result-item[data-asin]'
                );

                cards.forEach((card, i) => {
                    if (i >= 5) return;
                    // Skip ads/sponsored
                    if (card.querySelector('[data-component-type="sp-sponsored-result"]')) return;

                    const nameEl = card.querySelector('h2 a span, .a-text-normal, [class*="a-size-base-plus"]');
                    const priceWholeEl = card.querySelector('.a-price .a-price-whole');
                    const priceFractionEl = card.querySelector('.a-price .a-price-fraction');
                    const mrpEl = card.querySelector('.a-price[data-a-strike="true"] .a-offscreen, .a-text-price .a-offscreen');
                    const linkEl = card.querySelector('h2 a, a.a-link-normal[href*="/dp/"]');
                    const imgEl = card.querySelector('img.s-image');

                    const name = nameEl?.textContent?.trim() || '';
                    let priceText = '';
                    if (priceWholeEl) {
                        priceText = priceWholeEl.textContent.trim();
                        if (priceFractionEl) {
                            priceText += '.' + priceFractionEl.textContent.trim();
                        }
                    }
                    const mrpText = mrpEl?.textContent?.trim() || '';
                    const url = linkEl?.href || '';
                    const image = imgEl?.src || '';

                    if (name && priceText) {
                        items.push({
                            product_name: name,
                            price_text: '₹' + priceText,
                            mrp_text: mrpText,
                            weight_qty: '',
                            product_url: url,
                            image_url: image,
                        });
                    }
                });
                return items;
            });

            for (const p of products) {
                results.push({
                    platform: 'amazon',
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
            console.error(`[Amazon] Error searching "${searchTerm}":`, err.message);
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
