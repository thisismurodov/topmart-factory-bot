import { factoryReleased, protectedNames } from "./topmartRelocation";
import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { pool } from "@workspace/db";
import { LedgerError, canonicalDecimal, ledgerMove, runLedgerTransaction } from "./warehouseLedger";
import { RECEIPT_BRAND, RECEIPT_PHONES, receiptDate, receiptMoney, renderReceiptPng } from "./receiptPng";

// ─────────────────────────────────────────────────────────────────────────────
// Yagona savdo yozuvchisi (cutoverdan keyin) — Ombor Mini App va Telegram bot
// «🛒 Savdo» / «💳 Nasiyalar» shu modul orqali yozadi:
//   • narx serverda mahsulot ID bo'yicha: mos hajm bosqichi, bo'lmasa asosiy narx;
//   • bitta savdo — bitta valyuta (UZS va USD aralashmaydi);
//   • dona — butun son; kg — ko'pi bilan 3 kasr xona (sale_items numeric(12,3));
//   • qoldiq yagona ledgerdan: ruxsat etilgan joylardan (C-08, mashina, bo'lim
//     joylari emas) eng katta qoldiqdan boshlab ledgerMove OUT; yetmasa — hech
//     narsa yozilmaydi (409 INSUFFICIENT);
//   • naqd / nasiya / aralash: to'langan va qarz serverda hisoblanadi;
//   • operation_key + request_fingerprint: bir xil qayta yuborish asl savdoni
//     qaytaradi, o'zgargan tarkib → 409 OPERATION_CONFLICT;
//   • Top Mart mijozi: faqat nasiya; tovar chiqib ketmaydi — o'sha joylardan
//     C-08 ga TRANSFER (sales.topmart_warehouse_id bilan, bitta tranzaksiyada).
// Nasiya to'lovi bot add_debt_payment qoidalari bilan bir xil, operation_key bilan.
// ─────────────────────────────────────────────────────────────────────────────

export type PaymentType = "naqd" | "nasiya" | "aralash";
export const PAYMENT_TYPES: PaymentType[] = ["naqd", "nasiya", "aralash"];

export type SaleInput = {
  customerId: number;
  items: Array<{ productId: number; quantity: string; bags?: number }>;
  paymentType: PaymentType;
  paidAmount: string | null;
  note: string;
  operationKey: string;
  createdBy: string;
};

export type SaleItemOut = {
  productName: string;
  saleType: string;
  quantity: number;
  unitPrice: number;
  currency: string;
  lineTotal: number;
};

export type SaleOut = {
  id: number;
  customerId: number;
  customerName: string;
  currency: string;
  paymentType: string;
  totalAmount: number;
  paidAmount: number;
  debtAmount: number;
  status: string;
  note: string;
  createdAt: string;
  items: SaleItemOut[];
};

export const SALE_QTY_SCALE = 3;
const MONEY_SCALE = 2;

const err = (code: string, message: string, status = 422) => new LedgerError(code, message, status);

/** Pul: butun "sent" (1/100) birligida hisoblash — float yaxlitlash xatosiz. */
const toCents = (v: string | number) => Math.round(Number(v) * 100);
const fromCents = (c: number) => c / 100;
/** Miqdor: 1/1000 birlikda (dona/kg, sale_items numeric(12,3)). */
const toMilli = (v: string | number) => Math.round(Number(v) * 1000);
/** Qoldiq: pastga yaxlitlash — mavjuddan ko'p chiqarilmaydi (ledger 0.0005 tolerantligiga tayanmaymiz). */
const floorMilli = (v: string | number) => Math.floor(Number(v) * 1000 + 1e-6);
const milliStr = (m: number) => {
  const neg = m < 0 ? "-" : "";
  const a = Math.abs(m);
  const i = Math.floor(a / 1000);
  const f = String(a % 1000).padStart(3, "0").replace(/0+$/, "");
  return neg + (f ? `${i}.${f}` : String(i));
};

export const isSaleUnitKg = (unit: string) => unit.toLowerCase() === "kg";

/** Sotuvga ruxsat etilgan joylar — dashboard POST /sales va bot bilan bir xil chegaralar. */
const eligibleWhSql = (released: boolean) => `
  w.active IS NOT FALSE
  AND COALESCE(w.location_type, 'general') NOT IN ('vehicle', 'department')
  AND COALESCE(w.kind, 'storage') <> 'department'
  AND UPPER(BTRIM(w.name)) NOT IN ${protectedNames(released)}`;

/** Mahsulot bo'yicha sotsa bo'ladigan qoldiq (dona soni yoki kg). */
export async function sellableStock(db: Pick<PoolClient, "query"> = pool, productIds?: number[]) {
  const { rows } = await db.query(
    `SELECT i.product_id, COALESCE(SUM(i.quantity),0)::text q, COALESCE(SUM(i.weight_kg),0)::text kg
       FROM inventory i JOIN warehouses w ON w.id = i.warehouse_id
      WHERE i.product_id IS NOT NULL AND ${eligibleWhSql(await factoryReleased(db))}
        AND ($1::int[] IS NULL OR i.product_id = ANY($1::int[]))
      GROUP BY i.product_id`,
    [productIds ?? null]);
  return new Map(rows.map((r) => [Number(r.product_id), { quantity: Number(r.q), weightKg: Number(r.kg) }]));
}

/** Sozlangan Top Mart mijozi ID (yo'q bo'lsa null). */
export async function topmartCustomerId(db: Pick<PoolClient, "query"> = pool): Promise<number | null> {
  const reg = await db.query(`SELECT to_regclass('distribution.topmart_config') IS NOT NULL AS ok`);
  if (!reg.rows[0]?.ok) return null;
  const r = await db.query(`SELECT customer_id FROM distribution.topmart_config WHERE id = 1`);
  return r.rows[0]?.customer_id == null ? null : Number(r.rows[0].customer_id);
}

/**
 * Top Mart mijozi bo'lsa — sozlangan C-08 ombori ID (sozlama qatori FOR SHARE —
 * savdo davomida o'zgarmaydi; C-08 qatorini ledgerMove qulflaydi), aks holda null. Sozlama buzilgan bo'lsa — rad.
 */
async function topmartWarehouseFor(c: PoolClient, customerId: number): Promise<number | null> {
  const reg = await c.query(`SELECT to_regclass('distribution.topmart_config') IS NOT NULL AS ok`);
  if (!reg.rows[0]?.ok) return null;
  const cfg = await c.query(
    `SELECT customer_id, central_warehouse_id FROM distribution.topmart_config WHERE id=1 FOR SHARE`);
  if (!cfg.rows.length || Number(cfg.rows[0].customer_id) !== customerId) return null;
  const w = await c.query(
    `SELECT id FROM warehouses
      WHERE id=$1 AND active IS NOT FALSE AND COALESCE(location_type,'general') <> 'vehicle'
        AND UPPER(BTRIM(name))='C-08'`, [cfg.rows[0].central_warehouse_id]);
  if (!w.rows.length) throw err("TOPMART_CONFIG", "Top Mart / C-08 sozlamasi mos emas — savdo yozilmadi", 409);
  return Number(w.rows[0].id);
}

/** Narx: mos hajm bosqichi (min ≤ miqdor ≤ max), bo'lmasa asosiy narx. resolveProductPrice bilan bir xil. */
async function priceFor(c: PoolClient, productId: number, qty: number, fallback: { price: string; currency: string }) {
  const t = await c.query(
    `SELECT price::text price, currency FROM product_price_tiers
      WHERE product_id=$1 AND min_quantity <= $2 AND max_quantity >= $2
      ORDER BY min_quantity LIMIT 1`, [productId, qty]);
  if (t.rows.length) return { price: String(t.rows[0].price), currency: String(t.rows[0].currency || "UZS") };
  return fallback;
}

export function saleFingerprint(s: Omit<SaleInput, "operationKey" | "createdBy">): string {
  return createHash("sha256").update(JSON.stringify({
    customerId: s.customerId,
    // bags faqat berilganda kiradi — eski (tarasiz) so'rovlarning izi o'zgarmaydi.
    items: s.items.map((i) => ({ productId: i.productId, quantity: canonicalDecimal(i.quantity, SALE_QTY_SCALE), bags: i.bags })),
    paymentType: s.paymentType,
    paidAmount: s.paymentType === "aralash" ? canonicalDecimal(s.paidAmount ?? "0", MONEY_SCALE) : null,
    note: s.note,
  })).digest("hex");
}

export async function loadSale(db: Pick<PoolClient, "query">, id: number): Promise<SaleOut | null> {
  const s = await db.query(
    `SELECT id, customer_id, customer_name, UPPER(COALESCE(currency,'UZS')) currency, payment_type,
            total_amount::text total, paid_amount::text paid, debt_amount::text debt, status, note, created_at
       FROM sales WHERE id=$1`, [id]);
  if (!s.rows.length) return null;
  const r = s.rows[0];
  const it = await db.query(
    `SELECT product_name, sale_type, quantity::text q, unit_price::text p, UPPER(currency) currency, line_total::text t
       FROM sale_items WHERE sale_id=$1 ORDER BY id`, [id]);
  return {
    id: Number(r.id), customerId: Number(r.customer_id), customerName: String(r.customer_name ?? ""),
    currency: String(r.currency), paymentType: String(r.payment_type ?? "naqd"),
    totalAmount: Number(r.total), paidAmount: Number(r.paid), debtAmount: Number(r.debt),
    status: String(r.status), note: String(r.note ?? ""),
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
    items: it.rows.map((x) => ({
      productName: String(x.product_name), saleType: String(x.sale_type), quantity: Number(x.q),
      unitPrice: Number(x.p), currency: String(x.currency), lineTotal: Number(x.t),
    })),
  };
}

/** Kiruvchi so'rovni tekshiradi (DB siz). Xato bo'lsa LedgerError (400). */
export function parseSaleBody(b: Record<string, unknown>): Omit<SaleInput, "operationKey" | "createdBy"> {
  const bad = (m: string) => err("INVALID", m, 400);
  const customerId = Number(b.customerId);
  if (!Number.isSafeInteger(customerId) || customerId <= 0) throw bad("Mijoz tanlanmagan");
  const paymentType = b.paymentType as PaymentType;
  if (!PAYMENT_TYPES.includes(paymentType)) throw bad("To‘lov turi noto‘g‘ri (naqd, nasiya yoki aralash)");
  if (!Array.isArray(b.items) || b.items.length < 1 || b.items.length > 100) throw bad("Savdoda 1–100 ta mahsulot bo‘lishi kerak");
  const items = (b.items as Array<Record<string, unknown>>).map((it, i) => {
    const productId = Number(it?.productId);
    const quantity = canonicalDecimal(it?.quantity, SALE_QTY_SCALE);
    if (!Number.isSafeInteger(productId) || productId <= 0 || quantity == null || !(Number(quantity) > 0)) {
      throw Object.assign(bad(`${i + 1}-qator: miqdor noto‘g‘ri (musbat, ko‘pi bilan 3 kasr xona)`), { lineIndex: i });
    }
    // kg mahsulot: qop/tara soni (ixtiyoriy, butun son ≥ 0) — kg dan kg, taradan tara ayriladi.
    let bags: number | undefined;
    if (it?.bags != null && it.bags !== "") {
      bags = Number(it.bags);
      if (!Number.isSafeInteger(bags) || bags < 0) {
        throw Object.assign(bad(`${i + 1}-qator: tara soni butun son bo‘lishi kerak (0 yoki musbat)`), { lineIndex: i });
      }
    }
    return bags === undefined ? { productId, quantity } : { productId, quantity, bags };
  });
  const seen = new Set<number>();
  for (const [i, it] of items.entries()) {
    if (seen.has(it.productId)) throw Object.assign(bad(`${i + 1}-qator: bu mahsulot savdoda allaqachon bor`), { lineIndex: i });
    seen.add(it.productId);
  }
  let paidAmount: string | null = null;
  if (paymentType === "aralash") {
    paidAmount = canonicalDecimal(b.paidAmount, MONEY_SCALE);
    if (paidAmount == null) throw bad("To‘langan summa noto‘g‘ri (ko‘pi bilan 2 kasr xona)");
  }
  const note = typeof b.note === "string" ? b.note.trim().slice(0, 300) : "";
  return { customerId, items, paymentType, paidAmount, note };
}

/**
 * Savdo yozish — bitta tranzaksiya: sales + sale_items + har qator uchun ledgerMove OUT.
 * Qaytaradi: { sale, replayed }.
 */
export async function createSale(input: SaleInput): Promise<{ sale: SaleOut; replayed: boolean }> {
  const fingerprint = saleFingerprint(input);
  return runLedgerTransaction(async (c) => {
    await c.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`sale-op:${input.operationKey}`]);
    const prev = await c.query(`SELECT id, request_fingerprint FROM sales WHERE operation_key=$1`, [input.operationKey]);
    if (prev.rows.length) {
      if (String(prev.rows[0].request_fingerprint) !== fingerprint) {
        throw err("OPERATION_CONFLICT", "Bu savdo avval boshqa tarkib bilan saqlangan. Savdolar ro‘yxatini tekshiring va yangi savdo oching.", 409);
      }
      return { sale: (await loadSale(c, Number(prev.rows[0].id)))!, replayed: true };
    }

    const cust = await c.query(`SELECT id, name FROM customers WHERE id=$1 AND deleted_at IS NULL`, [input.customerId]);
    if (!cust.rows.length) throw err("CUSTOMER", "Mijoz topilmadi", 404);
    const customerName = String(cust.rows[0].name);
    const released = await factoryReleased(c);
    const topmartWh = await topmartWarehouseFor(c, input.customerId);
    if (topmartWh != null && input.paymentType !== "nasiya") {
      throw err("TOPMART_NASIYA", "Top Mart’ga faqat nasiyaga beriladi — to‘lov turini «Nasiya» qiling");
    }

    const ids = input.items.map((i) => i.productId);
    const prods = await c.query(
      `SELECT id, name, LOWER(COALESCE(unit_type,'dona')) unit, active, can_be_sold,
              COALESCE(default_sale_price,0)::text price, UPPER(COALESCE(currency_type,'UZS')) currency
         FROM products WHERE id = ANY($1::int[])`, [ids]);
    const byId = new Map(prods.rows.map((p) => [Number(p.id), p]));

    type Line = { productId: number; name: string; unit: string; qtyMilli: number; bags: number | null; priceCents: number; currency: string; lineCents: number };
    const lines: Line[] = [];
    for (const [i, it] of input.items.entries()) {
      const p = byId.get(it.productId);
      const lineErr = (code: string, m: string, status = 422) => Object.assign(err(code, `${i + 1}-qator: ${m}`, status), { lineIndex: i });
      if (!p || p.active === false) throw lineErr("PRODUCT", "mahsulot topilmadi yoki faol emas");
      if (p.can_be_sold !== true) throw lineErr("NOT_SELLABLE", `«${p.name}» sotuvga ruxsat etilmagan`);
      const unit = String(p.unit) === "kg" ? "kg" : "dona";
      if (unit === "dona" && !/^\d+$/.test(it.quantity)) throw lineErr("UNIT_MISMATCH", `«${p.name}» donada sotiladi — butun son kiriting`);
      if (unit === "dona" && it.bags) throw lineErr("UNIT_MISMATCH", `«${p.name}» donada sotiladi — tara soni kerak emas`);
      const pr = await priceFor(c, it.productId, Number(it.quantity), { price: String(p.price), currency: String(p.currency) });
      const priceCents = toCents(pr.price);
      if (!(priceCents > 0)) throw lineErr("NO_PRICE", `«${p.name}» uchun sotuv narxi belgilanmagan`);
      const qtyMilli = toMilli(it.quantity);
      lines.push({
        productId: it.productId, name: String(p.name), unit, qtyMilli, bags: unit === "kg" && it.bags != null ? it.bags : null, priceCents,
        currency: String(pr.currency).toUpperCase(),
        lineCents: Math.round((qtyMilli * priceCents) / 1000),
      });
    }
    const currencies = [...new Set(lines.map((l) => l.currency))];
    if (currencies.length > 1) {
      throw err("MIXED_CURRENCY", "Bitta savdoda turli valyutadagi mahsulotlar (UZS va USD) bo‘lishi mumkin emas. Ularni alohida savdolarga ajrating.");
    }
    const currency = currencies[0]!;
    const totalCents = lines.reduce((s, l) => s + l.lineCents, 0);

    let paidCents: number;
    if (input.paymentType === "naqd") paidCents = totalCents;
    else if (input.paymentType === "nasiya") paidCents = 0;
    else {
      paidCents = toCents(input.paidAmount ?? "0");
      if (paidCents > totalCents) throw err("PAID_TOO_MUCH", "To‘langan summa jamidan ko‘p bo‘lishi mumkin emas");
    }
    const debtCents = totalCents - paidCents;
    const status = debtCents <= 0 ? "paid" : paidCents > 0 ? "partial" : "pending";

    const saleIns = await c.query(
      `INSERT INTO sales (customer_id, customer_name, status, note, total_amount, currency,
                          payment_type, paid_amount, debt_amount, operation_key, request_fingerprint,
                          topmart_warehouse_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [input.customerId, customerName, status, input.note, fromCents(totalCents), currency,
       input.paymentType, fromCents(paidCents), fromCents(debtCents), input.operationKey, fingerprint,
       topmartWh]);
    const saleId = Number(saleIns.rows[0].id);

    for (const [i, l] of lines.entries()) {
      await c.query(
        `INSERT INTO sale_items (sale_id, product_name, sale_type, quantity, unit_price, currency, line_total)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [saleId, l.name, l.unit, milliStr(l.qtyMilli), fromCents(l.priceCents), currency, fromCents(l.lineCents)]);

      const rows = (await c.query(
        `SELECT i.warehouse_id, COALESCE(SUM(i.quantity),0)::text q, COALESCE(SUM(i.weight_kg),0)::text kg
           FROM inventory i JOIN warehouses w ON w.id = i.warehouse_id
          WHERE i.product_id = $1 AND ${eligibleWhSql(released)}
          GROUP BY i.warehouse_id`, [l.productId])).rows
        .map((r) => ({ wh: Number(r.warehouse_id), bags: String(r.q), have: floorMilli(l.unit === "kg" ? r.kg : r.q) }))
        .filter((r) => r.have > 0)
        .sort((a, b) => b.have - a.have || a.wh - b.wh);
      const available = rows.reduce((s, r) => s + r.have, 0);
      if (available < l.qtyMilli) {
        throw Object.assign(err("INSUFFICIENT",
          `${i + 1}-qator: «${l.name}» yetarli emas (bor: ${milliStr(available)} ${l.unit}, so‘ralgan: ${milliStr(l.qtyMilli)} ${l.unit})`, 409),
          { lineIndex: i });
      }
      const rowBags = (r: { bags: string }) => (/^\d+(\.0+)?$/.test(r.bags) ? Number(r.bags) : 0);
      if (l.bags != null) {
        const bagsHave = rows.reduce((s, r) => s + rowBags(r), 0);
        if (l.bags > bagsHave) {
          throw Object.assign(err("INSUFFICIENT",
            `${i + 1}-qator: «${l.name}» tara yetarli emas (bor: ${bagsHave}, so‘ralgan: ${l.bags})`, 409), { lineIndex: i });
        }
      }
      let left = l.qtyMilli;
      let bagsLeft = l.bags ?? 0;
      for (const [k, r] of rows.entries()) {
        if (left <= 0) break;
        const take = Math.min(left, r.have);
        left -= take;
        // kg mahsulot: joydagi butun vazn sotilsa qop soni ham nolga tushadi (bo'sh qop qolmaydi);
        // aks holda kiritilgan tara soni (berilmagan bo'lsa 0) shu joydan ayriladi.
        let bagsTake = 0;
        if (l.unit === "kg") {
          bagsTake = take === r.have ? rowBags(r) : Math.min(bagsLeft, rowBags(r));
          bagsLeft = Math.max(0, bagsLeft - bagsTake);
        }
        await ledgerMove(c, {
          productId: l.productId,
          movementType: topmartWh != null ? "TRANSFER" : "OUT", fromWh: r.wh, toWh: topmartWh,
          topmartSaleId: topmartWh != null ? saleId : null,
          quantity: l.unit === "kg" ? String(bagsTake) : milliStr(take),
          weightKg: l.unit === "kg" ? milliStr(take) : null,
          idempotencyKey: `sale:${saleId}:${i}:${k}`,
          createdBy: input.createdBy,
          note: topmartWh != null ? `Top Mart sale #${saleId}` : `Savdo #${saleId}: ${customerName}`,
          reason: topmartWh != null ? "topmart_sale" : "sale",
        });
      }
    }

    if (input.paymentType === "aralash" && paidCents > 0) {
      await c.query(
        `INSERT INTO sale_payments (sale_id, amount, currency, note) VALUES ($1,$2,$3,'Boshlang''ich to''lov')`,
        [saleId, fromCents(paidCents), currency]);
    }
    return { sale: (await loadSale(c, saleId))!, replayed: false };
  });
}

export type PaymentOut = {
  saleId: number;
  amount: number;
  currency: string;
  paidAmount: number;
  debtAmount: number;
  status: string;
  replayed: boolean;
};

/**
 * Nasiya to'lovi — bot add_debt_payment qoidalari: qarz > 0, summa ≤ qarz + 0.01,
 * yangi qarz = max(0, qarz − summa), 0.01 dan kam bo'lsa «paid», aks holda «partial».
 * operation_key bir xil bo'lsa (shu savdo va shu summa) — avvalgi natija; boshqacha → 409.
 */
export async function addSalePayment(p: {
  saleId: number; amount: string; operationKey: string; note: string;
}): Promise<PaymentOut> {
  const amountCents = toCents(p.amount);
  if (!(amountCents > 0)) throw err("INVALID", "Summa musbat bo‘lishi kerak", 400);
  return runLedgerTransaction(async (c) => {
    await c.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`sale-pay:${p.operationKey}`]);
    const sale = await c.query(
      `SELECT id, UPPER(COALESCE(currency,'UZS')) currency, paid_amount::text paid, debt_amount::text debt, status
         FROM sales WHERE id=$1 FOR UPDATE`, [p.saleId]);
    if (!sale.rows.length) throw err("SALE", "Savdo topilmadi", 404);
    const s = sale.rows[0];
    const prev = await c.query(`SELECT sale_id, amount::text amount FROM sale_payments WHERE operation_key=$1`, [p.operationKey]);
    if (prev.rows.length) {
      if (Number(prev.rows[0].sale_id) !== p.saleId || toCents(prev.rows[0].amount) !== amountCents) {
        throw err("OPERATION_CONFLICT", "Bu to‘lov avval boshqa summa bilan saqlangan. Nasiyani tekshiring.", 409);
      }
      return {
        saleId: p.saleId, amount: fromCents(amountCents), currency: String(s.currency),
        paidAmount: Number(s.paid), debtAmount: Number(s.debt), status: String(s.status), replayed: true,
      };
    }
    const debtCents = toCents(s.debt);
    if (debtCents <= 0) throw err("NO_DEBT", "Bu savdoda nasiya yo‘q");
    if (amountCents > debtCents + 1) {
      throw err("OVERPAY", `Summa nasiyadan ko‘p (qolgan: ${fromCents(debtCents).toFixed(2)} ${s.currency})`);
    }
    const newPaid = toCents(s.paid) + amountCents;
    const newDebt = Math.max(0, debtCents - amountCents);
    const status = newDebt < 1 ? "paid" : "partial";
    await c.query(`UPDATE sales SET paid_amount=$1, debt_amount=$2, status=$3 WHERE id=$4`,
      [fromCents(newPaid), fromCents(newDebt), status, p.saleId]);
    await c.query(
      `INSERT INTO sale_payments (sale_id, amount, currency, note, operation_key) VALUES ($1,$2,$3,$4,$5)`,
      [p.saleId, fromCents(amountCents), s.currency, p.note.slice(0, 200), p.operationKey]);
    return {
      saleId: p.saleId, amount: fromCents(amountCents), currency: String(s.currency),
      paidAmount: fromCents(newPaid), debtAmount: fromCents(newDebt), status, replayed: false,
    };
  });
}

// ── Chek matni (bot receipt.build_receipt_text bilan bir xil format) ──────────
const money = receiptMoney;
const tashkentStr = receiptDate;
const center = (s: string, w: number) => {
  const pad = Math.max(0, w - s.length);
  const l = Math.floor(pad / 2);
  return " ".repeat(l) + s + " ".repeat(pad - l);
};

export function buildReceiptText(sale: SaleOut): string {
  const W = 30;
  const sep = "=".repeat(W);
  const sub = "-".repeat(W);
  const out = [sep, center(RECEIPT_BRAND, W), ...RECEIPT_PHONES.map((p) => center(p, W)), center("Savdo cheki", W), sep,
    `Chek:  #${sale.id}`, `Sana:  ${tashkentStr(sale.createdAt)}`, `Mijoz: ${sale.customerName}`, sub];
  sale.items.forEach((it, i) => {
    out.push(`${i + 1}. ${it.productName}`);
    out.push(`   ${Number(it.quantity)} ${it.saleType} x ${money(it.unitPrice, it.currency)}`);
    out.push(`   = ${money(it.lineTotal, it.currency)}`);
  });
  out.push(sub, `JAMI:  ${money(sale.totalAmount, sale.currency)}`);
  if (sale.debtAmount > 0) {
    out.push(`To'landi: ${money(sale.paidAmount, sale.currency)}`, `Nasiya:   ${money(sale.debtAmount, sale.currency)}`);
  }
  out.push(sep, center("Xaridingiz uchun rahmat!", W));
  return "```\n" + out.join("\n").replace(/```/g, "'''") + "\n```";
}

/** Chekni Telegram chatga PNG rasm qilib yuboradi (bot bilan bir xil token). Rasm chiqmasa — matn chek.
 *  Best-effort: false = umuman yuborilmadi (savdo baribir saqlangan). */
export async function sendReceipt(chatId: number, sale: SaleOut): Promise<boolean> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return false;
  const base = process.env.TELEGRAM_API_BASE || "https://api.telegram.org";
  try {
    const png = renderReceiptPng(sale);
    const form = new FormData();
    form.append("chat_id", String(chatId));
    form.append("caption", `🧾 Chek #${sale.id}`);
    form.append("photo", new Blob([new Uint8Array(png)], { type: "image/png" }), `chek_${sale.id}.png`);
    const r = await fetch(`${base}/bot${token}/sendPhoto`, {
      method: "POST", body: form, signal: AbortSignal.timeout(15000),
    });
    if (r.ok) return true;
  } catch {
    // rasm chiqmadi — matn chekka tushamiz
  }
  try {
    const r = await fetch(`${base}/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: buildReceiptText(sale), parse_mode: "Markdown" }),
      signal: AbortSignal.timeout(8000),
    });
    return r.ok;
  } catch {
    return false;
  }
}
