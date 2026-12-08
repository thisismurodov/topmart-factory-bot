import { beforeAll, afterAll, describe, it, expect } from "vitest";
import express from "express";
import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import pg from "pg";

// ─────────────────────────────────────────────────────────────────────────────
// Ombor Mini App savdo (#299) — yagona savdo yozuvchisi, FAQAT lokal loopback bazada:
//   • aralash valyuta rad; dona butun; narx serverda (bosqich); Top Mart mijozi rad;
//   • qoldiq tekshiruvi: yetmasa hech narsa yozilmaydi; C-03 / mashina / bo'lim hisobga olinmaydi;
//   • qayta yuborish bitta savdo + bitta chek; o'zgargan tarkib → 409;
//   • naqd / nasiya / aralash qarz hisobi; nasiya to'lovi qoidalari va idempotentligi;
//   • rollar (omborchi 403); bot yo'li bilan parity; Python to'g'ridan-to'g'ri yozuvchisi yo'q.
// ─────────────────────────────────────────────────────────────────────────────

const adminUrl = process.env.DATABASE_URL;
if (!adminUrl) throw new Error("DATABASE_URL must be set");
const host = new URL(adminUrl).hostname;
if (!["127.0.0.1", "localhost", "::1"].includes(host)) {
  throw new Error(`ombor-sales test faqat lokal bazada ishlaydi (host=${host})`);
}

const TMP_DB = `ombor_sales_test_${process.pid}_${Date.now()}`;
const tmpUrl = (() => { const u = new URL(adminUrl); u.pathname = `/${TMP_DB}`; return u.toString(); })();
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../..");
const MIGRATE = path.join(root, "scripts/cutover/migrate_catalog.py");
const HARNESS = path.join(here, "fixtures/ombor_sales_harness.py");
const BOT_DIR = path.join(root, "artifacts/telegram-bot");
const BOT_KEY = "os-test-warehouse-bot-key";
const ADMIN = "8101";
const OMBORCHI = "8102";

let pool: pg.Pool;
let server: Server;
let tgStub: Server;
let apiUrl: string;
const receipts: Array<{ method: string; chat_id: number; caption: string; png: boolean }> = [];
const ids: Record<string, number> = {};
const wh: Record<string, number> = {};
let custId = 0;
let topmartCust = 0;

function childEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/DATABASE.*URL|^PG/.test(k)) delete env[k];
  env.DATABASE_URL = tmpUrl;
  env.BOT_DIR = BOT_DIR;
  env.CATALOG_MIGRATION_DIST_SCHEMA = "distribution";
  env.API_BASE_URL = `${apiUrl ?? "http://127.0.0.1:1"}/api`;
  env.WAREHOUSE_BOT_KEY = BOT_KEY;
  return env;
}

function botA(fn: string, kwargs: Record<string, unknown> = {}): Promise<any> {
  return new Promise((resolve, reject) => {
    const ch = spawn("python3", [HARNESS, fn, JSON.stringify(kwargs)], { env: childEnv(), cwd: BOT_DIR });
    let out = "";
    let err = "";
    ch.stdout.on("data", (d) => { out += d; });
    ch.stderr.on("data", (d) => { err += d; });
    ch.on("close", (code) => {
      const last = out.trim().split("\n").pop() || "";
      if (code !== 0 || !last.startsWith("{")) reject(new Error(`harness ${fn} failed:\n${out}\n${err}`));
      else resolve(JSON.parse(last).result);
    });
  });
}

async function q<T = any>(sql: string, args: unknown[] = []): Promise<T[]> {
  return (await pool.query(sql, args)).rows as T[];
}
const count = async (sql: string, args: unknown[] = []) => (await q(sql, args))[0].n as number;
async function stockOf(productId: number) {
  return (await q(`SELECT w.name, i.quantity::float8 q, COALESCE(i.weight_kg,0)::float8 kg
                     FROM inventory i JOIN warehouses w ON w.id=i.warehouse_id
                    WHERE i.product_id=$1 ORDER BY w.name`, [productId]));
}
const snapshot = async () => ({
  sales: await count(`SELECT count(*)::int n FROM sales`),
  items: await count(`SELECT count(*)::int n FROM sale_items`),
  pays: await count(`SELECT count(*)::int n FROM sale_payments`),
  moves: await count(`SELECT count(*)::int n FROM stock_movements`),
  inv: await q(`SELECT warehouse_id, product_id, quantity::text, weight_kg::text FROM inventory ORDER BY id`),
});

async function mini(devId: string, method: string, p: string, body?: unknown) {
  const r = await fetch(`${apiUrl}/api${p}`, {
    method, headers: { "content-type": "application/json", "x-ombor-dev-id": devId },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, json: await r.json().catch(() => null) as any };
}
let opSeq = 0;
const op = () => `test-op-${process.pid}-${++opSeq}`;
const sale = (over: Record<string, unknown> = {}) => ({
  clientOpId: op(), customerId: custId, paymentType: "naqd", paidAmount: null, note: "",
  items: [{ productId: ids.arqon, quantity: "3" }], ...over,
});

beforeAll(async () => {
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${TMP_DB}`);
  await admin.end();
  const env = childEnv();
  for (const [cwd, cmd, args] of [
    [BOT_DIR, "python3", ["-c", "from bot.database import init_db; init_db()"]],
    [path.join(root, "artifacts/distribution-bot"), "python3", ["-c", "import main; main.init_db()"]],
    [root, "pnpm", ["--filter", "@workspace/api-server", "exec", "tsx", "src/run-init-db.ts"]],
  ] as Array<[string, string, string[]]>) {
    const r = spawnSync(cmd, args, { cwd, env, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`boot failed: ${cmd} ${args.join(" ")}\n${r.stderr}`);
  }

  process.env.DATABASE_URL = tmpUrl;
  delete process.env.RAILWAY_DATABASE_URL;
  const db = await import("@workspace/db");
  pool = db.pool as unknown as pg.Pool;

  const prod = async (name: string, unit: string, price: number, cur: string) =>
    (await q(`INSERT INTO products (name, sku, unit_type, rate_type, in_sales, in_production, active, default_sale_price, currency_type)
              VALUES ($1,$2,$3,$3,TRUE,TRUE,TRUE,$4,$5) RETURNING id`, [name, `OS-${name.replace(/\W+/g, "")}`, unit, price, cur]))[0].id;
  ids.arqon = await prod("OS Arqon", "dona", 12000, "UZS");
  ids.ip = await prod("OS Ip", "kg", 2.5, "USD");
  ids.kip = await prod("OS Kurtka ip", "kg", 20000, "UZS");
  ids.lenta = await prod("OS Lenta", "dona", 1.2, "USD");
  ids.noprice = await prod("OS Narxsiz", "dona", 0, "UZS");
  ids.nosale = await prod("OS Sotilmaydi", "dona", 5000, "UZS");
  await q(`UPDATE products SET in_sales=FALSE WHERE id=$1`, [ids.nosale]);

  const mkWh = async (name: string, type: string) =>
    (await q(`INSERT INTO warehouses (name, location_type, purpose) VALUES ($1,$2,'finished') RETURNING id`, [name, type]))[0].id;
  wh.c01 = await mkWh("OS-C01", "container");
  wh.c02 = await mkWh("OS-C02", "container");
  wh.c03 = (await q(`SELECT id FROM warehouses WHERE upper(btrim(name))='C-03'`))[0]?.id ?? await mkWh("C-03", "container");
  wh.dm = await mkWh("OS-DM-001", "vehicle");
  await q(`INSERT INTO inventory (warehouse_id, product, quantity, weight_kg, product_type) VALUES
           ($1,'OS Arqon',4,0,'finished'), ($2,'OS Arqon',6,0,'finished'),
           ($3,'OS Arqon',50,0,'finished'), ($4,'OS Arqon',70,0,'finished'),
           ($1,'OS Ip',3,30.5,'finished'), ($2,'OS Ip',0,0.4,'finished'),
           ($1,'OS Lenta',100,0,'finished'), ($1,'OS Kurtka ip',10,70,'finished'), ($1,'OS Narxsiz',10,0,'finished'), ($1,'OS Sotilmaydi',10,0,'finished')`,
    [wh.c01, wh.c02, wh.c03, wh.dm]);

  const m = spawnSync("python3", [MIGRATE, "run", "--no-backup", "--report-dir", `/tmp/${TMP_DB}`, "--dsn", tmpUrl],
    { env: childEnv(), encoding: "utf8" });
  if (m.status !== 0) throw new Error(`migration failed:\n${m.stdout}\n${m.stderr}`);
  await q(`INSERT INTO product_price_tiers (product_id, min_quantity, max_quantity, price, currency)
           VALUES ($1, 5, 1000, 10000, 'UZS')`, [ids.arqon]);

  custId = (await q(`INSERT INTO customers (name, phone) VALUES ('OS Mijoz','+998900000001') RETURNING id`))[0].id;
  topmartCust = (await q(`INSERT INTO customers (name) VALUES ('Top Mart') RETURNING id`))[0].id;
  await q(`INSERT INTO distribution.topmart_config (id, customer_id, central_warehouse_id) VALUES (1,$1,$2)
           ON CONFLICT (id) DO UPDATE SET customer_id=EXCLUDED.customer_id`, [topmartCust, wh.c03]);
  await q(`INSERT INTO user_roles (chat_id, role, worker_name) VALUES ($1,'admin','OS Admin'), ($2,'omborchi','OS Omborchi')
           ON CONFLICT (chat_id) DO UPDATE SET role=EXCLUDED.role`, [Number(ADMIN), Number(OMBORCHI)]);

  // Telegram sendMessage o'rnini bosuvchi stub — chek nechta yuborilganini sanaymiz.
  // Chek endi PNG rasm (sendPhoto, multipart) bo'lib boradi.
  tgStub = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (d: Buffer) => { chunks.push(d); });
    req.on("end", () => {
      const raw = Buffer.concat(chunks);
      const txt = raw.toString("latin1");
      const field = (n: string) => (txt.match(new RegExp(`name="${n}"\\r\\n\\r\\n([^\\r]*)`)) ?? [])[1] ?? "";
      receipts.push({
        method: (req.url ?? "").split("/").pop() ?? "",
        chat_id: Number(field("chat_id")),
        caption: Buffer.from(field("caption"), "latin1").toString("utf8"),
        png: raw.includes(Buffer.from([0x89, 0x50, 0x4e, 0x47])),
      });
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ok: true }));
    });
  }).listen(0);
  process.env.TELEGRAM_API_BASE = `http://127.0.0.1:${(tgStub.address() as AddressInfo).port}`;
  process.env.TELEGRAM_BOT_TOKEN = "123:TEST";

  (await import("../src/lib/catalog-schema")).resetCatalogReadyCache();
  const { default: omborWrites } = await import("../src/routes/ombor-app-writes");
  const { default: omborSales } = await import("../src/routes/ombor-app-sales");
  process.env.WAREHOUSE_BOT_KEY = BOT_KEY;
  process.env.OMBOR_DEV_BYPASS = "1";
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { log: Record<string, () => void> }).log = { error() {}, info() {}, warn() {} };
    next();
  });
  app.use("/api", omborWrites, omborSales);
  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(500).json({ error: err.message });
  });
  server = app.listen(0);
  apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 240_000);

afterAll(async () => {
  server?.close();
  tgStub?.close();
  await pool?.end();
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND pid<>pg_backend_pid()`, [TMP_DB]);
  await admin.query(`DROP DATABASE IF EXISTS ${TMP_DB}`);
  await admin.end();
});

describe("Ombor Mini App savdo — yagona savdo yozuvchisi (#299)", () => {
  it("rollar: Mini App savdosi admin va omborchiga ochiq; bot savdosi faqat admin", async () => {
    for (const [m, p] of [["GET", "/ombor-app/sales/catalog"], ["GET", "/ombor-app/sales"], ["GET", "/ombor-app/debts"],
      ["GET", "/ombor-app/sales/customers"]] as const) {
      const r = await mini(OMBORCHI, m, p);
      expect(r.status, `${m} ${p}`).toBe(200);
    }
    const sold = await mini(OMBORCHI, "POST", "/ombor-app/sales", sale({ items: [{ productId: ids.lenta, quantity: "1" }] }));
    expect(sold.status, JSON.stringify(sold.json)).toBe(201);
    const bot = await botA("create_sale", { payload: { ...sale(), operationKey: op() }, chat_id: Number(OMBORCHI) });
    expect(bot.status).toBe(403);
  });

  it("katalog: narx, valyuta, sotsa bo'ladigan qoldiq (C-03 va mashina hisobga olinmaydi)", async () => {
    const r = await mini(ADMIN, "GET", "/ombor-app/sales/catalog");
    expect(r.status).toBe(200);
    const by = new Map(r.json.map((p: any) => [p.id, p]));
    expect(by.get(ids.arqon)).toMatchObject({ unitType: "dona", price: 12000, currency: "UZS", available: 10 });
    expect((by.get(ids.arqon) as any).tiers).toEqual([{ minQuantity: 5, maxQuantity: 1000, price: 10000, currency: "UZS" }]);
    expect(by.get(ids.ip)).toMatchObject({ unitType: "kg", currency: "USD", available: 30.9, availableBags: 3 });
    expect(by.get(ids.kip)).toMatchObject({ unitType: "kg", available: 70, availableBags: 10 });
    expect(by.get(ids.arqon)).toMatchObject({ availableBags: 0 });
    expect(by.has(ids.nosale)).toBe(false);
    const c = await mini(ADMIN, "GET", "/ombor-app/sales/customers?q=OS");
    expect(c.json.map((x: any) => x.id)).toContain(custId);
    const all = (await mini(ADMIN, "GET", "/ombor-app/sales/customers")).json;
    expect(all[0]).toMatchObject({ id: topmartCust, topmart: true });
    expect(all.find((x: any) => x.id === custId).topmart).toBe(false);
  });

  it("aralash valyuta, kasr dona, narxsiz, sotilmaydigan, Top Mart — rad va hech narsa yozilmaydi", async () => {
    const before = await snapshot();
    const cases: Array<[Record<string, unknown>, number, string]> = [
      [{ items: [{ productId: ids.arqon, quantity: "1" }, { productId: ids.lenta, quantity: "1" }] }, 422, "MIXED_CURRENCY"],
      [{ items: [{ productId: ids.arqon, quantity: "1.5" }] }, 422, "UNIT_MISMATCH"],
      [{ items: [{ productId: ids.noprice, quantity: "1" }] }, 422, "NO_PRICE"],
      [{ items: [{ productId: ids.nosale, quantity: "1" }] }, 422, "NOT_SELLABLE"],
      [{ customerId: topmartCust }, 422, "TOPMART_NASIYA"],
      [{ customerId: topmartCust, paymentType: "aralash", paidAmount: "1" }, 422, "TOPMART_NASIYA"],
      [{ items: [{ productId: ids.ip, quantity: "1.0005" }] }, 400, "INVALID"],
      [{ items: [{ productId: ids.arqon, quantity: "1" }, { productId: ids.arqon, quantity: "1" }] }, 400, "INVALID"],
      [{ paymentType: "aralash", paidAmount: "999999999" }, 422, "PAID_TOO_MUCH"],
    ];
    for (const [over, status, code] of cases) {
      const r = await mini(ADMIN, "POST", "/ombor-app/sales", sale(over));
      expect(r.status, JSON.stringify(over) + JSON.stringify(r.json)).toBe(status);
      expect(r.json.code).toBe(code);
    }
    expect(await snapshot()).toEqual(before);
  });

  it("qoldiq yetmasa (faqat C-03/mashinada bor) — 409, hech narsa yozilmaydi", async () => {
    const before = await snapshot();
    const r = await mini(ADMIN, "POST", "/ombor-app/sales", sale({ items: [{ productId: ids.arqon, quantity: "11" }] }));
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ code: "INSUFFICIENT", lineIndex: 0 });
    expect(r.json.error).toContain("bor: 10 dona");
    // Ikkinchi qator yetmasa birinchisi ham yozilmaydi (bitta tranzaksiya).
    const r2 = await mini(ADMIN, "POST", "/ombor-app/sales", sale({
      paymentType: "nasiya",
      items: [{ productId: ids.lenta, quantity: "2" }, { productId: ids.ip, quantity: "31" }],
    }));
    expect(r2.status).toBe(409);
    expect(r2.json.lineIndex).toBe(1);
    expect(await snapshot()).toEqual(before);
  });

  it("naqd savdo: eng katta joydan boshlab chiqim, bosqich narxi, qayta yuborish bitta savdo + bitta chek", async () => {
    receipts.length = 0;
    const body = sale({ items: [{ productId: ids.arqon, quantity: "8" }] });
    const r1 = await mini(ADMIN, "POST", "/ombor-app/sales", body);
    expect(r1.status, JSON.stringify(r1.json)).toBe(201);
    expect(r1.json).toMatchObject({ replayed: false, receiptSent: true });
    expect(r1.json.sale).toMatchObject({
      customerId: custId, currency: "UZS", paymentType: "naqd", totalAmount: 80000, paidAmount: 80000, debtAmount: 0, status: "paid",
      items: [{ productName: "OS Arqon", saleType: "dona", quantity: 8, unitPrice: 10000, lineTotal: 80000 }],
    });
    expect(await stockOf(ids.arqon)).toEqual([
      { name: "C-03", q: 50, kg: 0 }, { name: "OS-C01", q: 2, kg: 0 }, { name: "OS-C02", q: 0, kg: 0 }, { name: "OS-DM-001", q: 70, kg: 0 },
    ]);
    const mv = await q(`SELECT from_warehouse_id, quantity::float8 q, reason FROM stock_movements
                         WHERE idempotency_key LIKE $1 ORDER BY id`, [`sale:${r1.json.sale.id}:%`]);
    expect(mv).toEqual([{ from_warehouse_id: wh.c02, q: 6, reason: "sale" }, { from_warehouse_id: wh.c01, q: 2, reason: "sale" }]);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({ method: "sendPhoto", chat_id: Number(ADMIN), png: true });
    expect(receipts[0].caption).toContain(`#${r1.json.sale.id}`);

    const before = await snapshot();
    const r2 = await mini(ADMIN, "POST", "/ombor-app/sales", body);
    expect(r2.status).toBe(200);
    expect(r2.json).toMatchObject({ replayed: true, receiptSent: false });
    expect(r2.json.sale.id).toBe(r1.json.sale.id);
    expect(await snapshot()).toEqual(before);
    expect(receipts).toHaveLength(1);

    const r3 = await mini(ADMIN, "POST", "/ombor-app/sales", { ...body, items: [{ productId: ids.arqon, quantity: "1" }] });
    expect(r3.status).toBe(409);
    expect(r3.json.code).toBe("OPERATION_CONFLICT");
    expect(await snapshot()).toEqual(before);
  });

  it("parallel bir xil yuborish — bitta savdo", async () => {
    const body = sale({ items: [{ productId: ids.lenta, quantity: "1" }] });
    const before = await count(`SELECT count(*)::int n FROM sales`);
    const rs = await Promise.all([1, 2, 3].map(() => mini(ADMIN, "POST", "/ombor-app/sales", body)));
    expect(rs.map((r) => r.status).sort()).toEqual([200, 200, 201]);
    expect(new Set(rs.map((r) => r.json.sale.id)).size).toBe(1);
    expect(await count(`SELECT count(*)::int n FROM sales`)).toBe(before + 1);
  });

  it("kg savdo (USD) aralash to'lov: qarz hisobi; kg joydagi butun vazn sotilsa qop ham nolga tushadi", async () => {
    const r = await mini(ADMIN, "POST", "/ombor-app/sales", sale({
      paymentType: "aralash", paidAmount: "50.10", items: [{ productId: ids.ip, quantity: "30.5" }],
    }));
    expect(r.status, JSON.stringify(r.json)).toBe(201);
    expect(r.json.sale).toMatchObject({ currency: "USD", totalAmount: 76.25, paidAmount: 50.1, debtAmount: 26.15, status: "partial" });
    expect(await stockOf(ids.ip)).toEqual([{ name: "OS-C01", q: 0, kg: 0 }, { name: "OS-C02", q: 0, kg: 0.4 }]);
    expect(await q(`SELECT amount::float8 a, currency FROM sale_payments WHERE sale_id=$1`, [r.json.sale.id]))
      .toEqual([{ a: 50.1, currency: "USD" }]);
    ids.partialSale = r.json.sale.id;
  });

  it("kg + tara: kg dan kg, taradan tara ayriladi; tara ortiqcha yoki dona mahsulotda — rad", async () => {
    const over = await mini(ADMIN, "POST", "/ombor-app/sales", sale({ items: [{ productId: ids.kip, quantity: "20", bags: 11 }] }));
    expect(over.status).toBe(409);
    expect(over.json.error).toMatch(/tara yetarli emas/);
    const dona = await mini(ADMIN, "POST", "/ombor-app/sales", sale({ items: [{ productId: ids.arqon, quantity: "1", bags: 2 }] }));
    expect(dona.status).toBe(422);
    const neg = await mini(ADMIN, "POST", "/ombor-app/sales", sale({ items: [{ productId: ids.kip, quantity: "20", bags: -1 }] }));
    expect(neg.status).toBe(400);
    expect(await stockOf(ids.kip)).toEqual([{ name: "OS-C01", q: 10, kg: 70 }]);
    const r = await mini(ADMIN, "POST", "/ombor-app/sales", sale({ items: [{ productId: ids.kip, quantity: "20.5", bags: 3 }] }));
    expect(r.status, JSON.stringify(r.json)).toBe(201);
    expect(r.json.sale).toMatchObject({ totalAmount: 410000 });
    expect(r.json.sale.items[0]).toMatchObject({ saleType: "kg", quantity: 20.5 });
    expect(await stockOf(ids.kip)).toEqual([{ name: "OS-C01", q: 7, kg: 49.5 }]);
  });

  it("nasiya: ro'yxat, to'lov qoidalari (ortiqcha rad), idempotent to'lov, to'liq yopilish", async () => {
    const n = await mini(ADMIN, "POST", "/ombor-app/sales", sale({ paymentType: "nasiya", items: [{ productId: ids.arqon, quantity: "1" }] }));
    expect(n.status).toBe(201);
    expect(n.json.sale).toMatchObject({ totalAmount: 12000, paidAmount: 0, debtAmount: 12000, status: "pending" });
    const sid = n.json.sale.id;

    const debts = await mini(ADMIN, "GET", "/ombor-app/debts");
    const me = debts.json.customers.find((c: any) => c.customerId === custId);
    expect(me).toMatchObject({ debtUzs: 12000, debtUsd: 26.15, saleCount: 2 });
    const list = await mini(ADMIN, "GET", `/ombor-app/debts/${custId}`);
    expect(list.json.map((s: any) => s.id).sort()).toEqual([ids.partialSale, sid].sort());

    const over = await mini(ADMIN, "POST", `/ombor-app/sales/${sid}/payments`, { clientOpId: op(), amount: "12000.02" });
    expect(over.status).toBe(422);
    expect(over.json.code).toBe("OVERPAY");

    const payBody = { clientOpId: op(), amount: "5000" };
    const p1 = await mini(ADMIN, "POST", `/ombor-app/sales/${sid}/payments`, payBody);
    expect(p1.status).toBe(201);
    expect(p1.json).toMatchObject({ amount: 5000, paidAmount: 5000, debtAmount: 7000, status: "partial", replayed: false });
    const p2 = await mini(ADMIN, "POST", `/ombor-app/sales/${sid}/payments`, payBody);
    expect(p2.status).toBe(200);
    expect(p2.json).toMatchObject({ replayed: true, debtAmount: 7000 });
    const p3 = await mini(ADMIN, "POST", `/ombor-app/sales/${sid}/payments`, { ...payBody, amount: "6000" });
    expect(p3.status).toBe(409);
    expect(await count(`SELECT count(*)::int n FROM sale_payments WHERE sale_id=$1`, [sid])).toBe(1);

    // 0.01 tolerantlik: 7000.01 qabul, qarz 0, holat paid (bot add_debt_payment bilan bir xil).
    const p4 = await mini(ADMIN, "POST", `/ombor-app/sales/${sid}/payments`, { clientOpId: op(), amount: "7000.01" });
    expect(p4.json).toMatchObject({ debtAmount: 0, status: "paid" });
    const p5 = await mini(ADMIN, "POST", `/ombor-app/sales/${sid}/payments`, { clientOpId: op(), amount: "1" });
    expect(p5.status).toBe(422);
    expect(p5.json.code).toBe("NO_DEBT");
  });

  it("savdolar ro'yxati: bugun / 7 kun, mijoz filtri; tafsilot", async () => {
    const other = (await q(`INSERT INTO customers (name) VALUES ('OS Boshqa') RETURNING id`))[0].id;
    await mini(ADMIN, "POST", "/ombor-app/sales", sale({ customerId: other, items: [{ productId: ids.lenta, quantity: "1" }] }));
    const old = (await q(`INSERT INTO sales (customer_id, customer_name, status, total_amount, currency, payment_type, paid_amount, debt_amount, created_at)
                          VALUES ($1,'OS Mijoz','paid',1,'UZS','naqd',1,0, NOW() - interval '3 days') RETURNING id`, [custId]))[0].id;
    const today = await mini(ADMIN, "GET", "/ombor-app/sales?period=today");
    const week = await mini(ADMIN, "GET", "/ombor-app/sales?period=week");
    expect(today.json.map((s: any) => s.id)).not.toContain(old);
    expect(week.json.map((s: any) => s.id)).toContain(old);
    const mine = await mini(ADMIN, "GET", `/ombor-app/sales?period=week&customerId=${custId}`);
    expect(mine.json.every((s: any) => s.customerId === custId)).toBe(true);
    const d = await mini(ADMIN, "GET", `/ombor-app/sales/${ids.partialSale}`);
    expect(d.json.items[0]).toMatchObject({ productName: "OS Ip", saleType: "kg", quantity: 30.5, unitPrice: 2.5 });
    expect((await mini(ADMIN, "GET", "/ombor-app/sales/abc")).status).toBe(404);
  });

  it("mijoz yaratish: bir xil nom+telefon ikkinchi marta yaratilmaydi", async () => {
    const a = await mini(ADMIN, "POST", "/ombor-app/sales/customers", { name: "OS Yangi", phone: "+998911112233" });
    const b = await mini(ADMIN, "POST", "/ombor-app/sales/customers", { name: "os yangi ", phone: "+998911112233" });
    expect(a.status).toBe(201);
    expect(b.status).toBe(200);
    expect(b.json.id).toBe(a.json.id);
    expect((await mini(ADMIN, "POST", "/ombor-app/sales/customers", { name: "x" })).status).toBe(400);
  });

  it("bot yo'li: Mini App bilan bir xil natija, qayta yuborish bitta savdo, to'lov idempotent", async () => {
    const payload = { operationKey: op(), customerId: custId, paymentType: "nasiya",
      items: [{ productId: ids.lenta, quantity: "3" }], note: "" };
    const b1 = await botA("create_sale", { payload, chat_id: Number(ADMIN) });
    expect(b1.status, JSON.stringify(b1)).toBe(201);
    expect(b1.body.sale).toMatchObject({ currency: "USD", totalAmount: 3.6, debtAmount: 3.6, status: "pending",
      items: [{ productName: "OS Lenta", quantity: 3, unitPrice: 1.2, lineTotal: 3.6 }] });
    const b2 = await botA("create_sale", { payload, chat_id: Number(ADMIN) });
    expect(b2.status).toBe(200);
    expect(b2.body.replayed).toBe(true);
    expect(b2.body.sale.id).toBe(b1.body.sale.id);

    // Parity: Mini App orqali xuddi shu savdo — bir xil summalar va qatorlar.
    const m = await mini(ADMIN, "POST", "/ombor-app/sales", sale({ paymentType: "nasiya", items: [{ productId: ids.lenta, quantity: "3" }] }));
    const strip = (s: any) => ({ ...s, id: 0, createdAt: "" });
    expect(strip(m.json.sale)).toEqual(strip(b1.body.sale));

    const key = op();
    const p1 = await botA("add_sale_payment", { sale_id: b1.body.sale.id, amount: "1.60", operation_key: key, chat_id: Number(ADMIN) });
    const p2 = await botA("add_sale_payment", { sale_id: b1.body.sale.id, amount: "1.60", operation_key: key, chat_id: Number(ADMIN) });
    expect(p1.status).toBe(201);
    expect(p2.status).toBe(200);
    expect(p2.body).toMatchObject({ replayed: true, debtAmount: 2 });
    const bad = await botA("create_sale", { payload: { ...payload, operationKey: op(), items: [{ productId: ids.lenta, quantity: "1" }, { productId: ids.arqon, quantity: "1" }] }, chat_id: Number(ADMIN) });
    expect(bad).toMatchObject({ ok: false, status: 422, definite: true });
    expect((await botA("classify", { status: null })).definite).toBe(false);
    expect((await botA("classify", { status: 502 })).definite).toBe(false);
  });
});

describe("faqat bosqich narxi bor mahsulot (asosiy narx 0)", () => {
  it("katalogda ko'rinadi, bosqichga tushgan miqdor sotiladi, tushmagani NO_PRICE", async () => {
    await q(`INSERT INTO product_price_tiers (product_id, min_quantity, max_quantity, price, currency)
             VALUES ($1, 2, 100, 700, 'UZS')`, [ids.noprice]);
    const cat = await mini(ADMIN, "GET", "/ombor-app/sales/catalog");
    const p = cat.json.find((x: any) => x.id === ids.noprice);
    expect(p).toMatchObject({ price: 0, tiers: [{ minQuantity: 2, maxQuantity: 100, price: 700 }] });
    const no = await mini(ADMIN, "POST", "/ombor-app/sales", sale({ items: [{ productId: ids.noprice, quantity: "1" }] }));
    expect(no.json.code).toBe("NO_PRICE");
    const ok = await mini(ADMIN, "POST", "/ombor-app/sales", sale({ items: [{ productId: ids.noprice, quantity: "3" }] }));
    expect(ok.status, JSON.stringify(ok.json)).toBe(201);
    expect(ok.json.sale).toMatchObject({ totalAmount: 2100, items: [{ unitPrice: 700, quantity: 3 }] });
  });
});

describe("Top Mart savdosi: nasiya + manbadan C-03 ga o'tkazish", () => {
  it("tovar yo'qolmaydi — C-03 ga TRANSFER, qarz yoziladi, qayta yuborish bitta savdo", async () => {
    const lentaBefore = await stockOf(ids.lenta);
    const c03Before = lentaBefore.find((r) => r.name === "C-03")?.q ?? 0;
    const c01Before = lentaBefore.find((r) => r.name === "OS-C01")!.q;
    const body = sale({ customerId: topmartCust, paymentType: "nasiya", items: [{ productId: ids.lenta, quantity: "3" }] });
    const r = await mini(ADMIN, "POST", "/ombor-app/sales", body);
    expect(r.status, JSON.stringify(r.json)).toBe(201);
    expect(r.json.sale).toMatchObject({ customerId: topmartCust, paymentType: "nasiya", totalAmount: 3.6, paidAmount: 0, debtAmount: 3.6, status: "pending" });
    const after = await stockOf(ids.lenta);
    expect(after.find((x) => x.name === "OS-C01")!.q).toBe(c01Before - 3);
    expect(after.find((x) => x.name === "C-03")!.q).toBe(c03Before + 3);
    const [s] = await q(`SELECT topmart_warehouse_id FROM sales WHERE id=$1`, [r.json.sale.id]);
    expect(s.topmart_warehouse_id).toBe(wh.c03);
    const mv = await q(`SELECT movement_type, from_warehouse_id, to_warehouse_id, quantity::float8 q, reason
                         FROM stock_movements WHERE idempotency_key LIKE $1`, [`sale:${r.json.sale.id}:%`]);
    expect(mv).toEqual([{ movement_type: "TRANSFER", from_warehouse_id: wh.c01, to_warehouse_id: wh.c03, q: 3, reason: "topmart_sale" }]);
    const debts = await mini(ADMIN, "GET", "/ombor-app/debts");
    expect(debts.json.customers.map((x: any) => x.customerId)).toContain(topmartCust);

    const before = await snapshot();
    const again = await mini(ADMIN, "POST", "/ombor-app/sales", body);
    expect(again.status).toBe(200);
    expect(again.json.replayed).toBe(true);
    expect(await snapshot()).toEqual(before);
  });

  it("C-03 ga oddiy o'tkazish hali ham yopiq (istisno faqat Top Mart savdosi)", async () => {
    const { ledgerMove, runLedgerTransaction } = await import("../src/lib/warehouseLedger");
    const before = await snapshot();
    await expect(runLedgerTransaction((c) => ledgerMove(c, {
      productId: ids.lenta, movementType: "TRANSFER", fromWh: wh.c01, toWh: wh.c03, quantity: "1", weightKg: null,
      idempotencyKey: `os-c03-${op()}`, createdBy: "test",
    }))).rejects.toMatchObject({ code: "RESTRICTED_LOCATION" });
    expect(await snapshot()).toEqual(before);
  });
});

describe("statik: savdo jadvallariga Python to'g'ridan-to'g'ri yozmaydi", () => {
  it("faqat production_credit.py (Top Mart C-03 krediti) sales/sale_items/sale_payments ga yozadi", () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const f of readdirSync(dir)) {
        const p = path.join(dir, f);
        if (f === "node_modules" || f === "__pycache__" || f === "tests" || f === ".pythonlibs") continue;
        if (statSync(p).isDirectory()) walk(p);
        else if (f.endsWith(".py")) {
          const src = readFileSync(p, "utf8");
          if (/INSERT\s+INTO\s+(sales|sale_items|sale_payments)\b|UPDATE\s+sales\b/i.test(src)) offenders.push(path.relative(root, p));
        }
      }
    };
    walk(path.join(root, "artifacts/telegram-bot/bot"));
    expect(offenders).toEqual(["artifacts/telegram-bot/bot/production_credit.py"]);
  });
});
