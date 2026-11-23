import { Router } from "express";
import { pool } from "@workspace/db";
import { UpdateDistributionPricingBody, GetDistributionPricingResponse, UpdateDistributionBotVisibilityBody } from "@workspace/api-zod";
import { getUsdToUzsRate } from "../lib/exchangeRate";
import { latestPurchaseJoin, resolveSupplyPrice } from "../lib/distributionSupplyPrice";

const router = Router();

router.get("/distribution/pricing", async (_req, res): Promise<void> => {
  const { rows } = await pool.query(`
    SELECT p.id,p.name,p.sku,p.unit_type,p.currency_type,p.in_production,
           p.default_sale_price,p.topmart_supply_price,p.cost_price,receipt.unit_cost,
           p.topmart_markup_percent,m.narx,p.topmart_bot_visible
    FROM products p JOIN distribution.mahsulotlar m ON m.sku=p.sku
    ${latestPurchaseJoin}
    WHERE p.sku<>'' AND p.active AND p.in_sales AND m.faol=1 ORDER BY p.name`);
  res.json(GetDistributionPricingResponse.parse(rows.map(r => ({
    id: r.id, name: r.name, sku: r.sku, unit: r.unit_type,
    currency: r.currency_type, production: r.in_production,
    botVisible: r.topmart_bot_visible,
    supplyPrice: resolveSupplyPrice(r, r.unit_cost),
    lastPurchaseUnitCost: r.unit_cost == null ? null : Number(r.unit_cost),
    supplySource: r.in_production ? "diyor" : r.topmart_supply_price != null ? "manual"
      : r.currency_type === "UZS" && r.unit_cost != null ? "receipt" : Number(r.cost_price) > 0 ? "profile" : "unset",
    retailPrice: Number(r.narx),
    markupPercent: r.topmart_markup_percent == null ? null : Number(r.topmart_markup_percent),
  }))));
});

router.put("/distribution/pricing/:id/bot-visibility", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  const body = UpdateDistributionBotVisibilityBody.safeParse(req.body);
  if (!Number.isSafeInteger(id) || id <= 0 || !body.success) {
    res.status(400).json({ error: "Ko‘rsatish belgisi noto‘g‘ri." }); return;
  }
  const { rows: roles } = await pool.query("SELECT role FROM admin_users WHERE id=$1", [req.userId]);
  if (roles[0]?.role !== "admin") {
    res.status(403).json({ error: "Faqat administrator o‘zgartira oladi." }); return;
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      "SELECT topmart_bot_visible FROM products WHERE id=$1 AND active FOR UPDATE", [id]);
    if (!rows.length) {
      await client.query("ROLLBACK"); res.status(404).json({ error: "Mahsulot topilmadi." }); return;
    }
    if (rows[0].topmart_bot_visible !== body.data.expectedVisible) {
      await client.query("ROLLBACK");
      res.status(409).json({ error: "Belgi boshqa oynada o‘zgargan. Ro‘yxatni yangilang." }); return;
    }
    await client.query("UPDATE products SET topmart_bot_visible=$2 WHERE id=$1", [id, body.data.visible]);
    await client.query(`INSERT INTO audit_logs (table_name,action,record_id,changed_by,old_data,new_data)
      VALUES ('products','UPDATE',$1,$2,$3::jsonb,$4::jsonb)`,
    [String(id), String(req.userId), JSON.stringify({ topmartBotVisible: rows[0].topmart_bot_visible }),
      JSON.stringify({ topmartBotVisible: body.data.visible })]);
    await client.query("COMMIT");
    res.json({ visible: body.data.visible });
  } catch (error) {
    await client.query("ROLLBACK");
    req.log.error({ err: error }, "Bot visibility update failed");
    res.status(503).json({ error: "Belgi saqlanmadi. Qayta urinib ko‘ring." });
  } finally { client.release(); }
});

router.put("/distribution/pricing/:id", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  const body = UpdateDistributionPricingBody.safeParse(req.body);
  if (!Number.isSafeInteger(id) || id <= 0 || !body.success) {
    res.status(400).json({ error: "Narx yoki ustama noto‘g‘ri." }); return;
  }
  const { rows: roles } = await pool.query("SELECT role FROM admin_users WHERE id=$1", [req.userId]);
  if (roles[0]?.role !== "admin") {
    res.status(403).json({ error: "Narxni faqat administrator o‘zgartira oladi." }); return;
  }
  const { supplyPrice, expectedRetailPrice } = body.data;
  let { markupPercent } = body.data;
  if (body.data.retailPrice !== undefined && !Number.isSafeInteger(body.data.retailPrice)) {
    res.status(400).json({ error: "Sotuv narxi butun so‘mda kiritilsin." }); return;
  }
  if (supplyPrice <= 0 || !Number.isFinite(supplyPrice) ||
      !Number.isFinite(markupPercent) || !Number.isFinite(expectedRetailPrice) ||
      Math.abs(supplyPrice * 100 - Math.round(supplyPrice * 100)) > 0.00001 ||
      Math.abs(markupPercent * 10000 - Math.round(markupPercent * 10000)) > 0.00001) {
    res.status(400).json({ error: "Kirim narxi 2, ustama 4 kasr xonasidan oshmasin." }); return;
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query("SELECT * FROM products WHERE id=$1 AND active AND in_sales FOR UPDATE", [id]);
    const product = rows[0];
    if (!product) { await client.query("ROLLBACK"); res.status(404).json({ error: "Mahsulot topilmadi." }); return; }
    const { rows: catalog } = await client.query("SELECT id,narx FROM distribution.mahsulotlar WHERE sku=$1 FOR UPDATE", [product.sku]);
    const receipt = product.in_production ? null : (await client.query(
      `SELECT receipt.unit_cost FROM products p ${latestPurchaseJoin} WHERE p.id=$1`, [id])).rows[0];
    const oldSupply = resolveSupplyPrice(product, receipt?.unit_cost);
    const numericOrNull = (value: unknown) => value == null ? null : Number(value);
    if (!product.sku || catalog.length !== 1 || Number(catalog[0].narx) !== expectedRetailPrice ||
        numericOrNull(oldSupply) !== body.data.expectedSupplyPrice ||
        numericOrNull(product.topmart_markup_percent) !== body.data.expectedMarkupPercent ||
        product.currency_type !== body.data.expectedCurrency ||
        product.in_production !== body.data.expectedProduction) {
      await client.query("ROLLBACK");
      res.status(409).json({ error: "Narx yoki katalog bog‘lanishi o‘zgargan. Ro‘yxatni yangilang." }); return;
    }
    let rate = 1;
    if (product.currency_type === "USD") {
      const fx = await getUsdToUzsRate();
      if (fx.stale || fx.source !== "cbu.uz" || !Number.isFinite(fx.rate) || fx.rate <= 0)
        throw new Error("Ishonchli USD kursi yo‘q. Narx saqlanmadi.");
      rate = fx.rate;
      if (body.data.expectedExchangeRate !== undefined && body.data.expectedExchangeRate !== rate) {
        await client.query("ROLLBACK");
        res.status(409).json({ error: "Valyuta kursi o‘zgardi. Oynani qayta ochib hisobni tekshiring." }); return;
      }
    } else if (product.currency_type !== "UZS") throw new Error("Valyuta qo‘llab-quvvatlanmaydi.");
    const retailPrice = body.data.retailPrice ?? Math.round(supplyPrice * (1 + markupPercent / 100) * rate);
    if (body.data.retailPrice !== undefined) {
      const calculated = (retailPrice / (supplyPrice * rate) - 1) * 100;
      if (calculated < 0 || calculated > 10000) {
        await client.query("ROLLBACK");
        res.status(400).json({ error: "Sotuv narxi kirim narxidan kam bo‘lmasin; ustama 10 000% dan oshmasin." }); return;
      }
      markupPercent = Math.round(calculated * 10000) / 10000;
    }
    if (!Number.isSafeInteger(retailPrice) || retailPrice <= 0)
      throw new Error("Sotuv narxi musbat butun so‘m bo‘lishi kerak.");
    await client.query(`UPDATE products SET topmart_supply_price=$2,topmart_markup_percent=$3,
      default_sale_price=CASE WHEN in_production THEN $2 ELSE default_sale_price END WHERE id=$1`,
    [id, supplyPrice, markupPercent]);
    await client.query("UPDATE distribution.mahsulotlar SET narx=$2 WHERE id=$1", [catalog[0].id, retailPrice]);
    await client.query(`INSERT INTO audit_logs (table_name,action,record_id,changed_by,old_data,new_data)
      VALUES ('products','UPDATE',$1,$2,$3::jsonb,$4::jsonb)`,
    [String(id), String(req.userId), JSON.stringify({ supplyPrice: oldSupply,
      markupPercent: product.topmart_markup_percent, retailPrice: catalog[0].narx }),
    JSON.stringify({ supplyPrice, markupPercent, retailPrice, exchangeRate: rate })]);
    await client.query("COMMIT");
    res.json({ retailPrice });
  } catch (error) {
    await client.query("ROLLBACK");
    req.log.error({ err: error }, "Distribution price update failed");
    res.status(503).json({ error: "Narx saqlanmadi. Kurs va server holatini tekshirib, qayta urinib ko‘ring." });
  } finally { client.release(); }
});

export default router;
