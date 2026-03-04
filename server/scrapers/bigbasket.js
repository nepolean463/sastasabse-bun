import { BaseScraper } from './base.js';

export class BigBasketScraper extends BaseScraper {
    constructor() {
        super('bigbasket', 'https://www.bigbasket.com');
    }

    async setLocation(locationInfo) {
        const { pincode, lat, lng, address } = locationInfo;

        // BigBasket uses base64-encoded location cookies
        const latLng = Buffer.from(`${lat}|${lng}`).toString('base64');
        const addressInfo = Buffer.from(`${lat}|${lng}|Vasant Kunj|${pincode}|New Delhi|Delhi`).toString('base64');

        await this.context.addCookies([
            { name: '_bb_pin_code', value: pincode, domain: '.bigbasket.com', path: '/' },
            { name: '_bb_lat_long', value: latLng, domain: '.bigbasket.com', path: '/' },
            { name: '_bb_addressinfo', value: addressInfo, domain: '.bigbasket.com', path: '/' },
            { name: '_bb_cid', value: '1', domain: '.bigbasket.com', path: '/' }, // Delhi city ID
        ]);

        await this.page.goto(this.baseUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await this._delay(2000);

        console.log(`[BigBasket] Location set via cookies: pincode=${pincode}, lat=${lat}, lng=${lng}`);
    }

    async scrapeDirectUrl(url) {
        try {
            // APPROACH 1: Use this.page (has location set) for accurate local pricing.
            await this.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
            await this._delay(5000);

            const pageTitle = await this.page.title();

            // Check if BigBasket blocked us
            if (pageTitle === 'Access Denied') {
                console.log(`[BigBasket] Access Denied on this.page, falling back to HTTP with cookies`);
                return await this._scrapeDirectUrlViaHttp(url);
            }

            // Extract price from the rendered page (location-aware)
            const data = await this.page.evaluate(() => {
                const h1 = document.querySelector('h1');
                let productName = h1?.textContent?.trim() || '';
                if (!productName) {
                    const title = document.title || '';
                    productName = title.split(' Online')[0]?.replace(/^Buy\s+/, '')?.trim() || title.split(' - ')[0]?.trim() || title;
                }

                // Price: look for "Price:" text or ₹ elements
                let priceText = '';
                const allEls = document.querySelectorAll('td, div, span, strong');
                for (const el of allEls) {
                    const text = el.textContent?.trim() || '';
                    if (text.startsWith('Price:') && text.includes('₹') && text.length < 30) {
                        priceText = text; break;
                    }
                }
                if (!priceText) {
                    for (const el of allEls) {
                        const t = el.textContent?.trim() || '';
                        if (t.match(/^₹\d/) && t.length < 15 && el.childNodes.length <= 2) {
                            priceText = t; break;
                        }
                    }
                }

                // MRP
                let mrpText = '';
                const dels = document.querySelectorAll('del, s');
                for (const d of dels) {
                    const t = d.textContent?.trim() || '';
                    if (t.includes('₹')) { mrpText = t; break; }
                }

                return { product_name: productName, price_text: priceText, mrp_text: mrpText };
            });

            const price = this._parsePrice(data.price_text);
            if (!price) {
                console.log(`[BigBasket] Could not extract price from Playwright, falling back to HTTP`);
                return await this._scrapeDirectUrlViaHttp(url);
            }

            console.log(`[BigBasket] Direct URL scraped (Playwright): "${data.product_name}" => ₹${price}`);

            return {
                platform: 'bigbasket',
                product_name: data.product_name,
                brand: this._extractBrand(data.product_name),
                price,
                mrp: this._parsePrice(data.mrp_text),
                weight_qty: '',
                product_url: url,
                image_url: '',
                in_stock: 1,
            };
        } catch (err) {
            console.error(`[BigBasket] Playwright error, trying HTTP:`, err.message);
            return await this._scrapeDirectUrlViaHttp(url);
        }
    }

    async _scrapeDirectUrlViaHttp(url) {
        try {
            // HTTP fetch with cookies from Playwright session
            const cookies = await this.context.cookies();
            const cookieHeader = cookies
                .filter(c => url.includes(c.domain.replace(/^\./, '')))
                .map(c => `${c.name}=${c.value}`)
                .join('; ');

            const response = await fetch(url, {
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                    'Accept-Language': 'en-IN,en;q=0.9',
                    ...(cookieHeader ? { 'Cookie': cookieHeader } : {}),
                },
            });
            const html = await response.text();

            // BEST METHOD: Extract from __NEXT_DATA__ JSON (structured product data)
            let price = null;
            let mrp = null;
            let productName = '';

            const nextDataMatch = html.match(/__NEXT_DATA__[^>]*>(.*?)<\/script>/);
            if (nextDataMatch) {
                try {
                    const nextData = JSON.parse(nextDataMatch[1]);
                    const child = nextData?.props?.pageProps?.productDetails?.children?.[0];
                    if (child) {
                        productName = `${child.brand?.name || 'Fortune'} ${child.desc || ''} ${child.w || ''}`.trim();
                        const pricing = child.pricing?.discount;
                        if (pricing) {
                            const sp = parseFloat(pricing.prim_price?.sp);
                            if (sp) price = sp;
                            const m = parseFloat(pricing.mrp);
                            if (m) mrp = m;
                        }
                    }
                } catch (e) {
                    // JSON parsing failed, fall through to title
                }
            }

            // FALLBACK: Extract from title tag
            if (!price) {
                const titleMatch = html.match(/<title[^>]*>(.*?)<\/title>/i);
                const pageTitle = titleMatch?.[1] || '';
                const nameMatch = pageTitle.match(/^Buy\s+(.+?)\s+Online/i);
                if (nameMatch) productName = nameMatch[1].trim();
                else productName = pageTitle.split(' - ')[0]?.trim() || pageTitle;

                const priceMatch = pageTitle.match(/Rs\s+([\d,.]+)/i);
                if (priceMatch) price = parseFloat(priceMatch[1].replace(/,/g, ''));
            }

            if (!price) {
                console.error(`[BigBasket] HTTP fallback could not extract price from ${url}`);
                return null;
            }

            console.log(`[BigBasket] Direct URL scraped (HTTP): "${productName}" => ₹${price} (MRP: ₹${mrp || 'N/A'})`);

            return {
                platform: 'bigbasket',
                product_name: productName,
                brand: this._extractBrand(productName),
                price, mrp,
                weight_qty: '',
                product_url: url,
                image_url: '',
                in_stock: 1,
            };
        } catch (err) {
            console.error(`[BigBasket] HTTP fallback error:`, err.message);
            return null;
        }
    }

    async searchProduct(searchTerm) {
        const results = [];
        try {
            const searchUrl = `${this.baseUrl}/ps/?q=${encodeURIComponent(searchTerm)}`;
            await this.page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
            await this._delay(3000);

            await this._waitForContent('[class*="product"], [class*="Product"], [class*="item"], li[class*="list"]', 8000);

            const products = await this.page.evaluate(() => {
                const items = [];
                const cards = document.querySelectorAll(
                    '[class*="ProductCard"], [class*="product-card"], [class*="SKUDeck"], li[class*="product"]'
                );

                cards.forEach((card, i) => {
                    if (i >= 5) return;

                    const nameEl = card.querySelector('[class*="product-name"], [class*="BrandName"], h3, a[class*="product"]');
                    const priceEl = card.querySelector('[class*="discounted-price"], [class*="selling-price"], [class*="Price"], span[class*="price"]');
                    const mrpEl = card.querySelector('[class*="mrp"], del, s, [class*="MRP"]');
                    const weightEl = card.querySelector('[class*="pack-desc"], [class*="weight"], [class*="PackSize"]');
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
                    platform: 'bigbasket',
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
            console.error(`[BigBasket] Error searching "${searchTerm}":`, err.message);
        }
        return results;
    }

    _extractBrand(name) {
        if (!name) return '';
        const knownBrands = [
            'Fortune', 'Daawat', 'India Gate', 'Charminar', 'Organic Tattva',
            'Aashirvaad', 'Nestlé', 'Nescafe', 'Vim', 'Dettol', 'Fiama',
            'Colgate', 'Tata', 'MDH', 'Everest', 'Patanjali', 'Catch', 'bb Royal',
        ];
        for (const brand of knownBrands) {
            if (name.toLowerCase().includes(brand.toLowerCase())) return brand;
        }
        return name.split(' ')[0] || '';
    }
}
