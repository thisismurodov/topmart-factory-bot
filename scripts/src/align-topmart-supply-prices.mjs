/**
 * One-off external Railway data correction. Default is read-only preview.
 * Run --apply --pricing-release-live ONLY after the markup code is published.
 * Keeps retail prices, inventory, costs, historical sales and debt unchanged.
 */
import pg from "pg";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const apply = process.argv.includes("--apply");
if (apply && !process.argv.includes("--pricing-release-live")) {
  throw new Error("Publish and verify the pricing release before applying.");
}
if (!process.env.RAILWAY_DATABASE_URL) throw new Error("Railway database is required");
const client = new pg.Client({
  connectionString: process.env.RAILWAY_DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});
await client.connect();
try {
  await client.query(apply ? "BEGIN" : "BEGIN READ ONLY");
  await client.query("SET LOCAL lock_timeout = '5s'");
  const config = await client.query(`
    SELECT c.central_warehouse_id, w.name, cu.name AS customer_name
    FROM distribution.topmart_config c
    JOIN warehouses w ON w.id=c.central_warehouse_id
    JOIN customers cu ON cu.id=c.customer_id WHERE c.id=1
  `);
  if (config.rows.length !== 1 || config.rows[0].name !== "C-03" ||
      config.rows[0].customer_name !== "Top Mart") throw new Error("Top Mart / C-03 identity mismatch");
  const warehouseId = config.rows[0].central_warehouse_id;
  if (apply) {
    // Serialize catalog writes and inventory changes during the small correction.
    await client.query(`LOCK TABLE products, distribution.mahsulotlar,
      inventory, product_price_tiers, distribution.topmart_external_purchase_receipts
      IN SHARE ROW EXCLUSIVE MODE`);
  }
  const { rows } = await client.query(`
    SELECT p.id, i.product AS name, p.sku, p.in_production, p.currency_type,
      p.default_sale_price AS old_price, d.id AS bot_id, d.narx AS retail_price,
      round(d.narx::numeric / 1.12, 2)::text AS supply_price,
      EXISTS (SELECT 1 FROM product_price_tiers t WHERE t.product_id=p.id) AS has_tiers,
      EXISTS (SELECT 1 FROM distribution.topmart_external_purchase_receipts r
              WHERE r.product_id=p.id) AS has_external_receipt
    FROM inventory i LEFT JOIN products p ON p.name=i.product
    LEFT JOIN distribution.mahsulotlar d ON d.sku=p.sku AND p.sku<>''
    WHERE i.warehouse_id=$1 AND (i.quantity>0 OR i.weight_kg>0)
    ORDER BY p.id
  `, [warehouseId]);
  const seen = new Set();
  const changes = [];
  for (const row of rows) {
    if (!row.id || !row.bot_id || seen.has(row.id)) throw new Error("Missing or duplicate catalog mapping");
    seen.add(row.id);
    if (!row.in_production) continue;
    if (row.has_external_receipt) throw new Error(`Product ${row.id} has conflicting production/external classification`);
    if (row.currency_type !== "UZS" || row.has_tiers || Number(row.retail_price) <= 0) {
      throw new Error(`Product ${row.id}: currency, tiers or price needs manual review`);
    }
    if (Number(row.old_price) === Number(row.supply_price)) continue; // already aligned
    if (Number(row.old_price) !== Number(row.retail_price)) {
      throw new Error(`Product ${row.id}: price changed since original retail baseline; stopping`);
    }
    changes.push(row);
  }
  console.log(JSON.stringify({
    mode: apply ? "apply" : "preview",
    stockedProducts: rows.length,
    externalUnchanged: rows.filter(r => !r.in_production).length,
    changes,
  }, null, 2));
  if (apply && changes.length) {
    const root = fileURLToPath(new URL("../../", import.meta.url));
    const backupDir = path.join(root, "backups");
    await fs.mkdir(backupDir, { recursive: true });
    const backupPath = path.join(backupDir, `topmart-supply-prices-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
    await fs.writeFile(backupPath, JSON.stringify({ warehouseId, rows, changes }, null, 2),
      { flag: "wx", mode: 0o600 });
    for (const row of changes) {
      const result = await client.query(`
        UPDATE products SET default_sale_price=$1::numeric
        WHERE id=$2 AND default_sale_price=$3::numeric RETURNING id
      `, [row.supply_price, row.id, row.old_price]);
      if (result.rowCount !== 1) throw new Error("Concurrent price change");
    }
    const check = await client.query(`
      SELECT p.id FROM products p JOIN distribution.mahsulotlar d ON d.sku=p.sku
      WHERE p.id=ANY($1::int[]) AND
        (p.default_sale_price<>round(d.narx::numeric/1.12,2) OR
         round(p.default_sale_price*1.12)<>d.narx)
    `, [changes.map(r => r.id)]);
    if (check.rowCount) throw new Error("Round-trip price verification failed");
    await client.query("COMMIT");
    console.log(`Committed ${changes.length} supply prices; backup: ${backupPath}`);
  } else {
    await client.query("ROLLBACK");
    console.log(apply ? "Already aligned; no changes." : "Preview only; no data changed.");
  }
} catch (error) {
  await client.query("ROLLBACK");
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
