import { factoryReleased, protectedNames, protectedWarehouse } from "./topmartRelocation";
import type { PoolClient } from "pg";
import { pool } from "@workspace/db";
import { LedgerError, ledgerMove } from "./warehouseLedger";

// ─────────────────────────────────────────────────────────────────────────────
// «Chiqim → Ishlab chiqarish» — Ombor Mini App tomoni.
// Qoidalar bot `production_ledger.py` (cancel_production_order / issue_to_production)
// bilan BIR XIL: maqsad ruxsatlari mahsulot turiga qarab, qoldiq tekshiruvi DM-001
// (vehicle) va C-08 siz, mahsulot bor bo'lsa sabab majburiy, bitta tranzaksiyada
// topshiriq + TRANSFER konteyner → bo'lim joyi. Idempotentlik `idempotency_key` bilan.
// Mini App sababni faqat matn sifatida yuboradi → override_reason_code='OTHER' + izoh.
// ─────────────────────────────────────────────────────────────────────────────

export type Purpose = "PRODUCTION" | "SALE" | "TRANSFER";

const KIND_PURPOSES: Record<string, Purpose[]> = {
  RAW_MATERIAL: ["PRODUCTION", "SALE", "TRANSFER"],
  SEMI_FINISHED: ["PRODUCTION", "SALE", "TRANSFER"],
  FINISHED_GOOD: ["SALE", "TRANSFER"],
};

export function purposesFor(p: {
  product_kind?: string | null; can_be_used_in_production?: boolean | null; can_be_sold?: boolean | null;
}): Purpose[] {
  const kind = String(p.product_kind ?? "").toUpperCase();
  if (KIND_PURPOSES[kind]) return [...KIND_PURPOSES[kind]];
  const out: Purpose[] = [];
  if (p.can_be_used_in_production) out.push("PRODUCTION");
  if (p.can_be_sold) out.push("SALE");
  out.push("TRANSFER");
  return out;
}

const err = (code: string, msg: string, status = 422) => new LedgerError(code, msg, status);

export type StockCheckRow = { warehouseId: number; warehouse: string; locationType: string; quantity: number; weightKg: number };

async function stockCheck(c: PoolClient | typeof pool, outputId: number) {
  const u = await c.query(`SELECT lower(COALESCE(unit_type,'dona')) u FROM products WHERE id=$1`, [outputId]);
  if (!u.rows.length) throw err("PRODUCT", "Mahsulot topilmadi", 404);
  const unit = String(u.rows[0].u);
  const { rows } = await c.query(
    `SELECT warehouse_id, warehouse_name, location_type, quantity::text q, weight_kg::text kg
       FROM stock_by_location
      WHERE product_id=$1 AND location_type <> 'vehicle' AND upper(btrim(warehouse_name)) NOT IN ${protectedNames(await factoryReleased(c))}
      ORDER BY warehouse_name`, [outputId]);
  // Python bilan bir xil JSON (stock_check ustuni uchun).
  const raw = rows.map((r) => ({
    warehouse_id: Number(r.warehouse_id), warehouse: String(r.warehouse_name),
    location_type: String(r.location_type), quantity: String(r.q), weight_kg: String(r.kg),
  }));
  const total = (await c.query(
    `SELECT COALESCE(SUM(x), 0)::text t FROM unnest($1::numeric[]) x`,
    [raw.map((r) => (unit === "kg" ? r.weight_kg : r.quantity))])).rows[0].t as string;
  return { raw, total, unit };
}

/** Maqsadlar, retseptdagi tayyor mahsulotlar va xodimli bo'limlar (faqat o'qish). */
export async function productionOptions(productId: number) {
  const p = (await pool.query(
    `SELECT id, name, lower(COALESCE(unit_type,'dona')) unit_type, product_kind, active,
            can_be_used_in_production, can_be_sold
       FROM products WHERE id=$1`, [productId])).rows[0];
  if (!p) throw err("PRODUCT", "Mahsulot topilmadi", 404);
  const purposes = p.active ? purposesFor(p) : [];
  const outputs = purposes.includes("PRODUCTION") ? (await pool.query(
    `SELECT p.id, p.name, lower(COALESCE(p.unit_type,'dona')) unit_type
       FROM product_recipes r JOIN products p ON p.id = r.product_id
      WHERE r.component_product_id=$1 AND p.active ORDER BY p.name`, [productId])).rows : [];
  return {
    product: { id: Number(p.id), name: String(p.name), unitType: String(p.unit_type), productKind: p.product_kind ?? null },
    purposes,
    outputs: outputs.map((o) => ({ id: Number(o.id), name: String(o.name), unitType: String(o.unit_type) })),
  };
}

export async function linesWithWorkers() {
  const { rows } = await pool.query(
    `SELECT pl.id, pl.name, array_agg(DISTINCT plw.worker_name ORDER BY plw.worker_name) AS workers
       FROM production_lines pl
       JOIN production_line_workers plw ON plw.line_id = pl.id
       JOIN warehouses w ON w.kind='department' AND w.production_line_id = pl.id AND w.active
      GROUP BY pl.id, pl.name ORDER BY pl.name`);
  return rows.map((r) => ({ id: Number(r.id), name: String(r.name), workers: (r.workers as string[]) ?? [] }));
}

/** Tayyor mahsulot qayerda qancha + retsept va me'yorlar (retseptdan OLDIN ko'rsatiladi). */
export async function outputInfo(outputId: number) {
  const sc = await stockCheck(pool, outputId);
  const prof = (await pool.query(
    `SELECT standard_text, technical_requirements, unit_weight_kg::float8 unit_weight_kg,
            norm_output_per_input::float8 norm_output_per_input, waste_pct::float8 waste_pct
       FROM products WHERE id=$1`, [outputId])).rows[0] ?? {};
  const recipe = (await pool.query(
    `SELECT c.name, r.qty_per_unit::float8 q, r.unit FROM product_recipes r
       JOIN products c ON c.id = r.component_product_id WHERE r.product_id=$1 ORDER BY c.name`, [outputId])).rows;
  return {
    unit: sc.unit,
    total: Number(sc.total),
    rows: sc.raw.map((r) => ({ warehouseId: r.warehouse_id, warehouse: r.warehouse, locationType: r.location_type,
      quantity: Number(r.quantity), weightKg: Number(r.weight_kg) })),
    recipe: recipe.map((r) => ({ name: String(r.name), qtyPerUnit: Number(r.q), unit: String(r.unit ?? "") })),
    norms: {
      standardText: prof.standard_text ?? null, technicalRequirements: prof.technical_requirements ?? null,
      unitWeightKg: prof.unit_weight_kg ?? null, normOutputPerInput: prof.norm_output_per_input ?? null,
      wastePct: prof.waste_pct ?? null,
    },
  };
}

async function validatePair(c: PoolClient, componentId: number, outputId: number, sourceWh: number) {
  const comp = (await c.query(
    `SELECT active, can_be_used_in_production, can_be_sold, product_kind FROM products WHERE id=$1`,
    [componentId])).rows[0];
  if (!comp || !comp.active || !purposesFor(comp).includes("PRODUCTION")) {
    throw err("NOT_ALLOWED", "Bu mahsulot ishlab chiqarishga berilmaydi (profil ruxsati yo‘q)");
  }
  const rec = await c.query(
    `SELECT 1 FROM product_recipes r JOIN products p ON p.id=r.product_id
      WHERE r.product_id=$1 AND r.component_product_id=$2 AND p.active`, [outputId, componentId]);
  if (!rec.rows.length) throw err("NO_RECIPE", "Tanlangan mahsulot retseptida bu xomashyo yo‘q");
  const w = (await c.query(`SELECT name, location_type, kind, active FROM warehouses WHERE id=$1`, [sourceWh])).rows[0];
  if (!w || !w.active || w.kind === "department"
      || protectedWarehouse(w.name, await factoryReleased(c)) || w.location_type === "vehicle") {
    throw err("RESTRICTED_LOCATION", "Bu joydan ishlab chiqarishga chiqim qilinmaydi");
  }
}

export type OrderResult = { orderId: number; status: string; replayed: boolean; movementId: number | null };

async function existing(c: PoolClient, key: string, kind: "CANCELLED" | "ISSUED",
  same: (o: Record<string, unknown>) => boolean): Promise<OrderResult | null> {
  const o = (await c.query(`SELECT * FROM production_orders WHERE idempotency_key=$1`, [key])).rows[0];
  if (!o) return null;
  if (o.status !== kind || !same(o)) {
    throw err("OPERATION_CONFLICT", "Bu amal avval boshqa tarkib bilan saqlangan. Yangi chiqim oching.", 409);
  }
  const m = (await c.query(
    `SELECT stock_movement_id FROM production_order_issues WHERE production_order_id=$1 ORDER BY id LIMIT 1`,
    [o.id])).rows[0];
  return { orderId: Number(o.id), status: String(o.status), replayed: true, movementId: m ? Number(m.stock_movement_id) : null };
}

/** «Chiqimni yakunlash»: topshiriq CANCELLED, ombor o'zgarmaydi. */
export async function cancelProductionOrder(c: PoolClient, a: {
  componentId: number; outputId: number; sourceWh: number; key: string; createdBy: string;
}): Promise<OrderResult> {
  await c.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`porder:${a.key}`]);
  const prev = await existing(c, a.key, "CANCELLED", (o) =>
    Number(o.component_product_id) === a.componentId && Number(o.output_product_id) === a.outputId
    && Number(o.source_warehouse_id) === a.sourceWh);
  if (prev) return prev;
  await validatePair(c, a.componentId, a.outputId, a.sourceWh);
  const sc = await stockCheck(c, a.outputId);
  const o = (await c.query(
    `INSERT INTO production_orders
       (output_product_id, component_product_id, source_warehouse_id, status, stock_check,
        existing_stock_total, idempotency_key, created_by, cancelled_at)
     VALUES ($1,$2,$3,'CANCELLED',$4::jsonb,$5,$6,$7,NOW()) RETURNING id`,
    [a.outputId, a.componentId, a.sourceWh, JSON.stringify(sc.raw), sc.total, a.key, a.createdBy])).rows[0];
  await c.query(
    `INSERT INTO audit_logs (table_name, action, record_id, changed_by, new_data)
     VALUES ('production_orders','PRODUCTION_ORDER_CANCELLED',$1,$2,$3::jsonb)`,
    [String(o.id), a.createdBy, JSON.stringify({ stock_total: sc.total, source: "miniapp" })]);
  return { orderId: Number(o.id), status: "CANCELLED", replayed: false, movementId: null };
}

/** «Bo'limga berish»: bitta tranzaksiyada topshiriq ISSUED + TRANSFER konteyner → bo'lim. */
export async function issueToProduction(c: PoolClient, a: {
  componentId: number; outputId: number; sourceWh: number; lineId: number;
  weightKg: string | null; bags: number; quantity: string | null; reasonNote: string | null;
  key: string; createdBy: string;
}): Promise<OrderResult> {
  const note = (a.reasonNote ?? "").trim() || null;
  await c.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`porder:${a.key}`]);
  const prev = await existing(c, a.key, "ISSUED", (o) =>
    Number(o.component_product_id) === a.componentId && Number(o.output_product_id) === a.outputId
    && Number(o.source_warehouse_id) === a.sourceWh && Number(o.line_id) === a.lineId);
  if (prev) return prev;
  await validatePair(c, a.componentId, a.outputId, a.sourceWh);
  const dep = (await c.query(
    `SELECT w.id, array_agg(DISTINCT plw.worker_name ORDER BY plw.worker_name) AS workers
       FROM warehouses w JOIN production_line_workers plw ON plw.line_id = w.production_line_id
      WHERE w.kind='department' AND w.production_line_id=$1 AND w.active GROUP BY w.id`, [a.lineId])).rows[0];
  if (!dep) throw err("LINE", "Bo‘limda xodim yo‘q yoki bo‘lim joyi topilmadi");
  const sc = await stockCheck(c, a.outputId);
  const hasStock = Number(sc.total) > 0;
  if (hasStock && !note) throw err("REASON_REQUIRED", "Mahsulot omborda bor — sababni yozing");
  const cunit = String((await c.query(
    `SELECT lower(COALESCE(unit_type,'dona')) u FROM products WHERE id=$1`, [a.componentId])).rows[0].u);
  let qty: string;
  let kg: string | null;
  if (cunit === "kg") {
    if (!(Number(a.weightKg) > 0) || !Number.isInteger(a.bags) || a.bags < 0) {
      throw err("AMOUNT", "kg musbat, qop soni 0 yoki musbat bo‘lsin");
    }
    kg = a.weightKg; qty = String(a.bags);
  } else {
    if (!(Number(a.quantity) > 0)) throw err("AMOUNT", "Miqdor musbat bo‘lsin");
    kg = null; qty = String(a.quantity);
  }
  const o = (await c.query(
    `INSERT INTO production_orders
       (output_product_id, component_product_id, source_warehouse_id, line_id,
        department_warehouse_id, status, stock_check, existing_stock_total,
        override_reason_code, override_note, workers_snapshot, idempotency_key, created_by, issued_at)
     VALUES ($1,$2,$3,$4,$5,'ISSUED',$6::jsonb,$7,$8,$9,$10::jsonb,$11,$12,NOW()) RETURNING id`,
    [a.outputId, a.componentId, a.sourceWh, a.lineId, dep.id, JSON.stringify(sc.raw), sc.total,
     hasStock ? "OTHER" : null, hasStock ? note : null, JSON.stringify(dep.workers ?? []), a.key, a.createdBy])).rows[0];
  const mv = await ledgerMove(c, {
    productId: a.componentId, movementType: "TRANSFER", fromWh: a.sourceWh, toWh: Number(dep.id),
    quantity: qty, weightKg: kg, idempotencyKey: `${a.key}:issue`, createdBy: a.createdBy,
    note: `Ishlab chiqarishga: topshiriq #${o.id}`, reason: "production_issue", productionOrderId: Number(o.id),
  });
  const m = (await c.query(
    `SELECT quantity, COALESCE(weight_kg,0) w FROM stock_movements WHERE id=$1`, [mv.movementId])).rows[0];
  await c.query(
    `INSERT INTO production_order_issues
       (production_order_id, component_product_id, source_warehouse_id, department_warehouse_id,
        weight_kg, bags, quantity, stock_movement_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [o.id, a.componentId, a.sourceWh, dep.id, m.w, cunit === "kg" ? a.bags : 0, cunit !== "kg" ? m.quantity : 0, mv.movementId]);
  await c.query(
    `INSERT INTO audit_logs (table_name, action, record_id, changed_by, new_data)
     VALUES ('production_orders','PRODUCTION_ORDER_ISSUED',$1,$2,$3::jsonb)`,
    [String(o.id), a.createdBy, JSON.stringify({
      stock_movement_id: mv.movementId, weight_kg: String(m.w), quantity: String(m.quantity),
      reason: hasStock ? "OTHER" : null, line_id: a.lineId, source: "miniapp",
    })]);
  return { orderId: Number(o.id), status: "ISSUED", replayed: false, movementId: mv.movementId };
}
