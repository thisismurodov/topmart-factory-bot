import { Router, type IRouter, type Request, type Response } from "express";
import type { OmborAppRequest } from "../middleware/telegramInitData";
import { LedgerError, QTY_SCALE, WEIGHT_SCALE, canonicalDecimal, runLedgerTransaction } from "../lib/warehouseLedger";
import {
  cancelProductionOrder, issueToProduction, linesWithWorkers, outputInfo, productionOptions,
} from "../lib/productionIssue";
import { ensureOmborUser } from "./ombor-app-writes";

// ── Ombor Mini App: «Chiqim → maqsad → Ishlab chiqarish» ──────────────────────
// Bot «➖ Chiqim» oqimining ilova tomoni; qoidalar lib/productionIssue (bot bilan bir xil).

const router: IRouter = Router();
const OP_RE = /^[A-Za-z0-9_-]{8,80}$/;
const posId = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

function sendErr(res: Response, e: unknown): boolean {
  if (e instanceof LedgerError) {
    if (e.status === 503) res.setHeader("Retry-After", "60");
    res.status(e.status).json({ error: e.message, code: e.code, lineIndex: null });
    return true;
  }
  return false;
}
const bad = (res: Response, error: string) => res.status(400).json({ error, code: "INVALID", lineIndex: null });

router.get("/ombor-app/production/options", ensureOmborUser, async (req: Request, res: Response) => {
  const productId = posId(req.query.productId);
  if (!productId) { bad(res, "productId noto‘g‘ri"); return; }
  try {
    const opts = await productionOptions(productId);
    const lines = opts.purposes.includes("PRODUCTION") ? await linesWithWorkers() : [];
    res.json({ ...opts, lines });
  } catch (e) {
    if (sendErr(res, e)) return;
    throw e;
  }
});

router.get("/ombor-app/production/output-info", ensureOmborUser, async (req: Request, res: Response) => {
  const outputId = posId(req.query.outputId);
  if (!outputId) { bad(res, "outputId noto‘g‘ri"); return; }
  try {
    res.json(await outputInfo(outputId));
  } catch (e) {
    if (sendErr(res, e)) return;
    throw e;
  }
});

function parseBase(req: Request, res: Response) {
  const b = req.body ?? {};
  if (typeof b.clientOpId !== "string" || !OP_RE.test(b.clientOpId)) { bad(res, "clientOpId noto‘g‘ri"); return null; }
  const componentId = posId(b.componentId);
  const outputId = posId(b.outputId);
  const sourceWarehouseId = posId(b.sourceWarehouseId);
  if (!componentId || !outputId || !sourceWarehouseId) { bad(res, "Mahsulot yoki joy ID noto‘g‘ri"); return null; }
  const user = (req as OmborAppRequest).omborUser!;
  return { b, componentId, outputId, sourceWh: sourceWarehouseId, user,
    key: `ombor-app-porder:${user.telegramId}:${b.clientOpId}` };
}

router.post("/ombor-app/production/cancel", ensureOmborUser, async (req: Request, res: Response) => {
  const p = parseBase(req, res);
  if (!p) return;
  try {
    const r = await runLedgerTransaction((c) => cancelProductionOrder(c, {
      componentId: p.componentId, outputId: p.outputId, sourceWh: p.sourceWh, key: p.key, createdBy: p.user.name,
    }));
    res.status(r.replayed ? 200 : 201).json(r);
  } catch (e) {
    if (sendErr(res, e)) return;
    throw e;
  }
});

router.post("/ombor-app/production/issue", ensureOmborUser, async (req: Request, res: Response) => {
  const p = parseBase(req, res);
  if (!p) return;
  const lineId = posId(p.b.lineId);
  if (!lineId) { bad(res, "Bo‘lim tanlanmagan"); return; }
  const weightKg = p.b.weightKg == null || p.b.weightKg === "" ? null : canonicalDecimal(p.b.weightKg, WEIGHT_SCALE);
  const quantity = p.b.quantity == null || p.b.quantity === "" ? null : canonicalDecimal(p.b.quantity, QTY_SCALE);
  const bags = p.b.bags == null || p.b.bags === "" ? 0 : Number(p.b.bags);
  if ((p.b.weightKg != null && p.b.weightKg !== "" && weightKg == null)
      || (p.b.quantity != null && p.b.quantity !== "" && quantity == null)
      || !Number.isSafeInteger(bags) || bags < 0) {
    bad(res, "Miqdor noto‘g‘ri (kg ko‘pi bilan 4 kasr, qop butun son)");
    return;
  }
  const reasonNote = typeof p.b.reasonNote === "string" ? p.b.reasonNote.trim().slice(0, 500) : null;
  try {
    const r = await runLedgerTransaction((c) => issueToProduction(c, {
      componentId: p.componentId, outputId: p.outputId, sourceWh: p.sourceWh, lineId,
      weightKg, bags, quantity, reasonNote, key: p.key, createdBy: p.user.name,
    }));
    res.status(r.replayed ? 200 : 201).json(r);
  } catch (e) {
    if (sendErr(res, e)) return;
    throw e;
  }
});

export default router;
