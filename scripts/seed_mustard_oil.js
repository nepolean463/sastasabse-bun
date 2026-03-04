import db from '../server/db.js';

const mustardOilUrls = [
    // BigBasket
    { platform: 'bigbasket', url: 'https://www.bigbasket.com/pd/276756/fortune-fortune-premium-kachi-ghani-pure-mustard-oil-1l-pet-bottle/?nc=cl-prod-list&t_pos_sec=1&t_pos_item=1&t_s=Premium+Kachi+Ghani+Pure+Mustard+Oil', variant_label: '1L PET Bottle' },
    { platform: 'bigbasket', url: 'https://www.bigbasket.com/pd/40051744/fortune-fortune-premium-kachi-ghani-pure-mustard-oil-1-l-pouch/?nc=cl-prod-list&t_pos_sec=1&t_pos_item=2&t_s=Premium+Kachi+Ghani+Pure+Mustard+Oil', variant_label: '1L Pouch' },

    // Flipkart
    { platform: 'flipkart', url: 'https://www.flipkart.com/fortune-premium-kachi-ghani-pure-mustard-oil-pet-bottle/p/itm0af4b553d6f2c?pid=EDOET83CVGZJEVB5&lid=LSTEDOET83CVGZJEVB5LBZ3RH&marketplace=HYPERLOCAL&shopId=del_084_wh_hl_01', variant_label: '1L PET Bottle' },
    { platform: 'flipkart', url: 'https://www.flipkart.com/fortune-premium-kachi-ghani-pure-mustard-oil-pouch/p/itm7dd1f6df1d042?pid=EDOET83CGGHPBAAV&lid=LSTEDOET83CGGHPBAAVWLH6VI&marketplace=HYPERLOCAL&shopId=del_084_wh_hl_01', variant_label: '1L Pouch' },

    // Zepto
    { platform: 'zepto', url: 'https://www.zepto.com/pn/fortune-kachi-ghani-mustard-oil-bottle/pvid/d442ea2f-fd6c-45c9-8a02-44b6c9e74361', variant_label: '1L Bottle' },
    { platform: 'zepto', url: 'https://www.zepto.com/pn/fortune-premium-kachi-ghani-pure-mustard-oil-pouch/pvid/942ea818-7b51-4d3b-8040-430fa8b4c48a', variant_label: '1L Pouch' },

    // Amazon
    { platform: 'amazon', url: 'https://www.amazon.in/Fortune-Kachi-Ghani-Pure-Mustard/dp/B0757631XR/ref=sr_1_6_in_f3_0o_fs?crid=3N29N7HPY2E48&dib=eyJ2IjoiMSJ9.aOeV7xgtzt0UXZXe-GfOneenCpsX5Di0PO7X9OQvoQZGUaHc4L82aKfHrOz1X9IWJj9t7ud2HDnZUt1N-B8-Zex4RLkSJe-OxlCo0-TSynAu4eDDT1POAZR1xY-fLdIS-lxI7HH-7kaTyu5aACJqA0eG8cZOXk6x7LjoBdZeuHUujLcMpAjom5T2V9K9pyxwuO5ZXHtQrYTwa1k6QbIrC9JS0jRSg1B5xzZ8Fyy8JEEDYjkmuKdNhSe9ezepgaQ1Rx40bSwW07ZiTg8Ip6qPcZ-PbVseS-F5j3LRWHNKwvg.D3ZzriXFqfBA_5aTB0vIGGgXzEYQCoIqabXIEeLvASU&dib_tag=se&keywords=fortune+mustard+oil+1+litre&nsdOptOutParam=true&qid=1772341123&sprefix=forutune+mustard+%2Caps%2C384&sr=8-6', variant_label: '1L PET Bottle' }
];

// Check if Mustard Oil exists, if not, create it
let product = db.prepare('SELECT * FROM products WHERE name LIKE ?').get('%Fortune%Mustard%Oil%');

if (!product) {
    console.log("Creating 'Fortune Kachi Ghani Pure Mustard Oil' product...");
    const result = db.prepare(
        'INSERT INTO products (name, search_terms, brand_preferences, category, target_price, quantity) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(
        'Fortune Kachi Ghani Pure Mustard Oil',
        'fortune mustard oil 1 litre',
        'Fortune',
        'oil',
        140, // rough target price
        '1 L'
    );
    product = db.prepare('SELECT * FROM products WHERE id = ?').get(result.lastInsertRowid);
} else {
    console.log(`Product already exists: ${product.name} (ID: ${product.id})`);
}

console.log(`Product ID is ${product.id}`);

// Setup URLs
const insertUrl = db.prepare('INSERT INTO product_urls (product_id, platform, url, variant_label) VALUES (?, ?, ?, ?)');
const deleteUrls = db.prepare('DELETE FROM product_urls WHERE product_id = ?');

const updateUrls = db.transaction(() => {
    deleteUrls.run(product.id);
    for (const u of mustardOilUrls) {
        insertUrl.run(product.id, u.platform, u.url, u.variant_label);
    }
});

updateUrls();

console.log(`Added ${mustardOilUrls.length} direct URLs for 'Fortune Kachi Ghani Pure Mustard Oil'.`);
