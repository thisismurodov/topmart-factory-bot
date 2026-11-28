import { timingSafeEqual } from "node:crypto";
import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { pool } from "@workspace/db";
import { omborAppAuth, type OmborAppRequest } from "../middleware/telegramInitData";
import {
  LedgerError, QTY_SCALE, WEIGHT_SCALE, canonicalDecimal, ledgerMove, resolveProductId,
  runLedgerTransaction, type LedgerMoveResult, type MovementType,
} from "../lib/warehouseLedger";
import { createExternalPurchaseHandler, listExternalProductsHandler } from "./topmart";

// ── Ombor yozuvlari: Mini App (Telegram initData) + bot (WAREHOUSE_BOT_KEY) ──
// Ikkala kanal ham kirim/chiqim/o'tkazishni bitta yozuvchi — lib/warehouseLedger
// `ledgerMove` — orqali yozadi. Dashboard sessiyasi bu yo'llarga KIRA OLMAYDI:
// dashboard ombor yozuvlari cutoverdan keyin telegramOnlyWarehouseGuard bilan 409.

const router: IRouter = Router();

const TYPES = new Set<MovementType>(["IN", "OUT", "TRANSFER"]);
const TYPE_LABEL: Record<MovementType, string> = { IN: "kirim", OUT: "chiqim", TRANSFER: "o‘tkazish" };

/** ombor-app.ts routeri /ombor-app/* uchun auth'ni allaqachon bajargan bo'lishi mumkin. */
export function ensureOmborUser(req: Request, res: Response, next: NextFunction): void {
  if ((req as OmborAppRequest).omborUser) {
    next();
    return;
  }
  void omborAppAuth(req, res, next);
}

function sendLedgerError(res: Response, e: unknown, lineIndex: number | null = null): boolean {
  if (e instanceof LedgerError) {
    if (e.status === 503) res.setHeader("Retry-After", "60");
    res.status(e.status).json({ error: e.message, code: e.code, lineIndex });
    return true;
  }
  return false;
}

const optId = (v: unknown): number | null | undefined => {
  if (v == null) return null;
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
};

// ── Mini App: savat (bir nechta qator, bitta tranzaksiya) ─────────────────────
router.post("/ombor-app/movements/batch", ensureOmborUser, async (req: Request, res: Response) => {
  const user = (req as OmborAppRequest).omborUser!;
  const b = req.body ?? {};
  const bad = (error: string) => res.status(400).json({ error, code: "INVALID", lineIndex: null });
  if (typeof b.clientOpId !== "string" || !/^[A-Za-z0-9_-]{8,80}$/.test(b.clientOpId)) {
    bad("clientOpId noto‘g‘ri");
    return;
  }
  if (!TYPES.has(b.type)) {
    bad("Amal turi noto‘g‘ri (IN, OUT yoki TRANSFER)");
    return;
  }
  const type = b.type as MovementType;
  const fromWh = optId(b.fromWarehouseId);
  const toWh = optId(b.toWarehouseId);
  if (fromWh === undefined || toWh === undefined) {
    bad("Joy ID noto‘g‘ri");
    return;
  }
  const note = typeof b.note === "string" ? b.note.trim().slice(0, 300) : "";
  if (!Array.isArray(b.lines) || b.lines.length < 1 || b.lines.length > 50) {
    bad("Savatda 1–50 ta qator bo‘lishi kerak");
    return;
  }
  const lines: Array<{ productId: number; quantity: string; weightKg: string | null }> = [];
  for (const [i, l] of (b.lines as Array<Record<string, unknown>>).entries()) {
    const productId = optId(l?.productId);
    const quantity = canonicalDecimal(l?.quantity ?? "0", QTY_SCALE);
    const weightKg = l?.weightKg == null || l.weightKg === "" ? null : canonicalDecimal(l.weightKg, WEIGHT_SCALE);
    if (!productId || quantity == null || (l?.weightKg != null && l.weightKg !== "" && weightKg == null)) {
      res.status(400).json({
        error: `${i + 1}-qator: miqdor noto‘g‘ri (dona/qop ko‘pi bilan 3, kg ko‘pi bilan 4 kasr xona)`,
        code: "INVALID", lineIndex: i,
      });
      return;
    }
    lines.push({ productId, quantity, weightKg });
  }

  let lineIndex: number | null = null;
  const keyPrefix = `ombor-app:${user.telegramId}:${b.clientOpId}:`;
  const fullNote = `Mini App ${TYPE_LABEL[type]}${note ? `: ${note}` : ""}`;
  try {
    const out = await runLedgerTransaction(async (c) => {
      // Idempotentlik BUTUN savat uchun: savat atomar yoziladi (hammasi yoki hech biri),
      // shuning uchun shu clientOpId bo'yicha mavjud qatorlar = asl savat. Bir xil qayta
      // yuborish → asl natija; o'zgargan savat (qator qo'shilgan/olingan/boshqa miqdor) → 409.
      await c.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`ombor-app-op:${keyPrefix}`]);
      const prev = (await c.query(
        `SELECT id, idempotency_key, product_id, movement_type, from_warehouse_id, to_warehouse_id,
                quantity::text q, weight_kg::text kg, note
           FROM stock_movements WHERE idempotency_key = ANY($1::text[])`,
        [Array.from({ length: 50 }, (_, i) => keyPrefix + i)])).rows;
      if (prev.length) {
        const byIdx = new Map(prev.map((r) => [Number(String(r.idempotency_key).slice(keyPrefix.length)), r]));
        const same = prev.length === lines.length && lines.every((l, i) => {
          const r = byIdx.get(i);
          return r && Number(r.product_id) === l.productId && r.movement_type === type
            && (r.from_warehouse_id == null ? null : Number(r.from_warehouse_id)) === (type === "IN" ? null : fromWh)
            && (r.to_warehouse_id == null ? null : Number(r.to_warehouse_id)) === (type === "OUT" ? null : toWh)
            && Number(r.q) === Number(l.quantity)
            && (l.weightKg == null || Number(r.kg ?? 0) === Number(l.weightKg))
            && r.note === fullNote;
        });
        if (!same) {
          throw new LedgerError("OPERATION_CONFLICT",
            "Bu amal avval boshqa tarkib bilan saqlangan. Tarixni tekshiring va yangi savat oching.", 409);
        }
      }
      // Katalog birligi: kg mahsulotda qop soni butun, kg majburiy (0.1 g aniqlik).
      const units = await c.query(
        `SELECT id, LOWER(COALESCE(unit_type,'dona')) unit FROM products WHERE id = ANY($1::int[])`,
        [lines.map((l) => l.productId)]);
      const unitOf = new Map(units.rows.map((r) => [Number(r.id), String(r.unit)]));
      const results: LedgerMoveResult[] = [];
      for (const [i, l] of lines.entries()) {
        lineIndex = i;
        const unit = unitOf.get(l.productId);
        let weightKg = l.weightKg;
        if (unit === "kg") {
          if (!/^\d+$/.test(l.quantity)) throw new LedgerError("UNIT_MISMATCH", "Qop soni butun son bo‘lishi kerak");
          if (!(Number(weightKg) > 0)) throw new LedgerError("UNIT_MISMATCH", "Bu mahsulot kg da hisoblanadi — kg kiriting");
        } else if (weightKg == null && type === "IN") {
          weightKg = "0"; // bot bilan bir xil: donali kirim og'irliksiz
        }
        results.push(await ledgerMove(c, {
          productId: l.productId, movementType: type,
          fromWh: type === "IN" ? null : fromWh, toWh: type === "OUT" ? null : toWh,
          quantity: l.quantity, weightKg,
          idempotencyKey: keyPrefix + i,
          createdBy: user.name,
          note: fullNote,
          reason: `miniapp_${type.toLowerCase()}`,
        }));
      }
      return results;
    });
    const replayed = out.every((r) => r.replayed);
    res.status(replayed ? 200 : 201).json({
      replayed,
      movements: out.map((r) => ({
        movementId: r.movementId, productId: r.productId, productName: r.productName,
        quantity: r.quantity, weightKg: r.weightKg,
      })),
    });
  } catch (e) {
    if (sendLedgerError(res, e, lineIndex)) return;
    throw e;
  }
});

// ── Mini App: Top Mart tashqi xarid kirimi (C-03) — bot bilan bir xil handler ─
router.get("/ombor-app/external-products", ensureOmborUser, listExternalProductsHandler);
router.post("/ombor-app/external-purchases", ensureOmborUser, createExternalPurchaseHandler);

// ── Bot: record_movement shu yerga keladi (WAREHOUSE_BOT_KEY, faqat bot) ─────
export function requireWarehouseBotKey(req: Request, res: Response, next: NextFunction): void {
  const expected = process.env.WAREHOUSE_BOT_KEY;
  const provided = req.headers["x-warehouse-bot-key"];
  if (typeof expected === "string" && expected && typeof provided === "string" && provided) {
    const a = Buffer.from(provided);
    const bb = Buffer.from(expected);
    if (a.length === bb.length && timingSafeEqual(a, bb)) {
      next();
      return;
    }
  }
  res.status(401).json({ error: "Warehouse bot key required" });
}

const BOT_ROLES = ["admin", "packer", "omborchi"]; // bot inventory._is_allowed bilan bir xil

router.post("/ombor-bot/movements", requireWarehouseBotKey, async (req: Request, res: Response) => {
  const b = req.body ?? {};
  if (!TYPES.has(b.movementType) || typeof b.idempotencyKey !== "string" || !b.idempotencyKey
      || b.idempotencyKey.length > 200 || typeof b.product !== "string" || !b.product) {
    res.status(400).json({ error: "Noto‘g‘ri so‘rov", code: "INVALID" });
    return;
  }
  const fromWh = optId(b.fromWarehouseId);
  const toWh = optId(b.toWarehouseId);
  const quantity = canonicalDecimal(b.quantity ?? 0, QTY_SCALE);
  const weightKg = b.weightKg == null ? null : canonicalDecimal(b.weightKg, WEIGHT_SCALE);
  if (fromWh === undefined || toWh === undefined || quantity == null || (b.weightKg != null && weightKg == null)) {
    res.status(400).json({ error: "Miqdor yoki joy noto‘g‘ri (kg ko‘pi bilan 4 kasr xona)", code: "INVALID" });
    return;
  }
  // Operator: chat_id berilsa — rol bazadan (bot bilan bir xil ruxsat), ism ham bazadan.
  let createdBy = typeof b.createdBy === "string" ? b.createdBy.slice(0, 200) : "";
  const chat = req.headers["x-telegram-chat-id"];
  if (typeof chat === "string") {
    if (!/^-?[1-9]\d{0,18}$/.test(chat)) {
      res.status(400).json({ error: "x-telegram-chat-id noto‘g‘ri", code: "INVALID" });
      return;
    }
    const r = await pool.query(`SELECT role, worker_name FROM user_roles WHERE chat_id=$1`, [chat]);
    if (!r.rows.length || !BOT_ROLES.includes(r.rows[0].role)) {
      res.status(403).json({ error: "Ruxsat yo‘q", code: "FORBIDDEN" });
      return;
    }
    createdBy = r.rows[0].worker_name || createdBy || chat;
  }
  try {
    const out = await runLedgerTransaction(async (c) => {
      const pid = await resolveProductId(c, b.product);
      if (pid == null) throw new LedgerError("PRODUCT", `${b.product} katalogda yo‘q`);
      return ledgerMove(c, {
        productId: pid, movementType: b.movementType, fromWh, toWh, quantity, weightKg,
        idempotencyKey: b.idempotencyKey, createdBy,
        note: typeof b.note === "string" ? b.note.slice(0, 500) : "",
        reason: `bot_${String(b.movementType).toLowerCase()}`,
      });
    });
    res.status(out.replayed ? 200 : 201).json(out);
  } catch (e) {
    if (sendLedgerError(res, e)) return;
    throw e;
  }
});

export default router;
