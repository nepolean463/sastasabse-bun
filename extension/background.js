chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.action === 'scrapeUrls') {
        handleScrapeRequest(message.payload).then(sendResponse);
        return true; // Indicates asynchronous response
    }
    if (message.action === 'addToCart') {
        handleAddToCartRequest(message.payload);
        sendResponse({ success: true });
        return true;
    }
    if (message.action === 'cartTotals') {
        scrapeCartPage(message.payload).then(sendResponse);
        return true;
    }
    if (message.action === 'discoverUrls') {
        handleDiscoverUrls(message.payload).then(sendResponse);
        return true;
    }
});

async function scrapeCartPage({ platform, cartUrl }) {
    return new Promise((resolve) => {
        let tabId = null;
        const timeout = setTimeout(() => {
            if (tabId) chrome.tabs.remove(tabId).catch(() => { });
            resolve({ platform, error: 'Cart page timed out after 35s' });
        }, 35000);

        chrome.tabs.create({ url: cartUrl, active: true }, (tab) => {
            tabId = tab.id;
            const onUpdated = (updatedId, changeInfo) => {
                if (updatedId !== tabId || changeInfo.status !== 'complete') return;
                chrome.tabs.onUpdated.removeListener(onUpdated);
                setTimeout(async () => {
                    try {
                        const [{ result }] = await chrome.scripting.executeScript({
                            target: { tabId },
                            func: extractCartFees,
                            args: [platform]
                        });
                        await chrome.tabs.remove(tabId).catch(() => { });
                        clearTimeout(timeout);
                        resolve({ platform, ...(result || { error: 'No fee data found in cart' }) });
                    } catch (e) {
                        await chrome.tabs.remove(tabId).catch(() => { });
                        clearTimeout(timeout);
                        resolve({ platform, error: e.message });
                    }
                }, 3000); // wait for cart JS to render
            };
            chrome.tabs.onUpdated.addListener(onUpdated);
        });
    });
}

function extractCartFees(platform) {
    function parseRs(text) {
        if (!text) return 0;
        const n = parseFloat(text.replace(/[^\d.]/g, ''));
        return isNaN(n) ? 0 : n;
    }
    function getText(selectors) {
        for (const s of selectors) {
            const el = document.querySelector(s);
            if (el) return el.textContent.trim();
        }
        return '';
    }

    // Platform-specific selectors for cart fee rows
    const deliverySelectors = {
        blinkit: ['[class*="DeliveryInfo"], [class*="delivery-info"], [data-testid="delivery-fee"]'],
        zepto: ['[data-testid="delivery-charge"], [class*="delivery"]'],
        bigbasket: ['.delivery-charge, [class*="delivery"]'],
        flipkart: ['[class*="deliveryTip"], ._2Trkaj'],
        amazon: ['#subtotals-marketplace-spp-label, .delivery-cost-label']
    };
    const platformFeeSelectors = {
        blinkit: ['[class*="platform-fee"], [data-testid="platform-fee"]'],
        zepto: ['[class*="platform-fee"]'],
        bigbasket: ['.platform-fee'],
        flipkart: ['[class*="PlatformFee"]'],
        amazon: []
    };
    const handlingSelectors = {
        blinkit: ['[class*="handling"], [data-testid="handling-charge"]'],
        zepto: ['[class*="handling"]'],
        bigbasket: ['.handling-fee'],
        flipkart: ['[class*="handlingFee"]'],
        amazon: []
    };

    // Try to find prices by scanning the cart page for ₹ values near fee keywords
    function findFeeInBody(keyword) {
        const els = document.body.querySelectorAll('*');
        for (const el of els) {
            if (el.children.length > 0) continue;
            const txt = el.textContent.trim().toLowerCase();
            if (txt.includes(keyword) && txt.includes('₹')) {
                const match = txt.match(/₹\s*([\d,.]+)/);
                if (match) return parseFloat(match[1].replace(/,/g, ''));
            }
        }
        return 0;
    }

    const delivery = parseRs(getText(deliverySelectors[platform] || [])) || findFeeInBody('delivery');
    const platformFee = parseRs(getText(platformFeeSelectors[platform] || [])) || findFeeInBody('platform fee');
    const handling = parseRs(getText(handlingSelectors[platform] || [])) || findFeeInBody('handling');

    return { delivery, platformFee, handling };
}


async function handleAddToCartRequest(payload) {
    const { platform, urls } = payload;

    for (const urlItem of urls) {
        // Normalize: frontend may send plain strings or objects with {url, auto_click}
        const url = typeof urlItem === 'string' ? urlItem : urlItem?.url;
        const auto_click = typeof urlItem === 'string' ? null : urlItem?.auto_click;

        if (!url || !url.startsWith('http')) {
            console.warn('[SastaSabse] Skipping invalid URL:', urlItem);
            continue;
        }

        console.log(`[SastaSabse] Opening tab for Add to Cart: ${url}`);

        await new Promise((resolve) => {
            chrome.tabs.create({ url, active: true }, (tab) => {
                const tabId = tab.id;

                const onTabUpdated = (updatedId, changeInfo) => {
                    if (updatedId !== tabId || changeInfo.status !== 'complete') return;
                    chrome.tabs.onUpdated.removeListener(onTabUpdated);

                    // Wait for SPA JS to render the page's interactive elements
                    setTimeout(async () => {
                        try {
                            // Step 1: Click variant pill if needed (e.g. Blinkit packet size)
                            if (auto_click) {
                                console.log(`[SastaSabse] Auto-clicking variant: "${auto_click}"`);
                                await chrome.scripting.executeScript({
                                    target: { tabId },
                                    func: clickVariantPill,
                                    args: [auto_click]
                                });
                                await new Promise(r => setTimeout(r, 1500));
                            }

                            // Step 2: Click the Add to Cart button
                            console.log(`[SastaSabse] Clicking Add to Cart on ${platform}...`);
                            const [result] = await chrome.scripting.executeScript({
                                target: { tabId },
                                func: clickAddToCartButton,
                                args: [platform]
                            });
                            console.log(`[SastaSabse] Add to Cart result:`, result?.result);
                        } catch (e) {
                            console.error('[SastaSabse] Could not add to cart:', e.message);
                        }
                        resolve();
                    }, 3000); // 3s for SPA to render after page complete
                };

                chrome.tabs.onUpdated.addListener(onTabUpdated);

                // Safety timeout: if page never fires 'complete' in 30s, proceed anyway
                setTimeout(() => {
                    chrome.tabs.onUpdated.removeListener(onTabUpdated);
                    resolve();
                }, 30000);
            });
        });

        // Small gap between opening multiple cart tabs so the browser doesn't throttle
        await new Promise(r => setTimeout(r, 800));
    }
}


function clickAddToCartButton(platform) {
    return new Promise((resolve) => {
        let attempts = 0;
        const maxAttempts = 20; // 10 seconds total (500ms intervals)

        /**
         * Platform-specific selectors tried FIRST.
         * Each platform uses different markup for their "Add to Cart" button.
         */
        const PLATFORM_SELECTORS = {
            blinkit: [
                'button[class*="AddToCart"]',
                'button[class*="add-to-cart"]',
                '[data-testid="add-to-cart"]',
                'button[class*="ProductCard"] .btn',
                // Blinkit product page main button (class varies)
                'button[class*="tw-"]:not([disabled])',
            ],
            zepto: [
                '[data-testid="add-to-cart"]',
                'button[class*="AddToCart"]',
                '[class*="add-to-cart"]',
                'button[class*="atc"]',
            ],
            bigbasket: [
                '[class*="AddToCart"]',
                'button[data-qa="add-to-cart"]',
                '.add-to-cart',
                'button[class*="add_to_cart"]',
                '[class*="addCartBtn"]',
            ],
            flipkart: [
                '[class*="GHOCS"]',   // Flipkart's obfuscated cart class
                'button[class*="cart"]',
                '._2KpZ6l',          // Add To Cart on FP
                '._3Gkdh3',          // Buy Now
                '[class*="VU-ZEz"]',
            ],
            amazon: [
                '#add-to-cart-button',
                '#submit.add-to-cart',
                '[name="submit.add-to-cart"]',
                '#addToCart .a-button-input',
                'input[aria-label="Add to Shopping Basket"]',
            ],
        };

        function tryClickElement(el) {
            if (!el) return false;
            const rect = el.getBoundingClientRect();
            if (rect.width === 0 || rect.height === 0) return false;

            // Full mouse event burst to penetrate React synthetic event handlers
            el.dispatchEvent(new MouseEvent('mouseenter', { view: window, bubbles: true }));
            el.dispatchEvent(new MouseEvent('mousedown', { view: window, bubbles: true, cancelable: true }));
            el.dispatchEvent(new MouseEvent('mouseup', { view: window, bubbles: true, cancelable: true }));
            el.dispatchEvent(new MouseEvent('click', { view: window, bubbles: true, cancelable: true }));
            el.click();

            // Highlight and log for debugging
            el.style.outline = '3px solid #10b981';
            el.style.boxShadow = '0 0 12px #10b981';
            console.log(`[SastaSabse] Cart button clicked:`, el.tagName, el.className, el.textContent.trim().slice(0, 40));
            return true;
        }

        const tryClick = () => {
            attempts++;

            // Layer 1: Try platform-specific CSS selectors
            const platformSelectors = PLATFORM_SELECTORS[platform] || [];
            for (const sel of platformSelectors) {
                try {
                    const el = document.querySelector(sel);
                    if (tryClickElement(el)) { resolve(true); return; }
                } catch (e) { /* invalid selector, skip */ }
            }

            // Layer 2: Text content scan — look for elements whose full trimmed text
            // is a recognised "add to cart" phrase (not inside a parent container)
            const addPhrases = ['add', 'add to cart', 'add to basket', 'add to bag', 'buy now'];
            const tags = ['button', 'input', 'div', 'span', 'a'];
            for (const tag of tags) {
                for (const el of document.querySelectorAll(tag)) {
                    const raw = (el.innerText || el.value || el.textContent || '').trim().toLowerCase();
                    const cleaned = raw.replace(/\s+/g, ' ');
                    if (addPhrases.some(p => cleaned === p || cleaned.startsWith(p))) {
                        if (tryClickElement(el)) { resolve(true); return; }
                    }
                }
            }

            // Layer 3: Retry until maxAttempts  
            if (attempts < maxAttempts) {
                setTimeout(tryClick, 500);
            } else {
                console.warn(`[SastaSabse] Could not find Add to Cart button on ${platform} after 10 seconds.`);
                resolve(false);
            }
        };

        tryClick();
    });
}

async function handleScrapeRequest(payload) {
    const { products, platforms, locationInfo } = payload;
    const results = [];
    const debugLogs = [];
    // Cookie injection removed; relying purely on active tab session

    for (const product of products) {
        const productPromises = [];
        for (const platform of platforms) {
            const platformUrls = product.directUrls?.filter(u => u.platform === platform) || [];
            for (const urlObj of platformUrls) {
                if (urlObj && urlObj.url) {
                    const promise = (async () => {
                        try {
                            console.log(`Scraping ${platform} variant for ${product.name}...`);
                            const scrapedData = await scrapeSingleUrl(platform, urlObj);
                            if (scrapedData && scrapedData.price) {
                                results.push({
                                    product_id: product.id,
                                    platform: platform,
                                    variant_label: urlObj.variant_label || '',
                                    ...scrapedData
                                });
                            } else {
                                debugLogs.push({ url: urlObj.url, platform, error: scrapedData?.error || 'No price found', rawText: scrapedData?.rawText });
                            }
                        } catch (err) {
                            console.error(`Error scraping ${urlObj.url}:`, err);
                            debugLogs.push({ url: urlObj.url, error: err.message });
                        }
                    })();
                    productPromises.push(promise);
                }
            }
        }
        // Await all platform tabs for THIS product to complete before moving to the next product
        // This limits the number of concurrently opened tabs to ~5 across the browser.
        await Promise.all(productPromises);
    }
    console.log(`Scraping complete. Found ${results.length} results.`);
    return { success: true, results, debugLogs };
}

async function scrapeSingleUrl(platform, urlObj) {
    const { url, auto_click } = urlObj;
    return new Promise((resolve) => {
        let tabIdToClose = null;
        let injectionDone = false;

        const timeoutId = setTimeout(() => {
            console.warn(`Scrape timed out for ${url}`);
            if (tabIdToClose) chrome.tabs.remove(tabIdToClose).catch(() => { });
            resolve({ error: 'Background tab timeout after 35s' });
        }, 35000); // 35 seconds max per tab

        async function runInjection(tabId) {
            if (injectionDone) return;
            injectionDone = true;
            // Extra wait for SPA JavaScript to render data into the DOM after page load event
            const spaDelay = platform === 'zepto' ? 4000 : 3000;
            console.log(`[SastaSabse] Tab ${tabId} complete. Waiting ${spaDelay}ms for SPA rendering...`);
            await new Promise(r => setTimeout(r, spaDelay));

            try {
                // 1. If an auto_click string exists for this variant, physically click it on the DOM first
                if (auto_click) {
                    try {
                        console.log(`[SastaSabse] Targeting Auto-Click Pill: "${auto_click}"`);
                        await chrome.scripting.executeScript({
                            target: { tabId },
                            func: clickVariantPill,
                            args: [auto_click]
                        });
                        // Wait 2.5s for React to re-render the price after variant switch
                        await new Promise(r => setTimeout(r, 2500));
                    } catch (e) { console.error("Auto-click failed:", e); }
                }

                // 2. Extract Data
                console.log(`[SastaSabse] Injecting price extractor into tab ${tabId} for ${platform}...`);
                const [{ result }] = await chrome.scripting.executeScript({
                    target: { tabId },
                    func: extractPriceData,
                    args: [platform, auto_click]
                });

                // Close the tab
                await chrome.tabs.remove(tabId).catch(e => console.error("Error closing tab", e));
                tabIdToClose = null;

                clearTimeout(timeoutId);
                if (result) {
                    console.log(`[SastaSabse] Got price from ${platform}:`, result);
                    result.product_url = url;
                    resolve(result);
                } else {
                    resolve({ error: 'executeScript returned null result' });
                }
            } catch (err) {
                console.error(`Script injection failed for ${platform}:`, err);
                if (tabId) await chrome.tabs.remove(tabId).catch(e => { });
                tabIdToClose = null;
                clearTimeout(timeoutId);
                resolve({ error: 'Script injection failed: ' + err.message });
            }
        }

        // Open a new tab in the foreground to prevent Chrome background throttling
        chrome.tabs.create({ url, active: true }, (tab) => {
            tabIdToClose = tab.id;

            // Force the window to the absolute foreground
            chrome.windows.update(tab.windowId, { focused: true });

            // Listen for tab completion instead of using a fixed timer
            const onTabUpdated = (updatedTabId, changeInfo) => {
                if (updatedTabId === tabIdToClose && changeInfo.status === 'complete') {
                    chrome.tabs.onUpdated.removeListener(onTabUpdated);
                    runInjection(tabIdToClose);
                }
            };
            chrome.tabs.onUpdated.addListener(onTabUpdated);
        });
    });
}

function clickVariantPill(autoClickText) {
    if (!autoClickText) return false;

    // Normalize: lowercase, collapse all whitespace
    function norm(s) { return (s || '').toLowerCase().replace(/\s+/g, ' ').trim(); }
    const target = norm(autoClickText);
    const targetNoSpace = target.replace(/\s/g, '');

    // Layer 1 — Blinkit-specific variant pill selectors (most reliable)
    const blinkitSelectors = [
        '[class*="VariantItem"]',
        '[class*="variant-item"]',
        '[class*="variant-pill"]',
        '[class*="product-variant"]',
        // Blinkit uses tw- Tailwind classes on pill containers
        'div[class*="tw-cursor-pointer"]',
        'div[class*="tw-rounded"][class*="tw-border"]',
    ];
    for (const sel of blinkitSelectors) {
        for (const el of document.querySelectorAll(sel)) {
            if (el.children.length > 3) continue; // skip large containers
            const text = norm(el.innerText || el.textContent || '');
            const textNoSpace = text.replace(/\s/g, '');
            // Match if: exact, contains, or the numbers match (e.g. "24g" vs "24 g")
            if (text === target || textNoSpace === targetNoSpace ||
                text.includes(target) || target.includes(text)) {
                const rect = el.getBoundingClientRect();
                if (rect.width > 0 && rect.height > 0) {
                    el.scrollIntoView({ behavior: 'instant', block: 'center' });
                    el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
                    el.dispatchEvent(new MouseEvent('mousedown', { view: window, bubbles: true, cancelable: true }));
                    el.dispatchEvent(new MouseEvent('mouseup', { view: window, bubbles: true, cancelable: true }));
                    el.dispatchEvent(new MouseEvent('click', { view: window, bubbles: true, cancelable: true }));
                    el.click();
                    el.style.outline = '3px solid #f59e0b';
                    console.log(`[SastaSabse] Variant pill clicked (selector: ${sel}): "${text}"`);
                    return true;
                }
            }
        }
    }

    // Layer 2 — Generic text scan across common tags
    for (const tag of ['button', 'div', 'span', 'li', 'a']) {
        for (const el of document.querySelectorAll(tag)) {
            if (el.children.length > 3) continue;
            const text = norm(el.innerText || el.textContent || '');
            const textNoSpace = text.replace(/\s/g, '');

            // Match if: exact, starts with, or includes the target. 
            // This is crucial for BB where the pill says "90 g \n rs 342..."
            if (text === target || textNoSpace === targetNoSpace ||
                text.startsWith(target) || textNoSpace.startsWith(targetNoSpace) ||
                (text.includes(target) && text.length < 100)) {

                const rect = el.getBoundingClientRect();
                // Safety check: variant pills are usually small. Don't click massive container divs.
                if (rect.width > 0 && rect.height > 0 && rect.width < 400 && rect.height < 200) {
                    el.scrollIntoView({ behavior: 'instant', block: 'center' });
                    el.dispatchEvent(new MouseEvent('mousedown', { view: window, bubbles: true, cancelable: true }));
                    el.dispatchEvent(new MouseEvent('mouseup', { view: window, bubbles: true, cancelable: true }));
                    el.dispatchEvent(new MouseEvent('click', { view: window, bubbles: true, cancelable: true }));
                    el.click();
                    el.style.outline = '3px solid #f59e0b';
                    console.log(`[SastaSabse] Variant pill clicked (generic tag ${tag}): "${text}"`);
                    return true;
                }
            }
        }
    }

    console.warn(`[SastaSabse] Variant pill NOT found for: "${autoClickText}"`);
    return false;
}


// This function is executed IN THE CONTEXT OF THE TARGET GROCERY PAGE
function extractPriceData(platform, targetVariantLabel = null) {
    return new Promise((resolve) => {
        function getText(selectors) {
            for (const sel of selectors) {
                const els = document.querySelectorAll(sel);
                for (const el of els) {
                    const text = el.textContent.trim();
                    if (text && text.length > 0 && text.length < 50) return text;
                }
            }
            return '';
        }

        function parsePrice(priceStr) {
            if (!priceStr) return null;
            const cleaned = priceStr.replace(/[^\d.]/g, '');
            const price = parseFloat(cleaned);
            return isNaN(price) ? null : price;
        }

        const priceSelectors = [
            // Bigbasket Specific
            '[class*="Pricing___StyledDiv"]',
            // Blinkit
            'div.tw-text-400.tw-font-bold', 'div.tw-text-300.tw-font-extrabold',
            // Flipkart
            'div.Nx9bqj', 'div.hl05eU', 'div._30jeq3', 'span._30jeq3',
            // Amazon
            '.a-price .a-price-whole',
            // Zepto
            '[data-testid="product-card-price"]', '[data-testid="product-price"]', 'h4.typography-h4',
            // Generic
            '[data-testid="product-price"]', '.a-price-whole', 'div.Nx9bqj.Crvs11',
            '[class*="selling-price"]', '[class*="sellingPrice"]', '[class*="sale-price"]',
            '[class*="offer-price"]', '[class*="special-price"]', '[class*="discounted"]',
            '[class*="Nx9bqj"]', '[class*="price"]', '[class*="Price"]',
            'td.a-span12.a-color-price'
        ];

        const mrpSelectors = [
            // Blinkit
            'div.tw-text-300.tw-line-through', 'span.tw-line-through', 'div.tw-text-300.tw-font-medium',
            // Flipkart
            'div.yRaY8j', 'div._3I9_wc',
            // Amazon
            '.a-price[data-a-strike="true"] .a-offscreen', '.a-text-price .a-offscreen',
            // Zepto
            '[data-testid="product-card-mrp"]', '[data-testid="product-mrp"]',
            // Generic
            '.a-text-price span[aria-hidden="true"]',
            '[class*="mrp"]', '[class*="MRP"]', '[class*="original-price"]',
            '[class*="strike"]', 'del', 's'
        ];

        const nameSelectors = [
            'h1', 'span.VU-ZEz', '[class*="B_NuCI"]', '[class*="_35KyD6"]', 'h2 a span', '.a-text-normal',
            '[data-testid="product-name"]', 'h1[class*="typography-h1"]',
            '[class*="product-name"]', '[class*="ProductName"]',
            '[class*="product-title"]', '[class*="ProductTitle"]',
            'h1[class*="title"]', '[class*="name"]', '#productTitle'
        ];

        const weightSelectors = [
            '[class*="Product__UpdatedSizeText"]', '[class*="NqpwHC"]', '[class*="_2kHMtA"]',
            '#variation_size_name .a-size-base',
            '[data-testid="product-weight"]', 'h5[class*="typography-h5"]',
            '[class*="variant"]', '[class*="weight"]', '[class*="size"]',
            '[class*="quantity"]', '[class*="pack-size"]'
        ];

        let maxAttempts = 30; // 15 seconds total (500ms * 30)
        let attempts = 0;
        let lastRawPrice = null;

        function checkPrice() {
            attempts++;

            let rawPrice = getText(priceSelectors);

            // Special Amazon price fraction logic
            if (rawPrice && document.querySelector('.a-price-whole')) {
                const fractionEl = document.querySelector('.a-price-fraction');
                if (fractionEl && !rawPrice.includes('.')) {
                    rawPrice += '.' + fractionEl.textContent.trim();
                }
            }

            // Fallback price extraction from document text if selectors fail
            if (!rawPrice) {
                // Blinkit/Zepto fallback: check title
                if (platform === 'blinkit' || platform === 'zepto') {
                    const titleMatch = document.title.match(/₹([\d,.]+)/);
                    if (titleMatch) rawPrice = titleMatch[1];
                }
                const bodyMatches = document.body ? document.body.innerText.match(/₹[\d,.]+/g) : null;
                if (!rawPrice && bodyMatches && bodyMatches.length > 0) {
                    rawPrice = bodyMatches[0]; // fallback to first price found anywhere
                }
            }

            // --- NEW: Out of Stock Detection ---
            const outOfStockKeywords = ['currently unavailable', 'out of stock', 'sold out', 'unavailable'];
            const pageText = (document.body ? document.body.innerText : '').toLowerCase();
            const isOutOfStock = outOfStockKeywords.some(kw => pageText.includes(kw));

            // Amazon specific OOS check (often in a specific div)
            const amzOos = document.querySelector('#availability span');
            const isAmzOos = amzOos && amzOos.textContent.toLowerCase().includes('currently unavailable');

            if (isOutOfStock || isAmzOos) {
                let productName = getText(nameSelectors);
                if (!productName) productName = document.title.split('-')[0].split(' Price')[0].trim();

                return resolve({
                    product_name: productName || 'Unknown Product',
                    price: null, // No price when OOS
                    mrp: null,
                    weight_qty: getText(weightSelectors),
                    in_stock: 0  // Mark as out of stock!
                });
            }

            if (rawPrice) lastRawPrice = rawPrice;
            const price = parsePrice(rawPrice);

            if (price) {
                let productName = getText(nameSelectors);
                if (!productName) {
                    productName = document.title.split('-')[0].split(' Price')[0].trim();
                }

                resolve({
                    product_name: productName,
                    price: price,
                    mrp: parsePrice(getText(mrpSelectors)),
                    weight_qty: getText(weightSelectors),
                    in_stock: 1
                });
            } else if (attempts >= maxAttempts) {
                const htmlLen = document.body ? document.body.innerHTML.length : 0;
                resolve({
                    error: `Max attempts reached. Title: ${document.title} | HTML Length: ${htmlLen}`,
                    rawText: lastRawPrice
                });
            } else {
                setTimeout(checkPrice, 500);
            }
        }

        // --- Fast-path extraction for BigBasket using its local Next.js store ---
        if (platform === 'bigbasket') {
            const nextDataScript = document.getElementById('__NEXT_DATA__');
            if (nextDataScript) {
                try {
                    const json = JSON.parse(nextDataScript.textContent);
                    const children = json?.props?.pageProps?.productDetails?.children || [];

                    if (children.length > 0) {
                        let targetChild = children[0]; // Default to first

                        // 1. If we have a target variant from auto_click, match it exactly against the Next.js data!
                        // This bypasses any UI rendering delays.
                        if (targetVariantLabel) {
                            const normTarget = targetVariantLabel.toLowerCase().replace(/\s+/g, '');
                            const matchedChild = children.find(c => {
                                const wStr = (c.w || '').toLowerCase().replace(/\s+/g, '');
                                const descStr = (c.desc || '').toLowerCase().replace(/\s+/g, '');
                                return wStr.includes(normTarget) || normTarget.includes(wStr) ||
                                    descStr.includes(normTarget) || normTarget.includes(descStr);
                            });
                            if (matchedChild) targetChild = matchedChild;
                        } else {
                            // 2. Fallback to DOM visual detection if no auto_click was provided
                            const activePills = document.querySelectorAll('div[class*="cursor-pointer"]');
                            const validWeights = children.map(c => (c.w || '').toLowerCase().replace(/\s+/g, ''));

                            const activePill = Array.from(activePills).find(el => {
                                if (!el.innerText || el.innerText.trim().length === 0 || el.querySelector('svg') === null) return false;

                                const text = el.innerText.toLowerCase().replace(/\s+/g, '');
                                return validWeights.some(w => w.length > 0 && text.includes(w));
                            });

                            if (activePill) {
                                const activeText = activePill.innerText.toLowerCase().replace(/\s+/g, '');
                                const matchedChild = children.find(c => {
                                    const wStr = (c.w || '').toLowerCase().replace(/\\s+/g, '');
                                    return activeText.includes(wStr);
                                });
                                if (matchedChild) targetChild = matchedChild;
                            }
                        }

                        if (targetChild && targetChild.pricing && targetChild.pricing.discount) {
                            const sp = parseFloat(targetChild.pricing.discount.prim_price?.sp);
                            const mrp = parseFloat(targetChild.pricing.discount.mrp);
                            if (!isNaN(sp)) {
                                resolve({
                                    product_name: `${targetChild.brand?.name || ''} ${targetChild.desc || ''}`.trim(),
                                    price: sp,
                                    mrp: isNaN(mrp) ? null : mrp,
                                    weight_qty: targetChild.w || '',
                                    in_stock: 1
                                });
                                return; // Stop here, skip checkPrice polling
                            }
                        }
                    }
                } catch (e) {
                    console.error("BigBasket NEXT_DATA parse error in extension", e);
                }
            }
        }

        checkPrice();
    });
}

// ─── SEARCH & DISCOVER ──────────────────────────────────────────────────────

async function handleDiscoverUrls(payload) {
    const { product_id, product_name, search_terms, brand_preferences, platforms, keyword_override, size_hint } = payload;
    const discovered = [];

    const searchCores = {
        blinkit: { urlMode: 'query', path: 'https://blinkit.com/s/?q=' },
        zepto: { urlMode: 'query', path: 'https://www.zeptonow.com/search?query=' },
        bigbasket: { urlMode: 'query', path: 'https://www.bigbasket.com/ps/?q=' },
        flipkart: { urlMode: 'query', path: 'https://www.flipkart.com/search?q=' },
        amazon: { urlMode: 'query', path: 'https://www.amazon.in/s?k=' },
    };

    console.log(`[SastaSabse] Starting auto-discover for: "${product_name}" on [${platforms.join(',')}]`);

    // Use the keyword override if provided, otherwise fallback to the primary search term
    const primaryTerm = keyword_override ? keyword_override.trim() : search_terms.split(',')[0].trim();
    if (!primaryTerm) return { discovered: [] };

    // Run sequentially to completely avoid throttling and tab spam
    for (const platform of platforms) {
        if (!searchCores[platform]) continue;

        const searchUrl = searchCores[platform].path + encodeURIComponent(primaryTerm);
        console.log(`[SastaSabse] Searching ${platform}: ${searchUrl}`);

        try {
            const result = await new Promise((resolve) => {
                let tabId = null;
                const timeoutId = setTimeout(() => {
                    if (tabId) chrome.tabs.remove(tabId).catch(() => { });
                    resolve(null);
                }, 15000); // 15 seconds max per platform search

                chrome.tabs.create({ url: searchUrl, active: false }, (tab) => {
                    tabId = tab.id;
                    const onUpdated = (updatedId, changeInfo) => {
                        if (updatedId !== tabId || changeInfo.status !== 'complete') return;
                        chrome.tabs.onUpdated.removeListener(onUpdated);

                        // Give it 3.5 seconds to render search results (Single Page Apps)
                        setTimeout(async () => {
                            try {
                                const [{ result }] = await chrome.scripting.executeScript({
                                    target: { tabId },
                                    func: extractSearchResults,
                                    args: [platform, primaryTerm, brand_preferences, size_hint]
                                });
                                await chrome.tabs.remove(tabId).catch(() => { });
                                clearTimeout(timeoutId);
                                resolve(result); // result is the best matching single product object
                            } catch (e) {
                                console.error(`[SastaSabse] Extract script failed for ${platform}:`, e);
                                await chrome.tabs.remove(tabId).catch(() => { });
                                clearTimeout(timeoutId);
                                resolve(null);
                            }
                        }, 3500);
                    };
                    chrome.tabs.onUpdated.addListener(onUpdated);
                });
            });

            if (result && result.url) {
                discovered.push({
                    platform,
                    url: result.url,
                    variant_label: result.weight_qty || '',
                    price: result.price,
                });
            }
        } catch (err) {
            console.error(`[SastaSabse] Core search error for ${platform}:`, err);
        }

        // Wait 1 second between tabs to be extremely safe
        await new Promise(r => setTimeout(r, 1000));
    }

    console.log(`[SastaSabse] Auto-discover complete. Found ${discovered.length} links.`);
    return { discovered };
}

function extractSearchResults(platform, primarySearchTerm, brandPrefsStr, sizeHintStr) {
    const items = [];
    const brandPrefs = (brandPrefsStr || '').split(',').map(t => t.trim().toLowerCase()).filter(Boolean);
    const sizeHint = (sizeHintStr || '').trim().toLowerCase();

    function parseRs(str) {
        if (!str) return null;
        let match = str.match(/(?:Rs\.?|₹)\s*([\d,.]+)/i);
        if (!match) {
            match = str.match(/^"?([\d,.]+)"?$/);
        }
        if (!match) return null;
        const num = parseFloat(match[1].replace(/,/g, ''));
        return isNaN(num) ? null : num;
    }

    try {
        let cards = [];
        if (platform === 'blinkit') cards = document.querySelectorAll('[class*="Product__UpdatedPlpProductContainer"], [class*="plp-product"]');
        if (platform === 'zepto') cards = document.querySelectorAll('[class*="ProductCard"], [class*="product-card"], a[href*="/product"]');
        if (platform === 'bigbasket') cards = document.querySelectorAll('div[class*="SKUDeck"], div.item');
        if (platform === 'amazon') cards = document.querySelectorAll('div[data-component-type="s-search-result"]');
        if (platform === 'flipkart') cards = document.querySelectorAll('div[data-id], a[href*="/p/"]');

        if (cards.length === 0) {
            cards = document.querySelectorAll('a[href*="/product"], a[href*="/p/"], a[href*="/dp/"]');
        }

        const maxCards = Math.min(cards.length, 6);
        for (let i = 0; i < maxCards; i++) {
            const card = cards[i];

            let aTag = card.tagName === 'A' ? card : card.querySelector('a[href]');
            if (!aTag) continue;
            let url = aTag.href;
            if (url.startsWith('/')) url = window.location.origin + url;

            let nameTag = card.querySelector('h2, h3, h4, [class*="name"], [class*="title"], [class*="Title"]');
            let name = nameTag ? nameTag.textContent.trim() : '';
            if (!name) name = aTag.textContent.trim().split('\n')[0] || '';

            let priceText = '';
            for (const el of card.querySelectorAll('span, div')) {
                const txt = el.textContent.trim();
                if (platform === 'amazon' && el.classList.contains('a-price-whole')) { priceText = txt; break; }
                if (platform === 'blinkit' && (el.className.includes('Price') || txt.includes('₹'))) { priceText = txt; break; }
                if (platform === 'bigbasket' && txt.includes('₹') && txt.length < 15) { priceText = txt; break; }
                if ((txt.includes('₹') || txt.includes('Rs')) && txt.length < 20) {
                    priceText = txt; break;
                }
            }

            let weight = '';
            for (const el of card.querySelectorAll('span, div')) {
                const txt = el.textContent.trim().toLowerCase();
                if ((txt.includes(' ml') || txt.includes(' l') || txt.includes(' kg') || txt.includes(' g') || txt.includes('pc') || txt.includes('pack')) && txt.length < 20 && !txt.includes('₹')) {
                    weight = el.textContent.trim();
                    break;
                }
            }

            const price = parseRs(priceText);
            if (name && url && price !== null) {
                items.push({ name, url, price, weight_qty: weight });
            }
        }

        if (items.length === 0) return null;

        // SCORING ENGINE
        const coreTokens = (primarySearchTerm || '').split(' ').filter(token => token.length > 2).map(t => t.toLowerCase());
        let bestMatch = null;
        let highestScore = -1;

        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            let score = 0;
            const nameLower = item.name.toLowerCase();
            const weightLower = (item.weight_qty || '').toLowerCase();

            // Core token match (filtering irrelevant results)
            let hasCore = false;
            for (const token of coreTokens) {
                if (nameLower.includes(token)) hasCore = true;
            }
            if (!hasCore && coreTokens.length > 0) continue;

            // Massive boost for exact Variant/Size Hint match (+100)
            if (sizeHint) {
                // Remove spaces to handle "1 L" vs "1L"
                const normName = nameLower.replace(/\s+/g, '');
                const normWeight = weightLower.replace(/\s+/g, '');
                const normHint = sizeHint.replace(/\s+/g, '');

                if (normName.includes(normHint) || normWeight.includes(normHint)) {
                    score += 100;
                }
            }

            // Brand scoring
            if (brandPrefs.length > 0) {
                for (const brand of brandPrefs) {
                    if (nameLower.includes(brand)) {
                        score += 50;
                        break;
                    }
                }
            }

            // Name proximity scoring
            for (const token of coreTokens) {
                if (nameLower.includes(token)) score += 20;
            }

            // Favor items with detected weights
            if (item.weight_qty) score += 5;

            // Position advantage (higher up = more relevant)
            score += (10 - i);

            if (score > highestScore) {
                highestScore = score;
                bestMatch = item;
            }
        }

        return bestMatch || items[0]; // fallback to #1 result

    } catch (e) {
        return null;
    }
}
