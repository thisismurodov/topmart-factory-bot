/** Synthetic correction rehearsal only. Never run against an existing database. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { provisionLocalTestPostgres } from "../../../scripts/src/local-test-postgres";

for (const key of Object.keys(process.env))
  if (!["PATH", "HOME", "LANG", "TMPDIR"].includes(key)) delete process.env[key];
assert.equal(process.env.RAILWAY_DATABASE_URL, undefined);
assert.equal(process.env.DATABASE_URL, undefined);
const local = await provisionLocalTestPostgres();
const url = new URL(local.url);
assert.equal(url.hostname, "127.0.0.1");
process.env.DATABASE_URL = local.url;
process.env.VEHICLE_TEST_DATABASE_ADMIN_URL = local.url;
process.env.VEHICLE_DISTRIBUTION_SCHEMA_APPROVED = "1";
process.env.PRODUCTION_LABELS_SCHEMA_APPROVED = "1";
process.env.NODE_ENV = "test";
process.env.SESSION_SECRET = "synthetic-payment85-test-only";
const root = path.resolve(import.meta.dirname, "../../..");
const evidence: any = { synthetic: true, checks: [], productionConnected: false };
let pool: any;
let server: any;
function pass(name: string) { evidence.checks.push(name); console.log("PASS", name); }
try {
  // Verify server provenance BEFORE any business initializer or app import.
  const { Client } = await import("pg");
  const probe = new Client({ connectionString: local.url });
  await probe.connect();
  try {
    const meta = (await probe.query(`SELECT host(inet_server_addr()) host,
      inet_server_port() port, current_database() db,
      current_setting('data_directory') dir`)).rows[0];
    assert.equal(meta.host, "127.0.0.1");
    assert.equal(meta.port, Number(url.port));
    assert.match(meta.dir, /\/topmart-test-pg-[^/]+$/);
    const pid = readFileSync(path.join(meta.dir, "postmaster.pid"), "utf8").split("\n");
    assert.equal(pid[1], meta.dir);
    assert.equal(Number(pid[3]), meta.port);
    const cmd = readFileSync(`/proc/${pid[0]}/cmdline`, "utf8");
    assert.ok(cmd.includes(meta.dir) && cmd.includes("127.0.0.1"));
    evidence.isolation = meta;
    pass("fresh loopback PostgreSQL: PID, data_directory and port match; Railway URL absent");
  } finally { await probe.end(); }
  process.env.TELEGRAM_BOT_TOKEN = "123456:LOCAL_TEST_ONLY";
  for (const [cwd, command, args] of [
    ["artifacts/telegram-bot", "python", ["-c", "from bot.database import init_db; init_db()"]],
    ["artifacts/distribution-bot", "python", ["-c", "import main; main.init_db()"]],
    [".", "pnpm", ["--filter", "@workspace/api-server", "exec", "tsx", "src/run-init-db.ts"]],
  ] as const) {
    const r = spawnSync(command, [...args], { cwd: path.join(root, cwd), env: process.env, stdio: "inherit" });
    assert.equal(r.status, 0, `initializer ${cwd}`);
  }
  delete process.env.TELEGRAM_BOT_TOKEN;
  ({ pool } = await import("@workspace/db"));
  // Track and await every import-time pool query, including chained migrations.
  const originalQuery = pool.query.bind(pool);
  const pending = new Set<Promise<any>>();
  const startupErrors: string[] = [];
  pool.query = (...args: any[]) => {
    const p = originalQuery(...args);
    pending.add(p);
    p.then(() => pending.delete(p), (e: Error) => { pending.delete(p); startupErrors.push(e.message); });
    return p;
  };
  const { default: app } = await import("../src/app");
  while (pending.size) await Promise.allSettled([...pending]);
  pool.query = originalQuery;
  assert.deepEqual(startupErrors, []);
  pass("app import schema writes completed on isolated DB before fixtures; no swallowed query errors");
  const bcrypt = (await import("bcryptjs")).default;
  const password = "SyntheticPayment85Only!";
  const hash = await bcrypt.hash(password, 10);
  await pool.query(`INSERT INTO admin_users(username,password_hash,role)
    VALUES ('synthetic85',$1,'admin'),('synthetic85viewer',$1,'viewer')`, [hash]);
  const customer = (await pool.query(`INSERT INTO customers(name) VALUES ('SYNTHETIC 27 document test') RETURNING id`)).rows[0].id;
  const wh = (await pool.query(`INSERT INTO warehouses(name) VALUES ('SYNTHETIC C03') RETURNING id`)).rows[0].id;
  await pool.query(`INSERT INTO distribution.topmart_config(id,customer_id,central_warehouse_id)
    VALUES(1,$1,$2) ON CONFLICT(id) DO UPDATE SET customer_id=$1,central_warehouse_id=$2`, [customer, wh]);
  const audit = readFileSync(path.join(root, "docs/topmart-payment-correction-audit.md"), "utf8");
  const rows = audit.split("## 4.")[1].split("## 5.")[0].split("\n").map(l => l.replaceAll("**", ""))
    .filter(l => /^\| #\d+ \|/.test(l)).map(l => {
      const c = l.split("|").map(s => s.trim());
      return { id: Number(c[1].slice(1)), total: Number(c[2].replaceAll(" ", "")) };
    });
  assert.equal(rows.length, 27);
  assert.equal(rows.reduce((a, r) => a + r.total, 0), 80402176);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const row of rows) {
      await client.query(`INSERT INTO sales(id,customer_id,product,topmart_warehouse_id,
        total_amount,currency,status,payment_type,paid_amount,debt_amount,created_at)
        VALUES($1,$2,'SYNTHETIC item',$3,$4,'UZS',$5,$6,$7,$8,'2026-10-19T09:00:00+05:00')`,
        [row.id, customer, wh, row.total, row.id === 85 ? "paid" : "pending",
          row.id === 85 ? "naqd" : "nasiya", row.id === 85 ? row.total : 0, row.id === 85 ? 0 : row.total]);
      await client.query(`INSERT INTO sale_items(sale_id,product_name,quantity,unit_price,currency,line_total)
        VALUES($1,'SYNTHETIC aggregate item',1,$2,'UZS',$2)`, [row.id, row.total]);
    }
    await client.query(`SELECT setval(pg_get_serial_sequence('sales','id'),87,true)`);
    await client.query("COMMIT");
  } catch (e) { await client.query("ROLLBACK"); throw e; }
  finally { client.release(); }
  const snapshot = async () => (await pool.query("SELECT * FROM sales ORDER BY id")).rows;
  const before = await snapshot();
  evidence.before = before;
  const otherBefore = before.filter((s: any) => s.id !== 85);
  const itemsBefore = (await pool.query("SELECT * FROM sale_items ORDER BY id")).rows;
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>(r => server.once("listening", r));
  assert.equal(server.address().address, "127.0.0.1");
  const base = `http://127.0.0.1:${server.address().port}/api`;
  evidence.apiAddress = base;
  async function request(route: string, token?: string, body?: any) {
    const r = await fetch(base + route, { method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: await r.json() };
  }
  const login = await request("/auth/login", undefined, { username: "synthetic85", password });
  assert.equal(login.status, 200);
  const token = login.body.token;
  const actorId = login.body.user.id;
  const correctionDescription = JSON.stringify({
    fixture: "SYNTHETIC — not a copy of historical item/date records",
    reason: "Tarixiy tasnif tuzatishi: mahsulot nasiyaga berilgan. Haqiqiy naqd to‘lov bo‘lmagan.",
    basis: "Foydalanuvchining tasdiqlangan biznes qoidasi; faqat lokal sinov",
    before: { status: "paid", payment_type: "naqd", paid_amount: 1434576, debt_amount: 0 },
    after: { status: "pending", payment_type: "nasiya", paid_amount: 0, debt_amount: 1434576 },
    actualPayment: 0,
    cashMovement: false,
    refund: false,
  });
  const profile = async () => {
    const r = await request(`/customers/${customer}/profile`, token);
    assert.equal(r.status, 200); return r.body;
  };
  evidence.profileBefore = await profile();
  assert.deepEqual(evidence.profileBefore.stats.uzs, { total: 80402176, paid: 1434576, debt: 78967600 });
  pass("27 synthetic documents: real authenticated customer API confirms initial totals");
  async function correct(fail = false) {
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      const s = (await c.query("SELECT * FROM sales WHERE id=85 FOR UPDATE")).rows[0];
      assert.equal(s.customer_id, customer);
      assert.equal(Number(s.total_amount), 1434576);
      assert.equal(s.currency, "UZS");
      assert.equal((await c.query("SELECT * FROM sale_payments WHERE sale_id=85")).rowCount, 0);
      if (s.status === "pending" && s.payment_type === "nasiya" && Number(s.paid_amount) === 0 && Number(s.debt_amount) === 1434576) {
        await c.query("ROLLBACK"); return "unchanged";
      }
      assert.equal(s.payment_type, "naqd");
      assert.equal(s.status, "paid"); assert.equal(Number(s.paid_amount), 1434576); assert.equal(Number(s.debt_amount), 0);
      await c.query("UPDATE sales SET status='pending',payment_type='nasiya',paid_amount=0,debt_amount=1434576 WHERE id=85");
      await c.query(`INSERT INTO sale_events(sale_id,event_type,description,currency,user_id)
        VALUES(85,'payment_type_corrected',$1,'UZS',$2)`, [correctionDescription, actorId]);
      if (fail) throw new Error("INJECTED_ROLLBACK");
      await c.query("COMMIT"); return "corrected";
    } catch (e) { await c.query("ROLLBACK"); throw e; }
    finally { c.release(); }
  }
  await assert.rejects(correct(true), /INJECTED_ROLLBACK/);
  assert.deepEqual(await snapshot(), before);
  assert.equal((await pool.query("SELECT * FROM sale_events")).rowCount, 0);
  pass("injected failure after UPDATE + event INSERT rolls back BOTH");
  assert.equal(await correct(), "corrected");
  assert.equal(await correct(), "unchanged");
  const after = await snapshot();
  assert.deepEqual(after.filter((s: any) => s.id !== 85), otherBefore);
  assert.deepEqual((await pool.query("SELECT * FROM sale_items ORDER BY id")).rows, itemsBefore);
  assert.equal((await pool.query("SELECT * FROM sale_payments")).rowCount, 0);
  assert.equal((await pool.query("SELECT * FROM sale_events WHERE sale_id=85")).rowCount, 1);
  evidence.after = after;
  const original85 = before.find((s: any) => s.id === 85);
  const final85 = after.find((s: any) => s.id === 85);
  assert.deepEqual(final85, { ...original85, status: "pending", payment_type: "nasiya",
    paid_amount: "0.00", debt_amount: "1434576.00" });
  pass("only four authorized fields of document 85 changed; pending/nasiya agrees with balances");
  pass("atomic correction and idempotent retry; 26 other documents including 61/63/71 and all items unchanged; no payments");
  evidence.profileAfter = await profile();
  const stats = evidence.profileAfter.stats;
  assert.deepEqual(stats.uzs, { total: 80402176, paid: 0, debt: 80402176 });
  assert.deepEqual([stats.totalSales,stats.paidCount,stats.partialCount,stats.pendingCount], [27,0,0,27]);
  assert.equal(evidence.profileAfter.sales.length, 27);
  const history85 = evidence.profileAfter.sales.find((s: any) => s.id === 85);
  assert.deepEqual([history85.status, history85.paymentType, history85.paidAmount, history85.debtAmount],
    ["pending", "nasiya", 0, 1434576]);
  pass("real customer summary/history API: 80402176/0/80402176 UZS; 0 paid / 0 partial / 27 pending");
  evidence.payments = await request("/sales/85/payments", token);
  assert.equal(evidence.payments.status, 200); assert.deepEqual(evidence.payments.body, []);
  evidence.events = await request("/sales/85/events", token);
  assert.equal(evidence.events.status, 200); assert.equal(evidence.events.body.length, 1);
  const event = evidence.events.body[0];
  assert.equal(event.eventType, "payment_type_corrected");
  assert.equal(event.description, correctionDescription);
  assert.equal(event.userId, actorId);
  assert.equal(event.amount, null);
  assert.ok(event.createdAt);
  pass("real audit API preserves before/after, actor, time and explicit no-cash reason; no payment/refund event");
  evidence.finance = await request("/topmart/finance?from=2026-10-19&to=2026-10-19", token);
  assert.equal(evidence.finance.status, 200);
  for (const id of ["diyor", "diyorPurchases"]) {
    const metric = evidence.finance.body.metrics.find((m: any) => m.id === id);
    assert.deepEqual(metric.values, [{ currency: "UZS", value: "80402176.00" }]);
  }
  assert.deepEqual(evidence.finance.body.metrics.find((m: any) => m.id === "diyorPayments").values, []);
  pass("real payments/events/finance API responds; history contains single correction, not payment");
  assert.equal((await request(`/customers/${customer}/profile`)).status, 401);
  const viewer = await request("/auth/login", undefined, { username: "synthetic85viewer", password });
  assert.equal((await request("/topmart/finance?from=2026-10-19&to=2026-10-19", viewer.body.token)).status, 403);
  assert.equal((await request("/topmart/finance?from=bad", token)).status, 400);
  pass("unauthenticated 401, viewer 403 and invalid date 400");
  evidence.result = "PASS";
} catch (e) {
  evidence.result = "FAIL"; evidence.error = String(e); process.exitCode = 1;
  console.error(e);
} finally {
  if (server) await new Promise<void>(r => server.close(() => r()));
  if (pool) await pool.end();
  await local.stop();
  evidence.cleanedUp = true;
  writeFileSync(path.join(root, "docs/topmart-payment-85-test-evidence.json"), JSON.stringify(evidence, null, 2));
}
