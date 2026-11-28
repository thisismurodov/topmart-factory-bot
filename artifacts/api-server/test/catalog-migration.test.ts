import { beforeAll, afterAll, describe, it, expect } from "vitest";
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import pg from "pg";

// ─────────────────────────────────────────────────────────────────────────────
// Yagona katalog migratsiyasi (#282) — to'liq oqim, FAQAT lokal loopback bazada.
//   1. Bo'sh baza → bot init_db + distribution init_db + API initDb (fresh boot):
//      init kodi katalog obyektlarini YARATMASLIGI kerak (sxema faqat migratsiyadan).
//   2. Fikstura → migratsiya: aniq moslik bog'lanadi, o'xshash nom/birlik farqi →
//      migration_review va DARVOZA (exit 3), bazaga ledger yozuvi yo'q.
//   3. Egasi hal qiladi → 2-ishga tushirish: backfill, ID-retsept (o'z-o'zini sarflovchi
//      qator o'tkaziladi), tasdiqlash hisoboti; 3-ishga tushirish — no-op.
//   4. Birlik CHECK, audit (o'sha tranzaksiya), savdo ruxsati filtri, API marshrutlari.
//   5. Tarixiy hisobotlar (inventar, ledger qatorlari) o'zgarmagan.
// ─────────────────────────────────────────────────────────────────────────────

const adminUrl = process.env.DATABASE_URL;
if (!adminUrl) throw new Error("DATABASE_URL must be set");
const host = new URL(adminUrl).hostname;
if (!["127.0.0.1", "localhost", "::1"].includes(host)) {
  throw new Error(`catalog-migration test faqat lokal bazada ishlaydi (host=${host})`);
}

const TMP_DB = `catalog_mig_test_${process.pid}_${Date.now()}`;
const tmpUrl = (() => { const u = new URL(adminUrl); u.pathname = `/${TMP_DB}`; return u.toString(); })();
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const MIGRATE = path.join(root, "scripts/cutover/migrate_catalog.py");
const TOOLS = path.join(root, "scripts/cutover/cutover_tools.py");

let pool: pg.Pool;
let server: Server;
let apiUrl: string;
let adminId = 0;
let viewerId = 0;

function childEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/DATABASE.*URL|^PG/.test(k)) delete env[k];
  env.DATABASE_URL = tmpUrl;
  env.CATALOG_MIGRATION_DIST_SCHEMA = "distribution";
  return env;
}

function migrate(...args: string[]) {
  const r = spawnSync("python3", [MIGRATE, ...args, "--dsn", tmpUrl], { env: childEnv(), encoding: "utf8" });
  return { code: r.status, out: `${r.stdout}\n${r.stderr}` };
}

async function q<T = any>(sql: string, args: unknown[] = []): Promise<T[]> {
  return (await pool.query(sql, args)).rows as T[];
}

async function call(method: string, p: string, body?: unknown, user = adminId) {
  const r = await fetch(`${apiUrl}${p}`, {
    method, headers: { "content-type": "application/json", "x-test-user": String(user) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, json: await r.json().catch(() => null) };
}

async function historical() {
  const inv = await q("SELECT warehouse_id, product, quantity::text, weight_kg::text FROM inventory ORDER BY 1,2");
  const sm = await q("SELECT id, product, quantity::text, movement_type FROM stock_movements ORDER BY id");
  const sales = await q("SELECT count(*)::int n FROM sales");
  return { inv, sm, sales };
}

let before: Awaited<ReturnType<typeof historical>>;
let ids: Record<string, number> = {};

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${TMP_DB}`);
  await admin.end();

  // 1. Fresh boot — production tartibida.
  const env = childEnv();
  for (const [cwd, cmd, args] of [
    [path.join(root, "artifacts/telegram-bot"), "python3", ["-c", "from bot.database import init_db; init_db()"]],
    [path.join(root, "artifacts/distribution-bot"), "python3", ["-c", "import main; main.init_db()"]],
    [root, "pnpm", ["--filter", "@workspace/api-server", "exec", "tsx", "src/run-init-db.ts"]],
  ] as const) {
    const r = spawnSync(cmd, [...args], { cwd, env, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`fresh boot failed: ${cmd} ${args.join(" ")}\n${r.stderr}`);
  }

  process.env.DATABASE_URL = tmpUrl;
  delete process.env.RAILWAY_DATABASE_URL;
  const db = await import("@workspace/db");
  pool = db.pool as unknown as pg.Pool;

  // Fikstura.
  const ins = async (name: string, unit: string, inSales: boolean) =>
    (await q(`INSERT INTO products (name, sku, unit_type, rate_type, in_sales, in_production, active)
              VALUES ($1,$2,$3,$3,$4,TRUE,TRUE) RETURNING id`, [name, `T-${name.replace(/\W+/g, "")}`, unit, inSales]))[0].id;
  ids.arqon = await ins("Arqon 6mm", "dona", true);
  ids.ipOq = await ins("Ip Oq", "kg", false);
  ids.qop = await ins("Qop ip 800 gramm", "dona", false);
  ids.self = await ins("Granula", "kg", false);
  ids.qopRaw = await ins("Qop ip 800 gramm xom", "kg", false);
  const raw = async (name: string, unit: string) =>
    (await q(`INSERT INTO raw_materials (name, unit, unit_type) VALUES ($1,$2,$2) RETURNING id`, [name, unit]))[0].id;
  const rIp = await raw("Ip Oq", "kg");                 // aniq moslik
  const rQop = await raw("Qop ip 800 gramm", "kg");     // nom bir xil, birlik farq → review
  const rPoli = await raw("Polipropilen Ko'k", "kg");   // o'xshashi yo'q → yangi RAW_MATERIAL
  const rGran = await raw("Granula", "kg");             // o'z-o'zini sarflovchi retsept uchun
  // Prodda product_name→products(name) FK bor; bu yerda u olib tashlanadi, toki 06_recipes chiqish
  // mahsulotini nom emas, backfill qilingan product_id (alias orqali ham) dan olishi isbotlansin.
  await q(`ALTER TABLE product_materials DROP CONSTRAINT IF EXISTS product_materials_product_name_fkey`);
  await q(`INSERT INTO product_materials (product_name, raw_material_id, quantity_required) VALUES
           ('Arqon 6mm',$1,0.25), ('Granula',$2,1), ('Arqon 6mm',$3,0.1),
           -- Chiqish nomi faqat egasi tasdiqlagan alias orqali topiladi (regressiya: nom bo'yicha qayta qidirilmasin).
           ('Arqon 6 mm',$4,0.05)`, [rIp, rGran, rQop, rPoli]);
  const wh = (await q(`INSERT INTO warehouses (name) VALUES ('C-TEST') RETURNING id`))[0].id;
  await q(`INSERT INTO inventory (warehouse_id, product, quantity) VALUES ($1,'Arqon 6mm',40)`, [wh]);
  await q(`INSERT INTO stock_movements (product, quantity, movement_type, to_warehouse_id, product_type)
           VALUES ('Arqon 6mm',40,'IN',$1,'finished'), ('Arqon 6 mm',3,'IN',$1,'finished'),
                  ('Qop ip 800 gramm',7,'IN',$1,'raw'), ('Qop ip 800 gramm',2,'IN',$1,'finished')`, [wh]);
  // Xomashyo nomi bir xil nomdagi (boshqa birlikdagi) mahsulot bilan to'qnashadigan WIP qatori.
  await q(`INSERT INTO wip_movements (line_id, movement_type, raw_material, weight_kg) VALUES (1,'RECEIVE','Qop ip 800 gramm',5)`);
  adminId = (await q(`INSERT INTO admin_users (username, password_hash, role) VALUES ('cat_admin','x','admin') RETURNING id`))[0].id;
  viewerId = (await q(`INSERT INTO admin_users (username, password_hash, role) VALUES ('cat_view','x','viewer') RETURNING id`))[0].id;
  before = await historical();

  const { default: catalog } = await import("../src/routes/catalog");
  const { default: salesProducts } = await import("../src/routes/sales-products");
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.userId = Number(req.headers["x-test-user"] ?? 0);
    (req as unknown as { log: Record<string, () => void> }).log = { error() {}, info() {}, warn() {} };
    next();
  });
  app.use("/api", catalog);
  app.use("/api", salesProducts);
  server = app.listen(0);
  apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 180_000);

afterAll(async () => {
  server?.close();
  await pool?.end();
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND pid<>pg_backend_pid()`, [TMP_DB]);
  await admin.query(`DROP DATABASE IF EXISTS ${TMP_DB}`);
  await admin.end();
});

describe("katalog migratsiyasi (#282)", () => {
  it("qabul tekshiruvi ro'yxati migratsiya ustunlari bilan bir xil", () => {
    const code = `import sys; sys.path.insert(0, "${path.join(root, "scripts/cutover")}")
import migrate_catalog as m, cutover_tools as t
a = [("public" if s == "main" else "distribution", tb, c, p) for s, tb, c, p in m.LEDGER_COLUMNS]
assert a == t.REQUIRED_PRODUCT_ID, (a, t.REQUIRED_PRODUCT_ID)`;
    const r = spawnSync("python3", ["-c", code], { env: childEnv(), encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
  });

  it("fresh boot: bot/API init katalog sxemasini yaratmaydi", async () => {
    const [r] = await q(`SELECT to_regclass('product_recipes') rec, to_regclass('migration_runs') mr,
      EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='products' AND column_name='can_be_sold') col`);
    expect(r).toEqual({ rec: null, mr: null, col: false });
  });

  it("migratsiyadan oldin: eski xulq — katalog API 409, savdo ro'yxati in_sales bo'yicha", async () => {
    expect((await call("GET", "/api/catalog/status")).json).toEqual({ ready: false });
    expect((await call("GET", `/api/catalog/products/${ids.arqon}/profile`)).status).toBe(409);
    const list = (await call("GET", "/api/sales-products")).json.map((p: any) => p.name);
    expect(list).toEqual(["Arqon 6mm"]);
  });

  it("1-ishga tushirish: noaniq moslik reviewga tushadi va migratsiya to'xtaydi", async () => {
    const r = migrate("run", "--no-backup", "--report-dir", `/tmp/${TMP_DB}`);
    expect(r.code, r.out).toBe(3);
    const review = await q(`SELECT kind, name FROM migration_review WHERE status='OPEN' ORDER BY name`);
    expect(review).toEqual([
      { kind: "LEDGER_NAME", name: "Arqon 6 mm" },
      { kind: "RAW_MATERIAL", name: "Qop ip 800 gramm" },
    ]);
    const steps = (await q(`SELECT step FROM migration_runs ORDER BY step`)).map((s) => s.step);
    expect(steps).toEqual(["01_schema", "03_classify"]);
    expect((await q(`SELECT count(*)::int n FROM stock_movements WHERE product_id IS NOT NULL`))[0].n).toBe(0);
    const created = await q(`SELECT name, product_kind, in_sales, can_be_sold FROM products WHERE product_kind='RAW_MATERIAL'`);
    expect(created).toEqual([{ name: "Polipropilen Ko'k", product_kind: "RAW_MATERIAL", in_sales: false, can_be_sold: false }]);
    // Darvoza ochiq turganda qayta ishga tushirish ham to'xtaydi va hech narsa yozmaydi.
    const again = migrate("run", "--no-backup", "--report-dir", `/tmp/${TMP_DB}`);
    expect(again.code).toBe(3);
    expect((await q(`SELECT count(*)::int n FROM migration_runs`))[0].n).toBe(2);
  });

  it("qisman migratsiya CUTOVER-READY bo'la olmaydi (qabul sharti 1 = FAIL, 2/7 dalilsiz PENDING)", async () => {
    const acc = runAcceptance();
    expect(acc[1]).toBe("FAIL");
    expect(acc[2]).toBe("PENDING");
    expect(acc[7]).toBe("PENDING");
  });

  it("birligi farq qiladigan xomashyo bog'lanishi rad etiladi (miqdor konvertatsiyasiz o'zgarmaydi)", async () => {
    // CLI: dona mahsulotga bog'lash rad etiladi.
    const bad = migrate("resolve", "--kind", "RAW_MATERIAL", "--name", "Qop ip 800 gramm", "--product-id", String(ids.qop), "--by", "test");
    expect(bad.code).toBe(1);
    expect(bad.out).toContain("RAD ETILDI");
    // CLI ni chetlab SQL bilan hal qilinsa ham migratsiya to'xtaydi va hech narsa yozmaydi.
    await q(`UPDATE migration_review SET status='RESOLVED', resolved_product_id=$1, resolved_by='sql'
              WHERE name='Qop ip 800 gramm'`, [ids.qop]);
    await q(`UPDATE migration_review SET status='RESOLVED', resolved_product_id=$1, resolved_by='sql'
              WHERE name='Arqon 6 mm'`, [ids.arqon]);
    const r = migrate("run", "--no-backup", "--report-dir", `/tmp/${TMP_DB}`);
    expect(r.code, r.out).toBe(4);
    expect(r.out).toContain("birligi");
    expect((await q(`SELECT count(*)::int n FROM raw_material_product_map WHERE method='OWNER_REVIEW'`))[0].n).toBe(0);
    expect((await q(`SELECT step FROM migration_runs WHERE step='04_owner_links'`))).toEqual([]);
    await q(`UPDATE migration_review SET status='OPEN', resolved_product_id=NULL, resolved_by=NULL`);
  });

  it("egasi hal qilgach: backfill (xomashyo qatorlari tasdiqlangan ID bilan), ID-retsept, hisobot; 3-ishga tushirish — no-op", async () => {
    expect(migrate("resolve", "--kind", "LEDGER_NAME", "--name", "Arqon 6 mm", "--product-id", String(ids.arqon), "--by", "test").code).toBe(0);
    expect(migrate("resolve", "--kind", "RAW_MATERIAL", "--name", "Qop ip 800 gramm", "--product-id", String(ids.qopRaw), "--by", "test").code).toBe(0);
    const r = migrate("run", "--no-backup", "--report-dir", `/tmp/${TMP_DB}`);
    expect(r.code, r.out).toBe(0);
    expect((await q(`SELECT count(*)::int n FROM stock_movements WHERE product_id IS NULL`))[0].n).toBe(0);
    expect((await q(`SELECT product_id FROM stock_movements WHERE product='Arqon 6 mm'`))[0].product_id).toBe(ids.arqon);
    // Bir xil nom: xomashyo qatori → tasdiqlangan xomashyo mahsuloti; tayyor mahsulot qatori → o'sha nomdagi mahsulot.
    const sm = await q(`SELECT product_type, product_id FROM stock_movements WHERE product='Qop ip 800 gramm' ORDER BY product_type`);
    expect(sm).toEqual([{ product_type: "finished", product_id: ids.qop }, { product_type: "raw", product_id: ids.qopRaw }]);
    expect((await q(`SELECT raw_material_product_id FROM wip_movements`))[0].raw_material_product_id).toBe(ids.qopRaw);
    const recipes = await q(`SELECT product_id, component_product_id, qty_per_unit::text q, unit, source
                               FROM product_recipes ORDER BY component_product_id`);
    ids.poli = (await q(`SELECT id FROM products WHERE name='Polipropilen Ko''k'`))[0].id;
    expect(recipes).toEqual([
      { product_id: ids.arqon, component_product_id: ids.ipOq, q: "0.250000", unit: "kg", source: "migration" },
      { product_id: ids.arqon, component_product_id: ids.qopRaw, q: "0.100000", unit: "kg", source: "migration" },
      // alias «Arqon 6 mm» → Arqon 6mm (backfill qilingan product_materials.product_id)
      { product_id: ids.arqon, component_product_id: ids.poli, q: "0.050000", unit: "kg", source: "migration" },
    ]);
    const done = await q(`SELECT detail FROM migration_runs WHERE step='06_recipes'`);
    expect(done[0].detail.skipped_self_consuming).toHaveLength(1);
    const rep = JSON.parse(readFileSync(`/tmp/${TMP_DB}/catalog-migration.json`, "utf8"));
    expect(rep.verification).toMatchObject({ ok: true, raw_identity_conflicts: {}, raw_unit_mismatches: [] });

    const third = migrate("run", "--no-backup", "--report-dir", `/tmp/${TMP_DB}`);
    expect(third.code).toBe(0);
    expect(third.out).toContain("Bazaga hech narsa yozilmadi");
  });

  it("tarixiy hisobot ma'lumotlari o'zgarmagan", async () => {
    expect(await historical()).toEqual(before);
  });

  it("birlik CHECK: komponent birligiga mos kelmagan retsept rad etiladi", async () => {
    await expect(q(`INSERT INTO product_recipes (product_id, component_product_id, qty_per_unit, unit)
                    VALUES ($1,$2,1,'dona')`, [ids.qop, ids.ipOq])).rejects.toMatchObject({ code: "23514" });
    await expect(q(`INSERT INTO product_recipes (product_id, component_product_id, qty_per_unit, unit)
                    VALUES ($1,$2,1,'litr')`, [ids.qop, ids.ipOq])).rejects.toMatchObject({ code: "23514" });
    await expect(q(`UPDATE products SET unit_type='dona' WHERE id=$1`, [ids.ipOq])).rejects.toMatchObject({ code: "23514" });
  });

  it("API: profil va retsept tahriri, ruxsat va audit", async () => {
    // Katalog tayyorligi keshi — testda darhol yangilanadi.
    (await import("../src/lib/catalog-schema")).resetCatalogReadyCache();
    expect((await call("GET", "/api/catalog/status")).json).toEqual({ ready: true });

    expect((await call("PATCH", `/api/catalog/products/${ids.arqon}/profile`, { wastePct: 2 }, viewerId)).status).toBe(403);
    expect((await call("PATCH", `/api/catalog/products/${ids.arqon}/profile`, { wastePct: 100 })).status).toBe(400);

    const ok = await call("PATCH", `/api/catalog/products/${ids.arqon}/profile`,
      { productKind: "FINISHED_GOOD", standardText: "O'z DSt 1234", unitWeightKg: 0.5, wastePct: 2 });
    expect(ok.status, JSON.stringify(ok.json)).toBe(200);
    expect(ok.json).toMatchObject({ productKind: "FINISHED_GOOD", unitWeightKg: 0.5, wastePct: 2, canBeSold: true });
    const audit = await q(`SELECT changed_by, old_data, new_data FROM audit_logs
                            WHERE action='CATALOG_PROFILE_UPDATE' AND record_id=$1 ORDER BY id DESC LIMIT 1`, [String(ids.arqon)]);
    expect(audit[0].changed_by).toBe(`user:${adminId}`);
    expect(audit[0].old_data).toMatchObject({ product_kind: null, waste_pct: null });
    expect(audit[0].new_data).toMatchObject({ product_kind: "FINISHED_GOOD", waste_pct: 2 });

    // Ruxsatsiz komponent → 422; ruxsat berilgach — saqlanadi.
    let rec = await call("PUT", `/api/catalog/products/${ids.arqon}/recipe`,
      { lines: [{ componentProductId: ids.ipOq, qtyPerUnit: 0.3, unit: "kg" }] });
    expect(rec.status).toBe(422);
    await call("PATCH", `/api/catalog/products/${ids.ipOq}/profile`, { canBeUsedInProduction: true });
    rec = await call("PUT", `/api/catalog/products/${ids.arqon}/recipe`,
      { lines: [{ componentProductId: ids.ipOq, qtyPerUnit: 0.3, unit: "dona" }] });
    expect(rec.status).toBe(422);
    rec = await call("PUT", `/api/catalog/products/${ids.arqon}/recipe`,
      { lines: [{ componentProductId: ids.ipOq, qtyPerUnit: 0.3, unit: "kg" }] });
    expect(rec.status, JSON.stringify(rec.json)).toBe(200);
    expect(rec.json.recipe).toMatchObject([{ componentProductId: ids.ipOq, qtyPerUnit: 0.3, unit: "kg" }]);
    const ra = await q(`SELECT action, old_data->>'component_product_id' comp FROM audit_logs
                         WHERE table_name='product_recipes' AND changed_by=$1 ORDER BY id`, [`user:${adminId}`]);
    expect(ra).toHaveLength(3);
    expect(ra).toEqual(expect.arrayContaining([
      { action: "RECIPE_DELETE", comp: String(ids.qopRaw) },
      { action: "RECIPE_DELETE", comp: String(ids.poli) },
      { action: "RECIPE_UPDATE", comp: String(ids.ipOq) },
    ]));

    // Komponentlar ro'yxati faqat ruxsat etilganlarni beradi.
    const comps = (await call("GET", "/api/catalog/components")).json.map((c: any) => c.id);
    expect(comps).toEqual([ids.ipOq]);
  });

  it("savdo: faqat can_be_sold; eski in_sales yozuvchisi bilan sinxron", async () => {
    // Katalog PATCH savdo bot proyeksiyasini (distribution.mahsulotlar) sinxronlaydi.
    expect((await call("PATCH", `/api/catalog/products/${ids.arqon}/profile`, { canBeSold: true })).status).toBe(200);
    expect(await q(`SELECT faol FROM distribution.mahsulotlar WHERE sku='T-Arqon6mm'`)).toEqual([{ faol: 1 }]);
    await call("PATCH", `/api/catalog/products/${ids.arqon}/profile`, { canBeSold: false });
    expect(await q(`SELECT faol FROM distribution.mahsulotlar WHERE sku='T-Arqon6mm'`)).toEqual([{ faol: 0 }]);
    expect((await call("GET", "/api/sales-products")).json).toEqual([]);
    const [p] = await q(`SELECT in_sales FROM products WHERE id=$1`, [ids.arqon]);
    expect(p.in_sales).toBe(false);
    // Eski yo'l (in_sales=TRUE) ham can_be_sold ni yoqadi va audit yoziladi.
    await q(`UPDATE products SET in_sales=TRUE WHERE id=$1`, [ids.qop]);
    const list = (await call("GET", "/api/sales-products")).json.map((x: any) => x.name);
    expect(list).toEqual(["Qop ip 800 gramm"]);
    const { resolveProductPrice } = await import("../src/lib/pricing");
    expect((await resolveProductPrice("Arqon 6mm", 1)).sellable).toBe(false);
    expect((await resolveProductPrice("Qop ip 800 gramm", 1)).sellable).toBe(true);
  });

  it("migratsiyadan keyin bot/API init qayta ishlaydi va katalogni buzmaydi", async () => {
    const env = childEnv();
    for (const [cwd, cmd, args] of [
      [path.join(root, "artifacts/telegram-bot"), "python3", ["-c", "from bot.database import init_db; init_db()"]],
      [root, "pnpm", ["--filter", "@workspace/api-server", "exec", "tsx", "src/run-init-db.ts"]],
    ] as const) {
      const r = spawnSync(cmd, [...args], { cwd, env, encoding: "utf8" });
      expect(r.status, r.stderr).toBe(0);
    }
    expect((await q(`SELECT count(*)::int n FROM product_recipes`))[0].n).toBe(1); // API PUT retseptni 1 qatorga almashtirgan
  });
});

function runAcceptance(): Record<number, string> {
  const fp = `/tmp/${TMP_DB}-fp.json`;
  const out = `/tmp/${TMP_DB}-acc.json`;
  const env = childEnv();
  const a = spawnSync("python3", [TOOLS, "fingerprint", "--dsn", tmpUrl, "--out", fp], { env, encoding: "utf8" });
  if (a.status !== 0) throw new Error(a.stderr);
  spawnSync("python3", [TOOLS, "acceptance", "--dsn", tmpUrl, "--pre", fp, "--out", out], { env, encoding: "utf8" });
  const res = JSON.parse(readFileSync(out, "utf8")) as Array<{ n: number; status: string }>;
  return Object.fromEntries(res.map((r) => [r.n, r.status]));
}
