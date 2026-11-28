import { Router, type IRouter } from "express";
import { pool } from "@workspace/db";
import { ListProductionOrdersQueryParams } from "@workspace/api-zod";
import { isCatalogReady } from "../lib/catalog-schema";

// Ishlab chiqarish topshiriqlari (#283) — FAQAT o'qish. Topshiriq bot «Chiqim →
// Ishlab chiqarish» oqimida yaratiladi (CANCELLED yoki ISSUED + TRANSFER bitta
// tranzaksiyada); dashboard faqat ro'yxat va tafsilotni ko'rsatadi.
const router: IRouter = Router();

const NOT_MIGRATED = { error: "Yagona katalog hali yoqilmagan (migratsiya bajarilmagan).", code: "CATALOG_NOT_MIGRATED" };

const BASE_SQL = `
  SELECT o.id, o.status, o.output_product_id, op.name AS output_name,
         o.component_product_id, cp.name AS component_name,
         o.source_warehouse_id, sw.name AS source_name,
         o.line_id, pl.name AS line_name,
         o.department_warehouse_id, dw.name AS department_name,
         o.existing_stock_total, o.override_reason_code, o.override_note, o.workers_snapshot,
         o.stock_check, o.created_by, o.created_at, o.issued_at, o.cancelled_at,
         COALESCE(SUM(i.weight_kg), 0) AS issued_kg,
         COALESCE(SUM(i.bags), 0)      AS issued_bags,
         COALESCE(SUM(i.quantity), 0)  AS issued_qty
    FROM production_orders o
    JOIN products op   ON op.id = o.output_product_id
    JOIN products cp   ON cp.id = o.component_product_id
    JOIN warehouses sw ON sw.id = o.source_warehouse_id
    LEFT JOIN production_lines pl ON pl.id = o.line_id
    LEFT JOIN warehouses dw       ON dw.id = o.department_warehouse_id
    LEFT JOIN production_order_issues i ON i.production_order_id = o.id`;
const GROUP_SQL = ` GROUP BY o.id, op.name, cp.name, sw.name, pl.name, dw.name`;

const iso = (v: unknown): string | null => (v ? new Date(v as string).toISOString() : null);

function toOrder(r: any) {
  return {
    id: r.id,
    status: r.status,
    outputProductId: r.output_product_id,
    outputProductName: r.output_name,
    componentProductId: r.component_product_id,
    componentProductName: r.component_name,
    sourceWarehouseId: r.source_warehouse_id,
    sourceWarehouseName: r.source_name,
    lineId: r.line_id,
    lineName: r.line_name,
    departmentWarehouseId: r.department_warehouse_id,
    departmentWarehouseName: r.department_name,
    existingStockTotal: Number(r.existing_stock_total),
    overrideReasonCode: r.override_reason_code,
    overrideNote: r.override_note,
    workers: Array.isArray(r.workers_snapshot) ? r.workers_snapshot.map(String) : [],
    issuedWeightKg: Number(r.issued_kg),
    issuedBags: Number(r.issued_bags),
    issuedQuantity: Number(r.issued_qty),
    createdBy: r.created_by,
    createdAt: iso(r.created_at) as string,
    issuedAt: iso(r.issued_at),
    cancelledAt: iso(r.cancelled_at),
  };
}

router.get("/production-orders", async (req, res): Promise<void> => {
  if (!(await isCatalogReady())) { res.status(409).json(NOT_MIGRATED); return; }
  const parsed = ListProductionOrdersQueryParams.safeParse(req.query);
  if (!parsed.success) { res.status(400).json({ error: "Noto‘g‘ri so‘rov parametrlari" }); return; }
  const { status, limit } = parsed.data;
  const args: unknown[] = [];
  let where = "";
  if (status) { args.push(status); where = ` WHERE o.status = $${args.length}`; }
  args.push(limit ?? 200);
  const { rows } = await pool.query(
    `${BASE_SQL}${where}${GROUP_SQL} ORDER BY o.created_at DESC, o.id DESC LIMIT $${args.length}`, args);
  res.json(rows.map(toOrder));
});

router.get("/production-orders/:id", async (req, res): Promise<void> => {
  if (!(await isCatalogReady())) { res.status(409).json(NOT_MIGRATED); return; }
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "Noto‘g‘ri ID" }); return; }
  const { rows } = await pool.query(`${BASE_SQL} WHERE o.id = $1${GROUP_SQL}`, [id]);
  if (!rows.length) { res.status(404).json({ error: "Topshiriq topilmadi" }); return; }
  const mv = await pool.query(
    `SELECT id, movement_type, from_warehouse_id, to_warehouse_id, quantity, weight_kg, reason, created_at
       FROM stock_movements WHERE production_order_id = $1 ORDER BY created_at, id`, [id]);
  const stockCheck = (Array.isArray(rows[0].stock_check) ? rows[0].stock_check : []).map((s: any) => ({
    warehouseId: Number(s.warehouse_id), warehouse: String(s.warehouse),
    quantity: Number(s.quantity), weightKg: Number(s.weight_kg),
  }));
  res.json({
    ...toOrder(rows[0]),
    stockCheck,
    movements: mv.rows.map((m) => ({
      id: m.id, movementType: m.movement_type, fromWarehouseId: m.from_warehouse_id,
      toWarehouseId: m.to_warehouse_id, quantity: Number(m.quantity), weightKg: Number(m.weight_kg ?? 0),
      reason: m.reason, createdAt: iso(m.created_at) as string,
    })),
  });
});

export default router;
