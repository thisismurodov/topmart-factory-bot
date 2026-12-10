import { Router, type IRouter } from "express";
import type { PoolClient } from "pg";
import { pool } from "@workspace/db";
import { UpdateCatalogProductProfileBody, ReplaceCatalogProductRecipeBody } from "@workspace/api-zod";
import { isCatalogReady } from "../lib/catalog-schema";
import { syncSalesCatalog } from "./products";

// Yagona katalog: mahsulot profili, 3 ruxsat va ID-retsept (#282).
// Har bir o'zgarish audit_logs ga DB triggeri orqali O'SHA tranzaksiyada yoziladi;
// kim o'zgartirgani `topmart.actor` sessiya sozlamasidan olinadi.
const router: IRouter = Router();

const NOT_MIGRATED = { error: "Yagona katalog hali yoqilmagan (migratsiya bajarilmagan).", code: "CATALOG_NOT_MIGRATED" };

const PROFILE_FIELDS = {
  productKind: "product_kind",
  canBeSold: "can_be_sold",
  canBeUsedInProduction: "can_be_used_in_production",
  canBeUsedAsSemiFinished: "can_be_used_as_semi_finished",
  standardText: "standard_text",
  technicalRequirements: "technical_requirements",
  unitWeightKg: "unit_weight_kg",
  normOutputPerInput: "norm_output_per_input",
  wastePct: "waste_pct",
} as const;

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

async function loadProfile(db: PoolClient | typeof pool, id: number) {
  const { rows } = await db.query(
    `SELECT id, name, unit_type, product_kind, can_be_sold, can_be_used_in_production,
            can_be_used_as_semi_finished, standard_text, technical_requirements,
            unit_weight_kg, norm_output_per_input, waste_pct
       FROM products WHERE id = $1`, [id]);
  if (!rows.length) return null;
  const p = rows[0];
  const recipe = await db.query(
    // to_jsonb(r)->>'part': ustun migratsiyadan oldin ham o'qish buzilmaydi (NULL = eski retsept).
    `SELECT r.id, r.component_product_id, c.name AS component_name, r.qty_per_unit, r.unit,
            to_jsonb(r)->>'part' AS part
       FROM product_recipes r JOIN products c ON c.id = r.component_product_id
      WHERE r.product_id = $1
      ORDER BY CASE to_jsonb(r)->>'part' WHEN 'outer' THEN 0 WHEN 'inner' THEN 1 ELSE 2 END, c.name`, [id]);
  return {
    id: p.id, name: p.name, unitType: p.unit_type, productKind: p.product_kind,
    canBeSold: p.can_be_sold, canBeUsedInProduction: p.can_be_used_in_production,
    canBeUsedAsSemiFinished: p.can_be_used_as_semi_finished,
    standardText: p.standard_text, technicalRequirements: p.technical_requirements,
    unitWeightKg: num(p.unit_weight_kg), normOutputPerInput: num(p.norm_output_per_input), wastePct: num(p.waste_pct),
    recipe: recipe.rows.map((r) => ({
      id: r.id, componentProductId: r.component_product_id, componentName: r.component_name,
      qtyPerUnit: Number(r.qty_per_unit), unit: r.unit, part: r.part ?? null,
    })),
  };
}

async function requireAdmin(userId: unknown): Promise<boolean> {
  const { rows } = await pool.query("SELECT role FROM admin_users WHERE id=$1", [userId]);
  return rows[0]?.role === "admin";
}

type RecipeLineIn = { componentProductId: number; qtyPerUnit: number; unit: string; part?: string | null };

/**
 * Retsept qismlari qoidasi (owner, 2026-12-10):
 *  - hammasi bo'sh → eski retsept (miqdor × kiritilgan kg/dona);
 *  - «Bir xil xomashyo» (single) → retseptda yagona qator;
 *  - aks holda kamida bitta «Ustki» (outer) va bitta «Ichki» (inner), hammasi kg:
 *    ustki = dona × miqdor, ichki = partiya umumiy kg − ustki.
 */
export function recipePartError(lines: RecipeLineIn[]): string | null {
  const parts = lines.map((l) => l.part ?? null);
  if (parts.every((p) => p == null)) return null;
  if (parts.some((p) => p == null)) return "Har bir qatorga qism tanlang (Ustki / Ichki / Bir xil xomashyo)";
  if (parts.includes("single")) {
    return lines.length === 1 ? null : "«Bir xil xomashyo» retseptda yagona qator bo‘lishi kerak";
  }
  if (!parts.includes("outer") || !parts.includes("inner")) {
    return "Retseptda kamida bitta «Ustki qism» va bitta «Ichki qism» bo‘lishi kerak";
  }
  if (lines.some((l) => l.unit !== "kg")) return "Ustki va ichki qism komponentlari kg da bo‘lishi kerak";
  return null;
}

function parseId(raw: string): number | null {
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

router.get("/catalog/status", async (_req, res): Promise<void> => {
  res.json({ ready: await isCatalogReady() });
});

router.get("/catalog/components", async (_req, res): Promise<void> => {
  if (!(await isCatalogReady())) { res.status(409).json(NOT_MIGRATED); return; }
  const { rows } = await pool.query(
    `SELECT id, name, unit_type, product_kind FROM products
      WHERE active AND (can_be_used_in_production OR can_be_used_as_semi_finished)
      ORDER BY name`);
  res.json(rows.map((r) => ({ id: r.id, name: r.name, unitType: r.unit_type, productKind: r.product_kind })));
});

router.get("/catalog/products/:id/profile", async (req, res): Promise<void> => {
  if (!(await isCatalogReady())) { res.status(409).json(NOT_MIGRATED); return; }
  const id = parseId(req.params.id);
  if (!id) { res.status(400).json({ error: "Noto‘g‘ri ID" }); return; }
  const p = await loadProfile(pool, id);
  if (!p) { res.status(404).json({ error: "Mahsulot topilmadi" }); return; }
  res.json(p);
});

router.patch("/catalog/products/:id/profile", async (req, res): Promise<void> => {
  if (!(await isCatalogReady())) { res.status(409).json(NOT_MIGRATED); return; }
  const id = parseId(req.params.id);
  const body = UpdateCatalogProductProfileBody.safeParse(req.body ?? {});
  if (!id || !body.success) { res.status(400).json({ error: "Profil maydonlari noto‘g‘ri" }); return; }
  if (!(await requireAdmin(req.userId))) { res.status(403).json({ error: "Faqat administrator o‘zgartira oladi." }); return; }

  const sets: string[] = [];
  const vals: unknown[] = [id];
  for (const [key, col] of Object.entries(PROFILE_FIELDS)) {
    const v = (body.data as Record<string, unknown>)[key];
    if (v === undefined) continue;
    vals.push(typeof v === "string" ? (v.trim() || null) : v);
    sets.push(`${col} = $${vals.length}`);
  }
  if (!sets.length) { res.status(400).json({ error: "O‘zgartiriladigan maydon yo‘q" }); return; }

  const client = await pool.connect();
  let committed = false;
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('topmart.actor', $1, true)", [`user:${req.userId}`]);
    const upd = await client.query(`UPDATE products SET ${sets.join(", ")} WHERE id = $1`, vals);
    if (!upd.rowCount) { await client.query("ROLLBACK"); res.status(404).json({ error: "Mahsulot topilmadi" }); return; }
    const p = await loadProfile(client, id);
    await client.query("COMMIT");
    committed = true;
    // Savdo ruxsati o'zgarsa — savdo bot (distribution) proyeksiyasi boshqa mahsulot
    // yozuvchilari kabi darhol sinxronlanadi (in_sales ko'zgu trigger orqali yangilangan).
    if (body.data.canBeSold !== undefined && p) {
      try {
        await syncSalesCatalog(p.name);
      } catch (err) {
        req.log.error({ err }, "catalog profile: sales catalog sync failed");
        res.status(502).json({ error: "Profil saqlandi, lekin savdo bot katalogi yangilanmadi. Qayta saqlang." });
        return;
      }
    }
    res.json(p);
  } catch (error: any) {
    if (committed) throw error;
    await client.query("ROLLBACK");
    if (error?.code === "23514") { res.status(400).json({ error: "Profil qiymatlari cheklovga mos emas" }); return; }
    req.log.error({ err: error }, "catalog profile update failed");
    res.status(503).json({ error: "Profil saqlanmadi. Qayta urinib ko‘ring." });
  } finally { client.release(); }
});

router.put("/catalog/products/:id/recipe", async (req, res): Promise<void> => {
  if (!(await isCatalogReady())) { res.status(409).json(NOT_MIGRATED); return; }
  const id = parseId(req.params.id);
  const body = ReplaceCatalogProductRecipeBody.safeParse(req.body ?? {});
  if (!id || !body.success) { res.status(400).json({ error: "Retsept noto‘g‘ri" }); return; }
  const lines = body.data.lines;
  const ids = lines.map((l) => l.componentProductId);
  if (ids.some((c) => !Number.isSafeInteger(c)) || new Set(ids).size !== ids.length) {
    res.status(400).json({ error: "Komponent ID butun son va takrorlanmas bo‘lishi kerak" }); return;
  }
  if (ids.includes(id)) { res.status(422).json({ error: "Mahsulot o‘zini o‘zi sarflay olmaydi" }); return; }
  const partErr = recipePartError(lines);
  if (partErr) { res.status(422).json({ error: partErr }); return; }
  const withParts = lines.some((l) => l.part != null);
  if (!(await requireAdmin(req.userId))) { res.status(403).json({ error: "Faqat administrator o‘zgartira oladi." }); return; }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('topmart.actor', $1, true)", [`user:${req.userId}`]);
    const prod = await client.query("SELECT id FROM products WHERE id=$1 FOR UPDATE", [id]);
    if (!prod.rows.length) { await client.query("ROLLBACK"); res.status(404).json({ error: "Mahsulot topilmadi" }); return; }

    const comps = await client.query(
      `SELECT id, name, lower(unit_type) unit, active, can_be_used_in_production, can_be_used_as_semi_finished
         FROM products WHERE id = ANY($1::int[])`, [ids]);
    const byId = new Map(comps.rows.map((c) => [c.id, c]));
    for (const l of lines) {
      const c = byId.get(l.componentProductId);
      if (!c) { await client.query("ROLLBACK"); res.status(422).json({ error: `Komponent #${l.componentProductId} topilmadi` }); return; }
      if (!c.active || !(c.can_be_used_in_production || c.can_be_used_as_semi_finished)) {
        await client.query("ROLLBACK");
        res.status(422).json({ error: `«${c.name}» ishlab chiqarishda ishlatishga ruxsat etilmagan` }); return;
      }
      if (c.unit !== l.unit) {
        await client.query("ROLLBACK");
        res.status(422).json({ error: `«${c.name}» birligi ${c.unit}, retseptda ${l.unit} — birlik mos emas` }); return;
      }
    }

    const existing = await client.query(
      "SELECT id, component_product_id, qty_per_unit, unit, to_jsonb(product_recipes)->>'part' AS part FROM product_recipes WHERE product_id=$1", [id]);
    const keep = new Set(ids);
    for (const r of existing.rows) {
      if (!keep.has(r.component_product_id)) await client.query("DELETE FROM product_recipes WHERE id=$1", [r.id]);
    }
    const old = new Map(existing.rows.map((r) => [r.component_product_id, r]));
    for (const l of lines) {
      const prev = old.get(l.componentProductId);
      const part = l.part ?? null;
      if (!prev) {
        // part ustuni faqat qism tanlanganda yoziladi — eski retseptlar migratsiyasiz ham saqlanadi.
        if (withParts) {
          await client.query(
            `INSERT INTO product_recipes (product_id, component_product_id, qty_per_unit, unit, source, part)
             VALUES ($1,$2,$3,$4,'manual',$5)`, [id, l.componentProductId, l.qtyPerUnit, l.unit, part]);
        } else {
          await client.query(
            `INSERT INTO product_recipes (product_id, component_product_id, qty_per_unit, unit, source)
             VALUES ($1,$2,$3,$4,'manual')`, [id, l.componentProductId, l.qtyPerUnit, l.unit]);
        }
      } else if (Number(prev.qty_per_unit) !== l.qtyPerUnit || prev.unit !== l.unit || (prev.part ?? null) !== part) {
        if (withParts || prev.part != null) {
          await client.query("UPDATE product_recipes SET qty_per_unit=$2, unit=$3, part=$4 WHERE id=$1",
            [prev.id, l.qtyPerUnit, l.unit, part]);
        } else {
          await client.query("UPDATE product_recipes SET qty_per_unit=$2, unit=$3 WHERE id=$1",
            [prev.id, l.qtyPerUnit, l.unit]);
        }
      }
    }
    const p = await loadProfile(client, id);
    await client.query("COMMIT");
    res.json(p);
  } catch (error: any) {
    await client.query("ROLLBACK");
    if (error?.code === "23514") { res.status(422).json({ error: "Retsept birligi komponent birligiga mos emas" }); return; }
    req.log.error({ err: error }, "catalog recipe update failed");
    res.status(503).json({ error: "Retsept saqlanmadi. Qayta urinib ko‘ring." });
  } finally { client.release(); }
});

export default router;
