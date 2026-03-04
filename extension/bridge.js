// This script runs on localhost to bridge the SastaSabse UI with the extension

console.log("SastaSabse Bridge activated!");

// Let the web app know the extension is installed
window.postMessage({ type: 'SASTASABSE_EXTENSION_READY' }, '*');

// Listen for messages from the web app
window.addEventListener('message', (event) => {
    // Only accept messages from same window
    if (event.source !== window) return;

    const data = event.data;
    if (data && data.type === 'SASTASABSE_EXTENSION_PING') {
        console.log("Bridge received ping from web app, responding with READY...");
        window.postMessage({ type: 'SASTASABSE_EXTENSION_READY' }, '*');
    }
    if (data && data.type === 'SASTASABSE_SCRAPE_REQUEST') {
        console.log("Bridge received scrape request from web app:", data);

        // Forward to background script
        chrome.runtime.sendMessage(
            { action: 'scrapeUrls', payload: data.payload },
            (response) => {
                // Send response back to web app
                window.postMessage({
                    type: 'SASTASABSE_SCRAPE_RESPONSE',
                    payload: response
                }, '*');
            }
        );
    }

    if (data && data.type === 'SASTASABSE_ADD_TO_CART_REQUEST') {
        console.log("Bridge received add to cart request:", data);
        chrome.runtime.sendMessage({ action: 'addToCart', payload: data.payload });
    }

    if (data && data.type === 'SASTASABSE_CART_TOTALS_REQUEST') {
        console.log("Bridge received cart totals request:", data);
        chrome.runtime.sendMessage(
            { action: 'cartTotals', payload: data.payload },
            (response) => {
                window.postMessage({
                    type: 'SASTASABSE_CART_TOTALS_RESPONSE',
                    payload: response
                }, '*');
            }
        );
    }

    if (data && data.type === 'SASTASABSE_DISCOVER_REQUEST') {
        console.log("Bridge received discover URLs request:", data);
        chrome.runtime.sendMessage(
            { action: 'discoverUrls', payload: data.payload },
            (response) => {
                window.postMessage({
                    type: 'SASTASABSE_DISCOVER_RESPONSE',
                    payload: response
                }, '*');
            }
        );
    }
});
