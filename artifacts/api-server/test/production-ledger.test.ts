import { beforeAll, afterAll, describe, it, expect } from "vitest";
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import pg from "pg";

// ─────────────────────────────────────────────────────────────────────────────
// Yagona ishlab chiqarish ledgeri (#283) — FAQAT lokal loopback bazada.
//   • migratsiya 07_production_ledger: har liniyaga bitta bo'lim joyi, yangi liniya → avtomatik;
//   • bot «Chiqim → Ishlab chiqarish»: maqsad ruxsatlari, qoldiq tekshiruvi (DM-001/C-03 siz),
//     TO'XTATISH (ombor o'zgarmaydi) / BERISH (sabab, bitta TRANSFER, topshiriq bilan);
//   • idempotentlik, yetmaslik, rollback, parallel chiqim;
//   • partiya: komponent bo'limdan retsept × kg/dona; yetmasa rad; Passport 1 kg → 1 kg;
//   • eski mexanizmlar trigger bilan bloklangan; API 409; ro'yxat endpointi; fresh boot.
// ─────────────────────────────────────────────────────────────────────────────

const adminUrl = process.env.DATABASE_URL;
if (!adminUrl) throw new Error("DATABASE_URL must be set");
const host = new URL(adminUrl).hostname;
if (!["127.0.0.1", "localhost", "::1"].includes(host)) {
  throw new Error(`production-ledger test faqat lokal bazada ishlaydi (host=${host})`);
}

const TMP_DB = `prod_ledger_test_${process.pid}_${Date.now()}`;
const tmpUrl = (() => { const u = new URL(adminUrl); u.pathname = `/${TMP_DB}`; return u.toString(); })();
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../..");
const MIGRATE = path.join(root, "scripts/cutover/migrate_catalog.py");
const HARNESS = path.join(here, "fixtures/production_ledger_harness.py");
const BOT_DIR = path.join(root, "artifacts/telegram-bot");

let pool: pg.Pool;
let server: Server;
let apiUrl: string;
let adminId = 0;
const ids: Record<string, number> = {};
const wh: Record<string, number> = {};
const line: Record<string, number> = {};

function childEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/DATABASE.*URL|^PG/.test(k)) delete env[k];
  env.DATABASE_URL = tmpUrl;
  env.BOT_DIR = BOT_DIR;
  env.CATALOG_MIGRATION_DIST_SCHEMA = "distribution";
  return env;
}

function bot(fn: string, kwargs: Record<string, unknown> = {}): any {
  const r = spawnSync("python3", [HARNESS, fn, JSON.stringify(kwargs)], { env: childEnv(), encoding: "utf8", cwd: BOT_DIR });
  const last = (r.stdout || "").trim().split("\n").pop() || "";
  if (r.status !== 0 || !last.startsWith("{")) throw new Error(`harness ${fn} failed:\n${r.stdout}\n${r.stderr}`);
  return JSON.parse(last);
}

async function q<T = any>(sql: string, args: unknown[] = []): Promise<T[]> {
  return (await pool.query(sql, args)).rows as T[];
}

async function inv(warehouseId: number, productId: number) {
  const r = await q(`SELECT COALESCE(SUM(quantity),0)::float8 q, COALESCE(SUM(weight_kg),0)::float8 kg
                       FROM inventory WHERE warehouse_id=$1 AND product_id=$2`, [warehouseId, productId]);
  return r[0];
}
async function total(productId: number) {
  const r = await q(`SELECT COALESCE(SUM(quantity),0)::float8 q, COALESCE(SUM(weight_kg),0)::float8 kg
                       FROM inventory WHERE product_id=$1`, [productId]);
  return r[0];
}
const count = async (sql: string, args: unknown[] = []) => (await q(sql, args))[0].n as number;

async function call(method: string, p: string, body?: unknown) {
  const r = await fetch(`${apiUrl}${p}`, {
    method, headers: { "content-type": "application/json", "x-test-user": String(adminId) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, json: await r.json().catch(() => null) };
}

function freshBoot(withDist: boolean) {
  const env = childEnv();
  const steps: Array<[string, string, string[]]> = [
    [BOT_DIR, "python3", ["-c", "from bot.database import init_db; init_db()"]],
    ...(withDist ? [[path.join(root, "artifacts/distribution-bot"), "python3", ["-c", "import main; main.init_db()"]] as [string, string, string[]]] : []),
    [root, "pnpm", ["--filter", "@workspace/api-server", "exec", "tsx", "src/run-init-db.ts"]],
  ];
  for (const [cwd, cmd, args] of steps) {
    const r = spawnSync(cmd, args, { cwd, env, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`boot failed: ${cmd} ${args.join(" ")}\n${r.stderr}`);
  }
}

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${TMP_DB}`);
  await admin.end();
  freshBoot(true);

  process.env.DATABASE_URL = tmpUrl;
  delete process.env.RAILWAY_DATABASE_URL;
  const db = await import("@workspace/db");
  pool = db.pool as unknown as pg.Pool;

  const prod = async (name: string, unit: string, inSales: boolean) =>
    (await q(`INSERT INTO products (name, sku, unit_type, rate_type, in_sales, in_production, active)
              VALUES ($1,$2,$3,$3,$4,TRUE,TRUE) RETURNING id`, [name, `PL-${name.replace(/\W+/g, "")}`, unit, inSales]))[0].id;
  ids.ip = await prod("PL Ip Oq", "kg", false);
  ids.arqon = await prod("PL Arqon", "dona", true);
  ids.granula = await prod("PL Granula", "kg", false);
  const raw = (await q(`INSERT INTO raw_materials (name, unit, unit_type, current_stock) VALUES ('PL Ip Oq','kg','kg',500) RETURNING id`))[0].id;
  await q(`INSERT INTO product_materials (product_name, raw_material_id, quantity_required)
           VALUES ('PL Arqon',$1,0.25), ('PL Granula',$1,1)`, [raw]);

  const mkWh = async (name: string, type: string) =>
    (await q(`INSERT INTO warehouses (name, location_type, purpose) VALUES ($1,$2,'raw') RETURNING id`, [name, type]))[0].id;
  wh.c01 = await mkWh("PL-C01", "container");
  wh.c02 = await mkWh("PL-C02", "container");
  wh.c03 = (await q(`SELECT id FROM warehouses WHERE upper(btrim(name))='C-03'`))[0]?.id ?? await mkWh("C-03", "container");
  wh.dm = await mkWh("PL-DM-001", "vehicle");
  await q(`INSERT INTO inventory (warehouse_id, product, quantity, weight_kg, product_type) VALUES
           ($1,'PL Ip Oq',10,100,'raw'), ($1,'PL Arqon',5,0,'finished'),
           ($2,'PL Arqon',7,0,'finished'), ($3,'PL Arqon',9,0,'finished')`, [wh.c01, wh.c03, wh.dm]);

  line.l1 = (await q(`INSERT INTO production_lines (name) VALUES ('PL Liniya 1') RETURNING id`))[0].id;
  line.l2 = (await q(`INSERT INTO production_lines (name) VALUES ('PL Liniya bo''sh') RETURNING id`))[0].id;
  await q(`INSERT INTO workers (name, prefix) VALUES ('PL Ali','PLA') ON CONFLICT DO NOTHING`);
  await q(`INSERT INTO production_line_workers (line_id, worker_name, role) VALUES ($1,'PL Ali','producer')`, [line.l1]);
  adminId = (await q(`INSERT INTO admin_users (username, password_hash, role) VALUES ('pl_admin','x','admin') RETURNING id`))[0].id;

  const { default: rawMaterials } = await import("../src/routes/raw-materials");
  const { default: productMaterials } = await import("../src/routes/product-materials");
  const { default: productionOrders } = await import("../src/routes/production-orders");
  const { default: ombor } = await import("../src/routes/ombor");
  const { default: inventoryV2 } = await import("../src/routes/inventory-v2");
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.userId = Number(req.headers["x-test-user"] ?? 0);
    (req as unknown as { log: Record<string, () => void> }).log = { error() {}, info() {}, warn() {} };
    next();
  });
  app.use("/api", rawMaterials, productMaterials, productionOrders, ombor, inventoryV2);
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

const issue = (over: Record<string, unknown> = {}) => bot("issue_to_production", {
  component_id: ids.ip, output_id: ids.arqon, source_wh: wh.c01, line_id: line.l1,
  weight_kg: "20", bags: 2, quantity: 0, reason_code: "NEW_ORDER", note: null,
  idempotency_key: `t:${Math.random()}`, created_by: "PL Omborchi", ...over,
});

describe("yagona ishlab chiqarish ledgeri (#283)", () => {
  it("cutovergacha: init sxemani yaratmaydi, bot eski xulqda", async () => {
    const [r] = await q(`SELECT to_regclass('production_orders') o, to_regclass('stock_by_location') v,
      EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='warehouses' AND column_name='kind') k`);
    expect(r).toEqual({ o: null, v: null, k: false });
    expect(bot("is_catalog_ready").result).toBe(false);
  });

  it("migratsiya 07: har liniyaga bitta bo'lim joyi; yangi liniya → avtomatik", async () => {
    const r = spawnSync("python3", [MIGRATE, "run", "--no-backup", "--report-dir", `/tmp/${TMP_DB}`, "--dsn", tmpUrl],
      { env: childEnv(), encoding: "utf8" });
    expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
    const steps = (await q(`SELECT step FROM migration_runs ORDER BY step`)).map((s) => s.step);
    expect(steps).toContain("07_production_ledger");
    const lines = await count(`SELECT count(*)::int n FROM production_lines`);
    expect(await count(`SELECT count(*)::int n FROM warehouses WHERE kind='department'`)).toBe(lines);
    const l3 = (await q(`INSERT INTO production_lines (name) VALUES ('PL Liniya 3') RETURNING id`))[0].id;
    const [d] = await q(`SELECT name, location_type FROM warehouses WHERE production_line_id=$1`, [l3]);
    expect(d).toEqual({ name: "Bo‘lim: PL Liniya 3", location_type: "department" });
    await expect(q(`INSERT INTO warehouses (name, kind, production_line_id) VALUES ('x','department',$1)`, [l3]))
      .rejects.toMatchObject({ code: "23505" });
    wh.dep1 = (await q(`SELECT id FROM warehouses WHERE production_line_id=$1`, [line.l1]))[0].id;
    await q(`UPDATE products SET can_be_used_in_production=TRUE WHERE id=$1`, [ids.ip]);
    expect(bot("is_catalog_ready").result).toBe(true);
  });

  it("maqsad tugmalari profil ruxsatlariga qarab; bo'lim joylari umumiy ro'yxatda yo'q", async () => {
    expect(bot("purpose_options", { product_id: ids.ip }).result).toEqual(["PRODUCTION", "TRANSFER"]);
    expect(bot("purpose_options", { product_id: ids.arqon }).result).toEqual(["SALE", "TRANSFER"]);
    expect(bot("outputs_for_component", { component_id: ids.ip }).result.map((o: any) => o.name))
      .toEqual(["PL Arqon", "PL Granula"]);
    const whs = bot("get_warehouses").result.map((w: any) => w.id);
    expect(whs).toContain(wh.c01);
    expect(whs).not.toContain(wh.dep1);
    expect(bot("lines_with_workers").result.map((l: any) => l.id)).toEqual([line.l1]);
  });

  it("qoldiq tekshiruvi DM-001 mashina va C-03 ni hisobga olmaydi", () => {
    const sc = bot("stock_check", { output_id: ids.arqon }).result;
    expect(Number(sc.total)).toBe(5);
    expect(sc.rows.map((r: any) => r.warehouse_id)).toEqual([wh.c01]);
  });

  it("TO'XTATISH: topshiriq CANCELLED, ombor o'zgarmaydi, audit yoziladi", async () => {
    const before = await count(`SELECT count(*)::int n FROM stock_movements`);
    const r = bot("cancel_production_order", { component_id: ids.ip, output_id: ids.arqon, source_wh: wh.c01,
      idempotency_key: "t:cancel", created_by: "PL Omborchi" });
    expect(r.ok).toBe(true);
    const [o] = await q(`SELECT status, existing_stock_total::float8 t, cancelled_at IS NOT NULL c FROM production_orders WHERE idempotency_key='t:cancel'`);
    expect(o).toEqual({ status: "CANCELLED", t: 5, c: true });
    expect(await count(`SELECT count(*)::int n FROM stock_movements`)).toBe(before);
    expect(await inv(wh.c01, ids.ip)).toEqual({ q: 10, kg: 100 });
    expect(await count(`SELECT count(*)::int n FROM audit_logs WHERE action='PRODUCTION_ORDER_CANCELLED'`)).toBe(1);
  });

  it("rad etishlar: sabab yo'q, OTHER izohsiz, xodimsiz liniya, C-03/mashina manba, ruxsatsiz mahsulot", async () => {
    expect(issue({ reason_code: null }).code).toBe("REASON_REQUIRED");
    expect(issue({ reason_code: "OTHER", note: "  " }).code).toBe("REASON_NOTE");
    expect(issue({ line_id: line.l2 }).code).toBe("LINE");
    expect(issue({ source_wh: wh.c03 }).code).toBe("RESTRICTED_LOCATION");
    expect(issue({ source_wh: wh.dm }).code).toBe("RESTRICTED_LOCATION");
    expect(issue({ source_wh: wh.dep1 }).code).toBe("RESTRICTED_LOCATION");
    expect(issue({ component_id: ids.arqon }).code).toBe("NOT_ALLOWED");
    expect(issue({ weight_kg: "1000" }).code).toBe("INSUFFICIENT");
    expect(issue({ bags: 11 }).code).toBe("INSUFFICIENT");
    expect(await count(`SELECT count(*)::int n FROM production_orders WHERE status='ISSUED'`)).toBe(0);
    expect(await inv(wh.c01, ids.ip)).toEqual({ q: 10, kg: 100 });
  });

  it("BERISH: bitta tranzaksiya — ISSUED + bitta TRANSFER (production_order_id), kg+qop, jami o'zgarmaydi", async () => {
    const tot = await total(ids.ip);
    const r = issue({ idempotency_key: "t:issue1" });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    const [o] = await q(`SELECT id, status, line_id, department_warehouse_id, override_reason_code, workers_snapshot
                           FROM production_orders WHERE idempotency_key='t:issue1'`);
    expect(o).toMatchObject({ status: "ISSUED", line_id: line.l1, department_warehouse_id: wh.dep1,
      override_reason_code: "NEW_ORDER", workers_snapshot: ["PL Ali"] });
    const mv = await q(`SELECT movement_type, from_warehouse_id f, to_warehouse_id t, quantity::float8 qn,
                               weight_kg::float8 kg, product_id, reason FROM stock_movements WHERE production_order_id=$1`, [o.id]);
    expect(mv).toEqual([{ movement_type: "TRANSFER", f: wh.c01, t: wh.dep1, qn: 2, kg: 20, product_id: ids.ip, reason: "production_issue" }]);
    expect(await inv(wh.c01, ids.ip)).toEqual({ q: 8, kg: 80 });
    expect(await inv(wh.dep1, ids.ip)).toEqual({ q: 2, kg: 20 });
    expect(await total(ids.ip)).toEqual(tot);
    const [iss] = await q(`SELECT weight_kg::float8 kg, bags FROM production_order_issues WHERE production_order_id=$1`, [o.id]);
    expect(iss).toEqual({ kg: 20, bags: 2 });
    // raw_materials eski zahirasi tegilmagan
    expect((await q(`SELECT current_stock::float8 s FROM raw_materials WHERE name='PL Ip Oq'`))[0].s).toBe(500);
  });

  it("idempotentlik: bir xil kalit qayta yuborilsa yangi yozuv yo'q", async () => {
    const mv = await count(`SELECT count(*)::int n FROM stock_movements`);
    const r = issue({ idempotency_key: "t:issue1", weight_kg: "5" });
    expect(r.result.replayed).toBe(true);
    expect(await count(`SELECT count(*)::int n FROM stock_movements`)).toBe(mv);
    expect(await count(`SELECT count(*)::int n FROM production_orders WHERE idempotency_key='t:issue1'`)).toBe(1);
    expect(await inv(wh.c01, ids.ip)).toEqual({ q: 8, kg: 80 });
    await expect(q(`INSERT INTO stock_movements (product, quantity, movement_type, to_warehouse_id, idempotency_key)
                    VALUES ('PL Ip Oq',1,'IN',$1,'t:issue1:issue')`, [wh.c01])).rejects.toMatchObject({ code: "23505" });
  });

  it("rollback: harakatdan keyin xato bo'lsa topshiriq ham, harakat ham qolmaydi", async () => {
    const mv = await count(`SELECT count(*)::int n FROM stock_movements`);
    const r = spawnSync("python3", [HARNESS, "issue_to_production", JSON.stringify({
      component_id: ids.ip, output_id: ids.arqon, source_wh: wh.c01, line_id: line.l1, weight_kg: "10", bags: 1,
      reason_code: "RESERVE", note: null, idempotency_key: "t:rollback", created_by: "x", _fail_after_move: true })],
      { env: childEnv(), encoding: "utf8", cwd: BOT_DIR });
    expect(r.status).not.toBe(0);
    expect(await count(`SELECT count(*)::int n FROM stock_movements`)).toBe(mv);
    expect(await count(`SELECT count(*)::int n FROM production_orders WHERE idempotency_key='t:rollback'`)).toBe(0);
    expect(await inv(wh.c01, ids.ip)).toEqual({ q: 8, kg: 80 });
  });

  it("parallel chiqim: 80 kg dan ikkita 50 kg — faqat bittasi o'tadi, minus yo'q", async () => {
    const mk = (k: string) => ({ component_id: ids.ip, output_id: ids.granula, source_wh: wh.c01, line_id: line.l1,
      weight_kg: "50", bags: 0, reason_code: null, note: null, idempotency_key: k, created_by: "x" });
    const res = bot("concurrent_issue", { calls: [mk("t:par1"), mk("t:par2")] }).result;
    expect(res.filter((x: any) => x.ok)).toHaveLength(1);
    expect(res.filter((x: any) => !x.ok)[0].code).toBe("INSUFFICIENT");
    expect(await inv(wh.c01, ids.ip)).toEqual({ q: 8, kg: 30 });
    expect(await inv(wh.dep1, ids.ip)).toEqual({ q: 2, kg: 70 });
  });

  it("partiya: komponent bo'limdan retsept × dona; yetmasa rad, hech narsa yozilmaydi", async () => {
    // 300 dona Arqon × 0.25 kg = 75 kg > 70 kg → rad
    const batches = await count(`SELECT count(*)::int n FROM batches`);
    const bad = bot("create_batch_session", { worker: "PL Ali", prefix: "PLA", warehouse_id: wh.c02, operation_key: `op:${Math.random()}`,
      items: [{ product: "PL Arqon", quantity: 300, weight_kg: 0, earnings: 0 }] });
    expect(bad.code).toBe("DEPARTMENT_STOCK");
    expect(await count(`SELECT count(*)::int n FROM batches`)).toBe(batches);
    expect(await inv(wh.dep1, ids.ip)).toEqual({ q: 2, kg: 70 });

    const ok = bot("create_batch_session", { worker: "PL Ali", prefix: "PLA", warehouse_id: wh.c02, operation_key: `op:${Math.random()}`,
      items: [{ product: "PL Arqon", quantity: 40, weight_kg: 0, earnings: 1000 }] });
    expect(ok.ok, JSON.stringify(ok)).toBe(true);
    expect(await inv(wh.dep1, ids.ip)).toEqual({ q: 2, kg: 60 });          // 40 × 0.25 = 10 kg
    expect(await inv(wh.c02, ids.arqon)).toEqual({ q: 40, kg: 0 });
    const code = ok.result.batch_code;
    const mv = await q(`SELECT movement_type, reason, product_id, idempotency_key FROM stock_movements
                         WHERE idempotency_key LIKE $1 ORDER BY id`, [`batch:${code}:%`]);
    expect(mv).toEqual([
      { movement_type: "IN", reason: "production_output", product_id: ids.arqon, idempotency_key: `batch:${code}:0:in` },
      { movement_type: "OUT", reason: "production_consume", product_id: ids.ip, idempotency_key: `batch:${code}:0:${ids.ip}` },
    ]);
    // maosh o'zgarmagan: partiya earnings yozilgan
    expect((await q(`SELECT earnings::float8 e FROM batches WHERE batch_code=$1`, [code]))[0].e).toBe(1000);
  });

  it("partiya qayta yuborilsa (bir xil operation_key) ikkinchi partiya yozilmaydi; product_id to'ldiriladi", async () => {
    const kw = { worker: "PL Ali", prefix: "PLA", warehouse_id: wh.c02, operation_key: "op:replay",
      items: [{ product: "PL Arqon", quantity: 4, weight_kg: 0, earnings: 100 }] };
    const first = bot("create_batch_session", kw);
    expect(first.ok, JSON.stringify(first)).toBe(true);
    expect(first.result.replayed).toBe(false);
    const snap = { b: await count(`SELECT count(*)::int n FROM batches`),
      l: await count(`SELECT count(*)::int n FROM production_labels`),
      m: await count(`SELECT count(*)::int n FROM stock_movements`),
      dep: await inv(wh.dep1, ids.ip), out: await inv(wh.c02, ids.arqon) };
    const again = bot("create_batch_session", kw);
    expect(again.result).toMatchObject({ replayed: true, batch_code: first.result.batch_code });
    expect(again.result.label_items[0].labels.length).toBe(first.result.label_items[0].labels.length);
    expect({ b: await count(`SELECT count(*)::int n FROM batches`),
      l: await count(`SELECT count(*)::int n FROM production_labels`),
      m: await count(`SELECT count(*)::int n FROM stock_movements`),
      dep: await inv(wh.dep1, ids.ip), out: await inv(wh.c02, ids.arqon) }).toEqual(snap);
    expect(bot("create_batch_session", { ...kw, operation_key: undefined }).code).toBe("IDEMPOTENCY_KEY");
    // cutoverdan keyingi partiya va etiketkalar katalog ID siz qolmaydi
    expect(await count(`SELECT count(*)::int n FROM batches WHERE batch_code LIKE 'PLA-%' AND product_id IS NULL`)).toBe(0);
    expect(await count(`SELECT count(*)::int n FROM production_labels WHERE batch_code LIKE 'PLA-%' AND product_id IS NULL`)).toBe(0);
    expect(await count(`SELECT count(*)::int n FROM batches WHERE batch_code LIKE 'PLA-%' AND product_id=$1`, [ids.arqon])).toBeGreaterThan(0);
  });

  it("Passport: 1 kg berildi → 1 kg kg-mahsulot partiyasi bo'limni 1 kg ga kamaytiradi", async () => {
    // bo'limni tozalash uchun alohida liniya ishlatmaymiz: 60 kg qoldiqdan 1 kg sarf tekshiriladi
    const ok = bot("create_batch_session", { worker: "PL Ali", prefix: "PLA", warehouse_id: wh.c02, operation_key: `op:${Math.random()}`,
      items: [{ product: "PL Granula", quantity: 1, weight_kg: 1, earnings: 0 }] });
    expect(ok.ok, JSON.stringify(ok)).toBe(true);
    expect(await inv(wh.dep1, ids.ip)).toEqual({ q: 2, kg: 58 });  // 59 (replay testidan keyin) − 1
    expect(await inv(wh.c02, ids.granula)).toEqual({ q: 1, kg: 1 });
  });

  it("bot kirim/o'tkazish: yagona yozuvchi, kg + qop, idempotent, C-03 bloklangan", async () => {
    const kw = { product: "PL Ip Oq", quantity: 0, movement_type: "IN", from_warehouse_id: null, to_warehouse_id: wh.c02,
      note: "t", created_by: "x", product_type: "raw", weight_kg: 12.5, bags: 3, idempotency_key: "t:kirim1" };
    expect(bot("record_movement", kw).result).toBe(true);
    expect(bot("record_movement", kw).result).toBe(true);
    expect(await inv(wh.c02, ids.ip)).toEqual({ q: 3, kg: 12.5 });
    expect(await count(`SELECT count(*)::int n FROM stock_movements WHERE idempotency_key='t:kirim1'`)).toBe(1);
    expect((await q(`SELECT current_stock::float8 s FROM raw_materials WHERE name='PL Ip Oq'`))[0].s).toBe(500);
    expect(bot("record_movement", { ...kw, to_warehouse_id: wh.c03, idempotency_key: "t:c03" }).result).toBe(false);
    const tr = { ...kw, movement_type: "TRANSFER", from_warehouse_id: wh.c02, to_warehouse_id: wh.c01,
      weight_kg: 2.5, bags: 1, idempotency_key: "t:tr1" };
    expect(bot("record_movement", tr).result).toBe(true);
    expect(await inv(wh.c02, ids.ip)).toEqual({ q: 2, kg: 10 });
    expect(bot("record_movement", { ...tr, weight_kg: 50, idempotency_key: "t:tr2" }).result).toBe(false);
    expect(bot("get_inventory_line", { warehouse_id: wh.c02, product: "PL Ip Oq" }).result)
      .toMatchObject({ unit_type: "kg" });
  });

  it("faqat katalogda yaratilgan donali xomashyo dona bilan qabul qilinadi (kg emas)", async () => {
    ids.vtulka = (await q(`INSERT INTO products (name, sku, unit_type, rate_type, in_sales, in_production, active,
                              product_kind, can_be_sold, can_be_used_in_production)
                            VALUES ('PL Vtulka','PL-Vtulka','dona','dona',FALSE,FALSE,TRUE,'RAW_MATERIAL',FALSE,TRUE)
                            RETURNING id`))[0].id;
    expect(bot("get_unit_for_item", { name: "PL Vtulka", category: "raw" }).result).toBe("dona");
    const kw = { product: "PL Vtulka", movement_type: "IN", from_warehouse_id: null, to_warehouse_id: wh.c02,
      note: "t", created_by: "x", product_type: "raw" };
    expect(bot("record_movement", { ...kw, quantity: 0, weight_kg: 5, bags: 2, idempotency_key: "t:vt1" }).result).toBe(false);
    expect(bot("record_movement", { ...kw, quantity: 10, weight_kg: 0, idempotency_key: "t:vt2" }).result).toBe(true);
    expect(await inv(wh.c02, ids.vtulka)).toEqual({ q: 10, kg: 0 });
    expect(bot("record_movement", { ...kw, product: "PL Ip Oq", quantity: 0, weight_kg: 0, bags: 3,
      idempotency_key: "t:ip-bags-only" }).result).toBe(false);
  });

  it("#290 partiya: alias nom bilan tayyor mahsulot katalog ID qatoriga — ikkinchi qator yo'q", async () => {
    await q(`INSERT INTO catalog_name_alias (name, product_id) VALUES ('PL Arqon eski', $1)`, [ids.arqon]);
    const before = await inv(wh.c02, ids.arqon);
    const ok = bot("create_batch_session", { worker: "PL Ali", prefix: "PLA", warehouse_id: wh.c02, operation_key: `op:${Math.random()}`,
      items: [{ product: "PL Arqon eski", quantity: 4, weight_kg: 0, earnings: 0 }] });
    expect(ok.ok, JSON.stringify(ok)).toBe(true);
    expect(await inv(wh.c02, ids.arqon)).toEqual({ q: before.q + 4, kg: 0 });
    expect(await count(`SELECT count(*)::int n FROM inventory WHERE warehouse_id=$1 AND product_id=$2`, [wh.c02, ids.arqon])).toBe(1);
    expect(await count(`SELECT count(*)::int n FROM inventory WHERE product='PL Arqon eski'`)).toBe(0);
    const [mv] = await q(`SELECT product, product_id FROM stock_movements WHERE idempotency_key=$1`, [`batch:${ok.result.batch_code}:0:in`]);
    expect(mv).toEqual({ product: "PL Arqon", product_id: ids.arqon });
  });

  it("#290 partiya: eski matn boshqa ID ga bog'langan joyda — rad, boshqa mahsulotga yozilmaydi", async () => {
    wh.c04 = (await q(`INSERT INTO warehouses (name, location_type, purpose) VALUES ('PL-C04','container','raw') RETURNING id`))[0].id;
    // migratsiya eski «PL Arqon» matnli qatorni Granula ID siga bog'lagan holat
    await q(`INSERT INTO inventory (warehouse_id, product, product_id, quantity, weight_kg, product_type)
             VALUES ($1,'PL Arqon',$2,3,3,'finished')`, [wh.c04, ids.granula]);
    const snap = { b: await count(`SELECT count(*)::int n FROM batches`), g: await inv(wh.c04, ids.granula),
      dep: await inv(wh.dep1, ids.ip) };
    const bad = bot("create_batch_session", { worker: "PL Ali", prefix: "PLA", warehouse_id: wh.c04, operation_key: `op:${Math.random()}`,
      items: [{ product: "PL Arqon", quantity: 4, weight_kg: 0, earnings: 0 }] });
    expect(bad.code).toBe("NAME_CONFLICT");
    expect({ b: await count(`SELECT count(*)::int n FROM batches`), g: await inv(wh.c04, ids.granula),
      dep: await inv(wh.dep1, ids.ip) }).toEqual(snap);
    expect(await inv(wh.c04, ids.arqon)).toEqual({ q: 0, kg: 0 });
    // bot kirimi ham xuddi shunday rad etiladi
    expect(bot("record_movement", { product: "PL Arqon", quantity: 2, movement_type: "IN", from_warehouse_id: null,
      to_warehouse_id: wh.c04, note: "t", created_by: "x", product_type: "finished", idempotency_key: "t:nc1" }).result).toBe(false);
    // o'quvchilar yagona manbadan: joyda nomi emas, katalog ID si (Granula) ko'rinadi
    const st = await call("GET", `/api/inventory/stock?warehouse_id=${wh.c04}`);
    expect(st.status).toBe(200);
    expect(st.json[0].items).toEqual([{ product: "PL Granula", quantity: 3 }]);
    expect(bot("get_stock_for_warehouse", { warehouse_id: wh.c04 }).result.map((r: any) => r.product)).toEqual(["PL Granula"]);
  });

  it("#290 chiqim maqsadlari turga qarab; tur yo'q bo'lsa bayroqlar", async () => {
    expect(bot("purpose_options", { product_id: ids.vtulka }).result).toEqual(["PRODUCTION", "SALE", "TRANSFER"]);
    await q(`UPDATE products SET product_kind='FINISHED_GOOD', can_be_used_in_production=TRUE WHERE id=$1`, [ids.arqon]);
    try {
      expect(bot("purpose_options", { product_id: ids.arqon }).result).toEqual(["SALE", "TRANSFER"]);
    } finally {
      await q(`UPDATE products SET product_kind=NULL, can_be_used_in_production=FALSE WHERE id=$1`, [ids.arqon]);
    }
    expect(bot("purpose_options", { product_id: ids.ip }).result).toEqual(["PRODUCTION", "TRANSFER"]);
  });

  it("#290 bo'lim joyiga oddiy o'tkazish/kirim yo'q; dashboard ombor yozuvlari 409", async () => {
    const m = await count(`SELECT count(*)::int n FROM stock_movements`);
    expect(bot("record_movement", { product: "PL Ip Oq", quantity: 0, movement_type: "TRANSFER", from_warehouse_id: wh.c02,
      to_warehouse_id: wh.dep1, note: "t", created_by: "x", product_type: "raw", weight_kg: 1, bags: 0,
      idempotency_key: "t:dep1" }).result).toBe(false);
    expect(await count(`SELECT count(*)::int n FROM stock_movements`)).toBe(m);
    for (const [p, body] of [
      ["/api/ombor/transfer", { fromWarehouseId: wh.c01, toWarehouseId: wh.c02, product: "PL Arqon", quantity: 1 }],
      ["/api/ombor/finished-in", { warehouseId: wh.c02, product: "PL Arqon", quantity: 1 }],
      ["/api/ombor/adjust", { warehouseId: wh.c02, product: "PL Arqon", quantity: 1 }],
      ["/api/inventory/movement", { product: "PL Arqon", quantity: 1, movement_type: "IN", to_warehouse_id: wh.c02 }],
    ] as const) {
      const r = await call("POST", p, body);
      expect(r.status, p).toBe(409);
      expect(r.json).toMatchObject({ error: "WAREHOUSE_WRITES_TELEGRAM_ONLY" });
    }
    expect(await count(`SELECT count(*)::int n FROM stock_movements`)).toBe(m);
  });

  it("eski mexanizmlar: trigger bloklaydi, bot va API yo'llari yopiq", async () => {
    await expect(q(`UPDATE raw_materials SET current_stock = current_stock + 1 WHERE name='PL Ip Oq'`))
      .rejects.toMatchObject({ code: "55000" });
    await expect(q(`INSERT INTO raw_materials (name, unit) VALUES ('PL yangi','kg')`)).rejects.toMatchObject({ code: "55000" });
    await expect(q(`DELETE FROM product_materials`)).rejects.toMatchObject({ code: "55000" });
    await expect(q(`INSERT INTO wip_movements (line_id, movement_type, raw_material, weight_kg) VALUES ($1,'RECEIVE','PL Ip Oq',1)`, [line.l1]))
      .rejects.toMatchObject({ code: "55000" });
    // nom (min_stock) kabi zahiraga tegmaydigan ustunlar o'zgarishi bloklanmaydi
    await q(`UPDATE raw_materials SET minimum_stock = 1 WHERE name='PL Ip Oq'`);
    // katalogda yo'q nom bilan ledger yozuvi rad etiladi
    await expect(q(`INSERT INTO stock_movements (product, quantity, movement_type, to_warehouse_id) VALUES ('Noma''lum',1,'IN',$1)`, [wh.c01]))
      .rejects.toMatchObject({ code: "23503" });
    expect(bot("add_raw_material", { name: "PL yangi" }).result).toBe(false);

    (await import("../src/lib/catalog-schema")).resetCatalogReadyCache();
    expect((await call("POST", "/api/raw-materials", { name: "x", unit: "kg" })).status).toBe(409);
    expect((await call("DELETE", "/api/raw-materials/1")).status).toBe(409);
    expect((await call("POST", "/api/product-materials", {})).status).toBe(409);
    expect((await call("POST", "/api/products/x/materials", {})).status).toBe(409);
  });

  it("API: topshiriqlar ro'yxati va tafsiloti", async () => {
    const list = await call("GET", "/api/production-orders");
    expect(list.status).toBe(200);
    const issued = list.json.filter((o: any) => o.status === "ISSUED");
    expect(issued.length).toBe(2);
    const first = list.json.find((o: any) => o.overrideReasonCode === "NEW_ORDER");
    expect(first).toMatchObject({ componentProductName: "PL Ip Oq", outputProductName: "PL Arqon",
      sourceWarehouseName: "PL-C01", lineName: "PL Liniya 1", issuedWeightKg: 20, issuedBags: 2, workers: ["PL Ali"] });
    const only = await call("GET", "/api/production-orders?status=CANCELLED");
    expect(only.json.map((o: any) => o.status)).toEqual(["CANCELLED"]);
    expect((await call("GET", "/api/production-orders?status=BAD")).status).toBe(400);
    const det = await call("GET", `/api/production-orders/${first.id}`);
    expect(det.status).toBe(200);
    expect(det.json.movements).toHaveLength(1);
    expect(det.json.stockCheck).toEqual([{ warehouseId: wh.c01, warehouse: "PL-C01", quantity: 5, weightKg: 0 }]);
    expect((await call("GET", "/api/production-orders/999999")).status).toBe(404);
  });

  it("migratsiyadan keyin bot/API init qayta ishlaydi va triggerlarni buzmaydi", async () => {
    freshBoot(false);
    expect(await count(`SELECT count(*)::int n FROM pg_trigger WHERE tgname IN
      ('raw_materials_legacy_block','product_materials_legacy_block','wip_movements_legacy_block','production_lines_department')`)).toBe(4);
    await expect(q(`UPDATE raw_materials SET current_stock = 0`)).rejects.toMatchObject({ code: "55000" });
  });
});

describe("statik himoya: eski yozish yo'llari va topshiriq yaratuvchilari", () => {
  const read = (p: string) => readFileSync(path.join(root, p), "utf8");
  it("production_orders/_issues faqat bot ledger moduli va migratsiya SQL ida yoziladi", () => {
    const files = [
      ...readdirSync(path.join(root, "artifacts/telegram-bot/bot"), { recursive: true }).map((f) => `artifacts/telegram-bot/bot/${f}`),
      ...readdirSync(path.join(root, "artifacts/api-server/src"), { recursive: true }).map((f) => `artifacts/api-server/src/${f}`),
    ].filter((f) => /\.(py|ts)$/.test(f));
    const writers = files.filter((f) => /INSERT INTO production_order(s|_issues)\b|UPDATE production_orders\b/.test(read(f)));
    expect(writers).toEqual(["artifacts/telegram-bot/bot/production_ledger.py"]);
    for (const f of ["artifacts/api-server/src/init-db.ts", "artifacts/telegram-bot/bot/database.py"]) {
      expect(read(f)).not.toMatch(/CREATE (TABLE|(OR REPLACE )?VIEW)( IF NOT EXISTS)? (production_orders|production_order_issues|stock_by_location)\b|legacy_ledger_write_block|ensure_department_warehouse/);
    }
  });
  it("#290 dashboard ombor yozuvchilari telegramOnlyWarehouseGuard bilan; yangi yozuvchi qo'shilmaydi", () => {
    const guarded: Record<string, string[]> = {
      "artifacts/api-server/src/routes/ombor.ts": ['post("/ombor/transfer"', 'post("/ombor/finished-in"', 'post("/ombor/adjust"'],
      "artifacts/api-server/src/routes/inventory-v2.ts": ['post("/inventory/movement"'],
    };
    for (const [f, routes] of Object.entries(guarded)) {
      const src = read(f);
      for (const r of routes) expect(src, `${f} ${r}`).toContain(`router.${r}, telegramOnlyWarehouseGuard,`);
    }
    // Ma'lum yozuvchilar (qo'riqlangan yoki o'z cheklovi bor) — ro'yxatdan tashqari fayl inventory ga yozmasin.
    const known = new Set([
      "artifacts/api-server/src/routes/ombor.ts",                 // qo'riqlangan + bot-key adjust (ID bo'yicha)
      "artifacts/api-server/src/routes/inventory-v2.ts",          // qo'riqlangan
      "artifacts/api-server/src/routes/sales.ts",                 // sotuv: bo'lim joylari chiqarib tashlangan
      "artifacts/api-server/src/routes/vehicle-distribution/handoff-service.ts", // DM-001 pilot (alohida)
      "artifacts/api-server/src/routes/topmart.ts",               // Top Mart C-03 qabul (alohida)
      "artifacts/api-server/src/lib/topmartSaleCredit.ts",        // Top Mart kredit savdo (alohida)
      "artifacts/api-server/src/lib/c03WeightCorrection.ts",      // C-03 vazn tuzatish (alohida)
    ]);
    const all = readdirSync(path.join(root, "artifacts/api-server/src"), { recursive: true })
      .map((f) => `artifacts/api-server/src/${f}`).filter((f) => f.endsWith(".ts"));
    const writers = all.filter((f) => /(INSERT INTO|UPDATE|DELETE FROM)\s+inventory\b/.test(read(f)));
    expect(writers.filter((f) => !known.has(f))).toEqual([]);
    // Dashboard tugmalari cutoverdan keyin yashiriladi.
    const page = read("artifacts/dashboard/src/pages/inventory.tsx");
    expect(page).toContain("useGetCatalogStatus");
    expect(page).toContain("Ombor harakatlari Telegram botda");
  });
  it("eski xomashyo/retsept/WIP yozuvchi API yo'llari legacyLedgerGuard bilan", () => {
    const want: Record<string, string[]> = {
      "artifacts/api-server/src/routes/product-materials.ts": ['post("/product-materials"', 'patch("/product-materials/:id"',
        'delete("/product-materials/:id"', 'post("/products/:name/materials"', 'delete("/products/:name/materials/:id"'],
      "artifacts/api-server/src/routes/raw-materials.ts": ['post("/raw-materials"', 'patch("/raw-materials/:id"', 'delete("/raw-materials/:id"'],
      "artifacts/api-server/src/routes/ombor.ts": ['post("/ombor/raw-in"', 'post("/ombor/raw-adjust"', 'post("/ombor/flow/raw-in"',
        'post("/ombor/flow/receive"', 'post("/ombor/flow/produce"', 'post("/ombor/raw-reconcile-resolve"'],
    };
    for (const [f, routes] of Object.entries(want)) {
      const src = read(f);
      for (const r of routes) expect(src, `${f} ${r}`).toContain(`router.${r}, legacyLedgerGuard,`);
    }
    // Shu fayllardan tashqarida eski jadvallarga yozuvchi yangi API yo'li paydo bo'lmasin.
    const apiFiles = readdirSync(path.join(root, "artifacts/api-server/src/routes"), { recursive: true })
      .map((f) => `artifacts/api-server/src/routes/${f}`).filter((f) => f.endsWith(".ts") && !(f in want));
    const offenders = apiFiles.filter((f) =>
      /(INSERT INTO|UPDATE|DELETE FROM)\s+(raw_materials|product_materials|wip_movements)\b/.test(read(f)));
    expect(offenders).toEqual([]);
  });
});
