import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { pool } from "@workspace/db";
import type { OmborAppRequest } from "../middleware/telegramInitData";
import { LedgerError, canonicalDecimal } from "../lib/warehouseLedger";
import { sellableColumn } from "../lib/catalog-schema";
import {
  addSalePayment, createSale, loadSale, parseSaleBody, sellableStock, sendReceipt, topmartCustomerId,
} from "../lib/saleWriter";
import { ensureOmborUser, requireWarehouseBotKey } from "./ombor-app-writes";

// ── Savdo: Ombor Mini App (Telegram initData, admin va omborchi) + bot (WAREHOUSE_BOT_KEY, admin) ──
// Ikkala kanal ham yagona yozuvchi — lib/saleWriter — orqali yozadi.
// Mini App: savdo va nasiya admin va omborchiga ochiq (egasi talabi, 2026-11-30).

const router: IRouter = Router();

const SALE_ROLES = new Set(["admin", "omborchi"]);
function requireSaleRole(req: Request, res: Response, next: NextFunction): void {
  if (!SALE_ROLES.has(String((req as OmborAppRequest).omborUser?.role))) {
    res.status(403).json({ error: "Savdo faqat admin va omborchi uchun" });
    return;
  }
  next();
}
const mini = [ensureOmborUser, requireSaleRole];

function sendErr(res: Response, e: unknown): boolean {
  if (e instanceof LedgerError) {
    if (e.status === 503) res.setHeader("Retry-After", "60");
    const lineIndex = (e as { lineIndex?: number }).lineIndex;
    res.status(e.status).json({ error: e.message, code: e.code, lineIndex: lineIndex ?? null });
    return true;
  }
  return false;
}

const OP_RE = /^[A-Za-z0-9_-]{8,80}$/;
const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
/** Musbat butun ID parametri; noto'g'ri bo'lsa 404 (yo'l mos emas). */
function idParam(req: Request, res: Response, key: string): number | null {
  const v = String(req.params[key] ?? "");
  if (!/^[1-9]\d{0,9}$/.test(v)) {
    res.status(404).json({ error: "Topilmadi" });
    return null;
  }
  return Number(v);
}
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v));

// ── Katalog: narx, bosqichlar, valyuta, sotsa bo'ladigan qoldiq ────────────────
router.get("/ombor-app/sales/catalog", ...mini, async (_req, res) => {
  const col = await sellableColumn();
  const prods = await pool.query(
    `SELECT id, name, COALESCE(sku,'') sku, LOWER(COALESCE(unit_type,'dona')) unit,
            COALESCE(default_sale_price,0)::text price, UPPER(COALESCE(currency_type,'UZS')) currency
       FROM products WHERE active IS NOT FALSE AND ${col} = TRUE ORDER BY name`);
  const tiers = await pool.query(
    `SELECT product_id, min_quantity::text mn, max_quantity::text mx, price::text price, UPPER(currency) currency
       FROM product_price_tiers ORDER BY product_id, min_quantity`);
  const byProd = new Map<number, Array<{ minQuantity: number; maxQuantity: number; price: number; currency: string }>>();
  for (const t of tiers.rows) {
    const k = Number(t.product_id);
    if (!byProd.has(k)) byProd.set(k, []);
    byProd.get(k)!.push({ minQuantity: num(t.mn), maxQuantity: num(t.mx), price: num(t.price), currency: String(t.currency) });
  }
  const stock = await sellableStock();
  res.json(prods.rows.map((p) => {
    const unitType = p.unit === "kg" ? "kg" : "dona";
    const s = stock.get(Number(p.id));
    return {
      id: Number(p.id), name: String(p.name), sku: String(p.sku), unitType,
      price: num(p.price), currency: String(p.currency), tiers: byProd.get(Number(p.id)) ?? [],
      available: s ? (unitType === "kg" ? s.weightKg : s.quantity) : 0,
      // kg mahsulotdagi qop/tara soni (C-25 ip kabi): savdoda kg bilan birga tara soni ham so'raladi.
      availableBags: s && unitType === "kg" ? s.quantity : 0,
    };
  }));
});

// ── Mijozlar ──────────────────────────────────────────────────────────────────
router.get("/ombor-app/sales/customers", ...mini, async (req, res) => {
  const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 80) : "";
  const tm = await topmartCustomerId();
  const r = await pool.query(
    `SELECT id, name, COALESCE(phone,'') phone, COALESCE(company,'') company FROM customers
      WHERE deleted_at IS NULL
        AND ($1 = '' OR name ILIKE '%' || $1 || '%' OR phone ILIKE '%' || $1 || '%' OR company ILIKE '%' || $1 || '%')
      ORDER BY (id = $2) DESC NULLS LAST, name LIMIT 200`, [q, tm]);
  // Top Mart (C-03) — ro'yxat boshida, belgisi bilan: savdo nasiya + C-03 ga o'tkazish.
  res.json(r.rows.map((c) => ({
    id: Number(c.id), name: String(c.name), phone: String(c.phone), company: String(c.company),
    topmart: tm != null && Number(c.id) === tm,
  })));
});

router.post("/ombor-app/sales/customers", ...mini, async (req, res) => {
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  const phone = typeof req.body?.phone === "string" ? req.body.phone.trim().slice(0, 40) : "";
  if (name.length < 2 || name.length > 100) {
    res.status(400).json({ error: "Mijoz nomi 2–100 belgi bo‘lishi kerak" });
    return;
  }
  // Ikki marta bosilsa ikkinchi mijoz yaratilmasin: bir xil nom + telefon → mavjudi qaytadi.
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`customer-new:${name.toLowerCase()}`]);
    const ex = await c.query(
      `SELECT id, name, phone, company FROM customers
        WHERE deleted_at IS NULL AND lower(btrim(name)) = lower($1) AND COALESCE(phone,'') = $2 LIMIT 1`, [name, phone]);
    const row = ex.rows[0] ?? (await c.query(
      `INSERT INTO customers (name, phone) VALUES ($1,$2) RETURNING id, name, phone, company`, [name, phone])).rows[0];
    await c.query("COMMIT");
    const tm = await topmartCustomerId();
    res.status(ex.rows.length ? 200 : 201).json({
      id: Number(row.id), name: String(row.name), phone: String(row.phone ?? ""), company: String(row.company ?? ""),
      topmart: tm != null && Number(row.id) === tm,
    });
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
});

// ── Savdo yaratish (Mini App) ────────────────────────────────────────────────
router.post("/ombor-app/sales", ...mini, async (req, res) => {
  const user = (req as OmborAppRequest).omborUser!;
  const b = req.body ?? {};
  if (typeof b.clientOpId !== "string" || !OP_RE.test(b.clientOpId)) {
    res.status(400).json({ error: "clientOpId noto‘g‘ri", code: "INVALID", lineIndex: null });
    return;
  }
  try {
    const parsed = parseSaleBody(b);
    const { sale, replayed } = await createSale({
      ...parsed, operationKey: `ombor-app-sale:${user.telegramId}:${b.clientOpId}`, createdBy: user.name,
    });
    // Chek faqat birinchi yozuvda (qayta yuborishda ikkinchi chek yuborilmaydi).
    const receiptSent = replayed ? false : await sendReceipt(user.telegramId, sale);
    res.status(replayed ? 200 : 201).json({ replayed, receiptSent, sale });
  } catch (e) {
    if (sendErr(res, e)) return;
    throw e;
  }
});

// ── Savdolar ro'yxati (bugun / 7 kun, mijoz bo'yicha) ─────────────────────────
router.get("/ombor-app/sales", ...mini, async (req, res) => {
  const period = req.query.period === "week" ? "week" : "today";
  const customerId = req.query.customerId == null || req.query.customerId === "" ? null : Number(req.query.customerId);
  if (customerId != null && !(Number.isSafeInteger(customerId) && customerId > 0)) {
    res.status(400).json({ error: "customerId noto‘g‘ri" });
    return;
  }
  // Toshkent kuni (UTC+5): bugun 00:00 dan yoki 6 kun oldingi 00:00 dan.
  const r = await pool.query(
    `SELECT s.id, s.customer_id, s.customer_name, UPPER(COALESCE(s.currency,'UZS')) currency, s.payment_type,
            s.total_amount::text total, s.paid_amount::text paid, s.debt_amount::text debt, s.status, s.created_at,
            (SELECT count(*)::int FROM sale_items si WHERE si.sale_id = s.id) item_count
       FROM sales s
      WHERE s.created_at >= (date_trunc('day', now() AT TIME ZONE 'Asia/Tashkent') - make_interval(days => $1))
                             AT TIME ZONE 'Asia/Tashkent'
        AND ($2::int IS NULL OR s.customer_id = $2)
      ORDER BY s.created_at DESC, s.id DESC LIMIT 300`,
    [period === "week" ? 6 : 0, customerId]);
  res.json(r.rows.map((s) => ({
    id: Number(s.id), customerId: Number(s.customer_id), customerName: String(s.customer_name ?? ""),
    currency: String(s.currency), paymentType: String(s.payment_type ?? "naqd"),
    totalAmount: num(s.total), paidAmount: num(s.paid), debtAmount: num(s.debt),
    status: String(s.status), createdAt: iso(s.created_at), itemCount: Number(s.item_count),
  })));
});

router.get("/ombor-app/sales/:id", ...mini, async (req, res) => {
  const id = idParam(req, res, "id");
  if (id == null) return;
  const sale = await loadSale(pool, id);
  if (!sale) {
    res.status(404).json({ error: "Savdo topilmadi" });
    return;
  }
  res.json(sale);
});

// ── Nasiyalar ────────────────────────────────────────────────────────────────
const DEBT_WHERE = `s.status IN ('pending','partial') AND COALESCE(s.debt_amount,0) > 0`;

router.get("/ombor-app/debts", ...mini, async (_req, res) => {
  const r = await pool.query(
    `SELECT s.customer_id, MAX(s.customer_name) customer_name, COALESCE(MAX(c.phone),'') phone,
            COALESCE(SUM(s.debt_amount) FILTER (WHERE UPPER(COALESCE(s.currency,'UZS'))='USD'),0)::text usd,
            COALESCE(SUM(s.debt_amount) FILTER (WHERE UPPER(COALESCE(s.currency,'UZS'))='UZS'),0)::text uzs,
            count(*)::int n, MIN(s.created_at) oldest
       FROM sales s LEFT JOIN customers c ON c.id = s.customer_id
      WHERE ${DEBT_WHERE}
      GROUP BY s.customer_id ORDER BY MIN(s.created_at)`);
  const customers = r.rows.map((x) => ({
    customerId: Number(x.customer_id), customerName: String(x.customer_name ?? ""), phone: String(x.phone),
    debtUsd: num(x.usd), debtUzs: num(x.uzs), saleCount: Number(x.n), oldestSale: iso(x.oldest),
  }));
  res.json({
    customerCount: customers.length,
    totalUsd: Math.round(customers.reduce((s, c) => s + c.debtUsd, 0) * 100) / 100,
    totalUzs: Math.round(customers.reduce((s, c) => s + c.debtUzs, 0) * 100) / 100,
    customers,
  });
});

router.get("/ombor-app/debts/:customerId", ...mini, async (req, res) => {
  const customerId = idParam(req, res, "customerId");
  if (customerId == null) return;
  const r = await pool.query(
    `SELECT s.id, s.total_amount::text total, s.paid_amount::text paid, s.debt_amount::text debt,
            UPPER(COALESCE(s.currency,'UZS')) currency, s.status, COALESCE(s.note,'') note, s.created_at
       FROM sales s WHERE s.customer_id = $1 AND ${DEBT_WHERE} ORDER BY s.created_at DESC`,
    [customerId]);
  res.json(r.rows.map((s) => ({
    id: Number(s.id), totalAmount: num(s.total), paidAmount: num(s.paid), debtAmount: num(s.debt),
    currency: String(s.currency), status: String(s.status), note: String(s.note), createdAt: iso(s.created_at),
  })));
});

router.post("/ombor-app/sales/:id/payments", ...mini, async (req, res) => {
  const saleId = idParam(req, res, "id");
  if (saleId == null) return;
  const user = (req as OmborAppRequest).omborUser!;
  const b = req.body ?? {};
  const amount = canonicalDecimal(b.amount, 2);
  if (typeof b.clientOpId !== "string" || !OP_RE.test(b.clientOpId) || amount == null) {
    res.status(400).json({ error: "Summa yoki clientOpId noto‘g‘ri (ko‘pi bilan 2 kasr xona)", code: "INVALID", lineIndex: null });
    return;
  }
  try {
    const out = await addSalePayment({
      saleId, amount,
      operationKey: `ombor-app-pay:${user.telegramId}:${b.clientOpId}`,
      note: `Mini App to'lov (${user.name})`,
    });
    res.status(out.replayed ? 200 : 201).json(out);
  } catch (e) {
    if (sendErr(res, e)) return;
    throw e;
  }
});

// ── Bot: «🛒 Savdo» va «💳 Nasiyalar» yozuvlari (WAREHOUSE_BOT_KEY + admin chat) ─
async function botAdmin(req: Request, res: Response): Promise<{ chat: string; name: string } | null> {
  const chat = req.headers["x-telegram-chat-id"];
  if (typeof chat !== "string" || !/^-?[1-9]\d{0,18}$/.test(chat)) {
    res.status(400).json({ error: "x-telegram-chat-id kerak", code: "INVALID" });
    return null;
  }
  const r = await pool.query(`SELECT role, worker_name FROM user_roles WHERE chat_id=$1`, [chat]);
  if (!r.rows.length || r.rows[0].role !== "admin") {
    res.status(403).json({ error: "Savdo faqat admin uchun", code: "FORBIDDEN" });
    return null;
  }
  return { chat, name: String(r.rows[0].worker_name || chat) };
}

router.post("/ombor-bot/sales", requireWarehouseBotKey, async (req, res) => {
  const who = await botAdmin(req, res);
  if (!who) return;
  const b = req.body ?? {};
  if (typeof b.operationKey !== "string" || !OP_RE.test(b.operationKey)) {
    res.status(400).json({ error: "operationKey noto‘g‘ri", code: "INVALID" });
    return;
  }
  try {
    const parsed = parseSaleBody(b);
    const { sale, replayed } = await createSale({
      ...parsed, operationKey: `bot-sale:${who.chat}:${b.operationKey}`, createdBy: who.name,
    });
    // Chek rasmi API'dan yuboriladi (Mini App bilan bir xil dizayn); bot faqat yuborilmasa o'zi zaxira chek chiqaradi.
    const receiptSent = replayed ? false : await sendReceipt(Number(who.chat), sale);
    res.status(replayed ? 200 : 201).json({ replayed, receiptSent, sale });
  } catch (e) {
    if (sendErr(res, e)) return;
    throw e;
  }
});

router.post("/ombor-bot/sales/:id/payments", requireWarehouseBotKey, async (req, res) => {
  const saleId = idParam(req, res, "id");
  if (saleId == null) return;
  const who = await botAdmin(req, res);
  if (!who) return;
  const b = req.body ?? {};
  const amount = canonicalDecimal(b.amount, 2);
  if (typeof b.operationKey !== "string" || !OP_RE.test(b.operationKey) || amount == null) {
    res.status(400).json({ error: "Summa yoki operationKey noto‘g‘ri", code: "INVALID" });
    return;
  }
  try {
    const out = await addSalePayment({
      saleId, amount, operationKey: `bot-pay:${who.chat}:${b.operationKey}`,
      note: typeof b.note === "string" ? b.note : "Bot orqali to'lov",
    });
    res.status(out.replayed ? 200 : 201).json(out);
  } catch (e) {
    if (sendErr(res, e)) return;
    throw e;
  }
});

export default router;
