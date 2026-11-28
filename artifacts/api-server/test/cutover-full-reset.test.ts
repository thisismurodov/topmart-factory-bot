import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import pg from "pg";

// ─────────────────────────────────────────────────────────────────────────────
// Real sanoq: to'liq qayta boshlash (#291) — FAQAT lokal loopback bazada.
//   full_reset.py: migratsiya darvozasida (exit 3) sanalmagan qoldiq nolga (OUT harakat +
//   audit), himoyalangan joy/mahsulotlar tegilmaydi, katalog arxivi, OPEN elementlar aniq
//   nomli identifikatorga yopiladi; quruq rejim hech narsa yozmaydi; qayta ishga tushirish no-op;
//   keyin migratsiya 99_complete gacha tasdiqlash bilan o'tadi.
//   daily_count.py: aniq nom → mavjud ID/SKU; yangi nom → yangi ID+SKU; o'xshash nom bloklanadi;
//   birlik farqi rad; C-03 rad; bo'lim joyi liniya orqali; idempotent havola.
// ─────────────────────────────────────────────────────────────────────────────

const adminUrl = process.env.DATABASE_URL;
if (!adminUrl) throw new Error("DATABASE_URL must be set");
const host = new URL(adminUrl).hostname;
if (!["127.0.0.1", "localhost", "::1"].includes(host)) {
  throw new Error(`cutover-full-reset test faqat lokal bazada ishlaydi (host=${host})`);
}

const TMP_DB = `full_reset_test_${process.pid}_${Date.now()}`;
const tmpUrl = (() => { const u = new URL(adminUrl); u.pathname = `/${TMP_DB}`; return u.toString(); })();
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const DIR = path.join(root, "scripts/cutover");
const WORK = `/tmp/${TMP_DB}`;

let client: pg.Client;
const ids: Record<string, number> = {};
const wh: Record<string, number> = {};

function env(): NodeJS.ProcessEnv {
  const e = { ...process.env };
  for (const k of Object.keys(e)) if (/DATABASE.*URL|^PG/.test(k)) delete e[k];
  e.DATABASE_URL = tmpUrl;
  e.CATALOG_MIGRATION_DIST_SCHEMA = "distribution";
  return e;
}

function py(script: string, ...args: string[]) {
  const r = spawnSync("python3", [path.join(DIR, script), "--dsn", tmpUrl, ...args], { env: env(), encoding: "utf8" });
  return { code: r.status, out: `${r.stdout}\n${r.stderr}`, stdout: r.stdout };
}
const reset = (...a: string[]) => py("full_reset.py", "--skip-maintenance-check", "--report-dir", `${WORK}/reset`, ...a);
const migrate = () => spawnSync("python3", [path.join(DIR, "migrate_catalog.py"), "run", "--dsn", tmpUrl, "--no-backup",
  "--report-dir", `${WORK}/mig`], { env: env(), encoding: "utf8" });
function count(file: string, payload: unknown, ...a: string[]) {
  const f = `${WORK}/${file}.json`;
  writeFileSync(f, JSON.stringify(payload));
  return py("daily_count.py", "--file", f, ...a);
}

async function q<T = any>(sql: string, args: unknown[] = []): Promise<T[]> {
  return (await client.query(sql, args)).rows as T[];
}

async function state() {
  return {
    inv: await q("SELECT warehouse_id, product, quantity::text, weight_kg::text FROM inventory ORDER BY 1,2"),
    sm: (await q("SELECT count(*)::int n FROM stock_movements"))[0].n,
    products: await q("SELECT id, name, sku, active FROM products ORDER BY id"),
    raws: await q("SELECT id, name, active, current_stock::text FROM raw_materials ORDER BY id"),
    review: await q("SELECT kind, name, status FROM migration_review ORDER BY 1,2"),
    runs: (await q("SELECT step FROM migration_runs ORDER BY step")).map((r) => r.step),
  };
}

beforeAll(async () => {
  mkdirSync(WORK, { recursive: true });
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${TMP_DB}`);
  await admin.end();
  for (const [cwd, cmd, args] of [
    [path.join(root, "artifacts/telegram-bot"), "python3", ["-c", "from bot.database import init_db; init_db()"]],
    [path.join(root, "artifacts/distribution-bot"), "python3", ["-c", "import main; main.init_db()"]],
    [root, "pnpm", ["--filter", "@workspace/api-server", "exec", "tsx", "src/run-init-db.ts"]],
  ] as const) {
    const r = spawnSync(cmd, [...args], { cwd, env: env(), encoding: "utf8" });
    if (r.status !== 0) throw new Error(`fresh boot failed: ${cmd} ${args.join(" ")}\n${r.stderr}`);
  }
  client = new pg.Client({ connectionString: tmpUrl });
  await client.connect();

  const prod = async (name: string, unit: string, sku = "") =>
    (ids[name] = (await q(`INSERT INTO products (name, sku, unit_type, rate_type, in_sales, in_production, active)
                            VALUES ($1,$2,$3,$3,TRUE,TRUE,TRUE) RETURNING id`, [name, sku, unit]))[0].id);
  await prod("Arqon 12mm", "kg");                  // sanalgan joyda — faol, SKU beriladi
  await prod("Nuxta", "dona", "NUXTA");            // sanalmagan, tarixda (sotuv) — arxiv
  await prod("Eski Mahsulot", "kg");               // hech qayerda ishlatilmagan — o'chiriladi
  await prod("TopMart Tovar", "dona", "TM-1");     // Distribution SKU — himoyalangan
  await prod("C03 Tovar", "dona", "C03-1");        // C-03 da — himoyalangan
  await prod("Qop ip 800 gramm", "dona");          // xomashyo bilan nom band, birlik farq
  await q(`INSERT INTO distribution.mahsulotlar (nomi, sku) VALUES ('TopMart Tovar','TM-1')`);
  const raw = async (name: string) =>
    (ids[`raw:${name}`] = (await q(`INSERT INTO raw_materials (name, unit, unit_type, current_stock) VALUES ($1,'kg','kg',999)
                                    RETURNING id`, [name]))[0].id);
  await raw("Arqon 12mm");
  await raw("Qop ip 800 gramm");
  await raw("Granula Eski");

  const w = async (name: string, type = "container") =>
    (wh[name] = (await q(`INSERT INTO warehouses (name, location_type) VALUES ($1,$2) RETURNING id`, [name, type]))[0].id);
  await w("C-18"); await w("C-03"); await w("DM-001", "vehicle"); await w("Namangan"); await w("Ayvon 1", "ayvon");
  await w("C-21");
  const inv = (wid: number, p: string, qty: number, kg: number | null, t = "finished") =>
    q(`INSERT INTO inventory (warehouse_id, product, quantity, weight_kg, product_type) VALUES ($1,$2,$3,$4,$5)`, [wid, p, qty, kg, t]);
  await inv(wh["C-18"], "Arqon 12mm", 10, 70.5);
  // Sanalgan xomashyo qatori, nomi dona mahsulot bilan band (birlik farqi) — migratsiyada
  // xomashyo identifikatoriga backfill qilinadi; qayta sanoqda OUT shu ID bilan qolishi shart.
  await inv(wh["C-18"], "Qop ip 800 gramm", 1, 8, "raw");
  await q(`INSERT INTO stock_movements (product, quantity, movement_type, to_warehouse_id, product_type, weight_kg, reason)
           VALUES ('Arqon 12mm',10,'IN',$1,'finished',70.5,'physical_count_adjustment')`, [wh["C-18"]]);
  await inv(wh["C-03"], "C03 Tovar", 5, 0);
  await inv(wh["DM-001"], "TopMart Tovar", 3, 0);
  await inv(wh["Namangan"], "Nuxta", -7, 0);              // manfiy qoldiq
  await inv(wh["Namangan"], "Arqon 12mm", 0, 15.25);          // sanalgan nom, sanalmagan joy
  await inv(wh["Ayvon 1"], "Sirli Nom", 2, 4);                // katalogda yo'q → LEDGER_NAME review
  await q(`INSERT INTO stock_movements (product, quantity, movement_type, to_warehouse_id, product_type)
           VALUES ('Nuxta',1,'IN',$1,'finished'), ('Qop ip 800 gramm',2,'IN',$1,'raw')`, [wh["Namangan"]]);
  const cust = (await q(`INSERT INTO customers (name) VALUES ('Mijoz') RETURNING id`))[0].id;
  await q(`INSERT INTO sales (customer_id, product, quantity, total_amount) VALUES ($1,'Nuxta', 3, 3000)`, [cust]);
  await q(`INSERT INTO production_lines (name) VALUES ('Lenta 1')`);
}, 240_000);

afterAll(async () => {
  await client?.end();
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND pid<>pg_backend_pid()`, [TMP_DB]);
  await admin.query(`DROP DATABASE IF EXISTS ${TMP_DB}`);
  await admin.end();
});

describe("to'liq qayta boshlash (#291)", () => {
  let gateState: Awaited<ReturnType<typeof state>>;

  it("darvozadan oldin ishlamaydi; migratsiya darvozada to'xtaydi", async () => {
    const early = reset("--counted", "C-18");
    expect(early.code, early.out).toBe(2);
    expect(early.out).toContain("darvoza");
    expect(migrate().status).toBe(3);
    gateState = await state();
    expect(gateState.review.filter((r) => r.status === "OPEN").length).toBeGreaterThan(0);
  });

  it("sanoq dalili yo'q joy sanalgan deb belgilanmaydi; himoyalangan joy rad etiladi", async () => {
    const r = reset("--counted", "C-18,C-21");
    expect(r.code, r.out).toBe(2);
    expect(r.out).toContain("C-21");
    expect(reset("--counted", "C-03").code).toBe(2);
    const s = await state();
    expect(s).toEqual(gateState);
  });

  it("quruq rejim hech narsa yozmaydi; maintenance yoqilmagan bo'lsa skip-flagsiz rad", async () => {
    const dry = reset("--counted", "C-18");
    expect(dry.code, dry.out).toBe(0);
    expect(dry.stdout).toContain("DRY RUN");
    expect(await state()).toEqual(gateState);
    const noSkip = py("full_reset.py", "--counted", "C-18");
    expect(noSkip.code).toBe(2);
    expect(noSkip.out).toContain("maintenance");
  });

  it("commit: qoldiq, katalog va darvoza", async () => {
    const r = reset("--counted", "C-18", "--commit");
    expect(r.code, r.out).toBe(0);
    const inv = await q(`SELECT w.name, i.product, i.quantity::float q FROM inventory i JOIN warehouses w ON w.id=i.warehouse_id ORDER BY 1,2`);
    expect(inv).toEqual([
      { name: "C-03", product: "C03 Tovar", q: 5 },
      { name: "C-18", product: "Arqon 12mm", q: 10 },
      { name: "C-18", product: "Qop ip 800 gramm", q: 1 },
      { name: "DM-001", product: "TopMart Tovar", q: 3 },
    ]);
    // Har bir nolga tushirilgan qator: imzoli OUT harakat + audit DELETE.
    const outs = await q(`SELECT product, quantity::float q, weight_kg::float kg FROM stock_movements
                           WHERE reason='physical_count_reset' ORDER BY product`);
    expect(outs).toEqual([
      { product: "Arqon 12mm", q: 0, kg: 15.25 },
      { product: "Nuxta", q: -7, kg: 0 },
      { product: "Sirli Nom", q: 2, kg: 4 },
    ]);
    expect((await q(`SELECT count(*)::int n FROM audit_logs WHERE table_name='inventory' AND action='DELETE'
                       AND new_data->>'reason'='physical_count_reset'`))[0].n).toBe(3);

    const p = Object.fromEntries((await q(`SELECT name, sku, active FROM products`)).map((x) => [x.name, x]));
    expect(p["Arqon 12mm"]).toMatchObject({ active: true, sku: `SN-${String(ids["Arqon 12mm"]).padStart(5, "0")}` });
    expect(p["Nuxta"]).toMatchObject({ active: false, sku: "NUXTA" });
    expect(p["Eski Mahsulot"]).toBeUndefined();
    expect(p["TopMart Tovar"]).toMatchObject({ active: true, sku: "TM-1" });
    expect(p["C03 Tovar"]).toMatchObject({ active: true, sku: "C03-1" });
    // Katalogda yo'q tarixiy nom — o'z aniq identifikatori (arxiv), o'xshashiga bog'lanmaydi.
    expect(p["Sirli Nom"]).toMatchObject({ active: false });
    expect(p["Sirli Nom"].sku).toMatch(/^SN-\d{5}$/);
    // Xomashyo nomi dona mahsulot bilan band — alohida kg identifikator.
    expect(p["Qop ip 800 gramm"]).toMatchObject({ active: true, sku: expect.stringMatching(/^SN-/) });
    const qr = (await q(`SELECT unit_type, product_kind FROM products WHERE name='Qop ip 800 gramm (xomashyo, kg)'`))[0];
    expect(qr).toEqual({ unit_type: "kg", product_kind: "RAW_MATERIAL" });
    ids.qopRaw = (await q(`SELECT id FROM products WHERE name='Qop ip 800 gramm (xomashyo, kg)'`))[0].id;

    const raws = Object.fromEntries((await q(`SELECT name, active, current_stock::float s FROM raw_materials`)).map((x) => [x.name, x]));
    expect(raws["Arqon 12mm"]).toEqual({ name: "Arqon 12mm", active: true, s: 70.5 });
    expect(raws["Granula Eski"]).toEqual({ name: "Granula Eski", active: false, s: 0 });
    expect((await q(`SELECT count(*)::int n FROM migration_review WHERE status='OPEN'`))[0].n).toBe(0);
    expect((await q(`SELECT count(*)::int n FROM sales`))[0].n).toBe(1);
    expect((await q(`SELECT count(*)::int n FROM distribution.mahsulotlar`))[0].n).toBe(1);
  });

  it("qayta ishga tushirish no-op; migratsiya tasdiq bilan tugaydi", async () => {
    const before = await state();
    const again = reset("--counted", "C-18", "--commit");
    expect(again.code).toBe(0);
    expect(again.out).toContain("allaqachon bajarilgan");
    expect(await state()).toEqual(before);
    const m = migrate();
    expect(m.status, `${m.stdout}\n${m.stderr}`).toBe(0);
    const rep = JSON.parse(readFileSync(`${WORK}/mig/catalog-migration.json`, "utf8"));
    expect(rep.verification.ok).toBe(true);
    expect((await q(`SELECT count(*)::int n FROM inventory WHERE product_id IS NULL`))[0].n).toBe(0);
    expect((await q(`SELECT product_id FROM inventory WHERE product='Qop ip 800 gramm'`))[0].product_id).toBe(ids.qopRaw);
  });
});

describe("kunlik real sanoq (#291)", () => {
  const base = { location: "C-21", count_date: "2026-11-29", source: "test" };

  it("aniq nom → mavjud ID/SKU; yangi nom → yangi ID + SKU; kg va qop alohida", async () => {
    const payload = { ...base, rows: [
      { name: "Arqon 12mm", bags: 4, kg: "30.5" },
      { name: "Nuxta", pieces: 100, bags: 2, kg: "3" },
      { name: "Yangi Ip 9mm", bags: 3, kg: "21" },
    ] };
    const dry = count("c21", payload);
    expect(dry.code, dry.out).toBe(0);
    expect((await q(`SELECT count(*)::int n FROM inventory WHERE warehouse_id=$1`, [wh["C-21"]]))[0].n).toBe(0);
    const r = count("c21", payload, "--commit");
    expect(r.code, r.out).toBe(0);
    const rows = await q(`SELECT i.product, i.product_id, i.quantity::float q, i.weight_kg::float kg, p.sku, p.active
                            FROM inventory i JOIN products p ON p.id=i.product_id WHERE i.warehouse_id=$1 ORDER BY 1`, [wh["C-21"]]);
    expect(rows[0]).toMatchObject({ product: "Arqon 12mm", product_id: ids["Arqon 12mm"], q: 4, kg: 30.5 });
    expect(rows[1]).toMatchObject({ product: "Nuxta", product_id: ids["Nuxta"], q: 100, kg: 3, sku: "NUXTA", active: true });
    expect(rows[2]).toMatchObject({ product: "Yangi Ip 9mm", q: 3, kg: 21, active: true });
    expect(rows[2].sku).toBe(`SN-${String(rows[2].product_id).padStart(5, "0")}`);
    expect((await q(`SELECT count(*)::int n FROM stock_movements WHERE reference='physical-count:C-21:2026-11-29' AND movement_type='IN'`))[0].n).toBe(3);
  });

  it("xuddi shu sanoq qayta — no-op; boshqa ma'lumot — rad; revision bilan joy qayta yoziladi", async () => {
    const n0 = (await q(`SELECT count(*)::int n FROM stock_movements`))[0].n;
    const same = count("c21", { ...base, rows: [
      { name: "Nuxta", pieces: 100, bags: 2, kg: "3" }, { name: "Arqon 12mm", bags: 4, kg: "30.5" },
      { name: "Yangi Ip 9mm", bags: 3, kg: "21" }] }, "--commit");
    expect(same.code, same.out).toBe(0);
    expect(same.stdout).toContain("ALREADY_APPLIED");
    expect((await q(`SELECT count(*)::int n FROM stock_movements`))[0].n).toBe(n0);
    const diff = { ...base, rows: [{ name: "Arqon 12mm", bags: 5, kg: "35" }] };
    expect(count("c21b", diff, "--commit").code).toBe(5);
    const rev = count("c21b", diff, "--commit", "--revision", "2");
    expect(rev.code, rev.out).toBe(0);
    const rows = await q(`SELECT product, quantity::float q FROM inventory WHERE warehouse_id=$1`, [wh["C-21"]]);
    expect(rows).toEqual([{ product: "Arqon 12mm", q: 5 }]);
    expect((await q(`SELECT count(*)::int n FROM stock_movements WHERE reference='physical-count:C-21:2026-11-29:r2'
                       AND movement_type='OUT'`))[0].n).toBe(3);
  });

  it("o'xshash nom avtomatik bog'lanmaydi; birlik farqi va himoyalangan joy rad", async () => {
    const sim = { ...base, count_date: "2026-11-30", rows: [{ name: "Arqon 12 mm", bags: 1, kg: "7" }] };
    const r = count("sim", sim, "--commit");
    expect(r.code, r.out).toBe(3);
    expect(r.out).toContain("Arqon 12mm");
    expect((await q(`SELECT count(*)::int n FROM products WHERE name='Arqon 12 mm'`))[0].n).toBe(0);
    const ok = count("sim", sim, "--commit", "--allow-similar");
    expect(ok.code, ok.out).toBe(0);
    expect((await q(`SELECT count(*)::int n FROM products WHERE name='Arqon 12 mm'`))[0].n).toBe(1);

    const unit = count("unit", { ...base, count_date: "2026-12-01", rows: [{ name: "Nuxta", bags: 1, kg: "2" }] }, "--commit");
    expect(unit.code, unit.out).toBe(4);
    const c03 = count("c03", { ...base, location: "C-03", rows: [{ name: "C03 Tovar", pieces: 1 }] }, "--commit");
    expect(c03.code).toBe(2);
    const veh = count("veh", { ...base, location: "DM-001", rows: [{ name: "TopMart Tovar", pieces: 1 }] }, "--commit");
    expect(veh.code).toBe(2);
    expect((await q(`SELECT quantity::int q FROM inventory WHERE warehouse_id=$1`, [wh["C-03"]]))).toEqual([{ q: 5 }]);
  });

  it("qayta sanoq: eski qatorning OUT harakati o'z identifikatorini saqlaydi (bir xil nomli boshqa birlik emas)", async () => {
    const r = count("c18", { location: "C-18", count_date: "2026-11-29", source: "test",
      rows: [{ name: "Arqon 12mm", bags: 10, kg: "70.5" }] }, "--commit");
    expect(r.code, r.out).toBe(0);
    const outs = await q(`SELECT product, product_id FROM stock_movements
                           WHERE reference='physical-count:C-18:2026-11-29' AND movement_type='OUT' ORDER BY product`);
    expect(outs).toEqual([
      { product: "Arqon 12mm", product_id: ids["Arqon 12mm"] },
      { product: "Qop ip 800 gramm", product_id: ids.qopRaw },
    ]);
    const ins = await q(`SELECT product_id FROM stock_movements WHERE reference='physical-count:C-18:2026-11-29' AND movement_type='IN'`);
    expect(ins).toEqual([{ product_id: ids["Arqon 12mm"] }]);
  });

  it("bo'lim boshlang'ich qoldig'i liniya orqali shu skript bilan", async () => {
    const r = count("dep", { line: "Lenta 1", count_date: "2026-11-29", source: "test",
      rows: [{ name: "Arqon 12mm", bags: 2, kg: "14", type: "raw" }] }, "--commit");
    expect(r.code, r.out).toBe(0);
    const rows = await q(`SELECT w.kind, i.product_id, i.weight_kg::float kg FROM inventory i JOIN warehouses w ON w.id=i.warehouse_id
                           WHERE w.kind='department'`);
    expect(rows).toEqual([{ kind: "department", product_id: ids["Arqon 12mm"], kg: 14 }]);
    const empty = count("empty", { ...base, location: "Namangan", rows: [] }, "--commit");
    expect(empty.code).toBe(4);
  });
});
