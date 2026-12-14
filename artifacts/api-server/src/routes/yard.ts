import { Router, type IRouter } from "express";
import { pool } from "@workspace/db";
import {
  BindYardZoneBody,
  BindYardZoneResponse,
  GetYardZoneResponse,
  GetYardZoneParams,
} from "@workspace/api-zod";
import { binding, flowSql, validPeriod } from "../lib/yardFlow";
import {
  GetYardMaterialFlowQueryParams,
  GetYardMaterialFlowResponse,
} from "@workspace/api-zod";
import { readYardZone } from "../lib/yardZone";

const router: IRouter = Router();
router.get("/yard/material-flow", async (req, res): Promise<void> => {
  res.set("Cache-Control", "private, no-store");
  if (!req.userId) {
    res.status(401).json({ error: "Tizimga kiring." });
    return;
  }
  const parsed = GetYardMaterialFlowQueryParams.safeParse(req.query);
  if (
    !parsed.success ||
    !validPeriod(parsed.data.start, parsed.data.end) ||
    (parsed.data.after &&
      !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{6}:\d{20}[MO]$/.test(
        parsed.data.after,
      ))
  ) {
    res.status(400).json({ error: "Sana oralig‘i yoki sahifa noto‘g‘ri." });
    return;
  }
  const { start, end, after } = parsed.data;
  try {
    const db = await pool.connect();
    try {
      await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const line = await db.query(binding);
      if (line.rowCount !== 1) {
        res
          .status(409)
          .json({ error: "Shlanka 1 bo‘limining joylashuvini tekshiring." });
        return;
      }
      const result = await db.query(flowSql, [
        start,
        end,
        line.rows[0].id,
        after ?? "",
      ]);
      res.json(GetYardMaterialFlowResponse.parse(result.rows));
    } finally {
      try {
        await db.query("ROLLBACK");
      } finally {
        db.release();
      }
    }
  } catch (err) {
    req.log.error({ err }, "Yard material flow unavailable");
    if (!res.headersSent)
      res.status(503).json({ error: "Harakatlarni olib bo‘lmadi." });
  }
});
// Stable physical bay addresses, independent of mutable department names. B8-1-1 is an awning.
const zones = new Set([
  "B1-1-0",
  "B1-2-0",
  "B1-1-1",
  "B1-1-2",
  "B1-2-1",
  "B2-1-1",
  "B2-2-1",
  "B3-1-1",
  "B3-1-2",
  "B3-1-3",
  "B3-2-1",
  "B3-2-2",
  "B8-1-2",
  "B8-1-3",
  "B9-1-1",
  "B9-1-2",
]);
router.all("/yard/zones/:zone", (req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  if (!req.userId) {
    res.status(401).json({ error: "Tizimga kiring." });
    return;
  }
  const p = GetYardZoneParams.safeParse(req.params);
  if (!p.success || !zones.has(p.data.zone)) {
    res.status(404).json({ error: "Zona topilmadi." });
    return;
  }
  next();
});
router.get("/yard/zones/:zone", async (req, res): Promise<void> => {
  const snapshot = await readYardZone(pool, req.params.zone, req.userId!);
  res.json(GetYardZoneResponse.parse(snapshot));
});
router.put("/yard/zones/:zone", async (req, res): Promise<void> => {
  const b = BindYardZoneBody.safeParse(req.body);
  if (
    !b.success ||
    [b.data.lineId, b.data.previous].some(
      (id) =>
        id !== null && (!Number.isSafeInteger(id) || id < 1 || id > 2147483647),
    )
  ) {
    res.status(400).json({ error: "Bo‘lim raqami noto‘g‘ri." });
    return;
  }
  const { lineId, previous } = b.data,
    zone = req.params.zone;
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const user = await db.query(
      "SELECT role FROM admin_users WHERE id=$1 FOR SHARE",
      [req.userId],
    );
    if (user.rows[0]?.role !== "admin") {
      await db.query("ROLLBACK");
      res.status(403).json({ error: "Faqat admin biriktira oladi." });
      return;
    }
    await db.query(
      "SELECT pg_advisory_xact_lock(hashtext('yard-zone-bindings'))",
    );
    const current = await db.query(
      "SELECT line_id FROM yard_zone_bindings WHERE zone=$1 FOR UPDATE",
      [zone],
    );
    if ((current.rows[0]?.line_id ?? null) !== previous) {
      await db.query("ROLLBACK");
      res
        .status(409)
        .json({ error: "Biriktirish o‘zgargan. Qayta tekshiring." });
      return;
    }
    if (
      previous !== null &&
      previous !== lineId &&
      (
        await db.query(
          "SELECT 1 FROM production_machines WHERE zone=$1 AND line_id=$2 LIMIT 1",
          [zone, previous],
        )
      ).rowCount
    ) {
      await db.query("ROLLBACK");
      res
        .status(409)
        .json({
          error:
            "Bu joyda stanok bor. Avval stanoklarni boshqa joyga ko‘chiring.",
        });
      return;
    }
    if (lineId === null)
      await db.query("DELETE FROM yard_zone_bindings WHERE zone=$1", [zone]);
    else
      await db.query(
        `INSERT INTO yard_zone_bindings(zone,line_id) VALUES ($1,$2) ON CONFLICT(zone) DO UPDATE SET line_id=EXCLUDED.line_id`,
        [zone, lineId],
      );
    await db.query("COMMIT");
    res.json(BindYardZoneResponse.parse(b.data));
  } catch (err) {
    await db.query("ROLLBACK");
    if (["23503", "23505"].includes((err as { code: string }).code)) {
      res
        .status(409)
        .json({ error: "Bo‘lim yoki joy o‘zgargan. Ro‘yxatni yangilang." });
      return;
    }
    throw err;
  } finally {
    db.release();
  }
});
export default router;
