import { Router, type IRouter } from "express";
import { randomBytes } from "node:crypto";
import { pool } from "@workspace/db";
import { z } from "zod/v4";
const router: IRouter = Router();
const id = z.number().int().positive().max(2147483647);
const common = z.object({
  zone: z
    .string()
    .regex(/^B[0-9]+-[0-9]+-[0-9]+$/)
    .optional(),
  kind: z.string().trim().min(1).max(60),
  number: id.max(9999),
});
const change = z.union([
  common.extend({ count: id.max(100) }).strict(),
  common
    .extend({ id, revision: id, active: z.boolean(), destination: id })
    .strict(),
]);
router.use("/machines", async (req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  if (
    !req.userId ||
    !(
      await pool.query(
        "SELECT 1 FROM admin_users WHERE id=$1 AND role='admin'",
        [req.userId],
      )
    ).rowCount
  ) {
    res.status(403).json({ error: "Faqat admin uchun." });
    return;
  }
  next();
});
router.get("/machines/:line", async (req, res) => {
  const line = Number(req.params.line),
    range = z
      .object({ from: z.iso.date(), to: z.iso.date() })
      .safeParse(req.query);
  if (
    !id.safeParse(line).success ||
    !range.success ||
    range.data.from > range.data.to ||
    Date.parse(range.data.to) - Date.parse(range.data.from) > 365 * 86400000
  ) {
    res
      .status(400)
      .json({ error: "Sanalarni tekshiring (ko‘pi bilan 366 kun)." });
    return;
  }
  const { from, to } = range.data;
  const {
    rows: [data],
  } = await pool.query(
    `SELECT l.name,(SELECT value FROM db_meta WHERE key='machine_bot') bot,
 ARRAY(SELECT json_build_object('id',id,'name',pl.name,'zones',ARRAY(SELECT zone FROM yard_zone_bindings WHERE line_id=pl.id ORDER BY zone)) FROM production_lines pl ORDER BY pl.name) lines,
 ARRAY(SELECT json_build_object('id',id,'number',number,'kind',kind,'active',active,'revision',revision,'token',token,'zone',zone) FROM production_machines WHERE line_id=l.id ORDER BY number) machines,
 ARRAY(SELECT json_build_object('id',b.id,'code',b.batch_code,'worker',b.worker,'product',b.product,'qty',b.quantity,'kg',b.weight_kg,'operator',b.machine_operator,'zone',b.machine_zone,'machine',b.machine_id,'kind',b.machine_kind,'number',b.machine_number,'time',to_char(b.created_at AT TIME ZONE 'Asia/Tashkent','YYYY-MM-DD HH24:MI'))
 FROM batches b WHERE COALESCE(b.production_line_id,(SELECT min(p.line_id) FROM products p WHERE p.name=b.product HAVING count(*)=1))=l.id
 AND b.created_at >= ($2::date::timestamp AT TIME ZONE 'Asia/Tashkent') AND b.created_at < (($3::date+1)::timestamp AT TIME ZONE 'Asia/Tashkent') ORDER BY b.created_at DESC,b.id DESC) history
 FROM production_lines l WHERE l.id=$1`,
    [line, from, to],
  );
  if (!data) {
    res.status(404).json({ error: "Bo‘lim topilmadi." });
    return;
  }
  res.json(data);
});
router.post("/machines/:line", async (req, res) => {
  const line = Number(req.params.line),
    parsed = change.safeParse(req.body);
  if (!id.safeParse(line).success || !parsed.success) {
    res.status(400).json({ error: "Tur, raqam va sonni tekshiring." });
    return;
  }
  const v = parsed.data;
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    await db.query(
      "SELECT pg_advisory_xact_lock(hashtext('yard-zone-bindings'))",
    );
    const dest = "destination" in v ? v.destination : line;
    const addresses = (
      await db.query("SELECT zone FROM yard_zone_bindings WHERE line_id=$1", [
        dest,
      ])
    ).rows;
    const zone = v.zone ?? (addresses.length === 1 ? addresses[0].zone : null);
    if (!zone || !addresses.some((r) => r.zone === zone)) {
      await db.query("ROLLBACK");
      res
        .status(409)
        .json({ error: "Bo‘limga biriktirilgan bino va qavatni tanlang." });
      return;
    }
    if ("count" in v) {
      if (v.number + v.count > 10000) {
        await db.query("ROLLBACK");
        res.status(400).json({ error: "Oxirgi raqam 9999 dan oshmasin." });
        return;
      }
      await db.query(
        `INSERT INTO production_machines(line_id,kind,number,token,zone) SELECT $1,$2,$3::int+i::int-1,token,$5 FROM unnest($4::text[]) WITH ORDINALITY t(token,i)`,
        [
          line,
          v.kind,
          v.number,
          Array.from({ length: v.count }, () =>
            randomBytes(16).toString("hex"),
          ),
          zone,
        ],
      );
    } else if (
      !(
        await db.query(
          `UPDATE production_machines SET zone=$8,kind=$1,number=$2,active=$3,line_id=$4,revision=revision+1 WHERE line_id=$5 AND id=$6 AND revision=$7`,
          [
            v.kind,
            v.number,
            v.active,
            v.destination,
            line,
            v.id,
            v.revision,
            zone,
          ],
        )
      ).rowCount
    ) {
      await db.query("ROLLBACK");
      res.status(409).json({ error: "Stanok o‘zgargan. Ro‘yxatni yangilang." });
      return;
    }
    await db.query("COMMIT");
    res.json({ ok: true });
  } catch (e) {
    await db.query("ROLLBACK");
    const code = (e as { code?: string }).code;
    if (code === "23505" || code === "23503") {
      res.status(409).json({
        error:
          code === "23505"
            ? "Bu raqam bo‘limda band. Hech narsa saqlanmadi."
            : "Bo‘lim topilmadi.",
      });
      return;
    }
    throw e;
  } finally {
    db.release();
  }
});
export default router;
