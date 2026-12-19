import { factoryReleased } from "../lib/topmartRelocation";
import { Router, type IRouter, type Request, type Response } from "express";
import { pool } from "@workspace/db";
import {
  GetOmborAppMeResponse,
  GetOmborAppStockResponse,
  GetOmborAppMovementsQueryParams,
  GetOmborAppMovementsResponse,
  GetOmborAppCatalogResponse,
} from "@workspace/api-zod";
import { isCatalogReady } from "../lib/catalog-schema";
import { omborAppAuth, type OmborAppRequest } from "../middleware/telegramInitData";

// ── Ombor Mini App API (FAQAT O'QISH) ─────────────────────────────────────────
// Ombor botining Telegram Mini App'i uchun. Auth: X-Telegram-Init-Data
// (TELEGRAM_BOT_TOKEN), faqat admin/omborchi.
//
// Qoldiq yagona manbadan — stock_by_location view (cutoverdan keyingi qoidaga
// ko'ra). Bot «📋 Qoldiqlar» ham aynan shu view'dan o'qiydi, shuning uchun
// raqamlar bir xil bo'ladi. Bu routerda HECH QANDAY yozish yo'q.

const router: IRouter = Router();

router.use("/ombor-app", omborAppAuth);

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const iso = (v: unknown): string | null =>
  v == null ? null : v instanceof Date ? v.toISOString() : String(v);

router.get("/ombor-app/me", (req: Request, res: Response) => {
  const u = (req as OmborAppRequest).omborUser!;
  res.json(GetOmborAppMeResponse.parse(u));
});

export const OMBOR_APP_STOCK_SQL = `
  SELECT s.warehouse_id, s.warehouse_name, s.location_type,
         s.product_id, s.product_name, COALESCE(p.sku, '') AS sku,
         s.unit_type, s.product_type, s.quantity, COALESCE(s.weight_kg, 0) AS weight_kg,
         s.updated_at
    FROM stock_by_location s
    LEFT JOIN products p ON p.id = s.product_id
   WHERE s.quantity > 0 OR COALESCE(s.weight_kg, 0) > 0
   ORDER BY s.warehouse_id, s.product_name`;

router.get("/ombor-app/stock", async (_req: Request, res: Response) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const released = await factoryReleased(client);
    const stock = await client.query(OMBOR_APP_STOCK_SQL);
    const locs = await client.query(
      `SELECT id, name, COALESCE(location_type, 'general') AS location_type,
              COALESCE(kind, 'storage') AS kind
         FROM warehouses
        WHERE active IS NOT FALSE
        ORDER BY id`,
    );
    await client.query("COMMIT");

    const counts = new Map<number, number>();
    const rows = stock.rows.map((r) => {
      const wid = Number(r.warehouse_id);
      counts.set(wid, (counts.get(wid) ?? 0) + 1);
      return {
        warehouseId: wid,
        warehouseName: String(r.warehouse_name ?? ""),
        locationType: String(r.location_type ?? "general"),
        productId: Number(r.product_id),
        productName: String(r.product_name ?? ""),
        sku: String(r.sku ?? ""),
        unitType: String(r.unit_type ?? "dona").toLowerCase(),
        productType: String(r.product_type ?? "finished"),
        quantity: num(r.quantity),
        weightKg: num(r.weight_kg),
        updatedAt: iso(r.updated_at),
      };
    });
    // Faol joylar + qoldig'i bor (nofaol bo'lsa ham) joylar.
    const seen = new Set<number>();
    const locations: Array<{
      id: number; name: string; locationType: string; kind: string; productCount: number; factoryReleased?: boolean;
    }> = [];
    for (const l of locs.rows) {
      const id = Number(l.id);
      seen.add(id);
      locations.push({
        id,
        name: String(l.name),
        factoryReleased: released && l.name === "C-03",
        locationType: String(l.location_type),
        kind: String(l.kind),
        productCount: counts.get(id) ?? 0,
      });
    }
    for (const r of rows) {
      if (seen.has(r.warehouseId)) continue;
      seen.add(r.warehouseId);
      locations.push({
        id: r.warehouseId,
        name: r.warehouseName,
        locationType: r.locationType,
        kind: "storage",
        productCount: counts.get(r.warehouseId) ?? 0,
      });
    }
    res.json(
      GetOmborAppStockResponse.parse({ asOf: new Date().toISOString(), locations, rows }),
    );
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
});

// Kirim uchun katalog (joyda hali yo'q mahsulotlar ham). Bot «➕ Boshqa mahsulot
// (katalogdan)» bilan bir xil manba: faol products qatorlari.
router.get("/ombor-app/catalog", async (_req: Request, res: Response) => {
  // Retseptlar jadvali faqat cutover migratsiyasidan keyin bor.
  const recipeSql = (await isCatalogReady())
    ? "OR EXISTS (SELECT 1 FROM product_recipes r WHERE r.product_id = p.id)" : "";
  const { rows } = await pool.query(
    `SELECT id, name, COALESCE(sku, '') AS sku, LOWER(COALESCE(unit_type, 'dona')) AS unit_type,
            to_jsonb(p) ->> 'product_kind' AS product_kind,
            (COALESCE(to_jsonb(p) ->> 'product_kind', '') <> 'RAW_MATERIAL'
             AND ((to_jsonb(p) ->> 'in_production') = 'true'
                  ${recipeSql})) AS produced
       FROM products p
      WHERE active IS NOT FALSE
      ORDER BY name, id`,
  );
  res.json(
    GetOmborAppCatalogResponse.parse({
      products: rows.map((r) => ({
        id: Number(r.id),
        name: String(r.name),
        sku: String(r.sku),
        unitType: String(r.unit_type),
        productKind: r.product_kind == null ? null : String(r.product_kind),
        producedInDepartment: r.produced === true,
      })),
    }),
  );
});

router.get("/ombor-app/movements", async (req: Request, res: Response) => {
  const parsed = GetOmborAppMovementsQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Noto'g'ri filtr parametrlari" });
    return;
  }
  const { warehouseId, productId, type, limit, beforeId } = parsed.data;
  const where: string[] = [];
  const params: unknown[] = [];
  if (warehouseId) {
    params.push(warehouseId);
    where.push(`(m.from_warehouse_id = $${params.length} OR m.to_warehouse_id = $${params.length})`);
  }
  if (productId) {
    params.push(productId);
    where.push(`m.product_id = $${params.length}`);
  }
  if (type) {
    params.push(type);
    where.push(`m.movement_type = $${params.length}`);
  }
  if (beforeId) {
    params.push(beforeId);
    where.push(`m.id < $${params.length}`);
  }
  params.push(limit + 1);
  const sql = `
    SELECT m.id, m.movement_type, m.product_id,
           COALESCE(p.name, m.product, '') AS product_name,
           COALESCE(m.product_type, 'finished') AS product_type,
           LOWER(COALESCE(p.unit_type, 'dona')) AS unit_type,
           COALESCE(m.quantity, 0) AS quantity, COALESCE(m.weight_kg, 0) AS weight_kg,
           m.from_warehouse_id, fw.name AS from_name,
           m.to_warehouse_id, tw.name AS to_name,
           COALESCE(m.created_by, '') AS created_by, COALESCE(m.note, '') AS note,
           m.created_at
      FROM stock_movements m
      LEFT JOIN products p ON p.id = m.product_id
      LEFT JOIN warehouses fw ON fw.id = m.from_warehouse_id
      LEFT JOIN warehouses tw ON tw.id = m.to_warehouse_id
     ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
     ORDER BY m.id DESC
     LIMIT $${params.length}`;
  const { rows } = await pool.query(sql, params);
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const items = page.map((r) => ({
    id: Number(r.id),
    movementType: String(r.movement_type),
    productId: r.product_id == null ? null : Number(r.product_id),
    productName: String(r.product_name),
    productType: String(r.product_type),
    unitType: String(r.unit_type),
    quantity: num(r.quantity),
    weightKg: num(r.weight_kg),
    fromWarehouseId: r.from_warehouse_id == null ? null : Number(r.from_warehouse_id),
    fromWarehouseName: r.from_name == null ? null : String(r.from_name),
    toWarehouseId: r.to_warehouse_id == null ? null : Number(r.to_warehouse_id),
    toWarehouseName: r.to_name == null ? null : String(r.to_name),
    createdBy: String(r.created_by),
    note: String(r.note),
    createdAt: iso(r.created_at) ?? "",
  }));
  res.json(
    GetOmborAppMovementsResponse.parse({
      items,
      nextBeforeId: hasMore ? items[items.length - 1].id : null,
    }),
  );
});

export default router;
