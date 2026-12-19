import { factoryReleased, protectedWarehouse } from "./topmartRelocation";
import type { PoolClient } from "pg";
import { pool } from "@workspace/db";
import { isCatalogReady } from "./catalog-schema";
import { MAINTENANCE_SQLSTATE, getSystemMode } from "./systemMode";

// ─────────────────────────────────────────────────────────────────────────────
// Yagona ombor yozuvchisi (kirim / chiqim / o'tkazish) — cutoverdan keyin.
//
// Ombor Mini App ham, Telegram bot ham (record_movement → POST
// /ombor-bot/movements) kirim/chiqim/o'tkazishni FAQAT shu funksiya orqali
// yozadi. Qoidalar bot `production_ledger.ledger_move` bilan aynan bir xil
// (ishlab chiqarish topshirig'i va partiya hali Python yozuvchisida qoladi —
// ikkalasining mosligi production-ledger.test.ts dagi parity testida tekshiriladi):
//   • idempotency_key majburiy; qayta yuborilsa avvalgi yozuv qaytadi (replayed);
//   • joy qatorlari FOR NO KEY UPDATE (FOR UPDATE FK KEY SHARE bilan deadlock beradi);
//   • manba inventory qatori FOR UPDATE, yetmasa hech narsa yozilmaydi;
//   • C-08 va mashina joylari bu yo'ldan o'zgarmaydi; bo'lim joyiga faqat topshiriq;
//   • o'lchov katalog birligidan: kg mahsulot kirimi kg bilan, dona — dona soni bilan;
//   • aniq product_id; boshqa ID dagi bir xil nomli qatorga yozilmaydi.
// ─────────────────────────────────────────────────────────────────────────────

export type MovementType = "IN" | "OUT" | "TRANSFER";

export class LedgerError extends Error {
  constructor(public code: string, message: string, public status = 422) {
    super(message);
  }
}

const CONFLICT_CODES = new Set(["INSUFFICIENT", "NAME_CONFLICT", "DUPLICATE_ROWS", "CATALOG_NOT_READY"]);
const ledgerErr = (code: string, message: string) =>
  new LedgerError(code, message, CONFLICT_CODES.has(code) ? 409 : 422);

/** Kanonik o'nlik satr: musbat/nol, ko'pi bilan `scale` kasr xona. */
export function canonicalDecimal(v: unknown, scale: number): string | null {
  const s = typeof v === "number" ? (Number.isFinite(v) ? String(v) : "") : typeof v === "string" ? v.trim().replace(",", ".") : "";
  if (!/^\d{1,12}(\.\d+)?$/.test(s)) return null;
  const [i, f = ""] = s.split(".");
  if (f.replace(/0+$/, "").length > scale) return null;
  const frac = f.replace(/0+$/, "");
  return frac ? `${BigInt(i)}.${frac}` : String(BigInt(i));
}

/** 0.1 g aniqlik: kg da ko'pi bilan 4 kasr xona. Miqdor (dona/qop) numeric(12,3). */
export const WEIGHT_SCALE = 4;
export const QTY_SCALE = 3;

export type LedgerMoveInput = {
  productId: number;
  movementType: MovementType;
  fromWh: number | null;
  toWh: number | null;
  quantity: string;
  weightKg: string | null;
  idempotencyKey: string;
  createdBy: string;
  note?: string;
  reason?: string | null;
  /** Ishlab chiqarish topshirig'i (bo'limga TRANSFER) — faqat productionIssue. */
  productionOrderId?: number | null;
  /** Top Mart savdosi (manba → C-08 TRANSFER) — faqat saleWriter, savdo bilan bitta tranzaksiyada. */
  topmartSaleId?: number | null;
  /** Bo'limga boshlang'ich qoldiq (admin, qo'lda IN) — faqat routes/department-stock. */
  departmentOpening?: boolean;
};

export type LedgerMoveResult = {
  movementId: number;
  replayed: boolean;
  productId: number;
  productName: string;
  quantity: number;
  weightKg: number;
};

const restriction = (released: boolean) => (w: { name: string; location_type: string | null }) =>
  protectedWarehouse(w.name, released) || w.location_type === "vehicle";

const productTypeFor = (kind: string | null) =>
  kind === "RAW_MATERIAL" ? "raw" : kind === "SEMI_FINISHED" ? "pre-finished" : "finished";

const fmt = (v: unknown) => String(Number(v));

async function movementResult(c: PoolClient, id: number, replayed: boolean): Promise<LedgerMoveResult> {
  const { rows } = await c.query(
    `SELECT id, product_id, product, COALESCE(quantity,0)::text q, COALESCE(weight_kg,0)::text kg
       FROM stock_movements WHERE id=$1`, [id]);
  const r = rows[0];
  return {
    movementId: Number(r.id), replayed, productId: Number(r.product_id), productName: String(r.product),
    quantity: Number(r.q), weightKg: Number(r.kg),
  };
}

/** Bitta harakat + inventory o'zgarishi, chaqiruvchining tranzaksiyasida. */
export async function ledgerMove(c: PoolClient, m: LedgerMoveInput): Promise<LedgerMoveResult> {
  if (!m.idempotencyKey) throw ledgerErr("IDEMPOTENCY_KEY", "idempotency_key majburiy");
  if (!["IN", "OUT", "TRANSFER"].includes(m.movementType)) throw ledgerErr("MOVEMENT_TYPE", m.movementType);
  await c.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`ledger:${m.idempotencyKey}`]);
  const prev = await c.query(`SELECT id FROM stock_movements WHERE idempotency_key=$1`, [m.idempotencyKey]);
  if (prev.rows.length) return movementResult(c, Number(prev.rows[0].id), true);

  const qtyNum = Number(m.quantity);
  const kgNum = m.weightKg == null ? null : Number(m.weightKg);
  if (!(qtyNum >= 0) || (kgNum != null && !(kgNum >= 0)) || (qtyNum === 0 && !kgNum)) {
    throw ledgerErr("AMOUNT", "Miqdor musbat bo‘lishi kerak");
  }
  const t = m.movementType;
  const src = t === "OUT" || t === "TRANSFER" ? m.fromWh : null;
  const dst = t === "IN" || t === "TRANSFER" ? m.toWh : null;
  if ((t === "OUT" || t === "TRANSFER") && src == null) throw ledgerErr("SOURCE", "Manba joy ko‘rsatilmagan");
  if ((t === "IN" || t === "TRANSFER") && dst == null) throw ledgerErr("TARGET", "Qabul joyi ko‘rsatilmagan");
  if (src != null && src === dst) throw ledgerErr("SAME_LOCATION", "Manba va qabul joyi bir xil");

  const whIds = [...new Set([src, dst].filter((w): w is number => w != null))].sort((a, b) => a - b);
  const whRows = await c.query(
    `SELECT id, name, location_type, active FROM warehouses WHERE id = ANY($1::int[]) ORDER BY id FOR NO KEY UPDATE`,
    [whIds]);
  const whs = new Map(whRows.rows.map((w) => [Number(w.id), w]));
  if (whs.size !== whIds.length || [...whs.values()].some((w) => !w.active)) {
    throw ledgerErr("LOCATION", "Joy topilmadi yoki faol emas");
  }
  const restricted = restriction(whRows.rows.some(w => w.name.trim().toUpperCase() === 'C-03') && await factoryReleased(c));
  // Yagona istisno: Top Mart savdosida tovar oddiy joydan C-08 ga TRANSFER bo'ladi.
  const topmartCredit = m.topmartSaleId != null && t === "TRANSFER" && dst != null
    && String(whs.get(dst)?.name ?? "").trim().toUpperCase() === "C-08"
    && whs.get(dst)?.location_type !== "vehicle"
    && src != null && !restricted(whs.get(src));
  if (!topmartCredit && [...whs.values()].some(restricted)) {
    throw ledgerErr("RESTRICTED_LOCATION", "C-08 va mashina joylari bu amal orqali o‘zgarmaydi");
  }
  if (m.departmentOpening && !(t === "IN" && dst != null && whs.get(dst).location_type === "department")) {
    throw ledgerErr("DEPARTMENT_OPENING", "Boshlang‘ich qoldiq faqat bo‘lim joyiga kirim sifatida yoziladi");
  }
  if (dst != null && whs.get(dst).location_type === "department" && m.productionOrderId == null
      && !m.departmentOpening) {
    throw ledgerErr("DEPARTMENT_TARGET", "Bo‘lim joyiga faqat ishlab chiqarish topshirig‘i orqali kiritiladi");
  }

  const pr = await c.query(
    `SELECT id, name, product_kind, active, lower(COALESCE(unit_type,'dona')) AS unit FROM products WHERE id=$1`,
    [m.productId]);
  const prod = pr.rows[0];
  if (!prod) throw ledgerErr("PRODUCT", `Mahsulot #${m.productId} topilmadi`);
  if (prod.unit !== "kg" && qtyNum <= 0) {
    throw ledgerErr("UNIT_MISMATCH", `${prod.name} donada hisoblanadi — dona sonini kiriting`);
  }
  if (prod.unit === "kg" && t === "IN" && !(kgNum && kgNum > 0)) {
    throw ledgerErr("UNIT_MISMATCH", `${prod.name} kg da hisoblanadi — kg kiriting`);
  }
  let ptype = productTypeFor(prod.product_kind);
  let kg: string = m.weightKg ?? "0";

  if (src != null) {
    const rows = (await c.query(
      `SELECT id, quantity::text q, COALESCE(weight_kg,0)::text kg, product_type
         FROM inventory WHERE warehouse_id=$1 AND product_id=$2 ORDER BY id FOR UPDATE`,
      [src, m.productId])).rows;
    if (rows.length > 1) {
      throw ledgerErr("DUPLICATE_ROWS", "Bu joyda mahsulot bir necha nom bilan turibdi — avval birlashtiring");
    }
    const haveQ = rows[0]?.q ?? "0";
    const haveKg = rows[0]?.kg ?? "0";
    // Arifmetika numeric'da (float emas): proporsional kg va yetarlilik tekshiruvi.
    const calc = (await c.query(
      `WITH v AS (SELECT $1::numeric q, $2::numeric kg_in, $3::numeric hq, $4::numeric hk)
       SELECT kg::text, (q > hq + 0.0005 OR kg > hk + 0.0005) AS short
         FROM (SELECT q, hq, hk,
                      COALESCE(kg_in, LEAST(CASE WHEN hq > 0 AND hk > 0 THEN hk * q / hq ELSE 0 END, hk)) kg
                 FROM v) x`,
      [m.quantity, m.weightKg, haveQ, haveKg])).rows[0];
    kg = calc.kg;
    if (calc.short) {
      throw ledgerErr("INSUFFICIENT", `Yetarli qoldiq yo‘q (bor: ${fmt(haveQ)} dona/qop, ${fmt(haveKg)} kg)`);
    }
    ptype = rows[0]?.product_type || ptype;
    await c.query(
      `UPDATE inventory SET quantity = GREATEST(0, quantity - $1::numeric),
              weight_kg = GREATEST(0, weight_kg - $2::numeric), updated_at = NOW() WHERE id=$3`,
      [m.quantity, kg, rows[0].id]);
  }

  const ins = await c.query(
    `INSERT INTO stock_movements
       (product, product_id, quantity, movement_type, from_warehouse_id, to_warehouse_id,
        note, created_by, product_type, weight_kg, reason, production_order_id, idempotency_key)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, NULLIF($10::numeric, 0),$11,$13,$12) RETURNING id`,
    [prod.name, m.productId, m.quantity, t, src, dst, m.note ?? "", m.createdBy, ptype, kg,
     m.reason ?? null, m.idempotencyKey, m.productionOrderId ?? null]);
  const mid = Number(ins.rows[0].id);

  if (dst != null) {
    const rows = (await c.query(
      `SELECT id FROM inventory WHERE warehouse_id=$1 AND product_id=$2 ORDER BY id FOR UPDATE`,
      [dst, m.productId])).rows;
    if (rows.length > 1) throw ledgerErr("DUPLICATE_ROWS", "Qabul joyida mahsulot bir necha nom bilan turibdi");
    if (rows.length) {
      await c.query(
        `UPDATE inventory SET quantity = quantity + $1::numeric, weight_kg = weight_kg + $2::numeric,
                updated_at = NOW() WHERE id=$3`, [m.quantity, kg, rows[0].id]);
    } else {
      const clash = await c.query(
        `SELECT product_id FROM inventory WHERE warehouse_id=$1 AND product=$2`, [dst, prod.name]);
      if (clash.rows.length) {
        throw ledgerErr("NAME_CONFLICT", `Qabul joyida «${prod.name}» nomi boshqa mahsulot qatorida turibdi`);
      }
      await c.query(
        `INSERT INTO inventory (warehouse_id, product, product_id, quantity, weight_kg, product_type, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,NOW())`, [dst, prod.name, m.productId, m.quantity, kg, ptype]);
    }
  }
  return movementResult(c, mid, false);
}

/** Python resolve_product_id bilan bir xil: aniq nom, keyin katalog aliasi. */
export async function resolveProductId(c: PoolClient, name: string): Promise<number | null> {
  const a = await c.query(`SELECT id FROM products WHERE name=$1`, [name]);
  if (a.rows.length) return Number(a.rows[0].id);
  const b = await c.query(`SELECT product_id FROM catalog_name_alias WHERE name=$1`, [name]);
  return b.rows.length ? Number(b.rows[0].product_id) : null;
}

/**
 * Bir nechta harakat bitta tranzaksiyada (savat). Biri rad etilsa — hech biri
 * yozilmaydi. Yozish rejimi (cutover darvozasi, maintenance) shu yerda tekshiriladi.
 */
export async function runLedgerTransaction<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  if (!(await isCatalogReady())) {
    throw ledgerErr("CATALOG_NOT_READY", "Yagona ledger hali yoqilmagan (migratsiya tugamagan)");
  }
  const mode = await getSystemMode();
  if (mode.mode === "maintenance") throw new LedgerError("SYSTEM_MAINTENANCE", mode.message ?? "", 503);
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const out = await fn(c);
    await c.query("COMMIT");
    return out;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    if ((e as { code?: string }).code === MAINTENANCE_SQLSTATE) {
      throw new LedgerError("SYSTEM_MAINTENANCE", (e as Error).message, 503);
    }
    throw e;
  } finally {
    c.release();
  }
}
