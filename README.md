# 🛒 SastaSabse — Smart Grocery Savings

SastaSabse ("Cheapest of All") is a powerful, privacy-first local web application and Chrome Extension combo designed to track, compare, and alert you on grocery prices across India's top quick-commerce platforms.

Built with Vanilla JavaScript, **Bun**, SQLite, and a companion Chrome Extension, SastaSabse bypasses aggressive bot-protection and CAPTCHAs by leveraging your **active, authenticated browser sessions** to pull real-time, hyperlocal pricing.

---

## ✨ Features

- **Multi-Platform Scraping**: Supports Blinkit, Zepto, BigBasket, Amazon Fresh, and Flipkart Minutes.
- **Active-Session Bypassing**: The Chrome Extension scrapes directly from your open browser tabs, meaning if you are logged in and can see the price, SastaSabse can pull it. No proxies or complicated headless browser setups required.
- **Auto-Discovery Assistant**: Automatically search for missing product variants across all platforms with a single click, complete with keyword overrides and size hint boosting.
- **Cart Total Extraction**: Extracts actual delivery fees, platform fees, and handling charges directly from the checkout page to calculate the true cost of an order.
- **Optimal Split Engine**: Automatically calculates whether you save more money by buying everything from one platform or splitting your order across multiple platforms (factoring in platform-specific delivery fees).
- **Automated Price Alerts**: Set up background Cron jobs to monitor crucial items and receive notifications when prices drop below your target threshold.
- **Local & Private**: All your shopping lists, URLs, and price history are stored entirely locally in a lightweight SQLite database.

---

## 🏗️ Architecture Overview

The application is split into three main components that communicate with each other:

1. **The Web App (Frontend/UI):** A lightweight Vanilla HTML/CSS/JS frontend served via Vite. This is your command center for managing products, viewing price comparisons, and seeing optimal cart splits.
2. **The Backend Server (Bun + SQLite):** Handles database storage (CRUD operations for products, platform URLs, and price history logs). Also manages background Cron schedules for regular price checks. Runs natively on Bun for fast startup and built-in SQLite support.
3. **The Chrome Extension (The Scraper Engine):** The heart of SastaSabse. Because quick-commerce platforms heavily restrict automated API calls and headless browsers, the SastaSabse extension listens for scraping requests from the UI, silently opens background tabs in your existing browser window, extracts the live pricing data using DOM selectors, and returns the data to the backend.

---

## 🚀 Installation & Setup

### Prerequisites
- [Bun](https://bun.sh/) (v1.0 or higher) — install via `curl -fsSL https://bun.sh/install | bash`
- Google Chrome browser

### 1. Clone the Repository
```bash
git clone https://github.com/nepolean463/sastasabse-bun.git
cd sastasabse-bun
```

### 2. Install Dependencies
```bash
bun install
```

### 3. Load the Chrome Extension
1. Open Google Chrome and navigate to `chrome://extensions/`.
2. Enable **"Developer mode"** in the top right corner.
3. Click **"Load unpacked"** and select the `/extension` folder from your cloned `sastasabse-bun` directory.
4. Note: Leave the extension enabled; it must be running for the SastaSabse web app to scrape prices successfully.

### 4. Start the Application
```bash
bun dev
```
This command uses `concurrently` to start both the Bun backend server (`http://localhost:3000`) and the Vite frontend dev server (`http://localhost:5173`).

5. Open your browser and navigate to `http://localhost:5173`.

---

## 📖 How to Use

### Managing Products
1. Navigate to the **Shopping List** tab.
2. Add a new product (e.g., "Aashirvaad Atta 5kg").
3. Click the **"Links"** button to open the URL Management modal.
4. **Auto-Discover**: Click "Auto-Discover Missing Links" to have the extension automatically search and prepopulate the best matching product URLs for Blinkit, Zepto, etc. You can provide explicit "Size Hints" (e.g., "5kg") to ensure the auto-discover accurately picks the 5kg variant instead of the 1kg variant.
5. Check the boxes next to the URLs you want to actively track and save.

### Comparing Prices
1. In the top right corner of the header, click **"Compare Selected"**.
2. The SastaSabse Extension will rapidly open tabs in the background, extract the latest pricing and out-of-stock data for all active items, and close the tabs.
3. Navigate to the **Price Comparison** tab to view highlighting of the cheapest available single platforms.

---

## 🧩 Modifying Scraper Selectors

Quick-commerce DOM structures change frequently. If a platform stops updating prices, you may need to update the CSS selectors.

All extension scraping logic is located in `/extension/background.js` and `/extension/content.js`.
- **Search Logic**: Update the `extractSearchResults` function.
- **Cart/Fee Logic**: Update the `extractCartFees` function.
- **Price Scraping**: Update the platform-specific DOM data extraction inside `handleAddToCartRequest` (e.g., looking for `__NEXT_DATA__` for BigBasket or `.Price__...` classes for Blinkit).

---

## ⚠️ Notes & Current Limitations

- **Logged-In Sessions**: For the most accurate pricing (and to guarantee access to platforms like Zepto which require location/login), you should be logged into the respective quick-commerce websites in your regular Chrome window.
- **Zepto Cloudflare**: Zepto uses aggressive Cloudflare Turnstile bot protection. While the extension bypasses this 90% of the time by acting as a real user tab, rapid subsequent requests to Zepto may temporarily trigger a Turnstile block that requires manual user interaction to solve.
- **Flipkart Minutes**: Flipkart Minutes is highly dynamic and heavily relies on React Native Web. It is notoriously difficult to scrape reliably and may require constant selector maintenance.

---

## 🤝 Contributing

Contributions, issues, and feature requests are welcome!
Feel free to check the [issues page](https://github.com/nepolean463/sastasabse-bun/issues).

## 📝 License
MIT License.
