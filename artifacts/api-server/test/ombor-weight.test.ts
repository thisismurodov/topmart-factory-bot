import { beforeAll, afterAll, beforeEach, describe, it, expect } from "vitest";
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Pool } from "pg";

// ── Isolation ──────────────────────────────────────────────────────────────
// Every query runs in a throwaway schema (search_path) so the test never
// touches real Ombor data. The search_path is injected via the libpq `options`
// connection parameter, applied to every new pool connection at connect time.
const SCHEMA = `topmart_kg_api_test_${process.pid}_${Date.now()}`;

const baseUrl = process.env.RAILWAY_DATABASE_URL || process.env.DATABASE_URL;
if (!baseUrl) throw new Error("DATABASE_URL must be set to run these tests");
{
  const u = new URL(baseUrl);
  u.searchParams.set("options", `-c search_path=${SCHEMA}`);
  // lib/db prefers RAILWAY_DATABASE_URL (and enables SSL for it); keep this a
  // plain local connection so the schema isolation is the only override.
  delete process.env.RAILWAY_DATABASE_URL;
  process.env.DATABASE_URL = u.toString();
}

let pool: Pool;
let server: Server;
let apiUrl: string;
const wh: Record<string, number> = {};

const KG = "Oq 5 kg test";
const DONA = "Tulpor test";

async function post(path: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: any }> {
  const r = await fetch(`${apiUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  return { status: r.status, json: await r.json().catch(() => null) };
}

async function items(containerId: number): Promise<any[]> {
  const r = await fetch(`${apiUrl}/ombor/containers/${containerId}/items`);
  const body = await r.json();
  return body.items as any[];
}

async function containers(): Promise<any[]> {
  const r = await fetch(`${apiUrl}/ombor/containers`);
  return (await r.json()) as any[];
}

function weightOf(rows: any[], product: string): number | null {
  const row = rows.find((r) => r.product === product);
  return row ? row.weightKg : undefined as never;
}

function qtyOf(rows: any[], product: string): number {
  const row = rows.find((r) => r.product === product);
  return row ? row.quantity : 0;
}

beforeAll(async () => {
  const db = await import("@workspace/db");
  pool = db.pool as unknown as Pool;

  await pool.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await pool.query(`CREATE SCHEMA ${SCHEMA}`);

  // Minimal copies of the production tables the Ombor routes touch. These tables
  // are not in the Drizzle schema (created out-of-band in prod), so we define the
  // columns the queries actually use.
  await pool.query(`
    CREATE TABLE warehouses (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      location_type TEXT NOT NULL DEFAULT 'general',
      capacity_kg NUMERIC DEFAULT 20000
      ,purpose TEXT NOT NULL DEFAULT 'finished'
    );
    CREATE TABLE user_roles (chat_id BIGINT PRIMARY KEY, worker_name TEXT, role TEXT);
    INSERT INTO user_roles VALUES (700001,'Test keeper','omborchi'),(700002,'Test worker','worker');
    CREATE TABLE products (
      id SERIAL UNIQUE,
      cost_price NUMERIC(12,2) NOT NULL DEFAULT 0,
      name TEXT PRIMARY KEY,
      unit_type TEXT NOT NULL DEFAULT 'dona',
      currency_type TEXT NOT NULL DEFAULT 'UZS',
      default_sale_price NUMERIC(12,2) NOT NULL DEFAULT 0,
      in_production BOOLEAN NOT NULL DEFAULT TRUE
    );
    CREATE TABLE batches (
      id SERIAL PRIMARY KEY,
      batch_code TEXT NOT NULL DEFAULT '',
      worker TEXT NOT NULL DEFAULT '',
      product TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      weight_kg NUMERIC(10,3) NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE inventory (
      id SERIAL PRIMARY KEY,
      warehouse_id INTEGER NOT NULL,
      product TEXT NOT NULL,
      quantity NUMERIC NOT NULL DEFAULT 0,
      weight_kg NUMERIC NOT NULL DEFAULT 0,
      product_type TEXT NOT NULL DEFAULT 'finished',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (warehouse_id, product)
    );
    CREATE TABLE stock_movements (
      id SERIAL PRIMARY KEY,
      product TEXT NOT NULL,
      quantity NUMERIC NOT NULL,
      movement_type TEXT NOT NULL,
      from_warehouse_id INTEGER,
      to_warehouse_id INTEGER,
      note TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL DEFAULT '',
      product_type TEXT NOT NULL DEFAULT 'finished',
      weight_kg NUMERIC,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE product_images (
      product_id INTEGER PRIMARY KEY,
      object_path TEXT NOT NULL,
      updated_by TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await pool.query(
    `INSERT INTO products (name, unit_type, currency_type, default_sale_price)
     VALUES ($1,'kg','UZS',1000), ($2,'dona','UZS',500)`,
    [KG, DONA],
  );

  // Batch ratio for KG = 250/100 = 2.5 kg/unit (used by finished-in WITHOUT an
  // explicit weight). Deliberately different from the stored inventory weight in
  // the transfer test so we can prove the stored value is used, not this ratio.
  await pool.query(
    `INSERT INTO batches (product, quantity, weight_kg) VALUES ($1, 100, 250)`,
    [KG],
  );

  for (const name of ["A", "B", "C", "D", "E"]) {
    const { rows } = await pool.query(
      `INSERT INTO warehouses (name, location_type) VALUES ($1,'container') RETURNING id`,
      [`C-${name}`],
    );
    wh[name] = rows[0].id;
  }

  const { default: omborRouter, warehouseAdjustmentRouter } = await import("../src/routes/ombor");
  const app = express();
  app.use(express.json());
  app.use("/dedicated", warehouseAdjustmentRouter);
  app.use(omborRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
  });
  apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

beforeEach(async () => {
  await pool.query(`TRUNCATE inventory, stock_movements RESTART IDENTITY`);
});

afterAll(async () => {
  if (server) await new Promise<void>((r) => server.close(() => r()));
  if (pool) {
    await pool.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await pool.end();
  }
});

describe("Ombor container weight (kg) integrity", () => {
  it("finished-in with an explicit weight stores that exact weight", async () => {
    const res = await post("/ombor/finished-in", {
      warehouseId: wh.C, product: KG, qty: 10, weightKg: 33,
    });
    expect(res.status).toBe(200);

    const rows = await items(wh.C);
    expect(qtyOf(rows, KG)).toBe(10);
    expect(weightOf(rows, KG)).toBeCloseTo(33, 3);
  });

  it("finished-in without a weight derives kg from the batch ratio", async () => {
    // ratio 2.5 kg/unit × 8 = 20 kg
    const res = await post("/ombor/finished-in", {
      warehouseId: wh.D, product: KG, qty: 8,
    });
    expect(res.status).toBe(200);

    const rows = await items(wh.D);
    expect(qtyOf(rows, KG)).toBe(8);
    expect(weightOf(rows, KG)).toBeCloseTo(20, 3);
  });

  it("finished-in without a weight leaves dona products weightless", async () => {
    const res = await post("/ombor/finished-in", {
      warehouseId: wh.E, product: DONA, qty: 5,
    });
    expect(res.status).toBe(200);

    const rows = await items(wh.E);
    expect(qtyOf(rows, DONA)).toBe(5);
    // dona product → no stored weight → endpoint reports null
    expect(weightOf(rows, DONA)).toBeNull();
  });

  it("container aggregation values kg stock by its stored weight", async () => {
    // 33 kg stored × 1000 UZS/kg = 33000 UZS (price is per-kg for kg products).
    const res = await post("/ombor/finished-in", {
      warehouseId: wh.C, product: KG, qty: 10, weightKg: 33,
    });
    expect(res.status).toBe(200);

    const list = await containers();
    const c = list.find((x) => x.id === wh.C);
    expect(c).toBeTruthy();
    expect(c.totalQty).toBe(10);
    expect(c.totalValueUzs).toBeCloseTo(33000, 0);
  });

  it("partial transfer moves proportional STORED weight, remainder stays at source", async () => {
    // Seed source with a stored weight (3.0 kg/unit) that differs from the batch
    // ratio (2.5) so the assertions prove the stored value drives the math.
    await pool.query(
      `INSERT INTO inventory (warehouse_id, product, quantity, weight_kg, product_type)
       VALUES ($1,$2,100,300,'finished')`,
      [wh.A, KG],
    );

    const res = await post("/ombor/transfer", {
      fromId: wh.A, toId: wh.B, product: KG, qty: 40,
    });
    expect(res.status).toBe(200);

    // moveWeight = 300 * 40/100 = 120 → source 60 units / 180 kg, dest 40 / 120
    const src = await items(wh.A);
    const dst = await items(wh.B);
    expect(qtyOf(src, KG)).toBe(60);
    expect(weightOf(src, KG)).toBeCloseTo(180, 3);
    expect(qtyOf(dst, KG)).toBe(40);
    expect(weightOf(dst, KG)).toBeCloseTo(120, 3);

    // Reported source weight (180) must be the stored value, NOT the batch ratio
    // (2.5 × 60 = 150) — guards against regressing to the old ratio model.
    expect(weightOf(src, KG)).not.toBeCloseTo(150, 1);
  });

  it("rejects an over-quantity transfer without moving any weight (400, both sides unchanged)", async () => {
    // Source has 50 units / 150 kg; destination starts with 20 units / 60 kg.
    await pool.query(
      `INSERT INTO inventory (warehouse_id, product, quantity, weight_kg, product_type)
       VALUES ($1,$2,50,150,'finished'), ($3,$2,20,60,'finished')`,
      [wh.A, KG, wh.B],
    );

    // Request more than the source holds → must be refused and rolled back.
    const res = await post("/ombor/transfer", {
      fromId: wh.A, toId: wh.B, product: KG, qty: 80,
    });
    expect(res.status).toBe(400);

    // Neither quantity NOR weight may have shifted on either container.
    const src = await items(wh.A);
    const dst = await items(wh.B);
    expect(qtyOf(src, KG)).toBe(50);
    expect(weightOf(src, KG)).toBeCloseTo(150, 3);
    expect(qtyOf(dst, KG)).toBe(20);
    expect(weightOf(dst, KG)).toBeCloseTo(60, 3);
  });
});

describe("Ombor recount (adjust) weight integrity", () => {
  it("corrects only C-03 weight with audit, rejects quantity/stale edits, replays safely, blocks vehicles", async () => {
    const previous = process.env.WAREHOUSE_BOT_KEY;
    process.env.WAREHOUSE_BOT_KEY = "test-c03-key";
    const headers = { "x-warehouse-bot-key": "test-c03-key", "x-telegram-chat-id": "700001" };
    try {
      const result = await pool.query("INSERT INTO warehouses(name,location_type) VALUES ('C-03','container'),('DM-001','vehicle') RETURNING id,name");
      const c03 = result.rows.find((r: any) => r.name === "C-03").id;
      const dm = result.rows.find((r: any) => r.name === "DM-001").id;
      for (const id of [c03, dm]) await pool.query("INSERT INTO inventory(warehouse_id,product,quantity,weight_kg) VALUES($1,$2,1200,25.5)", [id,DONA]);
      const body = { warehouseId:c03,product:DONA,qty:1200,weightKg:30.6,expectedWeightKg:25.5 };
      const url = "/dedicated/ombor/adjust";
      expect((await post(url,{...body,qty:1199},headers)).status).toBe(409);
      expect((await post(url,{...body,expectedWeightKg:20},headers)).status).toBe(409);
      expect((await post(url,{...body,weightKg:0},headers)).status).toBe(400);
      expect((await post(url,{...body,warehouseId:dm},headers)).status).toBe(400);
      expect((await post("/ombor/adjust",body)).status).toBe(400); // generic remains closed
      expect((await post(url,body,headers)).status).toBe(200);
      expect((await post(url,body,headers)).status).toBe(200); // retry, no duplicate audit
      const stock = await pool.query("SELECT quantity,weight_kg FROM inventory WHERE warehouse_id=$1",[c03]);
      expect(Number(stock.rows[0].quantity)).toBe(1200);
      expect(Number(stock.rows[0].weight_kg)).toBe(30.6);
      expect(weightOf(await items(dm),DONA)).toBe(25.5);
      const log = await pool.query("SELECT quantity,weight_kg,created_by FROM stock_movements WHERE to_warehouse_id=$1",[c03]);
      expect(log.rows).toHaveLength(1);
      expect(Number(log.rows[0].quantity)).toBe(0);
      expect(Number(log.rows[0].weight_kg)).toBe(5.1);
      expect(log.rows[0].created_by).toBe("Test keeper");
      await pool.query("DELETE FROM stock_movements WHERE to_warehouse_id=$1",[c03]);
      await pool.query("DELETE FROM inventory WHERE warehouse_id=ANY($1::int[])",[[c03,dm]]);
      await pool.query("DELETE FROM warehouses WHERE id=ANY($1::int[])",[[c03,dm]]);
    } finally {
      if(previous===undefined) delete process.env.WAREHOUSE_BOT_KEY;
      else process.env.WAREHOUSE_BOT_KEY=previous;
    }
  });
  it("C-03 correction keeps 0.1 g precision (1 dona = 0.0255 kg) and rejects a 5th decimal", async () => {
    const previous = process.env.WAREHOUSE_BOT_KEY;
    process.env.WAREHOUSE_BOT_KEY = "test-c03-key";
    const headers = { "x-warehouse-bot-key": "test-c03-key", "x-telegram-chat-id": "700001" };
    try {
      const result = await pool.query("INSERT INTO warehouses(name,location_type) VALUES ('C-03','container') RETURNING id");
      const c03 = result.rows[0].id;
      await pool.query("INSERT INTO inventory(warehouse_id,product,quantity,weight_kg) VALUES($1,$2,1,1)", [c03, DONA]);
      const url = "/dedicated/ombor/adjust";
      const body = { warehouseId: c03, product: DONA, qty: 1, weightKg: "0.0255", expectedWeightKg: "1" };
      expect((await post(url, { ...body, weightKg: "0.02555" }, headers)).status).toBe(400);
      expect((await post(url, { ...body, qty: 2 }, headers)).status).toBe(409);
      expect((await post(url, body, headers)).status).toBe(200);
      const stock = await pool.query("SELECT quantity,weight_kg::text w FROM inventory WHERE warehouse_id=$1", [c03]);
      expect(Number(stock.rows[0].quantity)).toBe(1);
      expect(stock.rows[0].w).toBe("0.0255");
      // Previous-kg guard accepts the 4-decimal value as the next expected weight.
      expect((await post(url, { ...body, weightKg: "0.0256", expectedWeightKg: "0.0255" }, headers)).status).toBe(200);
      const log = await pool.query(
        "SELECT weight_kg::text w,movement_type,created_by FROM stock_movements WHERE $1 IN (from_warehouse_id,to_warehouse_id) ORDER BY id",
        [c03],
      );
      expect(log.rows.map((r: any) => [r.w, r.movement_type])).toEqual([["0.9745", "OUT"], ["0.0001", "IN"]]);
      expect(log.rows[0].created_by).toBe("Test keeper");
      await pool.query("DELETE FROM stock_movements WHERE $1 IN (from_warehouse_id,to_warehouse_id)", [c03]);
      await pool.query("DELETE FROM inventory WHERE warehouse_id=$1", [c03]);
      await pool.query("DELETE FROM warehouses WHERE id=$1", [c03]);
    } finally {
      if (previous === undefined) delete process.env.WAREHOUSE_BOT_KEY;
      else process.env.WAREHOUSE_BOT_KEY = previous;
    }
  });

  it("dedicated correction verifies key AND role, derives actor, and does not expose sibling routes", async () => {
    const previous = process.env.WAREHOUSE_BOT_KEY;
    process.env.WAREHOUSE_BOT_KEY = "test-only-warehouse-key";
    try {
      await pool.query(`INSERT INTO inventory (warehouse_id,product,quantity,weight_kg) VALUES ($1,$2,1200,25.5)`, [wh.A, DONA]);
      const body = { warehouseId: wh.A, product: DONA, qty: 1200, weightKg: 30.6, operator: "forged" };
      const path = "/dedicated/ombor/adjust";
      // This isolated early router delegates header-less legacy callers.
      // The composed app's downstream session/internal-key wall handles them.
      expect((await post(path, body)).status).toBe(404);
      expect((await post(path, body, { "x-warehouse-bot-key": "wrong" })).status).toBe(401);
      const key = { "x-warehouse-bot-key": "test-only-warehouse-key" };
      expect((await post(path, body, key)).status).toBe(403);
      expect((await post(path, body, { ...key, "x-telegram-chat-id": "700002" })).status).toBe(403);
      expect(weightOf(await items(wh.A), DONA)).toBe(25.5);
      expect((await post(path, body, { ...key, "x-telegram-chat-id": "700001" })).status).toBe(200);
      expect(weightOf(await items(wh.A), DONA)).toBe(30.6);
      const history = await pool.query("SELECT created_by,note FROM stock_movements");
      expect(history.rows[0].created_by).toBe("Test keeper");
      expect(history.rows[0].note).toContain("25.5 → 30.6 kg");
      expect((await post("/dedicated/ombor/finished-in", body, key)).status).toBe(404);
    } finally {
      if (previous === undefined) delete process.env.WAREHOUSE_BOT_KEY;
      else process.env.WAREHOUSE_BOT_KEY = previous;
    }
  });
  it("adjusting a kg product writes the exact new quantity AND weight", async () => {
    // Seed a stored line whose weight is wrong so the recount must overwrite it.
    await pool.query(
      `INSERT INTO inventory (warehouse_id, product, quantity, weight_kg, product_type)
       VALUES ($1,$2,100,300,'finished')`,
      [wh.A, KG],
    );

    const res = await post("/ombor/adjust", {
      warehouseId: wh.A, product: KG, qty: 42, weightKg: 137.5,
    });
    expect(res.status).toBe(200);

    // Absolute values are written (not added to the old 100 / 300).
    const rows = await items(wh.A);
    expect(qtyOf(rows, KG)).toBe(42);
    expect(weightOf(rows, KG)).toBeCloseTo(137.5, 3);
  });

  it("rejects a kg recount that omits the weight (400, no write)", async () => {
    await pool.query(
      `INSERT INTO inventory (warehouse_id, product, quantity, weight_kg, product_type)
       VALUES ($1,$2,100,300,'finished')`,
      [wh.A, KG],
    );

    const res = await post("/ombor/adjust", {
      warehouseId: wh.A, product: KG, qty: 42,
    });
    expect(res.status).toBe(400);

    // The original quantity/weight must be untouched after the rejection.
    const rows = await items(wh.A);
    expect(qtyOf(rows, KG)).toBe(100);
    expect(weightOf(rows, KG)).toBeCloseTo(300, 3);
  });

  it("stores explicit weight for a dona product", async () => {
    // Piece-counted goods retain a separately measured physical weight.
    await pool.query(
      `INSERT INTO inventory (warehouse_id, product, quantity, weight_kg, product_type)
       VALUES ($1,$2,50,99,'finished')`,
      [wh.A, DONA],
    );

    const res = await post("/ombor/adjust", {
      warehouseId: wh.A, product: DONA, qty: 30, weightKg: 77,
    });
    expect(res.status).toBe(200);

    // Explicit correction replaces, rather than adds to, the stored weight.
    const { rows: stored } = await pool.query(
      `SELECT quantity, weight_kg FROM inventory WHERE warehouse_id=$1 AND product=$2`,
      [wh.A, DONA],
    );
    expect(Number(stored[0].quantity)).toBe(30);
    expect(Number(stored[0].weight_kg)).toBe(77);

    // GET items exposes the measured weight even for dona.
    const rows = await items(wh.A);
    expect(qtyOf(rows, DONA)).toBe(30);
    expect(weightOf(rows, DONA)).toBe(77);
  });

  it("preserves dona weight when omitted, and permits a weight-only correction", async () => {
    await pool.query(
      `INSERT INTO inventory (warehouse_id,product,quantity,weight_kg) VALUES ($1,$2,1200,25.5)`,
      [wh.A, DONA],
    );
    const unchanged = await post("/ombor/adjust", { warehouseId: wh.A, product: DONA, qty: 1200 });
    expect(unchanged.status).toBe(400);
    expect(weightOf(await items(wh.A), DONA)).toBe(25.5);
    const corrected = await post("/ombor/adjust", {
      warehouseId: wh.A, product: DONA, qty: 1200, weightKg: 30.6,
    });
    expect(corrected.status).toBe(200);
    expect(qtyOf(await items(wh.A), DONA)).toBe(1200);
    expect(weightOf(await items(wh.A), DONA)).toBe(30.6);
    const legacy = await post("/ombor/adjust", { warehouseId: wh.A, product: DONA, qty: 1199 });
    expect(legacy.status).toBe(200);
    expect(weightOf(await items(wh.A), DONA)).toBe(30.6);
  });

  it("GET items reports the corrected stored weight after a kg recount", async () => {
    await pool.query(
      `INSERT INTO inventory (warehouse_id, product, quantity, weight_kg, product_type)
       VALUES ($1,$2,100,300,'finished')`,
      [wh.A, KG],
    );

    const res = await post("/ombor/adjust", {
      warehouseId: wh.A, product: KG, qty: 25, weightKg: 61.25,
    });
    expect(res.status).toBe(200);

    const rows = await items(wh.A);
    expect(qtyOf(rows, KG)).toBe(25);
    expect(weightOf(rows, KG)).toBeCloseTo(61.25, 3);
  });
});
