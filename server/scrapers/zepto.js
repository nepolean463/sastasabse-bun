import { BaseScraper } from './base.js';

export class ZeptoScraper extends BaseScraper {
    constructor() {
        super('zepto', 'https://www.zeptonow.com');
    }

    async setLocation(locationInfo) {
        const { pincode, lat, lng, address } = locationInfo;

        // Navigate first to set localStorage (requires same origin)
        await this.page.goto(this.baseUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await this._delay(2000);

        // Zepto uses localStorage 'user-position' for location
        await this.page.evaluate((loc) => {
            localStorage.setItem('user-position', JSON.stringify({
                lat: parseFloat(loc.lat),
                lng: parseFloat(loc.lng),
                address: loc.address,
                pincode: loc.pincode,
            }));
        }, { lat, lng, pincode, address });

        // Reload to apply
        await this.page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
        await this._delay(2000);

        console.log(`[Zepto] Location set via localStorage: ${lat}, ${lng} (${pincode})`);
    }

    async searchProduct(searchTerm) {
        const results = [];
        try {
            const searchUrl = `${this.baseUrl}/search?query=${encodeURIComponent(searchTerm)}`;
            await this.page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
            await this._delay(3000);

            await this._waitForContent('[class*="product"], [class*="Product"], [class*="card"], a[href*="/product"]', 8000);

            const products = await this.page.evaluate(() => {
                const items = [];
                const cards = document.querySelectorAll(
                    '[class*="ProductCard"], [class*="product-card"], [class*="product"]'
                );

                cards.forEach((card, i) => {
                    if (i >= 5) return;

                    const nameEl = card.querySelector('[class*="product-name"], [class*="ProductName"], h4, h5, p[class*="name"], [class*="title"]');
                    const priceEl = card.querySelector('[class*="price"], [class*="Price"], [class*="selling"]');
                    const mrpEl = card.querySelector('[class*="mrp"], del, s, [class*="strike"]');
                    const weightEl = card.querySelector('[class*="variant"], [class*="weight"], [class*="quantity"], [class*="pack-size"]');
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
                    platform: 'zepto',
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
            console.error(`[Zepto] Error searching "${searchTerm}":`, err.message);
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
