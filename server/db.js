import Database from 'better-sqlite3';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { mkdirSync } from 'fs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const dataDir = join(__dirname, '..', 'data');
mkdirSync(dataDir, { recursive: true });

const db = new Database(join(dataDir, 'sastasabse.db'));

// Enable WAL mode for better performance
db.pragma('journal_mode = WAL');

// Create tables
db.exec(`
  CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    search_terms TEXT NOT NULL,       -- comma-separated search keywords
    brand_preferences TEXT,            -- comma-separated preferred brands
    category TEXT DEFAULT 'grocery',
    target_price REAL,
    quantity TEXT DEFAULT '1',         -- e.g. "1kg", "1L", "1 pack"
    is_active INTEGER DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS price_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER NOT NULL,
    platform TEXT NOT NULL,            -- blinkit, zepto, bigbasket, flipkart, amazon
    product_name TEXT,                 -- exact name on platform
    brand TEXT,
    price REAL,                        -- can be NULL if in_stock=0
    mrp REAL,
    unit_price REAL,                   -- price per kg/L for comparison
    weight_qty TEXT,                   -- "1 kg", "500 ml" etc.
    in_stock INTEGER DEFAULT 1,
    product_url TEXT,
    variant_label TEXT DEFAULT '',     -- e.g. "24g", "45g", "1 kg" (crucial for Blinkit same-URL variants)
    image_url TEXT,
    scraped_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (product_id) REFERENCES products(id)
  );

  CREATE TABLE IF NOT EXISTS platform_fees (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    platform TEXT NOT NULL UNIQUE,
    delivery_fee REAL DEFAULT 0,
    platform_fee REAL DEFAULT 0,
    handling_fee REAL DEFAULT 0,
    free_delivery_threshold REAL,
    min_order REAL DEFAULT 0,
    surge_fee REAL DEFAULT 0,
    membership_name TEXT,
    membership_free_delivery_threshold REAL,
    updated_at TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER NOT NULL,
    target_price REAL NOT NULL,
    is_active INTEGER DEFAULT 1,
    last_triggered_at TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (product_id) REFERENCES products(id)
  );

  CREATE TABLE IF NOT EXISTS alert_matches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    alert_id INTEGER NOT NULL,
    platform TEXT NOT NULL,
    found_price REAL NOT NULL,
    product_url TEXT,
    matched_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (alert_id) REFERENCES alerts(id)
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS product_urls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER NOT NULL,
    platform TEXT NOT NULL,
    url TEXT NOT NULL,
    variant_label TEXT DEFAULT '',
    auto_click TEXT DEFAULT '',
    is_enabled INTEGER DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_price_product ON price_snapshots(product_id, platform);
  CREATE INDEX IF NOT EXISTS idx_price_time ON price_snapshots(scraped_at);
  CREATE INDEX IF NOT EXISTS idx_alerts_active ON alerts(is_active);
  CREATE INDEX IF NOT EXISTS idx_product_urls ON product_urls(product_id, platform);
`);

// Safe migration: add variant_label to existing databases
try {
  db.exec(`ALTER TABLE price_snapshots ADD COLUMN variant_label TEXT DEFAULT ''`);
  console.log('[DB] Migrated: added variant_label to price_snapshots');
} catch (e) {
  // Column already exists — safe to ignore
}

// Safe migration: remove NOT NULL from price column. SQLite requires recreating the table.
try {
  const tableInfo = db.prepare("PRAGMA table_info(price_snapshots)").all();
  const priceCol = tableInfo.find(c => c.name === 'price');
  if (priceCol && priceCol.notnull === 1) {
    db.transaction(() => {
      db.exec(`
                CREATE TABLE price_snapshots_new (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    product_id INTEGER NOT NULL,
                    platform TEXT NOT NULL,
                    product_name TEXT,
                    brand TEXT,
                    price REAL,
                    mrp REAL,
                    unit_price REAL,
                    weight_qty TEXT,
                    in_stock INTEGER DEFAULT 1,
                    product_url TEXT,
                    variant_label TEXT DEFAULT '',
                    image_url TEXT,
                    scraped_at TEXT DEFAULT (datetime('now')),
                    FOREIGN KEY (product_id) REFERENCES products(id)
                );
                INSERT INTO price_snapshots_new (
                    id, product_id, platform, product_name, brand, price, mrp, unit_price, 
                    weight_qty, in_stock, product_url, variant_label, image_url, scraped_at
                ) 
                SELECT 
                    id, product_id, platform, product_name, brand, price, mrp, unit_price, 
                    weight_qty, in_stock, product_url, variant_label, image_url, scraped_at 
                FROM price_snapshots;
                DROP TABLE price_snapshots;
                ALTER TABLE price_snapshots_new RENAME TO price_snapshots;
                CREATE INDEX idx_price_product ON price_snapshots(product_id, platform);
                CREATE INDEX idx_price_time ON price_snapshots(scraped_at);
            `);
    })();
    console.log('[DB] Migrated: removed NOT NULL from price_snapshots.price');
  }
} catch (e) {
  console.error('[DB] Migration error for price NOT NULL:', e.message);
}

// Seed default platform fees
const upsertFees = db.prepare(`
  INSERT OR REPLACE INTO platform_fees 
  (platform, delivery_fee, platform_fee, handling_fee, free_delivery_threshold, min_order, membership_name, membership_free_delivery_threshold)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`);

const defaultFees = [
  ['blinkit', 30, 3, 5, 99, 0, 'Blinkit Plus', 0],
  ['zepto', 25, 2, 0, 99, 0, 'Zepto Pass', 0],
  ['bigbasket', 30, 0, 0, 500, 200, 'BB Star', 200],
  ['flipkart', 25, 3, 0, 99, 0, null, null],
  ['amazon', 49, 0, 0, 199, 0, 'Amazon Prime', 0],
];

const seedFees = db.transaction(() => {
  for (const fee of defaultFees) {
    upsertFees.run(...fee);
  }
});
seedFees();

// Seed default shopping list
const countProducts = db.prepare('SELECT COUNT(*) as count FROM products').get();
if (countProducts.count === 0) {
  const insertProduct = db.prepare(`
    INSERT INTO products (name, search_terms, brand_preferences, category, target_price, quantity)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const defaultProducts = [
    ['Sonamasuri Brown Rice', 'sonamasuri brown rice organic', 'Organic Tattva', 'rice', 100, '1 kg'],
    ['Basmati Rice 5KG', 'basmati rice 5kg long grain', 'Daawat,Fortune,Charminar,India Gate', 'rice', null, '5 kg'],
    ['Mogra Rice', 'mogra rice medium grain basmati', 'Daawat Rozana,Fortune', 'rice', null, '1 kg'],
    ['Mustard Oil', 'fortune mustard oil 1 litre', 'Fortune', 'oil', 175, '1 L'],
    ['Soya Oil', 'fortune soya oil 1 litre refined', 'Fortune', 'oil', null, '1 L'],
    ['Coriander Leaves', 'fresh coriander leaves dhaniya', null, 'vegetables', null, '1 bunch'],
    ['Cumin Seeds', 'cumin seeds jeera whole', null, 'spices', null, '100 g'],
    ['Coriander Seeds', 'coriander seeds dhania whole', null, 'spices', null, '100 g'],
    ['Guntur Red Chillies', 'guntur red chilli stemless dry', null, 'spices', null, '100 g'],
    ['Turmeric Powder', 'turmeric powder haldi', null, 'spices', null, '100 g'],
    ['Gram Flour / Besan', 'gram flour besan', 'Fortune', 'flour', null, '1 kg'],
    ['Wheat Flour Atta', 'aashirvaad atta wheat flour 1kg', 'Aashirvaad', 'flour', null, '1 kg'],
    ['Coffee', 'nescafe classic coffee', 'Nestlé,Nescafe', 'beverages', null, '1 pack'],
    ['Dish Wash', 'vim dish wash liquid gel bar', 'Vim', 'cleaning', null, '1 pack'],
    ['Hand Wash', 'dettol hand wash liquid', 'Dettol,Fiama', 'personal care', null, '1 pack'],
    ['Toothbrush', 'colgate toothbrush', 'Colgate', 'personal care', null, '1 pack'],
    ['Toothpaste Charcoal', 'colgate charcoal toothpaste', 'Colgate', 'personal care', null, '1 pack'],
  ];

  const seedProducts = db.transaction(() => {
    for (const product of defaultProducts) {
      insertProduct.run(...product);
    }
  });
  seedProducts();
}

export default db;
