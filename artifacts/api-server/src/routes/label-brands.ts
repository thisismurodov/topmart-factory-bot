import { Router, type IRouter } from "express";
import { z } from "zod";
import { pool } from "@workspace/db";

// Etiketka brendlari: bot partiya oxirida «Oddiy» + shu ro'yxatdagi faol
// brendlarni taklif qiladi. O'chirish = active=false (eski partiyalar nusxasi
// batch_label_brands'da saqlanadi, qayta chop etish buzilmaydi).
const router: IRouter = Router();

const SELECT = `SELECT id, name, phones, language, sort_order AS "sortOrder", active
                  FROM label_brands`;

const brandBody = z.object({
  name: z.string().trim().min(2).max(60),
  phones: z.string().max(200).default(""),
  language: z.enum(["uz", "ky"]).default("uz"),
  sortOrder: z.number().int().min(0).max(10000).default(100),
  active: z.boolean().default(true),
});

function normalizePhones(raw: string): string {
  return raw
    .split(/\r?\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .slice(0, 2)
    .join("\n");
}

router.get("/label-brands", async (_req, res): Promise<void> => {
  const r = await pool.query(`${SELECT} ORDER BY active DESC, sort_order, id`);
  res.json(r.rows);
});

router.post("/label-brands", async (req, res): Promise<void> => {
  const parsed = brandBody.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "Nom (kamida 2 harf), telefonlar va til (uz/ky) to'g'ri kiritilsin" });
    return;
  }
  const b = parsed.data;
  try {
    const r = await pool.query(
      `INSERT INTO label_brands (name, phones, language, sort_order, active)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, name, phones, language, sort_order AS "sortOrder", active`,
      [b.name, normalizePhones(b.phones), b.language, b.sortOrder, b.active],
    );
    res.status(201).json(r.rows[0]);
  } catch (e) {
    if ((e as { code?: string }).code === "23505") {
      res.status(409).json({ error: "Bu nomli brend allaqachon bor" });
      return;
    }
    throw e;
  }
});

router.patch("/label-brands/:id", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  const parsed = brandBody.partial().safeParse(req.body ?? {});
  if (!Number.isInteger(id) || id <= 0 || !parsed.success) {
    res.status(400).json({ error: "Noto'g'ri so'rov" });
    return;
  }
  const b = parsed.data;
  const sets: string[] = [];
  const vals: unknown[] = [];
  const add = (col: string, v: unknown) => {
    vals.push(v);
    sets.push(`${col} = $${vals.length}`);
  };
  if (b.name !== undefined) add("name", b.name);
  if (b.phones !== undefined) add("phones", normalizePhones(b.phones));
  if (b.language !== undefined) add("language", b.language);
  if (b.sortOrder !== undefined) add("sort_order", b.sortOrder);
  if (b.active !== undefined) add("active", b.active);
  if (sets.length === 0) {
    res.status(400).json({ error: "O'zgarish yo'q" });
    return;
  }
  vals.push(id);
  try {
    const r = await pool.query(
      `UPDATE label_brands SET ${sets.join(", ")} WHERE id = $${vals.length}
       RETURNING id, name, phones, language, sort_order AS "sortOrder", active`,
      vals,
    );
    if (r.rowCount === 0) {
      res.status(404).json({ error: "Brend topilmadi" });
      return;
    }
    res.json(r.rows[0]);
  } catch (e) {
    if ((e as { code?: string }).code === "23505") {
      res.status(409).json({ error: "Bu nomli brend allaqachon bor" });
      return;
    }
    throw e;
  }
});

export default router;
