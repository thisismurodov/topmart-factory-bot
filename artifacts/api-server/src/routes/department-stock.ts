import { Router, type IRouter } from "express";
import { pool } from "@workspace/db";
import {
  LedgerError, QTY_SCALE, WEIGHT_SCALE, canonicalDecimal, ledgerMove, runLedgerTransaction,
} from "../lib/warehouseLedger";

// ── Bo'lim qoldig'i: ko'rish + qo'lda boshlang'ich qoldiq (admin) ────────────
// Boshlang'ich qoldiq mavjud qoldiq USTIGA qo'shiladi (owner qarori, 2026-12-10):
// yagona yozuvchi ledgerMove IN, reason='department_opening', idempotent clientOpId.
// Keyingi chiqim (ishlab chiqarish topshirig'i) shu qoldiq ustiga qo'shiladi,
// partiya retsepti esa undan ayiradi.

const router: IRouter = Router();

function parseId(raw: string): number | null {
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

async function departmentOf(lineId: number) {
  const { rows } = await pool.query(
    `SELECT w.id, w.name, pl.name AS line_name FROM production_lines pl
       LEFT JOIN warehouses w ON w.production_line_id = pl.id AND w.location_type = 'department'
      WHERE pl.id = $1`, [lineId]);
  return rows[0] ?? null;
}

router.get("/payroll/lines/:id/department-stock", async (req, res): Promise<void> => {
  const lineId = parseId(req.params.id);
  if (!lineId) { res.status(400).json({ error: "Noto‘g‘ri ID" }); return; }
  const dep = await departmentOf(lineId);
  if (!dep) { res.status(404).json({ error: "Bo‘lim topilmadi" }); return; }
  if (dep.id == null) { res.json({ warehouseId: null, items: [] }); return; }
  const { rows } = await pool.query(
    `SELECT i.product_id, COALESCE(p.name, i.product) AS name, lower(COALESCE(p.unit_type,'dona')) AS unit,
            i.quantity::float8 AS qty, COALESCE(i.weight_kg,0)::float8 AS kg
       FROM inventory i LEFT JOIN products p ON p.id = i.product_id
      WHERE i.warehouse_id = $1 AND (i.quantity > 0 OR i.weight_kg > 0)
      ORDER BY name`, [dep.id]);
  res.json({
    warehouseId: dep.id,
    items: rows.map((r) => ({ productId: r.product_id, name: r.name, unit: r.unit, qty: r.qty, kg: r.kg })),
  });
});

router.post("/payroll/lines/:id/opening-stock", async (req, res): Promise<void> => {
  const lineId = parseId(req.params.id);
  const b = req.body ?? {};
  const productId = Number(b.productId);
  const clientOpId = typeof b.clientOpId === "string" ? b.clientOpId.trim() : "";
  if (!lineId || !Number.isSafeInteger(productId) || productId <= 0 || clientOpId.length < 8 || clientOpId.length > 100) {
    res.status(400).json({ error: "Maʼlumot noto‘g‘ri" }); return;
  }
  const admin = await pool.query("SELECT role, username FROM admin_users WHERE id=$1", [req.userId]);
  if (admin.rows[0]?.role !== "admin") { res.status(403).json({ error: "Faqat administrator kirita oladi." }); return; }

  const dep = await departmentOf(lineId);
  if (!dep) { res.status(404).json({ error: "Bo‘lim topilmadi" }); return; }
  if (dep.id == null) { res.status(422).json({ error: "Bu bo‘limning ombor joyi yo‘q" }); return; }

  const pr = await pool.query(
    `SELECT id, name, lower(COALESCE(unit_type,'dona')) unit, active,
            can_be_used_in_production, can_be_used_as_semi_finished
       FROM products WHERE id=$1`, [productId]);
  const p = pr.rows[0];
  if (!p) { res.status(404).json({ error: "Mahsulot topilmadi" }); return; }
  if (!p.active || !(p.can_be_used_in_production || p.can_be_used_as_semi_finished)) {
    res.status(422).json({ error: `«${p.name}» xomashyo yoki yarim tayyor mahsulot emas` }); return;
  }

  // kg mahsulot: amount = kg, bags = qop (ixtiyoriy). dona mahsulot: amount = dona.
  const amount = canonicalDecimal(b.amount, p.unit === "kg" ? WEIGHT_SCALE : QTY_SCALE);
  if (!amount || !(Number(amount) > 0)) { res.status(400).json({ error: "Miqdor 0 dan katta bo‘lishi kerak" }); return; }
  let quantity = "0";
  let weightKg: string | null = null;
  if (p.unit === "kg") {
    weightKg = amount;
    if (b.bags != null && b.bags !== "") {
      const bags = canonicalDecimal(b.bags, QTY_SCALE);
      if (bags == null) { res.status(400).json({ error: "Qop soni noto‘g‘ri" }); return; }
      quantity = bags;
    }
  } else {
    quantity = amount;
  }

  const actor = `user:${req.userId}`;
  try {
    const mv = await runLedgerTransaction(async (c) => {
      await c.query("SELECT set_config('topmart.actor', $1, true)", [actor]);
      const r = await ledgerMove(c, {
        productId, movementType: "IN", fromWh: null, toWh: dep.id, quantity, weightKg,
        idempotencyKey: `dept-opening:${clientOpId}`, createdBy: admin.rows[0].username ?? actor,
        note: `${dep.line_name}: boshlang‘ich qoldiq`, reason: "department_opening", departmentOpening: true,
      });
      if (!r.replayed) {
        await c.query(
          `INSERT INTO audit_logs (table_name, action, record_id, changed_by, new_data)
           VALUES ('stock_movements','DEPARTMENT_OPENING_STOCK',$1,$2,$3::jsonb)`,
          [String(r.movementId), actor,
           JSON.stringify({ line_id: lineId, warehouse_id: dep.id, product_id: productId, quantity, weight_kg: weightKg })]);
      }
      return r;
    });
    res.status(mv.replayed ? 200 : 201).json(mv);
  } catch (e) {
    if (e instanceof LedgerError) { res.status(e.status).json({ error: e.message, code: e.code }); return; }
    req.log.error({ err: e }, "department opening stock failed");
    res.status(503).json({ error: "Qoldiq saqlanmadi. Qayta urinib ko‘ring." });
  }
});

export default router;
