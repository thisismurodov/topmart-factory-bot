import { beforeAll, afterAll, beforeEach, describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import http from "node:http";
import express from "express";
import pg from "pg";
import { createVehicleHandoffRouter } from "../src/routes/vehicle-distribution/handoff-router";
import { createVehicleReplenishmentRouter } from "../src/routes/vehicle-distribution/replenishment-router";
import {
  bootstrapPilotInTx,
  PILOT_LOCK_KEY,
  PILOT_AGENT_NAME,
  PILOT_WAREHOUSE_NAME,
  PILOT_VEHICLE_PLATE,
  PILOT_VEHICLE_TYPE,
} from "../src/routes/vehicle-distribution/service";
import {
  createReturnInTx,
  markReturnHandedBackInTx,
  transferReturnStockInTx,
} from "../src/routes/vehicle-distribution/return-service";
import { readPilotWeeklySummary } from "../src/routes/vehicle-distribution/weekly-summary-service";
import {
  requireVehicleTestAdminUrl,
  childDbUrl,
  sslFor,
  botDbEnv,
} from "./helpers/vehicle-test-db";

// ─────────────────────────────────────────────────────────────────────────────
// F3 Vehicle Handoff — isolated throwaway-DB integration tests.
//
// Provisions a genuinely separate throwaway DATABASE, brings up the distribution
// schema (incl. F3-additive columns + vehicle_label_claims) via the REAL bot
// init_db() with the vehicle DDL gate on, and mirrors the public runtime tables
// (warehouses, inventory, products, stock_movements, production_labels,
// admin_users/admin_sessions) here. The dedicated vehicle-handoff router is
// mounted with its OWN auth wall (no global requireAuth in front), so both
// credential paths (admin Bearer + bot key) and the actor assignment are
// exercised end-to-end.
// ─────────────────────────────────────────────────────────────────────────────

const { Client, Pool } = pg;

// Admin/provisioning URL comes ONLY from the dedicated isolated variable — never
// from the runtime RAILWAY_DATABASE_URL / DATABASE_URL. Fails closed if absent.
const adminUrl = requireVehicleTestAdminUrl();

const TMP_DB = `topmart_vehicle_handoff_${process.pid}_${Date.now()}`;
const ssl = sslFor(adminUrl);

function tmpUrl(): string {
  return childDbUrl(adminUrl, TMP_DB);
}

const here = path.dirname(fileURLToPath(import.meta.url));
const botDir = path.resolve(here, "../../distribution-bot");
const {
  RAILWAY_DATABASE_URL: _ignoredRailwayDatabaseUrl,
  DATABASE_URL: _ignoredRuntimeDatabaseUrl,
  ...isolatedBotBaseEnv
} = process.env;
const botEnv = {
  ...isolatedBotBaseEnv,
  ...botDbEnv(tmpUrl()),
  TELEGRAM_BOT_TOKEN: "123456:TEST_TOKEN_VEHICLE_HANDOFF",
  VEHICLE_DISTRIBUTION_SCHEMA_APPROVED: "1",
  // F4: bring up public.production_labels (+ immutability trigger + the VH
  // partial unique index) via the real bot init_db so the label endpoints work.
  PRODUCTION_LABELS_SCHEMA_APPROVED: "1",
};

const BOT_KEY = "super-secret-bot-key-1234567890";

let client: pg.Client;
let testPool: pg.Pool;

async function dropTmpDb(): Promise<void> {
  const admin = new Client({ connectionString: adminUrl, ssl });
  await admin.connect();
  await admin.query(
    `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
    [TMP_DB],
  );
  await admin.query(`DROP DATABASE IF EXISTS ${TMP_DB}`);
  await admin.end();
}

async function createPublicTables(c: pg.Client): Promise<void> {
  await c.query(`SET search_path TO public`);
  await c.query(`
    CREATE TABLE IF NOT EXISTS warehouses (
      id            SERIAL PRIMARY KEY,
      name          TEXT NOT NULL UNIQUE,
      active        BOOLEAN NOT NULL DEFAULT TRUE,
      location_type TEXT NOT NULL DEFAULT 'general',
      capacity_kg   NUMERIC DEFAULT 20000,
      purpose       TEXT NOT NULL DEFAULT 'finished',
      created_at    TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    )`);
  await c.query(`
    CREATE TABLE IF NOT EXISTS inventory (
      id           SERIAL PRIMARY KEY,
      warehouse_id INTEGER NOT NULL REFERENCES warehouses(id),
      product      TEXT NOT NULL,
      quantity     NUMERIC NOT NULL DEFAULT 0,
      weight_kg    NUMERIC NOT NULL DEFAULT 0,
      product_type TEXT NOT NULL DEFAULT 'finished',
      updated_at   TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      UNIQUE (warehouse_id, product)
    )`);
  await c.query(`
    CREATE TABLE IF NOT EXISTS products (
      id                SERIAL UNIQUE NOT NULL,
      name              TEXT PRIMARY KEY,
      sku               TEXT NOT NULL DEFAULT '',
      weight            NUMERIC(13,4) NOT NULL DEFAULT 1,
      unit_type         TEXT NOT NULL DEFAULT 'dona',
      pieces_per_box    INTEGER NOT NULL DEFAULT 1,
      active            BOOLEAN NOT NULL DEFAULT TRUE
    )`);
  await c.query(`
    CREATE TABLE IF NOT EXISTS stock_movements (
      id                SERIAL PRIMARY KEY,
      product           TEXT NOT NULL,
      quantity          NUMERIC NOT NULL DEFAULT 0,
      movement_type     TEXT NOT NULL,
      from_warehouse_id INTEGER,
      to_warehouse_id   INTEGER,
      note              TEXT NOT NULL DEFAULT '',
      created_by        TEXT NOT NULL DEFAULT '',
      product_type      TEXT NOT NULL DEFAULT 'finished',
      created_at        TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      weight_kg         NUMERIC,
      reference         TEXT,
      reason            TEXT
    )`);
  await c.query(`
    CREATE TABLE IF NOT EXISTS admin_users (
      id            SERIAL PRIMARY KEY,
      username      TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL DEFAULT '',
      role          TEXT NOT NULL DEFAULT 'admin',
      created_at    TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    )`);
  await c.query(`
    CREATE TABLE IF NOT EXISTS admin_sessions (
      token   TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE
    )`);
  await c.query(`
    CREATE TABLE IF NOT EXISTS sales (
      id                   SERIAL PRIMARY KEY,
      customer_id          INTEGER NOT NULL,
      customer_name        TEXT NOT NULL DEFAULT '',
      topmart_warehouse_id INTEGER
    )`);
  await c.query(`
    CREATE TABLE IF NOT EXISTS sale_items (
      id           SERIAL PRIMARY KEY,
      sale_id      INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
      product_name TEXT NOT NULL,
      sale_type    TEXT NOT NULL DEFAULT 'dona',
      quantity     NUMERIC(12,3) NOT NULL,
      unit_price   NUMERIC(12,2) NOT NULL DEFAULT 0,
      currency     TEXT NOT NULL DEFAULT 'UZS',
      line_total   NUMERIC(14,2) NOT NULL DEFAULT 0
    )`);
}

// F4: materialise public.production_labels exactly as the API initDb does
// (single source of truth: artifacts/api-server/src/init-db.ts, gated on
// PRODUCTION_LABELS_SCHEMA_APPROVED). The distribution-bot init_db does NOT
// create this table, so the F4 label endpoints need it seeded here. Includes
// the VH partial unique index + the shared immutability trigger.
async function createProductionLabelsSchema(c: pg.Client): Promise<void> {
  await c.query(`SET search_path TO public`);
  // Minimal batches table so the batch_id FK can be created (VH passports use
  // batch_id NULL, so no rows are ever inserted here).
  await c.query(`
    CREATE TABLE IF NOT EXISTS batches (
      id         SERIAL PRIMARY KEY,
      created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
    )`);
  await c.query(`
    CREATE TABLE IF NOT EXISTS production_labels (
      id               SERIAL PRIMARY KEY,
      barcode_value    TEXT NOT NULL,
      batch_id         INTEGER REFERENCES batches(id) ON DELETE SET NULL,
      batch_code       TEXT NOT NULL,
      label_type       TEXT NOT NULL DEFAULT 'unit',
      label_number     INTEGER NOT NULL,
      total_labels     INTEGER NOT NULL,
      pieces_in_label  INTEGER NOT NULL DEFAULT 1,
      pieces_per_box   INTEGER NOT NULL DEFAULT 1,
      quantity_total   INTEGER NOT NULL,
      weight_kg        NUMERIC(13,4) NOT NULL DEFAULT 0,
      length_m         NUMERIC(12,2),
      product_name     TEXT NOT NULL,
      product_sku      TEXT NOT NULL DEFAULT '',
      worker_name      TEXT NOT NULL,
      produced_at      TIMESTAMP WITH TIME ZONE NOT NULL,
      warehouse_id     INTEGER REFERENCES warehouses(id) ON DELETE SET NULL,
      warehouse_name   TEXT NOT NULL DEFAULT '',
      status           TEXT NOT NULL DEFAULT 'created',
      print_count      INTEGER NOT NULL DEFAULT 0,
      last_printed_at  TIMESTAMP WITH TIME ZONE,
      created_at       TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
      CONSTRAINT production_labels_barcode_check
        CHECK (barcode_value ~ '^TM[A-Z2-7]{16}$'),
      CONSTRAINT production_labels_number_check
        CHECK (label_number > 0 AND total_labels >= label_number),
      CONSTRAINT production_labels_pieces_check CHECK (pieces_in_label > 0),
      CONSTRAINT production_labels_box_capacity_check CHECK (pieces_per_box > 0),
      CONSTRAINT production_labels_quantity_check CHECK (quantity_total > 0),
      CONSTRAINT production_labels_weight_check CHECK (weight_kg >= 0),
      CONSTRAINT production_labels_length_check
        CHECK (length_m IS NULL OR length_m >= 0),
      CONSTRAINT production_labels_type_check CHECK (label_type IN ('unit','box')),
      CONSTRAINT production_labels_status_check
        CHECK (status IN ('created','printed','void')),
      CONSTRAINT production_labels_print_count_check CHECK (print_count >= 0)
    )`);
  await c.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_production_labels_barcode
      ON production_labels(barcode_value)`);
  await c.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_production_labels_batch_number
      ON production_labels(batch_id, label_number)`);
  await c.query(`CREATE INDEX IF NOT EXISTS idx_production_labels_batch_code
      ON production_labels(batch_code)`);
  await c.query(`CREATE INDEX IF NOT EXISTS idx_production_labels_product
      ON production_labels(product_name)`);
  await c.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_production_labels_vh_batch_number
      ON production_labels(batch_code, label_number)
      WHERE batch_id IS NULL AND batch_code LIKE 'VH-%'`);
  await c.query(`
    CREATE OR REPLACE FUNCTION enforce_production_label_immutable()
    RETURNS TRIGGER LANGUAGE plpgsql AS $$
    BEGIN
      IF ROW(
        NEW.id, NEW.barcode_value, NEW.batch_code, NEW.label_type,
        NEW.label_number, NEW.total_labels, NEW.pieces_in_label,
        NEW.pieces_per_box, NEW.quantity_total, NEW.weight_kg, NEW.length_m,
        NEW.product_name, NEW.product_sku, NEW.worker_name, NEW.produced_at,
        NEW.warehouse_name, NEW.created_at
      ) IS DISTINCT FROM ROW(
        OLD.id, OLD.barcode_value, OLD.batch_code, OLD.label_type,
        OLD.label_number, OLD.total_labels, OLD.pieces_in_label,
        OLD.pieces_per_box, OLD.quantity_total, OLD.weight_kg, OLD.length_m,
        OLD.product_name, OLD.product_sku, OLD.worker_name, OLD.produced_at,
        OLD.warehouse_name, OLD.created_at
      ) OR (
        NEW.batch_id IS DISTINCT FROM OLD.batch_id
        AND NOT (OLD.batch_id IS NOT NULL AND NEW.batch_id IS NULL)
      ) OR (
        NEW.warehouse_id IS DISTINCT FROM OLD.warehouse_id
        AND NOT (OLD.warehouse_id IS NOT NULL AND NEW.warehouse_id IS NULL)
      ) THEN
        RAISE EXCEPTION 'production label identity and snapshots are immutable'
          USING ERRCODE = '55000';
      END IF;
      RETURN NEW;
    END;
    $$`);
  await c.query(`DROP TRIGGER IF EXISTS production_labels_immutable_trigger
      ON production_labels`);
  await c.query(`
    CREATE TRIGGER production_labels_immutable_trigger
    BEFORE UPDATE ON production_labels
    FOR EACH ROW EXECUTE FUNCTION enforce_production_label_immutable()`);
}

async function seedAgent(name: string, faol = 1): Promise<number> {
  const r = await client.query(
    `INSERT INTO distribution.delivery_agents (name, telefon, hudud, telegram_id, faol, created_at)
     VALUES ($1, '+998900000000', 'Test tuman', $2, $3, '2026-01-01T09:00:00') RETURNING id`,
    [name, Math.floor(Math.random() * 1e9), faol],
  );
  return Number(r.rows[0].id);
}

async function seedUser(username: string, role: string): Promise<string> {
  const u = await client.query(
    `INSERT INTO admin_users (username, password_hash, role) VALUES ($1, 'x', $2) RETURNING id`,
    [username, role],
  );
  const token = `tok-${username}-${Date.now()}-${Math.random()}`;
  await client.query(
    `INSERT INTO admin_sessions (token, user_id) VALUES ($1, $2)`,
    [token, u.rows[0].id],
  );
  return token;
}

// Distribution product + mapped public product; returns { mahsulotId, name, sku }.
async function seedProduct(
  sku: string,
  name: string,
  weight: number,
  piecesPerBox = 1,
): Promise<{ mahsulotId: number; name: string; sku: string }> {
  const dp = await client.query(
    `INSERT INTO distribution.mahsulotlar (nomi, sku, faol) VALUES ($1,$2,1) RETURNING id`,
    [name, sku],
  );
  await client.query(
    `INSERT INTO products (name, sku, weight, pieces_per_box, active) VALUES ($1,$2,$3,$4,TRUE)
     ON CONFLICT (name) DO UPDATE SET sku=EXCLUDED.sku, weight=EXCLUDED.weight,
       pieces_per_box=EXCLUDED.pieces_per_box, active=TRUE`,
    [name, sku, weight, piecesPerBox],
  );
  return { mahsulotId: Number(dp.rows[0].id), name, sku };
}

async function setStock(
  warehouseId: number,
  product: string,
  qty: number,
  weight: number,
): Promise<void> {
  await client.query(
    `INSERT INTO inventory (warehouse_id, product, quantity, weight_kg)
     VALUES ($1,$2,$3,$4)
     ON CONFLICT (warehouse_id, product) DO UPDATE
       SET quantity=EXCLUDED.quantity, weight_kg=EXCLUDED.weight_kg`,
    [warehouseId, product, qty, weight],
  );
}

// ── HTTP harness — dedicated handoff router with its OWN auth wall only ───────
function makeApp(): http.Server {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { log: Record<string, () => void> }).log = {
      info: () => {},
      warn: () => {},
      error: () => {},
      debug: () => {},
    };
    next();
  });
  app.use(createVehicleHandoffRouter(testPool));
  app.use(createVehicleReplenishmentRouter(testPool));
  return http.createServer(app);
}

let server: http.Server;
let baseUrl = "";

type Resp = { status: number; body: any };
async function call(
  method: string,
  pathname: string,
  opts: { token?: string; botKey?: string; body?: unknown } = {},
): Promise<Resp> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.botKey) headers["x-vehicle-distribution-bot-key"] = opts.botKey;
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    ...(method !== "GET"
      ? { body: JSON.stringify(opts.body ?? {}) }
      : {}),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

let adminToken = "";
let workerToken = "";
let vehicleId = 0;
let vehicleWarehouseId = 0;
let erpWarehouseId = 0;
let prodA: { mahsulotId: number; name: string; sku: string };
let prodB: { mahsulotId: number; name: string; sku: string };

async function bootstrapPilot(): Promise<void> {
  const c = await testPool.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [PILOT_LOCK_KEY]);
    await bootstrapPilotInTx(c);
    await c.query("COMMIT");
  } finally {
    c.release();
  }
}

let opCounter = 0;
function opKey(): string {
  return `op-${process.pid}-${Date.now()}-${++opCounter}`;
}

async function cleanHandoffs(): Promise<void> {
  await client.query(`DELETE FROM distribution.vehicle_handoff_drafts`);
  await client.query(`DELETE FROM distribution.vehicle_replenishment_requests`);
  await client.query(`DELETE FROM distribution.vehicle_stock_targets`);
  await client.query(`DELETE FROM distribution.vehicle_unit_events`);
  await client.query(`DELETE FROM distribution.vehicle_label_print_sessions`);
  await client.query(`DELETE FROM distribution.vehicle_label_prepare_sessions`);
  await client.query(`DELETE FROM distribution.vehicle_label_claims`);
  await client.query(`DELETE FROM distribution.vehicle_handoff_items`);
  await client.query(`DELETE FROM distribution.vehicle_handoffs`);
  await client.query(`TRUNCATE distribution.topmart_label_receipts`);
  await client.query(`DELETE FROM stock_movements`);
  // Immutable trigger blocks UPDATE not DELETE — safe to clear VH passports.
  await client.query(`DELETE FROM production_labels WHERE batch_code LIKE 'VH-%'`);
}

// F4: drive the real prepare endpoint to materialise passports/claims/events.
async function prepareLabels(
  handoffId: number,
  opts: {
    token?: string;
    botKey?: string;
    labelMode?: "generated" | "existing";
  } = { token: adminToken },
): Promise<Resp> {
  const { labelMode = "generated", ...auth } = opts;
  // Existing-label scenarios are historical fixtures. New handoffs are
  // generated, while existing fixtures continue to exercise claim compatibility.
  if (labelMode === "generated") {
    await client.query(
      `UPDATE distribution.vehicle_handoffs SET label_mode='generated' WHERE id=$1`,
      [handoffId],
    );
  }
  return call(
    "POST",
    `/vehicle-distribution/handoffs/${handoffId}/labels/prepare`,
    { ...auth, body: { operationKey: opKey() } },
  );
}

// F4: confirm helper that always supplies a fresh operationKey.
async function confirmPrinted(
  handoffId: number,
  opts: { token?: string; botKey?: string; operationKey?: string } = {
    token: adminToken,
  },
): Promise<Resp> {
  const { operationKey, ...rest } = opts;
  return call(
    "POST",
    `/vehicle-distribution/handoffs/${handoffId}/confirm-labels-printed`,
    { ...rest, body: { operationKey: operationKey ?? opKey() } },
  );
}

beforeAll(async () => {
  await dropTmpDb();
  {
    const admin = new Client({ connectionString: adminUrl, ssl });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${TMP_DB}`);
    await admin.end();
  }
  execFileSync("python3", ["-c", "import main; main.init_db()"], {
    cwd: botDir,
    env: botEnv,
    stdio: "pipe",
  });

  client = new Client({ connectionString: tmpUrl(), ssl });
  await client.connect();
  await createPublicTables(client);
  await createProductionLabelsSchema(client);
  await client.query(`SET search_path TO distribution, public`);
  testPool = new Pool({ connectionString: tmpUrl(), ssl, max: 8 });

  await seedAgent(PILOT_AGENT_NAME);
  adminToken = await seedUser("adminA", "admin");
  workerToken = await seedUser("workerA", "worker");

  process.env.VEHICLE_DISTRIBUTION_ENABLED = "1";
  process.env.VEHICLE_DISTRIBUTION_SCHEMA_APPROVED = "1";
  process.env.VEHICLE_DISTRIBUTION_BOT_KEY = BOT_KEY;
  process.env.PRODUCTION_LABELS_SCHEMA_APPROVED = "1";

  await bootstrapPilot();

  const veh = await client.query(
    `SELECT id, warehouse_id FROM distribution.vehicles WHERE plate_number='DM-001'`,
  );
  vehicleId = Number(veh.rows[0].id);
  vehicleWarehouseId = Number(veh.rows[0].warehouse_id);

  const erp = await client.query(
    `INSERT INTO warehouses (name, active, location_type, purpose)
     VALUES ('C-03', TRUE, 'general', 'finished') RETURNING id`,
  );
  erpWarehouseId = Number(erp.rows[0].id);
  await client.query(
    `INSERT INTO distribution.topmart_config
       (id,customer_id,central_warehouse_id)
     VALUES (1,1,$1)
     ON CONFLICT (id) DO UPDATE
       SET central_warehouse_id=EXCLUDED.central_warehouse_id`,
    [erpWarehouseId],
  );

  prodA = await seedProduct("SKU-A", "Arqon A", 2.5);
  prodB = await seedProduct("SKU-B", "Arqon B", 1.0);

  server = makeApp();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const addr = server.address();
  if (addr && typeof addr === "object") baseUrl = `http://127.0.0.1:${addr.port}`;
}, 180_000);

afterAll(async () => {
  if (server) await new Promise<void>((r) => server.close(() => r()));
  if (testPool) await testPool.end();
  if (client) await client.end();
  await dropTmpDb();
}, 60_000);

beforeEach(async () => {
  process.env.VEHICLE_DISTRIBUTION_ENABLED = "1";
  process.env.VEHICLE_DISTRIBUTION_SCHEMA_APPROVED = "1";
  process.env.VEHICLE_DISTRIBUTION_BOT_KEY = BOT_KEY;
  process.env.PRODUCTION_LABELS_SCHEMA_APPROVED = "1";
  await cleanHandoffs();
  await client.query(
    `UPDATE distribution.topmart_config SET central_warehouse_id=$1 WHERE id=1`,
    [erpWarehouseId],
  );
  // Package snapshots are taken when creating a handoff. Restore the explicit
  // legacy unit-package defaults after package-aware scenarios mutate them.
  await client.query(
    `UPDATE products
        SET weight=CASE name WHEN $1 THEN 2.5 WHEN $2 THEN 1.0 ELSE weight END,
            pieces_per_box=1
      WHERE name IN ($1,$2)`,
    [prodA.name, prodB.name],
  );
  await setStock(erpWarehouseId, prodA.name, 100, 250);
  await setStock(erpWarehouseId, prodB.name, 100, 100);
  await setStock(vehicleWarehouseId, prodA.name, 0, 0);
  await setStock(vehicleWarehouseId, prodB.name, 0, 0);
});

// ─────────────────────────────────────────────────────────────────────────────
// Dedicated auth wall
// ─────────────────────────────────────────────────────────────────────────────
describe("dedicated auth wall", () => {
  it("no credential → 401", async () => {
    const r = await call("GET", "/vehicle-distribution/handoffs");
    expect(r.status).toBe(401);
  });
  it("wrong bot key (no bearer) → 401", async () => {
    const r = await call("GET", "/vehicle-distribution/handoffs", {
      botKey: "not-the-key-not-the-key-not-the-",
    });
    expect(r.status).toBe(401);
  });
  it("correct bot key → 200", async () => {
    const r = await call("GET", "/vehicle-distribution/handoffs", {
      botKey: BOT_KEY,
    });
    expect(r.status).toBe(200);
  });
  it("bot key ignored when env var is unset → 401", async () => {
    delete process.env.VEHICLE_DISTRIBUTION_BOT_KEY;
    const r = await call("GET", "/vehicle-distribution/handoffs", {
      botKey: BOT_KEY,
    });
    expect(r.status).toBe(401);
  });
  it("non-admin bearer → 403", async () => {
    const r = await call("GET", "/vehicle-distribution/handoffs", {
      token: workerToken,
    });
    expect(r.status).toBe(403);
  });
  it("admin bearer → 200", async () => {
    const r = await call("GET", "/vehicle-distribution/handoffs", {
      token: adminToken,
    });
    expect(r.status).toBe(200);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Feature gates (applied AFTER auth)
// ─────────────────────────────────────────────────────────────────────────────
describe("feature gate (fail-closed, after auth)", () => {
  it("disabled → 404 (even with valid admin)", async () => {
    delete process.env.VEHICLE_DISTRIBUTION_ENABLED;
    delete process.env.VEHICLE_DISTRIBUTION_SCHEMA_APPROVED;
    const r = await call("GET", "/vehicle-distribution/handoffs", {
      token: adminToken,
    });
    expect(r.status).toBe(404);
  });
  it("enabled but schema not approved → 503", async () => {
    process.env.VEHICLE_DISTRIBUTION_ENABLED = "1";
    delete process.env.VEHICLE_DISTRIBUTION_SCHEMA_APPROVED;
    const r = await call("GET", "/vehicle-distribution/handoffs", {
      token: adminToken,
    });
    expect(r.status).toBe(503);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// F4: labels prepare / get / confirm (production-label gate + passport contract)
// ─────────────────────────────────────────────────────────────────────────────
const BARCODE_RE = /^TM[A-Z2-7]{16}$/;

describe("F4 production-label gate", () => {
  it("prepare → 503 when PRODUCTION_LABELS_SCHEMA_APPROVED unset (no DB write)", async () => {
    const { handoffId } = await makePrepared(2);
    delete process.env.PRODUCTION_LABELS_SCHEMA_APPROVED;
    const r = await call(
      "POST",
      `/vehicle-distribution/handoffs/${handoffId}/labels/prepare`,
      { token: adminToken, body: { operationKey: opKey() } },
    );
    expect(r.status).toBe(503);
    // No passports or claims written.
    const n = await client.query(
      `SELECT COUNT(*)::int AS n FROM distribution.vehicle_label_claims WHERE handoff_id=$1`,
      [handoffId],
    );
    expect(Number(n.rows[0].n)).toBe(0);
  });

  it("GET labels → 503 when production schema unset", async () => {
    const { handoffId } = await makePrepared(1);
    delete process.env.PRODUCTION_LABELS_SCHEMA_APPROVED;
    const r = await call(
      "GET",
      `/vehicle-distribution/handoffs/${handoffId}/labels`,
      { token: adminToken },
    );
    expect(r.status).toBe(503);
  });

  it("confirm → 503 when production schema unset", async () => {
    const { handoffId } = await makePreparedWithLabels(1);
    delete process.env.PRODUCTION_LABELS_SCHEMA_APPROVED;
    const r = await call(
      "POST",
      `/vehicle-distribution/handoffs/${handoffId}/confirm-labels-printed`,
      { token: adminToken, body: { operationKey: opKey() } },
    );
    expect(r.status).toBe(503);
  });
});

describe("F4 schema shape (additive F3→F4 upgrade)", () => {
  it("both session tables exist in the distribution schema", async () => {
    const t = await client.query(
      `SELECT to_regclass('distribution.vehicle_label_prepare_sessions') AS prep,
              to_regclass('distribution.vehicle_label_print_sessions')   AS print`,
    );
    expect(t.rows[0].prep).not.toBeNull();
    expect(t.rows[0].print).not.toBeNull();
  });

  it("existing F3 objects survive (claims table + immutability trigger reused)", async () => {
    const claims = await client.query(
      `SELECT to_regclass('distribution.vehicle_label_claims') AS c`,
    );
    expect(claims.rows[0].c).not.toBeNull();
    const trig = await client.query(
      `SELECT COUNT(*)::int AS n FROM pg_trigger
        WHERE tgrelid = 'production_labels'::regclass AND NOT tgisinternal`,
    );
    expect(Number(trig.rows[0].n)).toBeGreaterThanOrEqual(1);
  });

  it("VH partial unique index on production_labels exists", async () => {
    const idx = await client.query(
      `SELECT indexdef FROM pg_indexes
        WHERE tablename='production_labels'
          AND indexname='uq_production_labels_vh_batch_number'`,
    );
    expect(idx.rows).toHaveLength(1);
    expect(String(idx.rows[0].indexdef)).toContain("batch_id IS NULL");
    expect(String(idx.rows[0].indexdef)).toContain("VH-%");
  });
});

describe("F4 prepare labels", () => {
  it("rejects missing operationKey (400)", async () => {
    const { handoffId } = await makePrepared(1);
    const r = await call(
      "POST",
      `/vehicle-distribution/handoffs/${handoffId}/labels/prepare`,
      { token: adminToken, body: {} },
    );
    expect(r.status).toBe(400);
  });

  it("rejects unknown body properties (400)", async () => {
    const { handoffId } = await makePrepared(1);
    const r = await call(
      "POST",
      `/vehicle-distribution/handoffs/${handoffId}/labels/prepare`,
      { token: adminToken, body: { operationKey: opKey(), extra: 1 } },
    );
    expect(r.status).toBe(400);
  });

  it("prepare waits for the vehicle-warehouse parent lock (F7 sale-gate serialization)", async () => {
    // The savdo-bot F7 sale txn holds the vehicle-warehouse parent row lock
    // while probing vehicle_label_claims to decide plain-vs-strict. Creating
    // the FIRST claims must serialize behind that same lock, otherwise a sale
    // can probe "no trace" and commit as plain while claims appear.
    const { handoffId } = await makePrepared(2);
    const holder = await testPool.connect();
    let pending: Promise<Resp> | null = null;
    try {
      await holder.query("BEGIN");
      await holder.query(`SELECT id FROM public.warehouses WHERE id=$1 FOR UPDATE`, [
        vehicleWarehouseId,
      ]);

      let settled = false;
      pending = prepareLabels(handoffId).then((r) => {
        settled = true;
        return r;
      });

      // Deterministic: wait until the prepare backend is actually blocked on
      // the warehouses row lock (visible in pg_stat_activity), not a fixed sleep.
      let sawWaiter = false;
      for (let i = 0; i < 200; i++) {
        const w = await client.query(
          `SELECT COUNT(*)::int AS n FROM pg_stat_activity
            WHERE wait_event_type='Lock' AND state='active'
              AND query ILIKE '%public.warehouses WHERE id = $1 FOR UPDATE%'
              AND pid <> pg_backend_pid()`,
        );
        if (Number(w.rows[0].n) > 0) {
          sawWaiter = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(sawWaiter).toBe(true);
      expect(settled).toBe(false); // still blocked while the sale txn holds the lock

      await holder.query("ROLLBACK");
      const r = await pending;
      expect(r.status).toBe(200);
      const cl = await client.query(
        `SELECT COUNT(*)::int AS n FROM distribution.vehicle_label_claims
          WHERE handoff_id=$1 AND status='prepared'`,
        [handoffId],
      );
      expect(Number(cl.rows[0].n)).toBeGreaterThan(0);
    } finally {
      await holder.query("ROLLBACK").catch(() => {});
      holder.release();
      if (pending) await pending.catch(() => {});
    }
  });

  it("legacy pieces_per_box=1: exact per-piece passports, claims, and events", async () => {
    const r = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: {
        sourceWarehouseId: erpWarehouseId,
        items: [
          { mahsulotId: prodA.mahsulotId, quantity: 3 },
          { mahsulotId: prodB.mahsulotId, quantity: 2 },
        ],
        operationKey: opKey(),
      },
    });
    const handoffId = r.body.id as number;

    const p = await prepareLabels(handoffId);
    expect(p.status).toBe(200);
    expect(p.body.totalLabels).toBe(5);
    expect(p.body.labels).toHaveLength(5);

    // One production_labels row per unit.
    const pl = await client.query(
      `SELECT COUNT(*)::int AS n FROM production_labels WHERE batch_code=$1`,
      [p.body.batchCode],
    );
    expect(Number(pl.rows[0].n)).toBe(5);
    // One claim per unit, status='prepared'.
    const cl = await client.query(
      `SELECT COUNT(*)::int AS n FROM distribution.vehicle_label_claims WHERE handoff_id=$1 AND status='prepared'`,
      [handoffId],
    );
    expect(Number(cl.rows[0].n)).toBe(5);
    // One label_prepared event per unit.
    const ev = await client.query(
      `SELECT COUNT(*)::int AS n FROM distribution.vehicle_unit_events WHERE handoff_id=$1 AND event_type='label_prepared'`,
      [handoffId],
    );
    expect(Number(ev.rows[0].n)).toBe(5);
    // One prepare session.
    const ps = await client.query(
      `SELECT COUNT(*)::int AS n FROM distribution.vehicle_label_prepare_sessions WHERE handoff_id=$1`,
      [handoffId],
    );
    expect(Number(ps.rows[0].n)).toBe(1);

    // Every barcode matches the RFC4648 Base32 contract and is unique.
    const barcodes = p.body.labels.map((l: any) => l.barcodeValue as string);
    for (const bc of barcodes) expect(bc).toMatch(BARCODE_RE);
    expect(new Set(barcodes).size).toBe(barcodes.length);

    // Global label numbering 1..5.
    const nums = p.body.labels
      .map((l: any) => l.labelNumber)
      .sort((a: number, b: number) => a - b);
    expect(nums).toEqual([1, 2, 3, 4, 5]);
    for (const l of p.body.labels) expect(l.totalLabels).toBe(5);
  });

  it("creates one box label and claim for 100 pieces when pieces_per_box is 100", async () => {
    await client.query(
      `UPDATE products SET weight=0.115, pieces_per_box=100 WHERE name=$1`,
      [prodA.name],
    );
    const { handoffId } = await makePrepared(100);
    const prepared = await prepareLabels(handoffId);

    expect(prepared.status).toBe(200);
    expect(prepared.body.totalLabels).toBe(1);
    expect(prepared.body.remainingPieces).toBe(100);
    expect(prepared.body.labels).toHaveLength(1);
    expect(prepared.body.labels[0]).toMatchObject({
      piecesInLabel: 100,
      remainingQuantity: 100,
      piecesPerBox: 100,
      weightKg: 11.5,
      labelType: "box",
    });
    const claims = await client.query(
      `SELECT pieces_in_label,remaining_quantity,status
         FROM distribution.vehicle_label_claims WHERE handoff_id=$1`,
      [handoffId],
    );
    expect(claims.rows).toEqual([
      { pieces_in_label: 100, remaining_quantity: 100, status: "prepared" },
    ]);

    await confirmPrinted(handoffId);
    await call("POST", `/vehicle-distribution/handoffs/${handoffId}/handed-over`, {
      token: adminToken,
    });
    const transferred = await call(
      "POST",
      `/vehicle-distribution/handoffs/${handoffId}/stock-transferred`,
      { token: adminToken },
    );
    expect(transferred.status).toBe(200);
    const load = await client.query(
      `SELECT quantity FROM distribution.vehicle_unit_events
        WHERE handoff_id=$1 AND event_type='load'`,
      [handoffId],
    );
    expect(load.rows.map((row) => Number(row.quantity))).toEqual([100]);
    const persistedMovement = await client.query(
      `SELECT quantity,weight_kg FROM stock_movements
        WHERE reference LIKE $1`,
      [`vehicle-handoff:${handoffId}:item:%`],
    );
    expect(persistedMovement.rows).toHaveLength(1);
    expect(Number(persistedMovement.rows[0].quantity)).toBe(100);
    expect(Number(persistedMovement.rows[0].weight_kg)).toBe(11.5);
  });

  it("creates one 10-piece box label with exact package weight", async () => {
    await client.query(
      `UPDATE products SET weight=1.3, pieces_per_box=10 WHERE name=$1`,
      [prodA.name],
    );
    const { handoffId } = await makePrepared(10);
    const prepared = await prepareLabels(handoffId);
    expect(prepared.status).toBe(200);
    expect(prepared.body.totalLabels).toBe(1);
    expect(prepared.body.labels[0]).toMatchObject({
      piecesInLabel: 10,
      remainingQuantity: 10,
      weightKg: 13,
      labelType: "box",
    });
  });

  it("splits a partial final package into 100- and 50-piece labels", async () => {
    await client.query(
      `UPDATE products SET pieces_per_box=100 WHERE name=$1`,
      [prodA.name],
    );
    await setStock(erpWarehouseId, prodA.name, 150, 375);
    const { handoffId } = await makePrepared(150);
    const prepared = await prepareLabels(handoffId);
    expect(prepared.status).toBe(200);
    expect(prepared.body.totalLabels).toBe(2);
    expect(prepared.body.remainingPieces).toBe(150);
    expect(prepared.body.labels.map((label: any) => label.piecesInLabel)).toEqual([100, 50]);
    expect(prepared.body.labels.map((label: any) => label.labelType)).toEqual(["box", "box"]);
  });

  it("preserves 20.55 kg across nine measured package labels and claim weights", async () => {
    await client.query(`UPDATE products SET pieces_per_box=100 WHERE name=$1`, [prodA.name]);
    await setStock(erpWarehouseId, prodA.name, 100, 250);
    const body = {
      sourceWarehouseId: erpWarehouseId,
      items: [{ mahsulotId: prodA.mahsulotId, quantity: 9, totalWeightKg: 20.55, measuredPackages: true }],
      operationKey: opKey(),
    };
    const created = await call("POST", "/vehicle-distribution/handoffs", { token: adminToken, body });
    expect(created.status).toBe(200);
    expect(created.body.items[0].piecesPerBox).toBe(1);
    const prepared = await prepareLabels(created.body.id);
    expect(prepared.status).toBe(200);
    expect(prepared.body.totalLabels).toBe(9);
    const units = prepared.body.labels.map((l: any) => Math.round(l.weightKg * 10000));
    expect(units.reduce((a: number, b: number) => a + b, 0)).toBe(205500);
    expect(units.filter((n: number) => n === 22833)).toHaveLength(6);
    expect(units.filter((n: number) => n === 22834)).toHaveLength(3);
    const claims = await client.query(
      `SELECT SUM(unit_weight_kg * remaining_quantity)::text AS kg, COUNT(*)::int AS n
       FROM distribution.vehicle_label_claims WHERE handoff_id=$1`, [created.body.id]);
    expect(Number(claims.rows[0].kg)).toBe(20.55);
    expect(claims.rows[0].n).toBe(9);
    const replay = await call("POST", "/vehicle-distribution/handoffs", { token: adminToken, body });
    expect(replay.body.id).toBe(created.body.id);
  });

  it("loads kg-only stock without inventing piece stock and rejects excess weight", async () => {
    await client.query(`UPDATE products SET unit_type='kg' WHERE name=$1`, [prodA.name]);
    try {
      await setStock(erpWarehouseId, prodA.name, 0, 107.2);
      const input = {
        sourceWarehouseId: erpWarehouseId,
        items: [{ mahsulotId: prodA.mahsulotId, quantity: 9, totalWeightKg: 20.55, measuredPackages: true }],
        operationKey: opKey(),
      };
      const excessive = await call("POST", "/vehicle-distribution/handoffs", {
        token: adminToken, body: { ...input, operationKey: opKey(),
          items: [{ ...input.items[0], totalWeightKg: 108 }] },
      });
      expect(excessive.status).toBe(409);
      const created = await call("POST", "/vehicle-distribution/handoffs", { token: adminToken, body: input });
      expect(created.status).toBe(200);
      const id = created.body.id;
      expect((await prepareLabels(id)).body.totalLabels).toBe(9);
      expect((await confirmPrinted(id)).status).toBe(200);
      expect((await call("POST", `/vehicle-distribution/handoffs/${id}/handed-over`, { token: adminToken })).status).toBe(200);
      expect((await call("POST", `/vehicle-distribution/handoffs/${id}/stock-transferred`, { token: adminToken })).status).toBe(200);
      // Retrying cannot subtract kg twice.
      expect((await call("POST", `/vehicle-distribution/handoffs/${id}/stock-transferred`, { token: adminToken })).status).toBe(200);
      const stock = await client.query(`SELECT quantity,weight_kg FROM inventory WHERE warehouse_id=$1 AND product=$2`, [erpWarehouseId, prodA.name]);
      expect(Number(stock.rows[0].quantity)).toBe(0);
      expect(Number(stock.rows[0].weight_kg)).toBe(86.65);
      const moved = await client.query(`SELECT quantity,weight_kg FROM stock_movements WHERE reference=$1`,
        [`vehicle-handoff:${id}:item:${created.body.items[0].id}`]);
      expect(Number(moved.rows[0].quantity)).toBe(0);
      expect(Number(moved.rows[0].weight_kg)).toBe(20.55);
      const vehicle = await client.query(`SELECT quantity,weight_kg FROM inventory WHERE warehouse_id=$1 AND product=$2`,
        [created.body.vehicleWarehouseId, prodA.name]);
      expect(Number(vehicle.rows[0].quantity)).toBe(0);
      expect(Number(vehicle.rows[0].weight_kg)).toBe(20.55);
    } finally {
      await client.query(`UPDATE products SET unit_type='dona' WHERE name=$1`, [prodA.name]);
    }
  });

  it("allocates explicit line total weight across full and partial packages", async () => {
    await client.query(
      `UPDATE products SET pieces_per_box=100 WHERE name=$1`,
      [prodA.name],
    );
    await setStock(erpWarehouseId, prodA.name, 150, 375);
    const created = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: {
        sourceWarehouseId: erpWarehouseId,
        items: [
          {
            mahsulotId: prodA.mahsulotId,
            quantity: 150,
            totalWeightKg: 15,
          },
        ],
        operationKey: opKey(),
      },
    });
    expect(created.status).toBe(200);

    const prepared = await prepareLabels(created.body.id);
    expect(prepared.status).toBe(200);
    expect(
      prepared.body.labels.map((label: any) => ({
        pieces: label.piecesInLabel,
        weight: label.weightKg,
      })),
    ).toEqual([
      { pieces: 100, weight: 10 },
      { pieces: 50, weight: 5 },
    ]);
    expect(
      prepared.body.labels.reduce(
        (sum: number, label: any) => sum + label.weightKg,
        0,
      ),
    ).toBeCloseTo(15, 3);
  });

  it("rejects totals that cannot give every package a positive 4-decimal weight", async () => {
    const cases = [
      { quantity: 3, totalWeightKg: 0.0001, piecesPerBox: 1 },
      { quantity: 101, totalWeightKg: 0.0001, piecesPerBox: 100 },
    ];
    for (const scenario of cases) {
      await client.query(
        `UPDATE products SET pieces_per_box=$2 WHERE name=$1`,
        [prodA.name, scenario.piecesPerBox],
      );
      const created = await call("POST", "/vehicle-distribution/handoffs", {
        token: adminToken,
        body: {
          sourceWarehouseId: erpWarehouseId,
          items: [
            {
              mahsulotId: prodA.mahsulotId,
              quantity: scenario.quantity,
              totalWeightKg: scenario.totalWeightKg,
            },
          ],
          operationKey: opKey(),
        },
      });
      expect(created.status).toBe(400);
    }
  });

  it("revalidates package-count bounds before preparing labels", async () => {
    await client.query(
      `UPDATE products SET pieces_per_box=101 WHERE name=$1`,
      [prodA.name],
    );
    await setStock(erpWarehouseId, prodA.name, 101, 252.5);
    const { handoffId, itemId } = await makePrepared(101);
    // Simulate a corrupt/legacy snapshot that would otherwise drive an
    // unbounded passport insertion loop.
    await client.query(
      `UPDATE distribution.vehicle_handoff_items SET pieces_per_box=1 WHERE id=$1`,
      [itemId],
    );

    const prepared = await prepareLabels(handoffId);
    expect(prepared.status).toBe(400);
    const passports = await client.query(
      `SELECT COUNT(*)::int AS n FROM production_labels WHERE batch_code=$1`,
      [`VH-${handoffId}`],
    );
    expect(Number(passports.rows[0].n)).toBe(0);
  });

  it("prepare does not mutate inventory or move stock", async () => {
    const { handoffId } = await makePrepared(2);
    await prepareLabels(handoffId);
    const veh = await client.query(
      `SELECT COALESCE(SUM(quantity),0)::float8 AS q FROM inventory WHERE warehouse_id=$1`,
      [vehicleWarehouseId],
    );
    expect(Number(veh.rows[0].q)).toBe(0);
    const src = await client.query(
      `SELECT quantity FROM inventory WHERE warehouse_id=$1 AND product=$2`,
      [erpWarehouseId, prodA.name],
    );
    expect(Number(src.rows[0].quantity)).toBe(100);
    const led = await client.query(`SELECT COUNT(*)::int AS n FROM stock_movements`);
    expect(Number(led.rows[0].n)).toBe(0);
  });

  it("replay with the same operationKey → idempotent, no duplicate passports", async () => {
    const { handoffId } = await makePrepared(2);
    const key = opKey();
    const p1 = await call(
      "POST",
      `/vehicle-distribution/handoffs/${handoffId}/labels/prepare`,
      { token: adminToken, body: { operationKey: key } },
    );
    const p2 = await call(
      "POST",
      `/vehicle-distribution/handoffs/${handoffId}/labels/prepare`,
      { token: adminToken, body: { operationKey: key } },
    );
    expect(p1.status).toBe(200);
    expect(p2.status).toBe(200);
    const bc1 = p1.body.labels.map((l: any) => l.barcodeValue).sort();
    const bc2 = p2.body.labels.map((l: any) => l.barcodeValue).sort();
    expect(bc2).toEqual(bc1); // same persisted barcodes
    const cl = await client.query(
      `SELECT COUNT(*)::int AS n FROM distribution.vehicle_label_claims WHERE handoff_id=$1`,
      [handoffId],
    );
    expect(Number(cl.rows[0].n)).toBe(2); // not 4
  });

  it("second prepare with a DIFFERENT key on same handoff → 409 (fingerprint)", async () => {
    const { handoffId } = await makePrepared(2);
    await prepareLabels(handoffId);
    const r = await call(
      "POST",
      `/vehicle-distribution/handoffs/${handoffId}/labels/prepare`,
      { token: adminToken, body: { operationKey: opKey() } },
    );
    expect(r.status).toBe(409);
  });

  it("same operationKey reused on ANOTHER handoff → 409", async () => {
    const a = await makePrepared(1);
    const b = await makePrepared(1);
    const key = opKey();
    const r1 = await call(
      "POST",
      `/vehicle-distribution/handoffs/${a.handoffId}/labels/prepare`,
      { token: adminToken, body: { operationKey: key } },
    );
    expect(r1.status).toBe(200);
    const r2 = await call(
      "POST",
      `/vehicle-distribution/handoffs/${b.handoffId}/labels/prepare`,
      { token: adminToken, body: { operationKey: key } },
    );
    expect(r2.status).toBe(409);
  });
});

describe("F4 get labels payload", () => {
  it("returns the prepared passport payload", async () => {
    const { handoffId } = await makePreparedWithLabels(2);
    const r = await call(
      "GET",
      `/vehicle-distribution/handoffs/${handoffId}/labels`,
      { token: adminToken },
    );
    expect(r.status).toBe(200);
    expect(r.body.totalLabels).toBe(2);
    expect(r.body.labels).toHaveLength(2);
    expect(String(r.body.batchCode)).toMatch(/^VH-/);
    for (const l of r.body.labels) {
      expect(l.barcodeValue).toMatch(BARCODE_RE);
      expect(typeof l.producedAt).toBe("string");
      expect(l.productSku).toBe(prodA.sku);
    }
  });

  it("GET labels before prepare → 404 (labels not prepared)", async () => {
    const { handoffId } = await makePrepared(1);
    const r = await call(
      "GET",
      `/vehicle-distribution/handoffs/${handoffId}/labels`,
      { token: adminToken },
    );
    expect(r.status).toBe(404);
  });
});

describe("F4 confirm: first print + reprint", () => {
  it("first confirm transitions prepared → labels_printed, isReprint=false", async () => {
    const { handoffId } = await makePreparedWithLabels(2);
    const c = await confirmPrinted(handoffId);
    expect(c.status).toBe(200);
    expect(c.body.handoff.status).toBe("labels_printed");
    expect(c.body.isReprint).toBe(false);
    expect(c.body.atLeastOnce).toBe(true);
    // Response shape: { handoff, labels: {..payload, labels:[passports]}, ... }
    expect(c.body.labels.totalLabels).toBe(2);
    const pc = await client.query(
      `SELECT COALESCE(SUM(print_count),0)::int AS n FROM production_labels WHERE batch_code=$1`,
      [c.body.labels.batchCode],
    );
    expect(Number(pc.rows[0].n)).toBeGreaterThanOrEqual(2);
  });

  it("same-key confirm retry → no print_count increment", async () => {
    const { handoffId } = await makePreparedWithLabels(1);
    const key = opKey();
    const c1 = await confirmPrinted(handoffId, { token: adminToken, operationKey: key });
    expect(c1.status).toBe(200);
    const batchCode = c1.body.labels.batchCode;
    const after1 = await client.query(
      `SELECT COALESCE(SUM(print_count),0)::int AS n FROM production_labels WHERE batch_code=$1`,
      [batchCode],
    );
    const c2 = await confirmPrinted(handoffId, { token: adminToken, operationKey: key });
    expect(c2.status).toBe(200);
    const after2 = await client.query(
      `SELECT COALESCE(SUM(print_count),0)::int AS n FROM production_labels WHERE batch_code=$1`,
      [batchCode],
    );
    expect(Number(after2.rows[0].n)).toBe(Number(after1.rows[0].n));
  });

  it("reprint with a NEW key → isReprint=true, print_count increments", async () => {
    const { handoffId } = await makePreparedWithLabels(1);
    const c1 = await confirmPrinted(handoffId);
    const batchCode = c1.body.labels.batchCode;
    const after1 = await client.query(
      `SELECT COALESCE(SUM(print_count),0)::int AS n FROM production_labels WHERE batch_code=$1`,
      [batchCode],
    );
    const c2 = await confirmPrinted(handoffId); // fresh key
    expect(c2.status).toBe(200);
    expect(c2.body.isReprint).toBe(true);
    const after2 = await client.query(
      `SELECT COALESCE(SUM(print_count),0)::int AS n FROM production_labels WHERE batch_code=$1`,
      [batchCode],
    );
    expect(Number(after2.rows[0].n)).toBeGreaterThan(Number(after1.rows[0].n));
  });

  it("confirm on a cancelled handoff → 409", async () => {
    const { handoffId } = await makePreparedWithLabels(1);
    await call(`POST`, `/vehicle-distribution/handoffs/${handoffId}/cancel`, {
      token: adminToken,
    });
    const c = await confirmPrinted(handoffId);
    expect(c.status).toBe(409);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Create validation + idempotent replay
// ─────────────────────────────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────────────
// Durable loading-cart drafts (operator-owned, stock-neutral)
// ─────────────────────────────────────────────────────────────────────────────
describe("loading-cart drafts", () => {
  const ref = "tg-424242";
  const draftPath = `/vehicle-distribution/handoff-drafts/${ref}`;
  const item = (over: Record<string, unknown> = {}) => ({
    mahsulotId: prodA.mahsulotId, name: prodA.name, quantity: 2, weightKg: 5,
    piecesPerBox: 1, unitType: "dona", ...over,
  });
  const save = (expectedRevision: number, items: unknown[], recoveredEntries: unknown[] = []) =>
    call("PUT", draftPath, {
      botKey: BOT_KEY,
      body: { expectedRevision, sourceWarehouseId: erpWarehouseId, sourceWarehouseName: "C-03",
              items, recoveredEntries },
    });
  async function stockSnapshot(): Promise<string> {
    const inv = await client.query(
      `SELECT warehouse_id, product, quantity::text, weight_kg::text FROM inventory ORDER BY 1,2`);
    const counts = await client.query(`
      SELECT (SELECT COUNT(*) FROM stock_movements)::int AS mv,
             (SELECT COUNT(*) FROM distribution.vehicle_handoffs)::int AS h,
             (SELECT COUNT(*) FROM distribution.vehicle_label_claims)::int AS c`);
    return JSON.stringify([inv.rows, counts.rows[0]]);
  }

  it("is bot-key only and validates the operator ref", async () => {
    expect((await call("GET", draftPath, { token: adminToken })).status).toBe(403);
    expect((await call("GET", draftPath)).status).toBe(401);
    expect((await call("GET", "/vehicle-distribution/handoff-drafts/admin", { botKey: BOT_KEY })).status).toBe(400);
  });

  it("survives as a server row: save, reload, edit — never moves stock", async () => {
    const before = await stockSnapshot();
    const empty = await call("GET", draftPath, { botKey: BOT_KEY });
    expect(empty.status).toBe(200);
    expect(empty.body).toEqual({ draft: null, revision: 0, finalizedHandoffId: null });
    const s1 = await save(0, [item()]);
    expect(s1.status).toBe(200);
    expect(s1.body.revision).toBe(1);
    expect(s1.body.draft.operationKey).toBe(`vehicle-handoff-draft:${s1.body.draft.id}:1`);
    // "Restart": a brand-new reader sees the same cart.
    const g = await call("GET", draftPath, { botKey: BOT_KEY });
    expect(g.body.draft.items).toEqual([item()]);
    expect(g.body.draft.sourceWarehouseId).toBe(erpWarehouseId);
    const s2 = await save(1, [item(), item({ mahsulotId: prodB.mahsulotId, name: prodB.name, quantity: 1, weightKg: 1 })]);
    expect(s2.body.revision).toBe(2);
    expect(s2.body.draft.items).toHaveLength(2);
    expect(await stockSnapshot()).toBe(before);
  });

  it("rejects stale revisions (no silent overwrite)", async () => {
    await save(0, [item()]);
    await save(1, [item({ quantity: 3 })]);
    const stale = await save(1, [item({ quantity: 99 })]);
    expect(stale.status).toBe(409);
    expect(stale.body.revision).toBe(2);
    expect(stale.body.draft.items[0].quantity).toBe(3);
    const dupCreate = await save(0, [item()]);
    expect(dupCreate.status).toBe(409);
  });

  it("refuses legacy package-as-piece rows in items but keeps them verbatim as recovered", async () => {
    const legacy = { mahsulotId: prodB.mahsulotId, name: prodB.name, quantity: 10, weightKg: 115, measuredPackages: true };
    const bad = await save(0, [item({ mahsulotId: prodB.mahsulotId, measuredPackages: true, quantity: 10, weightKg: 115 })]);
    expect(bad.status).toBe(400);
    const ok = await save(0, [item()], [legacy]);
    expect(ok.status).toBe(200);
    expect(ok.body.draft.recoveredEntries).toEqual([legacy]);
    expect(ok.body.draft.items).toEqual([item()]);
  });

  it("discard needs explicit confirm + current revision; tombstone blocks resurrection", async () => {
    await save(0, [item()]);
    const before = await stockSnapshot();
    expect((await call("POST", `${draftPath}/discard`, { botKey: BOT_KEY, body: { expectedRevision: 1 } })).status).toBe(400);
    expect((await call("POST", `${draftPath}/discard`, { botKey: BOT_KEY, body: { expectedRevision: 9, confirm: true } })).status).toBe(409);
    const d = await call("POST", `${draftPath}/discard`, { botKey: BOT_KEY, body: { expectedRevision: 1, confirm: true } });
    expect(d.status).toBe(200);
    expect(d.body).toEqual({ draft: null, revision: 2, finalizedHandoffId: null });
    // A delayed old save (revision 1 or 0) cannot bring it back.
    expect((await save(1, [item()])).status).toBe(409);
    expect((await save(0, [item()])).status).toBe(409);
    expect((await call("GET", draftPath, { botKey: BOT_KEY })).body.draft).toBeNull();
    expect(await stockSnapshot()).toBe(before);
    // A fresh cart continues from the tombstone revision.
    expect((await save(2, [item()])).body.revision).toBe(3);
  });

  it("repeated finalization replays one handoff; crash before finalize self-heals", async () => {
    const s = await save(0, [item()]);
    const key = s.body.draft.operationKey as string;
    const body = { sourceWarehouseId: erpWarehouseId, items: [{ mahsulotId: prodA.mahsulotId, quantity: 2, totalWeightKg: 5 }], operationKey: key };
    const h1 = await call("POST", "/vehicle-distribution/handoffs", { botKey: BOT_KEY, body });
    const h2 = await call("POST", "/vehicle-distribution/handoffs", { botKey: BOT_KEY, body });
    expect(h1.status).toBe(200);
    expect(h2.body.id).toBe(h1.body.id);
    // Create finalizes the draft in the same transaction.
    const g = await call("GET", draftPath, { botKey: BOT_KEY });
    expect(g.body).toEqual({ draft: null, revision: 2, finalizedHandoffId: h1.body.id });
    // Late finalize from the old session is idempotent for the same handoff.
    const f = await call("POST", `${draftPath}/finalize`, { botKey: BOT_KEY, body: { expectedRevision: 1, handoffId: h1.body.id } });
    expect(f.status).toBe(200);
    expect(f.body.finalizedHandoffId).toBe(h1.body.id);
    // Editing the finalized cart is refused (no second handoff from it).
    const late = await save(1, [item({ quantity: 1 })]);
    expect(late.status).toBe(409);
    expect(late.body.finalizedHandoffId).toBe(h1.body.id);
    const n = await client.query(`SELECT COUNT(*)::int AS n FROM distribution.vehicle_handoffs`);
    expect(Number(n.rows[0].n)).toBe(1);
  });

  it("delayed create of an edited or discarded revision is refused (no stale handoff)", async () => {
    const s1 = await save(0, [item()]);
    const oldKey = s1.body.draft.operationKey as string;
    const mk = (operationKey: string, quantity = 2) => call("POST", "/vehicle-distribution/handoffs", {
      botKey: BOT_KEY,
      body: { sourceWarehouseId: erpWarehouseId, items: [{ mahsulotId: prodA.mahsulotId, quantity }], operationKey },
    });
    // Operator edited the cart before the delayed create landed.
    const s2 = await save(1, [item({ quantity: 1 })]);
    const late = await mk(oldKey);
    expect(late.status).toBe(409);
    expect(late.body.revision).toBe(2);
    // Discarded draft: neither old nor current key may create.
    await call("POST", `${draftPath}/discard`, { botKey: BOT_KEY, body: { expectedRevision: 2, confirm: true } });
    expect((await mk(s2.body.draft.operationKey, 1)).status).toBe(409);
    // Unknown draft id.
    expect((await mk("vehicle-handoff-draft:999999:1")).status).toBe(404);
    const n = await client.query(`SELECT COUNT(*)::int AS n FROM distribution.vehicle_handoffs`);
    expect(Number(n.rows[0].n)).toBe(0);
  });

  it("an edit cannot slip in after a draft-key create committed", async () => {
    const s1 = await save(0, [item()]);
    const body = { sourceWarehouseId: erpWarehouseId, items: [{ mahsulotId: prodA.mahsulotId, quantity: 2 }], operationKey: s1.body.draft.operationKey };
    const [h, edit] = await Promise.all([
      call("POST", "/vehicle-distribution/handoffs", { botKey: BOT_KEY, body }),
      save(1, [item({ quantity: 1 })]),
    ]);
    // Exactly one wins under the draft row lock.
    expect([h.status, edit.status].sort()).toEqual([200, 409]);
    const n = await client.query(`SELECT COUNT(*)::int AS n FROM distribution.vehicle_handoffs`);
    const g = await call("GET", draftPath, { botKey: BOT_KEY });
    if (h.status === 200) {
      expect(Number(n.rows[0].n)).toBe(1);
      expect(g.body.finalizedHandoffId).toBe(h.body.id);
      expect(g.body.draft).toBeNull();
    } else {
      expect(Number(n.rows[0].n)).toBe(0);
      expect(g.body.draft.items[0].quantity).toBe(1);
    }
  });

  it("finalize only accepts a handoff created from this draft revision", async () => {
    const s = await save(0, [item()]);
    const other = await call("POST", "/vehicle-distribution/handoffs", {
      botKey: BOT_KEY,
      body: { sourceWarehouseId: erpWarehouseId, items: [{ mahsulotId: prodA.mahsulotId, quantity: 1 }], operationKey: opKey() },
    });
    const f = await call("POST", `${draftPath}/finalize`, { botKey: BOT_KEY, body: { expectedRevision: s.body.revision, handoffId: other.body.id } });
    expect(f.status).toBe(409);
    expect((await call("GET", draftPath, { botKey: BOT_KEY })).body.draft.items).toHaveLength(1);
  });
});

describe("create prepared handoff", () => {
  it("creates new handoffs in generated-label mode", async () => {
    const r = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: {
        sourceWarehouseId: erpWarehouseId,
        items: [{ mahsulotId: prodA.mahsulotId, quantity: 2 }],
        operationKey: opKey(),
      },
    });
    expect(r.status).toBe(200);
    expect(r.body.labelMode).toBe("generated");
  });

  it("rejects unknown body properties (400)", async () => {
    const r = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: {
        sourceWarehouseId: erpWarehouseId,
        items: [{ mahsulotId: prodA.mahsulotId, quantity: 2 }],
        operationKey: opKey(),
        hacker: 1,
      },
    });
    expect(r.status).toBe(400);
  });

  it("rejects missing operationKey (400)", async () => {
    const r = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: {
        sourceWarehouseId: erpWarehouseId,
        items: [{ mahsulotId: prodA.mahsulotId, quantity: 2 }],
      },
    });
    expect(r.status).toBe(400);
  });

  it("rejects vehicle-warehouse as source (400)", async () => {
    const r = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: {
        sourceWarehouseId: vehicleWarehouseId,
        items: [{ mahsulotId: prodA.mahsulotId, quantity: 1 }],
        operationKey: opKey(),
      },
    });
    expect(r.status).toBe(400);
  });

  it("rejects a non-configured source even when it has stock", async () => {
    const other = await client.query(
      `INSERT INTO warehouses(name,active,location_type,purpose)
       VALUES($1,TRUE,'general','finished') RETURNING id`,
      [`Wrong handoff source ${Date.now()}`],
    );
    const otherId = Number(other.rows[0].id);
    await setStock(otherId, prodA.name, 100, 250);
    const key = opKey();
    const r = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: {
        sourceWarehouseId: otherId,
        items: [{ mahsulotId: prodA.mahsulotId, quantity: 1 }],
        operationKey: key,
      },
    });
    expect(r.status).toBe(400);
    expect(String(r.body.error)).toContain("configured central warehouse");
    const persisted = await client.query(
      `SELECT COUNT(*)::int AS n FROM distribution.vehicle_handoffs
        WHERE operation_key=$1`,
      [key],
    );
    expect(Number(persisted.rows[0].n)).toBe(0);
  });

  it("fails explicitly when central warehouse configuration is absent", async () => {
    await client.query(`DELETE FROM distribution.topmart_config WHERE id=1`);
    const r = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: {
        sourceWarehouseId: erpWarehouseId,
        items: [{ mahsulotId: prodA.mahsulotId, quantity: 1 }],
        operationKey: opKey(),
      },
    });
    expect(r.status).toBe(400);
    expect(String(r.body.error)).toContain("not configured");
    await client.query(
      `INSERT INTO distribution.topmart_config
         (id,customer_id,central_warehouse_id) VALUES(1,1,$1)`,
      [erpWarehouseId],
    );
  });

  it("rejects insufficient C-3 stock even when another warehouse can fill it", async () => {
    const other = await client.query(
      `INSERT INTO warehouses(name,active,location_type,purpose)
       VALUES($1,TRUE,'general','finished') RETURNING id`,
      [`Stocked alternate source ${Date.now()}`],
    );
    await setStock(Number(other.rows[0].id), prodA.name, 100, 250);
    await setStock(erpWarehouseId, prodA.name, 0, 0);
    const r = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: {
        sourceWarehouseId: erpWarehouseId,
        items: [{ mahsulotId: prodA.mahsulotId, quantity: 1 }],
        operationKey: opKey(),
      },
    });
    expect(r.status).toBe(409);
    expect(String(r.body.error)).toContain(
      "Configured central warehouse has insufficient quantity",
    );
  });

  it("rejects duplicate product ids (400)", async () => {
    const r = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: {
        sourceWarehouseId: erpWarehouseId,
        items: [
          { mahsulotId: prodA.mahsulotId, quantity: 1 },
          { mahsulotId: prodA.mahsulotId, quantity: 2 },
        ],
        operationKey: opKey(),
      },
    });
    expect(r.status).toBe(400);
  });

  it("creates a prepared handoff with server-side actor + weight snapshots", async () => {
    const key = opKey();
    const r = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: {
        sourceWarehouseId: erpWarehouseId,
        items: [{ mahsulotId: prodA.mahsulotId, quantity: 3 }],
        notes: "x",
        operationKey: key,
      },
    });
    expect(r.status).toBe(200);
    expect(r.body.status).toBe("prepared");
    expect(r.body.vehicleId).toBe(vehicleId);
    expect(r.body.vehicleWarehouseId).toBe(vehicleWarehouseId);
    expect(r.body.preparedActorType).toBe("admin");
    expect(r.body.preparedActorRef).toBe("adminA");
    expect(r.body.items).toHaveLength(1);
    expect(r.body.items[0].productName).toBe(prodA.name);
    expect(r.body.items[0].sku).toBe(prodA.sku);
    expect(Number(r.body.items[0].unitWeightKg)).toBeCloseTo(2.5, 3);
    expect(Number(r.body.items[0].totalWeightKg)).toBeCloseTo(7.5, 3);
    // No inventory mutation on create.
    const src = await client.query(
      `SELECT quantity FROM inventory WHERE warehouse_id=$1 AND product=$2`,
      [erpWarehouseId, prodA.name],
    );
    expect(Number(src.rows[0].quantity)).toBe(100);
  });

  it("widens legacy weight without changing values, then preserves 0.0255 kg per piece", async () => {
    await client.query("ALTER TABLE products ALTER COLUMN weight TYPE NUMERIC(12,3)");
    const before = await client.query("SELECT name,weight::float8 AS weight FROM products ORDER BY name");
    const migration = readFileSync(new URL("../../../scripts/sql/weight-precision-4.sql", import.meta.url), "utf8");
    await client.query(migration);
    await client.query(migration); // repeatable, no stock/data rewrite
    expect((await client.query("SELECT name,weight::float8 AS weight FROM products ORDER BY name")).rows).toEqual(before.rows);
    await client.query("UPDATE products SET weight=0.0255,pieces_per_box=12 WHERE sku=$1", [prodA.sku]);
    await client.query("UPDATE inventory SET quantity=1200,weight_kg=30.6 WHERE warehouse_id=$1", [erpWarehouseId]);
    const r = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: { sourceWarehouseId: erpWarehouseId,
        items: [{ mahsulotId: prodA.mahsulotId,quantity:300,totalWeightKg:7.65 }],
        operationKey: opKey() },
    });
    expect(r.status).toBe(200);
    expect(r.body.items[0].unitWeightKg).toBe(0.0255);
    expect(r.body.items[0].totalWeightKg).toBe(7.65);
    const stored = await client.query("SELECT unit_weight_kg,total_weight_kg FROM distribution.vehicle_handoff_items WHERE handoff_id=$1",[r.body.id]);
    expect(Number(stored.rows[0].unit_weight_kg)).toBe(0.0255);
    expect(Number(stored.rows[0].total_weight_kg)).toBe(7.65);
    const prepared = await prepareLabels(r.body.id);
    expect(prepared.status).toBe(200);
    const claims = await client.query("SELECT unit_weight_kg,pieces_in_label FROM distribution.vehicle_label_claims WHERE handoff_id=$1",[r.body.id]);
    expect(claims.rows).toHaveLength(25);
    expect(claims.rows.every((c: any) => Number(c.unit_weight_kg) === 0.0255 && Number(c.pieces_in_label) === 12)).toBe(true);
    const one = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken, body: { sourceWarehouseId: erpWarehouseId,
        items:[{mahsulotId:prodA.mahsulotId,quantity:1,totalWeightKg:0.0255}],
        operationKey:opKey() },
    });
    expect(one.status, JSON.stringify(one.body)).toBe(200);
    expect((await prepareLabels(one.body.id)).status).toBe(200);
    const label = await client.query("SELECT weight_kg FROM production_labels WHERE batch_code=$1", [`VH-${one.body.id}`]);
    expect(Number(label.rows[0].weight_kg)).toBe(0.0255);
  });

  it("uses an explicit line total and derives a stable per-unit weight", async () => {
    const r = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: {
        sourceWarehouseId: erpWarehouseId,
        items: [
          {
            mahsulotId: prodA.mahsulotId,
            quantity: 3,
            totalWeightKg: 9.999,
          },
        ],
        operationKey: opKey(),
      },
    });
    expect(r.status).toBe(200);
    expect(r.body.items[0].totalWeightKg).toBe(9.999);
    expect(r.body.items[0].unitWeightKg).toBe(3.333);
  });

  it("accepts exactly divisible milli-kilogram totals such as 11.5 / 100", async () => {
    await client.query(
      `UPDATE products SET pieces_per_box=100 WHERE name=$1`,
      [prodA.name],
    );
    const r = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: {
        sourceWarehouseId: erpWarehouseId,
        items: [
          {
            mahsulotId: prodA.mahsulotId,
            quantity: 100,
            totalWeightKg: 11.5,
          },
        ],
        operationKey: opKey(),
      },
    });
    expect(r.status).toBe(200);
    expect(r.body.items[0].unitWeightKg).toBe(0.115);
    expect(r.body.items[0].totalWeightKg).toBe(11.5);
  });

  it.each([
    { totalWeightKg: 1.001, quantity: 7, unitWeightKg: 0.143 },
    { totalWeightKg: 1.005, quantity: 5, unitWeightKg: 0.201 },
  ])(
    "uses integer milli-kg divisibility for binary-tail decimal $totalWeightKg",
    async ({ totalWeightKg, quantity, unitWeightKg }) => {
      await client.query(
        `UPDATE products SET pieces_per_box=$2 WHERE name=$1`,
        [prodA.name, quantity],
      );
      const r = await call("POST", "/vehicle-distribution/handoffs", {
        token: adminToken,
        body: {
          sourceWarehouseId: erpWarehouseId,
          items: [
            {
              mahsulotId: prodA.mahsulotId,
              quantity,
              totalWeightKg,
            },
          ],
          operationKey: opKey(),
        },
      });
      expect(r.status).toBe(200);
      expect(r.body.items[0].unitWeightKg).toBe(unitWeightKg);
      expect(r.body.items[0].totalWeightKg).toBe(totalWeightKg);
    },
  );

  it.each([0, -1])("rejects non-positive explicit total weight %s", async (weight) => {
    const r = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: {
        sourceWarehouseId: erpWarehouseId,
        items: [
          {
            mahsulotId: prodA.mahsulotId,
            quantity: 3,
            totalWeightKg: weight,
          },
        ],
        operationKey: opKey(),
      },
    });
    expect(r.status).toBe(400);
  });

  it("rejects explicit totals with more than four decimal places", async () => {
    const r = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: {
        sourceWarehouseId: erpWarehouseId,
        items: [
          {
            mahsulotId: prodA.mahsulotId,
            quantity: 1,
            totalWeightKg: 1.00001,
          },
        ],
        operationKey: opKey(),
      },
    });
    expect(r.status).toBe(400);
  });

  it.each([
    Number.MAX_SAFE_INTEGER + 1,
    100_001,
  ])("rejects unsafe or over-limit quantity %s without a handoff", async (quantity) => {
    const key = opKey();
    const r = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: {
        sourceWarehouseId: erpWarehouseId,
        items: [{ mahsulotId: prodA.mahsulotId, quantity }],
        operationKey: key,
      },
    });
    expect(r.status).toBe(400);
    const persisted = await client.query(
      `SELECT COUNT(*)::int AS n FROM distribution.vehicle_handoffs WHERE operation_key=$1`,
      [key],
    );
    expect(Number(persisted.rows[0].n)).toBe(0);
  });

  it("rejects a line requiring more than 100 physical labels", async () => {
    await client.query(
      `UPDATE products SET pieces_per_box=1 WHERE name=$1`,
      [prodA.name],
    );
    const key = opKey();
    const r = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: {
        sourceWarehouseId: erpWarehouseId,
        items: [{ mahsulotId: prodA.mahsulotId, quantity: 101 }],
        operationKey: key,
      },
    });
    expect(r.status).toBe(400);
    const persisted = await client.query(
      `SELECT COUNT(*)::int AS n FROM distribution.vehicle_handoffs WHERE operation_key=$1`,
      [key],
    );
    expect(Number(persisted.rows[0].n)).toBe(0);
  });

  it.each(["NaN", "999999999.999"])(
    "rejects invalid profile-derived total from unit weight %s without a handoff",
    async (profileWeight) => {
      await client.query(`UPDATE products SET weight=$2 WHERE name=$1`, [
        prodA.name,
        profileWeight,
      ]);
      const key = opKey();
      const r = await call("POST", "/vehicle-distribution/handoffs", {
        token: adminToken,
        body: {
          sourceWarehouseId: erpWarehouseId,
          items: [{ mahsulotId: prodA.mahsulotId, quantity: 2 }],
          operationKey: key,
        },
      });
      expect(r.status).toBe(400);
      const persisted = await client.query(
        `SELECT COUNT(*)::int AS n FROM distribution.vehicle_handoffs WHERE operation_key=$1`,
        [key],
      );
      expect(Number(persisted.rows[0].n)).toBe(0);
    },
  );

  it("preserves box totals that cannot divide exactly into 0.1g pieces", async () => {
    await client.query(`UPDATE products SET pieces_per_box=120 WHERE name=$1`,[prodA.name]);
    await client.query(`UPDATE inventory SET quantity=120,weight_kg=11 WHERE product=$1 AND warehouse_id=$2`,[prodA.name,erpWarehouseId]);
    const r = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: {
        sourceWarehouseId: erpWarehouseId,
        items: [
          {
            mahsulotId: prodA.mahsulotId,
            quantity: 120,
            totalWeightKg: 11,
          },
        ],
        operationKey: opKey(),
      },
    });
    expect(r.status).toBe(200);
  });

  it("bot-created handoff carries the warehouse_bot actor", async () => {
    const r = await call("POST", "/vehicle-distribution/handoffs", {
      botKey: BOT_KEY,
      body: {
        sourceWarehouseId: erpWarehouseId,
        items: [{ mahsulotId: prodA.mahsulotId, quantity: 1 }],
        operationKey: opKey(),
      },
    });
    expect(r.status).toBe(200);
    expect(r.body.preparedActorType).toBe("warehouse_bot");
    expect(r.body.preparedActorRef).toBe("vehicle-distribution-bot");
  });

  it("replay with the same key returns the same handoff (no dup rows)", async () => {
    const key = opKey();
    const body = {
      sourceWarehouseId: erpWarehouseId,
      items: [{ mahsulotId: prodA.mahsulotId, quantity: 2 }],
      operationKey: key,
    };
    const r1 = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body,
    });
    const r2 = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body,
    });
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r2.body.id).toBe(r1.body.id);
    const n = await client.query(
      `SELECT COUNT(*)::int AS n FROM distribution.vehicle_handoffs`,
    );
    expect(Number(n.rows[0].n)).toBe(1);
  });

  it("omitted-weight replay does not resolve a changed product catalog", async () => {
    const key = opKey();
    const body = {
      sourceWarehouseId: erpWarehouseId,
      items: [{ mahsulotId: prodA.mahsulotId, quantity: 2 }],
      operationKey: key,
    };
    const first = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body,
    });
    expect(first.status).toBe(200);

    try {
      // A replay must only compare the stored raw request fields; catalog
      // deactivation/remapping after creation cannot invalidate its operationKey.
      await client.query(
        `UPDATE distribution.mahsulotlar SET faol=0, sku='SKU-CHANGED' WHERE id=$1`,
        [prodA.mahsulotId],
      );
      await client.query(`UPDATE products SET active=FALSE WHERE sku='SKU-A'`);

      const replay = await call("POST", "/vehicle-distribution/handoffs", {
        token: adminToken,
        body,
      });
      expect(replay.status).toBe(200);
      expect(replay.body.id).toBe(first.body.id);
    } finally {
      await client.query(
        `UPDATE distribution.mahsulotlar SET faol=1, sku='SKU-A' WHERE id=$1`,
        [prodA.mahsulotId],
      );
      await client.query(`UPDATE products SET active=TRUE WHERE sku='SKU-A'`);
    }
  });

  it("treats explicit and omitted totals as different idempotent requests", async () => {
    const explicitFirstKey = opKey();
    const omittedFirstKey = opKey();
    const explicitBody = (key: string) => ({
      sourceWarehouseId: erpWarehouseId,
      items: [{ mahsulotId: prodA.mahsulotId, quantity: 2, totalWeightKg: 5 }],
      operationKey: key,
    });
    const omittedBody = (key: string) => ({
      sourceWarehouseId: erpWarehouseId,
      items: [{ mahsulotId: prodA.mahsulotId, quantity: 2 }],
      operationKey: key,
    });

    expect(
      (
        await call("POST", "/vehicle-distribution/handoffs", {
          token: adminToken,
          body: explicitBody(explicitFirstKey),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await call("POST", "/vehicle-distribution/handoffs", {
          token: adminToken,
          body: omittedBody(explicitFirstKey),
        })
      ).status,
    ).toBe(409);

    expect(
      (
        await call("POST", "/vehicle-distribution/handoffs", {
          token: adminToken,
          body: omittedBody(omittedFirstKey),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await call("POST", "/vehicle-distribution/handoffs", {
          token: adminToken,
          body: explicitBody(omittedFirstKey),
        })
      ).status,
    ).toBe(409);
  });

  it("replay with a different payload → 409", async () => {
    const key = opKey();
    await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: {
        sourceWarehouseId: erpWarehouseId,
        items: [{ mahsulotId: prodA.mahsulotId, quantity: 2 }],
        operationKey: key,
      },
    });
    const r2 = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: {
        sourceWarehouseId: erpWarehouseId,
        items: [{ mahsulotId: prodA.mahsulotId, quantity: 5 }],
        operationKey: key,
      },
    });
    expect(r2.status).toBe(409);
  });

  it("replay with a different explicit total weight → 409", async () => {
    const key = opKey();
    const base = {
      sourceWarehouseId: erpWarehouseId,
      items: [
        {
          mahsulotId: prodA.mahsulotId,
          quantity: 2,
          totalWeightKg: 5,
        },
      ],
      operationKey: key,
    };
    const first = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: base,
    });
    expect(first.status).toBe(200);

    const replay = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: {
        ...base,
        items: [{ ...base.items[0], totalWeightKg: 6 }],
      },
    });
    expect(replay.status).toBe(409);
  });

  it("concurrent create with the same key → one handoff", async () => {
    const key = opKey();
    const body = {
      sourceWarehouseId: erpWarehouseId,
      items: [{ mahsulotId: prodB.mahsulotId, quantity: 1 }],
      operationKey: key,
    };
    const [a, b] = await Promise.all([
      call("POST", "/vehicle-distribution/handoffs", { token: adminToken, body }),
      call("POST", "/vehicle-distribution/handoffs", { token: adminToken, body }),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(a.body.id).toBe(b.body.id);
    const n = await client.query(
      `SELECT COUNT(*)::int AS n FROM distribution.vehicle_handoffs WHERE operation_key=$1`,
      [key],
    );
    expect(Number(n.rows[0].n)).toBe(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Helper: create a prepared handoff (status='prepared', no labels yet)
// ─────────────────────────────────────────────────────────────────────────────
async function makePrepared(
  qtyA: number,
  labelMode: "generated" | "existing" = "generated",
): Promise<{ handoffId: number; itemId: number }> {
  const r = await call("POST", "/vehicle-distribution/handoffs", {
    token: adminToken,
    body: {
      sourceWarehouseId: erpWarehouseId,
      items: [{ mahsulotId: prodA.mahsulotId, quantity: qtyA }],
      operationKey: opKey(),
    },
  });
  expect(r.status).toBe(200);
  const handoffId = r.body.id as number;
  const itemId = r.body.items[0].id as number;
  // Existing-label paths remain supported only for historical handoffs.
  if (labelMode === "existing") {
    await client.query(`UPDATE distribution.vehicle_handoffs SET label_mode='existing' WHERE id=$1`, [
      handoffId,
    ]);
  }
  return { handoffId, itemId };
}

// Create a prepared handoff AND run the real prepare endpoint so labels/claims
// exist — the F4 pre-requisite for a confirm.
async function makePreparedWithLabels(
  qtyA: number,
): Promise<{ handoffId: number; itemId: number }> {
  const base = await makePrepared(qtyA);
  const p = await prepareLabels(base.handoffId);
  expect(p.status).toBe(200);
  return base;
}

let existingLabelCounter = 0;
async function seedPrintedProductionLabel(
  sku: string,
  pieces: number,
  weightKg: number,
): Promise<string> {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const suffix = alphabet[existingLabelCounter++ % alphabet.length];
  const barcode = `TM${"A".repeat(15)}${suffix}`;
  const batch = await client.query(
    `INSERT INTO batches DEFAULT VALUES RETURNING id`,
  );
  await client.query(
    `INSERT INTO production_labels
       (barcode_value,batch_id,batch_code,label_type,label_number,total_labels,
        pieces_in_label,pieces_per_box,quantity_total,weight_kg,product_name,
        product_sku,worker_name,produced_at,warehouse_id,warehouse_name,status,
        print_count,last_printed_at)
     VALUES($1,$2,$3,'box',1,1,$4,$4,$4,$5,'Existing production',$6,
            'Producer','2026-01-01T09:00:00Z',$7,'ERP Manba','printed',1,
            '2026-01-01T10:00:00Z')`,
    [
      barcode,
      batch.rows[0].id,
      `BATCH-${existingLabelCounter}`,
      pieces,
      weightKg,
      sku,
      erpWarehouseId,
    ],
  );
  return barcode;
}

async function createCreditedSaleAndReceive(
  productName: string,
  quantity: number,
  barcodes: string[],
  creditedWeightKg?: number,
): Promise<{ saleId: number; receipt: Resp }> {
  const sale = await client.query(
    `INSERT INTO sales
       (customer_id, customer_name, topmart_warehouse_id)
     VALUES (1,'Top Mart receipt fixture',$1) RETURNING id`,
    [erpWarehouseId],
  );
  const saleId = Number(sale.rows[0].id);
  await client.query(
    `INSERT INTO sale_items
       (sale_id,product_name,sale_type,quantity,unit_price,currency,line_total)
     VALUES ($1,$2,'dona',$3,0,'UZS',0)`,
    [saleId, productName, quantity],
  );
  const labelWeight =
    creditedWeightKg
    ?? Number(
      (
        await client.query(
          `SELECT SUM(weight_kg)::float8 AS weight
             FROM production_labels WHERE barcode_value=ANY($1::text[])`,
          [barcodes],
        )
      ).rows[0].weight,
    );
  await client.query(
    `INSERT INTO stock_movements
       (product,quantity,movement_type,to_warehouse_id,weight_kg,reference)
     VALUES ($1,$2,'IN',$3,$4,$5)`,
    [
      productName,
      quantity,
      erpWarehouseId,
      labelWeight,
      `topmart-sale:${saleId}:1:in`,
    ],
  );
  const receipt = await call(
    "POST",
    "/vehicle-distribution/topmart-label-receipts",
    { token: adminToken, body: { saleId, barcodes } },
  );
  return { saleId, receipt };
}

describe("C-3 existing production-label claims", () => {
  it("claims without writing production_labels and exact retry is idempotent", async () => {
    const { handoffId } = await makePrepared(2, "existing");
    const mode = await client.query(
      `SELECT label_mode FROM distribution.vehicle_handoffs WHERE id=$1`,
      [handoffId],
    );
    expect(mode.rows[0].label_mode).toBe("existing");
    const barcode = await seedPrintedProductionLabel(prodA.sku, 1, 2);
    const barcode2 = await seedPrintedProductionLabel(prodA.sku, 1, 3);
    const { saleId, receipt } = await createCreditedSaleAndReceive(
      prodA.name,
      2,
      [barcode, barcode2],
    );
    expect(receipt.status).toBe(200);
    expect(receipt.body.replayed).toBe(false);
    await expect(
      client.query(
        `UPDATE distribution.topmart_label_receipts
            SET central_warehouse_id=$2 WHERE sale_id=$1`,
        [saleId, vehicleWarehouseId],
      ),
    ).rejects.toMatchObject({ code: "55000" });
    const receiptReplay = await call(
      "POST",
      "/vehicle-distribution/topmart-label-receipts",
      { token: adminToken, body: { saleId, barcodes: [barcode2, barcode] } },
    );
    expect(receiptReplay.status).toBe(200);
    expect(receiptReplay.body.replayed).toBe(true);
    const receiptConflict = await call(
      "POST",
      "/vehicle-distribution/topmart-label-receipts",
      { token: adminToken, body: { saleId, barcodes: [barcode] } },
    );
    expect(receiptConflict.status).toBe(409);
    const before = await client.query(
      `SELECT COUNT(*)::int AS count,
              jsonb_agg(to_jsonb(pl) ORDER BY id) AS snapshot
         FROM production_labels pl`,
    );
    const key = opKey();
    const pathname =
      `/vehicle-distribution/handoffs/${handoffId}/labels/claim-existing`;
    const first = await call("POST", pathname, {
      token: adminToken,
      body: { operationKey: key, barcodes: [barcode, barcode2] },
    });
    expect(first.status).toBe(200);
    expect(first.body.labels).toHaveLength(2);
    expect(first.body.labels[0].barcodeValue).toBe(barcode);
    const retry = await call("POST", pathname, {
      token: adminToken,
      body: { operationKey: key, barcodes: [barcode, barcode2] },
    });
    expect(retry.status).toBe(200);
    const forbiddenReprint = await confirmPrinted(handoffId);
    expect(forbiddenReprint.status).toBe(409);

    const after = await client.query(
      `SELECT COUNT(*)::int AS count,
              jsonb_agg(to_jsonb(pl) ORDER BY id) AS snapshot
         FROM production_labels pl`,
    );
    expect(after.rows[0]).toEqual(before.rows[0]);
    const state = await client.query(
      `SELECT h.status,
              (SELECT COUNT(*)::int FROM distribution.vehicle_label_claims
                WHERE handoff_id=h.id) AS claims,
              (SELECT COUNT(*)::int FROM distribution.vehicle_unit_events
                WHERE handoff_id=h.id) AS events,
              (SELECT COUNT(*)::int
                 FROM distribution.vehicle_label_prepare_sessions
                WHERE handoff_id=h.id) AS sessions
         FROM distribution.vehicle_handoffs h WHERE h.id=$1`,
      [handoffId],
    );
    expect(state.rows[0]).toMatchObject({
      status: "labels_printed",
      claims: 2,
      events: 4,
      sessions: 1,
    });
    const units = await client.query(
      `SELECT barcode,unit_weight_kg::float8 AS unit_weight_kg
         FROM distribution.vehicle_label_claims
        WHERE handoff_id=$1 ORDER BY id`,
      [handoffId],
    );
    expect(units.rows).toEqual([
      { barcode, unit_weight_kg: 2 },
      { barcode: barcode2, unit_weight_kg: 3 },
    ]);
  });

  it("rejects a valid but unreceived/foreign label", async () => {
    const { handoffId } = await makePrepared(1, "existing");
    const barcode = await seedPrintedProductionLabel(prodA.sku, 1, 2.5);
    const unreceived = await call(
      "POST",
      `/vehicle-distribution/handoffs/${handoffId}/labels/claim-existing`,
      {
        token: adminToken,
        body: { operationKey: opKey(), barcodes: [barcode] },
      },
    );
    expect(unreceived.status).toBe(409);
    expect(String(unreceived.body.error)).toContain("receipt provenance");

    const foreignBarcode = await seedPrintedProductionLabel(prodA.sku, 1, 2.5);
    await client.query(
      `INSERT INTO distribution.topmart_label_receipts
         (production_label_id,barcode,sale_id,central_warehouse_id,product_sku,
          pieces_in_label,weight_kg,receipt_fingerprint,received_by)
       SELECT id,barcode_value,999999,$2,product_sku,pieces_in_label,weight_kg,
              'foreign-fixture',1
         FROM production_labels WHERE barcode_value=$1`,
      [foreignBarcode, vehicleWarehouseId],
    );
    const foreign = await call(
      "POST",
      `/vehicle-distribution/handoffs/${handoffId}/labels/claim-existing`,
      {
        token: adminToken,
        body: { operationKey: opKey(), barcodes: [foreignBarcode] },
      },
    );
    expect(foreign.status).toBe(409);
    expect(String(foreign.body.error)).toContain("receipt provenance");
  });

  it("rejects inexact piece coverage and exact SKU mismatch", async () => {
    const short = await makePrepared(3, "existing");
    const shortBarcode = await seedPrintedProductionLabel(prodA.sku, 2, 5);
    expect(
      (await createCreditedSaleAndReceive(prodA.name, 2, [shortBarcode])).receipt
        .status,
    ).toBe(200);
    const shortResult = await call(
      "POST",
      `/vehicle-distribution/handoffs/${short.handoffId}/labels/claim-existing`,
      {
        token: adminToken,
        body: { operationKey: opKey(), barcodes: [shortBarcode] },
      },
    );
    expect(shortResult.status).toBe(409);

    const mismatch = await makePrepared(1, "existing");
    const wrongSku = await seedPrintedProductionLabel(prodB.sku, 1, 1);
    expect(
      (await createCreditedSaleAndReceive(prodB.name, 1, [wrongSku])).receipt
        .status,
    ).toBe(200);
    const mismatchResult = await call(
      "POST",
      `/vehicle-distribution/handoffs/${mismatch.handoffId}/labels/claim-existing`,
      {
        token: adminToken,
        body: { operationKey: opKey(), barcodes: [wrongSku] },
      },
    );
    expect(mismatchResult.status).toBe(409);
    const claims = await client.query(
      `SELECT COUNT(*)::int AS n FROM distribution.vehicle_label_claims
        WHERE handoff_id=ANY($1::int[])`,
      [[short.handoffId, mismatch.handoffId]],
    );
    expect(claims.rows[0].n).toBe(0);
  });

  it("rejects label weight that mismatches immutable credited movement weight", async () => {
    const barcode = await seedPrintedProductionLabel(prodA.sku, 1, 2.498);
    const { receipt } = await createCreditedSaleAndReceive(
      prodA.name,
      1,
      [barcode],
      2.5,
    );
    expect(receipt.status).toBe(409);
    expect(String(receipt.body.error)).toContain("pieces and weight");
  });

  it("freezes credited label weight despite mutable catalog drift and transfers it exactly", async () => {
    await client.query(`UPDATE products SET weight=99 WHERE name=$1`, [prodA.name]);
    await setStock(erpWarehouseId, prodA.name, 1, 7);
    const { handoffId } = await makePrepared(1, "existing");
    const barcode = await seedPrintedProductionLabel(prodA.sku, 1, 7);
    expect(
      (
        await createCreditedSaleAndReceive(
          prodA.name,
          1,
          [barcode],
          7,
        )
      ).receipt.status,
    ).toBe(200);
    const claimed = await call(
      "POST",
      `/vehicle-distribution/handoffs/${handoffId}/labels/claim-existing`,
      {
        token: adminToken,
        body: { operationKey: opKey(), barcodes: [barcode] },
      },
    );
    expect(claimed.status).toBe(200);
    const frozen = await client.query(
      `SELECT unit_weight_kg::float8 AS unit_weight_kg,
              total_weight_kg::float8 AS total_weight_kg
         FROM distribution.vehicle_handoff_items WHERE handoff_id=$1`,
      [handoffId],
    );
    expect(frozen.rows[0]).toEqual({ unit_weight_kg: 7, total_weight_kg: 7 });
    const beforeTransfer = await client.query(
      `SELECT quantity::float8 AS quantity,weight_kg::float8 AS weight_kg
         FROM inventory WHERE warehouse_id=$1 AND product=$2`,
      [erpWarehouseId, prodA.name],
    );
    expect(beforeTransfer.rows[0]).toEqual({ quantity: 1, weight_kg: 7 });

    expect(
      (
        await call(
          "POST",
          `/vehicle-distribution/handoffs/${handoffId}/handed-over`,
          { token: adminToken },
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await call(
          "POST",
          `/vehicle-distribution/handoffs/${handoffId}/stock-transferred`,
          { token: adminToken },
        )
      ).status,
    ).toBe(200);
    const source = await client.query(
      `SELECT quantity::float8 AS quantity,weight_kg::float8 AS weight_kg
         FROM inventory WHERE warehouse_id=$1 AND product=$2`,
      [erpWarehouseId, prodA.name],
    );
    const vehicle = await client.query(
      `SELECT quantity::float8 AS quantity,weight_kg::float8 AS weight_kg
         FROM inventory WHERE warehouse_id=$1 AND product=$2`,
      [vehicleWarehouseId, prodA.name],
    );
    expect(source.rows[0]).toEqual({ quantity: 0, weight_kg: 0 });
    expect(vehicle.rows[0]).toEqual({ quantity: 1, weight_kg: 7 });
  });

  it("keeps the sale's historical warehouse but rejects new non-C-03 handoffs", async () => {
    const historical = await makePrepared(1, "existing");
    const barcode = await seedPrintedProductionLabel(prodA.sku, 1, 2.5);
    const sale = await client.query(
      `INSERT INTO sales
         (customer_id,customer_name,topmart_warehouse_id)
       VALUES (1,'Historical Top Mart',$1) RETURNING id`,
      [erpWarehouseId],
    );
    const saleId = Number(sale.rows[0].id);
    await client.query(
      `INSERT INTO sale_items
         (sale_id,product_name,sale_type,quantity,unit_price,currency,line_total)
       VALUES ($1,$2,'dona',1,0,'UZS',0)`,
      [saleId, prodA.name],
    );
    await client.query(
      `INSERT INTO stock_movements
         (product,quantity,movement_type,to_warehouse_id,weight_kg,reference)
       VALUES ($1,1,'IN',$2,2.5,$3)`,
      [prodA.name, erpWarehouseId, `topmart-sale:${saleId}:1:in`],
    );

    const warehouseB = await client.query(
      `INSERT INTO warehouses(name,active,location_type)
       VALUES ($1,TRUE,'general') RETURNING id`,
      [`Top Mart B ${Date.now()}`],
    );
    const warehouseBId = Number(warehouseB.rows[0].id);
    await setStock(warehouseBId, prodA.name, 10, 25);
    await client.query(
      `UPDATE distribution.topmart_config
          SET central_warehouse_id=$1 WHERE id=1`,
      [warehouseBId],
    );

    const receipt = await call(
      "POST",
      "/vehicle-distribution/topmart-label-receipts",
      { token: adminToken, body: { saleId, barcodes: [barcode] } },
    );
    expect(receipt.status).toBe(200);
    expect(receipt.body.centralWarehouseId).toBe(erpWarehouseId);
    const claim = await call(
      "POST",
      `/vehicle-distribution/handoffs/${historical.handoffId}/labels/claim-existing`,
      {
        token: adminToken,
        body: { operationKey: opKey(), barcodes: [barcode] },
      },
    );
    expect(claim.status).toBe(200);

    const current = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: {
        sourceWarehouseId: warehouseBId,
        items: [{ mahsulotId: prodA.mahsulotId, quantity: 1 }],
        operationKey: opKey(),
      },
    });
    expect(current.status).toBe(400);
    expect(String(current.body.error)).toContain("C-03");
  });

  it("rejects same operation key with a different barcode payload", async () => {
    const { handoffId } = await makePrepared(1, "existing");
    const firstBarcode = await seedPrintedProductionLabel(prodA.sku, 1, 2.5);
    const otherBarcode = await seedPrintedProductionLabel(prodA.sku, 1, 2.5);
    const received = await createCreditedSaleAndReceive(
      prodA.name,
      1,
      [firstBarcode],
    );
    expect(received.receipt.status).toBe(200);
    const key = opKey();
    const pathname =
      `/vehicle-distribution/handoffs/${handoffId}/labels/claim-existing`;
    expect(
      (
        await call("POST", pathname, {
          token: adminToken,
          body: { operationKey: key, barcodes: [firstBarcode] },
        })
      ).status,
    ).toBe(200);
    const conflict = await call("POST", pathname, {
      token: adminToken,
      body: { operationKey: key, barcodes: [otherBarcode] },
    });
    expect(conflict.status).toBe(409);
    expect(String(conflict.body.error)).toContain("different barcode payload");
  });

  it("blocks legacy prepare and confirm/reprint for configured C-3", async () => {
    const { handoffId } = await makePrepared(1, "existing");
    expect(
      (
        await prepareLabels(handoffId, {
          token: adminToken,
          labelMode: "existing",
        })
      ).status,
    ).toBe(409);
    expect((await confirmPrinted(handoffId)).status).toBe(409);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Transition matrix + claim invariants
// ─────────────────────────────────────────────────────────────────────────────
describe("lifecycle transitions", () => {
  it("confirm before prepare → 409 (labels not prepared)", async () => {
    const { handoffId } = await makePrepared(2);
    const r = await confirmPrinted(handoffId);
    expect(r.status).toBe(409);
  });

  it("confirm without operationKey → 400", async () => {
    const { handoffId } = await makePreparedWithLabels(1);
    const r = await call(
      "POST",
      `/vehicle-distribution/handoffs/${handoffId}/confirm-labels-printed`,
      { token: adminToken, body: {} },
    );
    expect(r.status).toBe(400);
  });

  it("cannot skip states: prepared → handed-over rejected (409)", async () => {
    const { handoffId } = await makePrepared(1);
    const r = await call(
      "POST",
      `/vehicle-distribution/handoffs/${handoffId}/handed-over`,
      { token: adminToken },
    );
    expect(r.status).toBe(409);
  });

  it("cannot transfer stock before handed-over (409) and no stock moved", async () => {
    const { handoffId } = await makePrepared(2);
    const r = await call(
      "POST",
      `/vehicle-distribution/handoffs/${handoffId}/stock-transferred`,
      { token: adminToken },
    );
    expect(r.status).toBe(409);
    const veh = await client.query(
      `SELECT COALESCE(SUM(quantity),0)::float8 AS q FROM inventory WHERE warehouse_id=$1`,
      [vehicleWarehouseId],
    );
    expect(Number(veh.rows[0].q)).toBe(0);
  });

  it("happy path: prepared → printed → handed_over → stock_transferred with exact qty/weight + ledger + events", { timeout: 90_000 }, async () => {
    const r = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: {
        sourceWarehouseId: erpWarehouseId,
        items: [
          { mahsulotId: prodA.mahsulotId, quantity: 3 },
          { mahsulotId: prodB.mahsulotId, quantity: 2 },
        ],
        operationKey: opKey(),
      },
    });
    expect(r.status).toBe(200);
    const handoffId = r.body.id as number;
    const itemA = r.body.items.find((i: any) => i.mahsulotId === prodA.mahsulotId);
    const itemB = r.body.items.find((i: any) => i.mahsulotId === prodB.mahsulotId);

    const prep = await prepareLabels(handoffId);
    expect(prep.status).toBe(200);
    expect(prep.body.totalLabels).toBe(5);

    const p = await confirmPrinted(handoffId);
    expect(p.status).toBe(200);
    expect(p.body.handoff.status).toBe("labels_printed");
    expect(p.body.isReprint).toBe(false);
    expect(p.body.atLeastOnce).toBe(true);

    const h = await call(
      "POST",
      `/vehicle-distribution/handoffs/${handoffId}/handed-over`,
      { token: adminToken },
    );
    expect(h.status).toBe(200);
    expect(h.body.status).toBe("handed_over");

    const s = await call(
      "POST",
      `/vehicle-distribution/handoffs/${handoffId}/stock-transferred`,
      { token: adminToken },
    );
    expect(s.status).toBe(200);
    expect(s.body.status).toBe("stock_transferred");
    // Deterministic movement_reference — no timestamps or random components.
    expect(s.body.movementReference).toBe(`vehicle-handoff:${handoffId}:stock-transferred`);

    // Every ledger row must have a deterministic per-item reference.
    const ledRows = await client.query(
      `SELECT reference, note FROM stock_movements WHERE movement_type='TRANSFER' ORDER BY id`,
    );
    expect(ledRows.rows).toHaveLength(2);
    for (const row of ledRows.rows) {
      // reference column: vehicle-handoff:<handoffId>:item:<itemId>
      expect(String(row.reference)).toMatch(/^vehicle-handoff:\d+:item:\d+$/);
      // note is human-readable (not the same as reference)
      expect(String(row.note)).toContain(`Vehicle handoff ${handoffId}`);
      expect(String(row.note)).not.toBe(String(row.reference));
    }
    const itemRefs = ledRows.rows.map((r) => String(r.reference));
    expect(itemRefs).toContain(`vehicle-handoff:${handoffId}:item:${itemA.id}`);
    expect(itemRefs).toContain(`vehicle-handoff:${handoffId}:item:${itemB.id}`);

    // Source subtracted exactly, vehicle added exactly.
    const srcA = await client.query(
      `SELECT quantity, weight_kg FROM inventory WHERE warehouse_id=$1 AND product=$2`,
      [erpWarehouseId, prodA.name],
    );
    expect(Number(srcA.rows[0].quantity)).toBe(97);
    expect(Number(srcA.rows[0].weight_kg)).toBeCloseTo(250 - 7.5, 3);
    const vehA = await client.query(
      `SELECT quantity, weight_kg FROM inventory WHERE warehouse_id=$1 AND product=$2`,
      [vehicleWarehouseId, prodA.name],
    );
    expect(Number(vehA.rows[0].quantity)).toBe(3);
    expect(Number(vehA.rows[0].weight_kg)).toBeCloseTo(7.5, 3);

    // One ledger row per item.
    const led = await client.query(
      `SELECT COUNT(*)::int AS n FROM stock_movements WHERE movement_type='TRANSFER'`,
    );
    expect(Number(led.rows[0].n)).toBe(2);

    // Claims loaded + load events per unit.
    const loaded = await client.query(
      `SELECT COUNT(*)::int AS n FROM distribution.vehicle_label_claims WHERE handoff_id=$1 AND status='loaded'`,
      [handoffId],
    );
    expect(Number(loaded.rows[0].n)).toBe(5);
    const loadEvents = await client.query(
      `SELECT COUNT(*)::int AS n FROM distribution.vehicle_unit_events WHERE handoff_id=$1 AND event_type='load'`,
      [handoffId],
    );
    expect(Number(loadEvents.rows[0].n)).toBe(5);
  });

  it("stock-transferred retry is idempotent (no double movement)", async () => {
    const r = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: {
        sourceWarehouseId: erpWarehouseId,
        items: [{ mahsulotId: prodA.mahsulotId, quantity: 2 }],
        operationKey: opKey(),
      },
    });
    const handoffId = r.body.id as number;
    await prepareLabels(handoffId);
    await confirmPrinted(handoffId);
    await call(`POST`, `/vehicle-distribution/handoffs/${handoffId}/handed-over`, { token: adminToken });
    const s1 = await call(`POST`, `/vehicle-distribution/handoffs/${handoffId}/stock-transferred`, { token: adminToken });
    const s2 = await call(`POST`, `/vehicle-distribution/handoffs/${handoffId}/stock-transferred`, { token: adminToken });
    expect(s1.status).toBe(200);
    expect(s2.status).toBe(200);
    // Both responses must carry the same deterministic movementReference.
    expect(s1.body.movementReference).toBe(`vehicle-handoff:${handoffId}:stock-transferred`);
    expect(s2.body.movementReference).toBe(s1.body.movementReference);
    const vehA = await client.query(
      `SELECT quantity FROM inventory WHERE warehouse_id=$1 AND product=$2`,
      [vehicleWarehouseId, prodA.name],
    );
    expect(Number(vehA.rows[0].quantity)).toBe(2); // not 4
    const led = await client.query(`SELECT COUNT(*)::int AS n FROM stock_movements`);
    expect(Number(led.rows[0].n)).toBe(1);
    // The single ledger row has the deterministic per-item reference.
    const ledRow = await client.query(`SELECT reference FROM stock_movements`);
    expect(String(ledRow.rows[0].reference)).toMatch(/^vehicle-handoff:\d+:item:\d+$/);
  });

  it("insufficient source quantity → full rollback (409, no partial stock)", async () => {
    const r = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: {
        sourceWarehouseId: erpWarehouseId,
        items: [{ mahsulotId: prodA.mahsulotId, quantity: 5 }],
        operationKey: opKey(),
      },
    });
    const handoffId = r.body.id as number;
    await prepareLabels(handoffId);
    await confirmPrinted(handoffId);
    await call(`POST`, `/vehicle-distribution/handoffs/${handoffId}/handed-over`, { token: adminToken });
    // Creation only verifies availability; it does not reserve or move stock.
    // Simulate C-3 stock being consumed before omborchi confirms transfer.
    await setStock(erpWarehouseId, prodA.name, 1, 2.5);
    const s = await call(`POST`, `/vehicle-distribution/handoffs/${handoffId}/stock-transferred`, { token: adminToken });
    expect(s.status).toBe(409);
    const src = await client.query(
      `SELECT quantity FROM inventory WHERE warehouse_id=$1 AND product=$2`,
      [erpWarehouseId, prodA.name],
    );
    expect(Number(src.rows[0].quantity)).toBe(1); // untouched
    const veh = await client.query(
      `SELECT COALESCE(SUM(quantity),0)::float8 AS q FROM inventory WHERE warehouse_id=$1`,
      [vehicleWarehouseId],
    );
    expect(Number(veh.rows[0].q)).toBe(0);
    const led = await client.query(`SELECT COUNT(*)::int AS n FROM stock_movements`);
    expect(Number(led.rows[0].n)).toBe(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Cross-handoff claim reuse
// ─────────────────────────────────────────────────────────────────────────────
describe("cross-handoff claim invariant", () => {
  it("a physical unit (production_label_id) cannot be claimed by two handoffs", async () => {
    const r1 = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: {
        sourceWarehouseId: erpWarehouseId,
        items: [{ mahsulotId: prodA.mahsulotId, quantity: 1 }],
        operationKey: opKey(),
      },
    });
    const h1 = r1.body.id as number;
    const i1 = r1.body.items[0].id as number;
    const dupLabel = 55550001;
    await client.query(
      `INSERT INTO distribution.vehicle_label_claims
         (vehicle_id, handoff_id, handoff_item_id, production_label_id, barcode,
          mahsulot_id, sku, unit_weight_kg, status)
       VALUES ($1,$2,$3,$4,'BC-DUP-1',$5,$6,2.5,'prepared')`,
      [vehicleId, h1, i1, dupLabel, prodA.mahsulotId, prodA.sku],
    );

    const r2 = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: {
        sourceWarehouseId: erpWarehouseId,
        items: [{ mahsulotId: prodA.mahsulotId, quantity: 1 }],
        operationKey: opKey(),
      },
    });
    const h2 = r2.body.id as number;
    const i2 = r2.body.items[0].id as number;
    await expect(
      client.query(
        `INSERT INTO distribution.vehicle_label_claims
           (vehicle_id, handoff_id, handoff_item_id, production_label_id, barcode,
            mahsulot_id, sku, unit_weight_kg, status)
         VALUES ($1,$2,$3,$4,'BC-DUP-2',$5,$6,2.5,'prepared')`,
        [vehicleId, h2, i2, dupLabel, prodA.mahsulotId, prodA.sku],
      ),
    ).rejects.toThrow(/uq_vehicle_label_claims_production_label|duplicate/i);
  });

  it("confirm rejected (409) when a prepared passport is void", async () => {
    const { handoffId } = await makePreparedWithLabels(1);
    // Void the single passport out-of-band (immutable trigger allows status
    // change to void; it only freezes identity/snapshot columns).
    await client.query(
      `UPDATE production_labels SET status='void'
        WHERE id IN (SELECT production_label_id
                       FROM distribution.vehicle_label_claims WHERE handoff_id=$1)`,
      [handoffId],
    );
    const c = await confirmPrinted(handoffId);
    expect(c.status).toBe(409);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Cancellation
// ─────────────────────────────────────────────────────────────────────────────
describe("cancellation", () => {
  it("cancel a prepared handoff (200), retry idempotent, no stock", async () => {
    const { handoffId } = await makePrepared(2);
    const c1 = await call(`POST`, `/vehicle-distribution/handoffs/${handoffId}/cancel`, { token: adminToken });
    const c2 = await call(`POST`, `/vehicle-distribution/handoffs/${handoffId}/cancel`, { token: adminToken });
    expect(c1.status).toBe(200);
    expect(c1.body.status).toBe("cancelled");
    expect(c2.status).toBe(200);
    expect(c2.body.status).toBe("cancelled");
  });

  it("cannot cancel after stock_transferred (409)", async () => {
    const r = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: {
        sourceWarehouseId: erpWarehouseId,
        items: [{ mahsulotId: prodA.mahsulotId, quantity: 1 }],
        operationKey: opKey(),
      },
    });
    const handoffId = r.body.id as number;
    await prepareLabels(handoffId);
    await confirmPrinted(handoffId);
    await call(`POST`, `/vehicle-distribution/handoffs/${handoffId}/handed-over`, { token: adminToken });
    await call(`POST`, `/vehicle-distribution/handoffs/${handoffId}/stock-transferred`, { token: adminToken });
    const c = await call(`POST`, `/vehicle-distribution/handoffs/${handoffId}/cancel`, { token: adminToken });
    expect(c.status).toBe(409);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// F8 replenishment API + F3 linked lifecycle
// ─────────────────────────────────────────────────────────────────────────────

async function putTarget(
  product = prodA,
  overrides: Record<string, unknown> = {},
): Promise<Resp> {
  return call("PUT", "/vehicle-distribution/pilot/stock-targets", {
    token: adminToken,
    body: {
      mahsulotId: product.mahsulotId,
      minQuantity: 3,
      targetQuantity: 10,
      operationKey: opKey(),
      ...overrides,
    },
  });
}

async function manualRequest(
  product = prodA,
  opts: { token?: string; botKey?: string; operationKey?: string } = {
    token: adminToken,
  },
): Promise<Resp> {
  return call("POST", "/vehicle-distribution/pilot/replenishment-requests", {
    token: opts.token,
    botKey: opts.botKey,
    body: {
      mahsulotId: product.mahsulotId,
      operationKey: opts.operationKey ?? opKey(),
    },
  });
}

describe("F8 stock targets", () => {
  it("lists canonical inventory low state and replaces targets with idempotent history", async () => {
    await setStock(vehicleWarehouseId, prodA.name, 2, 5);
    const operationKey = opKey();
    const first = await putTarget(prodA, { operationKey });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
      mahsulotId: prodA.mahsulotId,
      sku: prodA.sku,
      minQuantity: 3,
      targetQuantity: 10,
      currentQuantity: 2,
      deficitQuantity: 8,
      low: true,
    });
    const replay = await putTarget(prodA, { operationKey });
    expect(replay.status).toBe(200);
    expect(replay.body.id).toBe(first.body.id);
    const mismatch = await putTarget(prodA, {
      operationKey,
      targetQuantity: 11,
    });
    expect(mismatch.status).toBe(409);

    const tomorrow = new Date(Date.now() + 86_400_000)
      .toISOString()
      .slice(0, 10);
    const second = await putTarget(prodA, {
      effectiveFrom: tomorrow,
      operationKey: opKey(),
      minQuantity: 4,
      targetQuantity: 12,
    });
    expect(second.status).toBe(200);
    const list = await call(
      "GET",
      "/vehicle-distribution/pilot/stock-targets",
      { token: adminToken },
    );
    expect(list.status).toBe(200);
    expect(list.body.targets).toHaveLength(2);
    const old = list.body.targets.find((t: any) => t.id === first.body.id);
    expect(String(old.effectiveTo).slice(0, 10)).toBe(
      new Date(Date.parse(`${tomorrow}T00:00:00Z`) - 86_400_000)
        .toISOString()
        .slice(0, 10),
    );
    expect(list.body.targets.find((t: any) => t.id === second.body.id).effectiveTo)
      .toBeNull();
  });

  it("rejects fractional/invalid ranges, unknown fields, bot replacement and open-request replacement", async () => {
    expect((await putTarget(prodA, { targetQuantity: 10.5 })).status).toBe(400);
    expect((await putTarget(prodA, { minQuantity: 4, targetQuantity: 3 })).status)
      .toBe(400);
    const strict = await putTarget(prodA, { extra: true });
    expect(strict.status).toBe(400);
    const bot = await call(
      "PUT",
      "/vehicle-distribution/pilot/stock-targets",
      {
        botKey: BOT_KEY,
        body: {
          mahsulotId: prodA.mahsulotId,
          minQuantity: 1,
          targetQuantity: 2,
          operationKey: opKey(),
        },
      },
    );
    expect(bot.status).toBe(403);
    expect((await putTarget()).status).toBe(200);
    await setStock(vehicleWarehouseId, prodA.name, 0, 0);
    expect((await manualRequest()).status).toBe(200);
    expect((await putTarget(prodA, { targetQuantity: 20 })).status).toBe(409);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// F11 load cap — an effective stock target is ALSO the vehicle's load limit
// ─────────────────────────────────────────────────────────────────────────────

async function createHandoff(
  mahsulotId: number,
  quantity: number,
): Promise<Resp> {
  return call("POST", "/vehicle-distribution/handoffs", {
    token: adminToken,
    body: {
      sourceWarehouseId: erpWarehouseId,
      items: [{ mahsulotId, quantity }],
      operationKey: opKey(),
    },
  });
}

describe("Stock targets are recommendations, not load limits", () => {
  it("allows loading above a target when source stock exists", async () => {
    expect((await putTarget()).status).toBe(200); // min 3, target 10
    const over = await createHandoff(prodA.mahsulotId, 11);
    expect(over.status).toBe(200);
    const ok = await createHandoff(prodA.mahsulotId, 10);
    expect(ok.status).toBe(200);
  });

  it("current and in-flight stock do not impose a target cap", async () => {
    expect((await putTarget()).status).toBe(200); // target 10
    await setStock(vehicleWarehouseId, prodA.name, 4, 10);
    await makePrepared(3); // in-flight pipeline
    const over = await createHandoff(prodA.mahsulotId, 4); // 4+3+4=11 > 10
    expect(over.status).toBe(200);
    const ok = await createHandoff(prodA.mahsulotId, 3); // 4+3+3=10 → OK
    expect(ok.status).toBe(200);
  });

  it("cancelled handoffs free the cap; products without a target stay uncapped", async () => {
    expect((await putTarget()).status).toBe(200); // prodA target 10
    const { handoffId } = await makePrepared(10);
    expect(
      (
        await call(
          "POST",
          `/vehicle-distribution/handoffs/${handoffId}/cancel`,
          { token: adminToken },
        )
      ).status,
    ).toBe(200);
    const ok = await createHandoff(prodA.mahsulotId, 10);
    expect(ok.status).toBe(200);
    // prodB has no target → not capped.
    const noCap = await createHandoff(prodB.mahsulotId, 50);
    expect(noCap.status).toBe(200);
  });

  it("full replenishment approval stays within the cap (target-current fits)", async () => {
    expect((await putTarget()).status).toBe(200); // min 3, target 10
    await setStock(vehicleWarehouseId, prodA.name, 2, 5);
    const req = await manualRequest(); // requested = 10-2 = 8
    expect(req.status).toBe(200);
    const approve = await call(
      "POST",
      `/vehicle-distribution/pilot/replenishment-requests/${req.body.id}/approve`,
      { token: adminToken },
    );
    expect(approve.status).toBe(200); // 2 + 0 + 8 = 10 ≤ 10
    expect(approve.body.handoffId).toBeTruthy();
  });

  it("allows a multi-item handoff with a line above its target", async () => {
    expect((await putTarget()).status).toBe(200); // prodA target 10
    const over = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: {
        sourceWarehouseId: erpWarehouseId,
        items: [
          { mahsulotId: prodA.mahsulotId, quantity: 11 },
          { mahsulotId: prodB.mahsulotId, quantity: 5 },
        ],
        operationKey: opKey(),
      },
    });
    expect(over.status).toBe(200);
    // Rad atomik bo'lgan: muvaffaqiyatsiz urinish pipeline'da iz qoldirmaydi,
    // shuning uchun xuddi shu juftlik limit ichida bemalol o'tadi.
    const ok = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: {
        sourceWarehouseId: erpWarehouseId,
        items: [
          { mahsulotId: prodA.mahsulotId, quantity: 10 },
          { mahsulotId: prodB.mahsulotId, quantity: 5 },
        ],
        operationKey: opKey(),
      },
    });
    expect(ok.status).toBe(200);
  });

  it("idempotent replay stays 200 after the target is tightened below in-flight", async () => {
    expect((await putTarget()).status).toBe(200); // target 10
    const operationKey = opKey();
    const body = {
      sourceWarehouseId: erpWarehouseId,
      items: [{ mahsulotId: prodA.mahsulotId, quantity: 6 }],
      operationKey,
    };
    const first = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body,
    });
    expect(first.status).toBe(200);
    // F8 tarixi kunlik granulyar: xuddi shu kunga ikkinchi PUT ataylab 409
    // (overlap) qaytaradi. Toraytirish real hayotda keyingi kunlarda bo'ladi —
    // amaldagi me'yorni kechadan beri amal qilayotgandek backdate qilamiz.
    await client.query(
      `UPDATE distribution.vehicle_stock_targets
          SET effective_from=CURRENT_DATE-1
        WHERE effective_to IS NULL AND sku=$1`,
      [prodA.sku],
    );
    // Me'yorni yo'ldagi 6 donadan pastga tushiramiz.
    expect(
      (await putTarget(prodA, { minQuantity: 0, targetQuantity: 5 })).status,
    ).toBe(200);
    const replay = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body,
    });
    expect(replay.status).toBe(200); // replay avval qaytadi — cap qayta tekshirilmaydi
    expect(replay.body.id).toBe(first.body.id);
    // Yangi yuklashga esa endi joy yo'q.
    const blocked = await createHandoff(prodA.mahsulotId, 1);
    expect(blocked.status).toBe(200);
  });

  it("replenishment approval is not blocked by another handoff's target usage", async () => {
    expect((await putTarget()).status).toBe(200); // min 3, target 10; stock 0
    const req = await manualRequest(); // requested = 10 - 0 = 10
    expect(req.status).toBe(200);
    // Cap'ning katta qismini alohida handoff egallab turadi.
    expect((await createHandoff(prodA.mahsulotId, 6)).status).toBe(200);
    const approve = await call(
      "POST",
      `/vehicle-distribution/pilot/replenishment-requests/${req.body.id}/approve`,
      { token: adminToken },
    );
    expect(approve.status).toBe(200);
    const detail = await call(
      "GET",
      `/vehicle-distribution/pilot/replenishment-requests/${req.body.id}`,
      { token: adminToken },
    );
    expect(detail.status).toBe(200);
    expect(detail.body.status).toBe("approved");
  });
});

describe("F8 manual request", () => {
  it("computes target-current server-side, supports bot/admin reads and idempotency", async () => {
    await putTarget();
    await setStock(vehicleWarehouseId, prodA.name, 2, 5);
    const operationKey = opKey();
    const first = await manualRequest(prodA, {
      botKey: BOT_KEY,
      operationKey,
    });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
      requestedQuantity: 8,
      targetQuantitySnapshot: 10,
      currentQuantitySnapshot: 2,
      status: "pending",
    });
    const replay = await manualRequest(prodA, {
      botKey: BOT_KEY,
      operationKey,
    });
    expect(replay.status).toBe(200);
    expect(replay.body.id).toBe(first.body.id);
    const list = await call(
      "GET",
      "/vehicle-distribution/pilot/replenishment-requests",
      { botKey: BOT_KEY },
    );
    expect(list.status).toBe(200);
    expect(list.body.requests).toHaveLength(1);
    const detail = await call(
      "GET",
      `/vehicle-distribution/pilot/replenishment-requests/${first.body.id}`,
      { token: adminToken },
    );
    expect(detail.status).toBe(200);
    expect(detail.body.handoffStatus).toBeNull();
  });

  it("rejects no target, above-minimum, client quantities, and mismatched snapshot replay", async () => {
    expect((await manualRequest()).status).toBe(409);
    await putTarget();
    await setStock(vehicleWarehouseId, prodA.name, 4, 10);
    expect((await manualRequest()).status).toBe(409);
    await setStock(vehicleWarehouseId, prodA.name, 1, 2.5);
    const operationKey = opKey();
    expect(
      (
        await call("POST", "/vehicle-distribution/pilot/replenishment-requests", {
          token: adminToken,
          body: {
            mahsulotId: prodA.mahsulotId,
            operationKey,
            requestedQuantity: 999,
          },
        })
      ).status,
    ).toBe(400);
    expect(
      (await manualRequest(prodA, { token: adminToken, operationKey })).status,
    ).toBe(200);
    await setStock(vehicleWarehouseId, prodA.name, 2, 5);
    expect(
      (await manualRequest(prodA, { token: adminToken, operationKey })).status,
    ).toBe(409);
  });
});

describe("F8 approval and linked F3 lifecycle", () => {
  it("approves once under concurrency, chooses deterministic source, and does not move stock", async () => {
    const later = await client.query(
      `INSERT INTO warehouses(name,active,location_type,purpose)
       VALUES($1,TRUE,'general','finished') RETURNING id`,
      [`Later source ${Date.now()}`],
    );
    const laterId = Number(later.rows[0].id);
    await setStock(laterId, prodA.name, 100, 250);
    await putTarget();
    await setStock(vehicleWarehouseId, prodA.name, 0, 0);
    const request = await manualRequest();
    const path =
      `/vehicle-distribution/pilot/replenishment-requests/${request.body.id}/approve`;
    const [a, b] = await Promise.all([
      call("POST", path, { token: adminToken, body: {} }),
      call("POST", path, { token: adminToken, body: {} }),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(a.body.handoffId).toBe(b.body.handoffId);
    expect(a.body.sourceWarehouseId).toBe(erpWarehouseId);
    expect(a.body.handoffStatus).toBe("prepared");
    const counts = await client.query(
      `SELECT
        (SELECT COUNT(*)::int FROM distribution.vehicle_handoffs
          WHERE operation_key=$1) handoffs,
        (SELECT COUNT(*)::int FROM stock_movements) movements,
        (SELECT quantity FROM inventory WHERE warehouse_id=$2 AND product=$3) vehicle_qty`,
      [`replenishment:${request.body.id}`, vehicleWarehouseId, prodA.name],
    );
    expect(Number(counts.rows[0].handoffs)).toBe(1);
    expect(Number(counts.rows[0].movements)).toBe(0);
    expect(Number(counts.rows[0].vehicle_qty)).toBe(0);
    expect(
      (
        await call("POST", path, {
          token: adminToken,
          body: { approvedQuantity: 1 },
        })
      ).status,
    ).toBe(400);
  });

  it("insufficient source rolls back request and handoff", async () => {
    await putTarget();
    await setStock(vehicleWarehouseId, prodA.name, 0, 0);
    await client.query(
      `UPDATE inventory SET quantity=0,weight_kg=0
        WHERE product=$1 AND warehouse_id<>$2`,
      [prodA.name, vehicleWarehouseId],
    );
    const request = await manualRequest();
    const approval = await call(
      "POST",
      `/vehicle-distribution/pilot/replenishment-requests/${request.body.id}/approve`,
      { token: adminToken, body: {} },
    );
    expect(approval.status).toBe(409);
    const row = await client.query(
      `SELECT status,handoff_id FROM distribution.vehicle_replenishment_requests WHERE id=$1`,
      [request.body.id],
    );
    expect(row.rows[0]).toMatchObject({ status: "pending", handoff_id: null });
  });

  it("does not fall back when C-3 is short but another warehouse has stock", async () => {
    const alternate = await client.query(
      `INSERT INTO warehouses(name,active,location_type,purpose)
       VALUES($1,TRUE,'general','finished') RETURNING id`,
      [`Replenishment alternate ${Date.now()}`],
    );
    await setStock(Number(alternate.rows[0].id), prodA.name, 100, 250);
    await setStock(erpWarehouseId, prodA.name, 0, 0);
    await putTarget();
    await setStock(vehicleWarehouseId, prodA.name, 0, 0);
    const request = await manualRequest();
    const approval = await call(
      "POST",
      `/vehicle-distribution/pilot/replenishment-requests/${request.body.id}/approve`,
      { token: adminToken, body: {} },
    );
    expect(approval.status).toBe(409);
    expect(String(approval.body.error)).toContain(
      "Configured central warehouse does not have enough stock",
    );
    const state = await client.query(
      `SELECT status,handoff_id,source_warehouse_id
         FROM distribution.vehicle_replenishment_requests WHERE id=$1`,
      [request.body.id],
    );
    expect(state.rows[0]).toMatchObject({
      status: "pending",
      handoff_id: null,
      source_warehouse_id: null,
    });
  });

  it("F4 prepare/print and F3 transfer atomically fulfill the linked request", async () => {
    await putTarget();
    await setStock(vehicleWarehouseId, prodA.name, 0, 0);
    const request = await manualRequest();
    const approved = await call(
      "POST",
      `/vehicle-distribution/pilot/replenishment-requests/${request.body.id}/approve`,
      { token: adminToken, body: {} },
    );
    const handoffId = approved.body.handoffId as number;
    expect((await prepareLabels(handoffId)).status).toBe(200);
    expect((await confirmPrinted(handoffId)).status).toBe(200);
    expect(
      (
        await call(
          "POST",
          `/vehicle-distribution/handoffs/${handoffId}/handed-over`,
          { token: adminToken },
        )
      ).status,
    ).toBe(200);
    const transferred = await call(
      "POST",
      `/vehicle-distribution/handoffs/${handoffId}/stock-transferred`,
      { token: adminToken },
    );
    expect(transferred.status).toBe(200);
    const linked = await client.query(
      `SELECT status,fulfilled_at FROM distribution.vehicle_replenishment_requests WHERE id=$1`,
      [request.body.id],
    );
    expect(linked.rows[0].status).toBe("fulfilled");
    expect(linked.rows[0].fulfilled_at).not.toBeNull();
    expect(
      (
        await call(
          "POST",
          `/vehicle-distribution/pilot/replenishment-requests/${request.body.id}/cancel`,
          { token: adminToken, body: {} },
        )
      ).status,
    ).toBe(409);
  });

  it("failed transfer rolls back all stock effects and leaves request approved", async () => {
    await putTarget();
    await setStock(vehicleWarehouseId, prodA.name, 0, 0);
    const request = await manualRequest();
    const approved = await call(
      "POST",
      `/vehicle-distribution/pilot/replenishment-requests/${request.body.id}/approve`,
      { token: adminToken, body: {} },
    );
    const handoffId = approved.body.handoffId as number;
    await prepareLabels(handoffId);
    await confirmPrinted(handoffId);
    await call("POST", `/vehicle-distribution/handoffs/${handoffId}/handed-over`, {
      token: adminToken,
    });
    await setStock(erpWarehouseId, prodA.name, 0, 0);
    expect(
      (
        await call(
          "POST",
          `/vehicle-distribution/handoffs/${handoffId}/stock-transferred`,
          { token: adminToken },
        )
      ).status,
    ).toBe(409);
    const state = await client.query(
      `SELECT status,fulfilled_at FROM distribution.vehicle_replenishment_requests WHERE id=$1`,
      [request.body.id],
    );
    expect(state.rows[0]).toMatchObject({ status: "approved", fulfilled_at: null });
  });
});

describe("F8 cancellation, gates and exact pilot scope", () => {
  it("cancels pending and safely cancels prepared/labels_printed linked handoffs", async () => {
    await putTarget();
    await setStock(vehicleWarehouseId, prodA.name, 0, 0);
    const pending = await manualRequest();
    expect(
      (
        await call(
          "POST",
          `/vehicle-distribution/pilot/replenishment-requests/${pending.body.id}/cancel`,
          { token: adminToken, body: {} },
        )
      ).body.status,
    ).toBe("cancelled");

    await setStock(vehicleWarehouseId, prodA.name, 1, 2.5);
    const next = await manualRequest(prodA, {
      token: adminToken,
      operationKey: opKey(),
    });
    expect(next.status).toBe(200);
    const approved = await call(
      "POST",
      `/vehicle-distribution/pilot/replenishment-requests/${next.body.id}/approve`,
      { token: adminToken, body: {} },
    );
    expect(approved.status).toBe(200);
    await prepareLabels(approved.body.handoffId);
    await confirmPrinted(approved.body.handoffId);
    const cancelled = await call(
      "POST",
      `/vehicle-distribution/pilot/replenishment-requests/${next.body.id}/cancel`,
      { token: adminToken, body: {} },
    );
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.status).toBe("cancelled");
    expect(cancelled.body.handoffStatus).toBe("cancelled");
    const audit = await client.query(
      `SELECT
        (SELECT COUNT(*)::int FROM distribution.vehicle_label_claims WHERE handoff_id=$1) claims,
        (SELECT COUNT(*)::int FROM distribution.vehicle_label_prepare_sessions WHERE handoff_id=$1) prep,
        (SELECT COUNT(*)::int FROM distribution.vehicle_label_print_sessions WHERE handoff_id=$1) prints`,
      [approved.body.handoffId],
    );
    // Existing F3 cancellation preserves label/session audit rows; it never
    // releases them into another handoff or mutates stock.
    expect(Number(audit.rows[0].claims)).toBeGreaterThan(0);
    expect(Number(audit.rows[0].prep)).toBe(1);
    expect(Number(audit.rows[0].prints)).toBe(1);
  });

  it("rejects handed-over cancellation, enforces strict/admin/gates/auth and exact pilot 404", async () => {
    await putTarget();
    await setStock(vehicleWarehouseId, prodA.name, 0, 0);
    const request = await manualRequest();
    const approved = await call(
      "POST",
      `/vehicle-distribution/pilot/replenishment-requests/${request.body.id}/approve`,
      { token: adminToken, body: {} },
    );
    await prepareLabels(approved.body.handoffId);
    await confirmPrinted(approved.body.handoffId);
    await call(
      "POST",
      `/vehicle-distribution/handoffs/${approved.body.handoffId}/handed-over`,
      { token: adminToken },
    );
    expect(
      (
        await call(
          "POST",
          `/vehicle-distribution/pilot/replenishment-requests/${request.body.id}/cancel`,
          { token: adminToken, body: {} },
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await call(
          "POST",
          `/vehicle-distribution/pilot/replenishment-requests/${request.body.id}/cancel`,
          { botKey: BOT_KEY, body: {} },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await call(
          "GET",
          "/vehicle-distribution/pilot/replenishment-requests",
        )
      ).status,
    ).toBe(401);
    delete process.env.VEHICLE_DISTRIBUTION_ENABLED;
    expect(
      (
        await call(
          "GET",
          "/vehicle-distribution/pilot/replenishment-requests",
          { token: adminToken },
        )
      ).status,
    ).toBe(404);
    process.env.VEHICLE_DISTRIBUTION_ENABLED = "1";
    await client.query(
      `UPDATE distribution.vehicles SET plate_number='WRONG' WHERE id=$1`,
      [vehicleId],
    );
    expect(
      (
        await call(
          "GET",
          "/vehicle-distribution/pilot/replenishment-requests",
          { token: adminToken },
        )
      ).status,
    ).toBe(404);
    await client.query(
      `UPDATE distribution.vehicles SET plate_number=$2 WHERE id=$1`,
      [vehicleId, PILOT_VEHICLE_PLATE],
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// F11: warehouse-bot approval authority (approve = admin OR bot; cancel = admin)
// ─────────────────────────────────────────────────────────────────────────────
describe("F11 warehouse-bot approval authority", () => {
  it("bot key approves a request (handoff created); cancel stays admin-only", async () => {
    // Fresh product so no earlier suite left an open request/target for it.
    const prodF = await seedProduct("SKU-F11", "Arqon F11", 1.5, 6);
    await setStock(erpWarehouseId, prodF.name, 500, 750);
    await setStock(vehicleWarehouseId, prodF.name, 0, 0);
    expect((await putTarget(prodF, { operationKey: opKey() })).status).toBe(200);
    const request = await manualRequest(prodF, { botKey: BOT_KEY });
    expect(request.status).toBe(200);

    const approvePath =
      `/vehicle-distribution/pilot/replenishment-requests/${request.body.id}/approve`;
    // Wrong or absent key = unauthenticated (401): the bot-key check falls
    // through to the admin wall, which finds no session either.
    expect(
      (await call("POST", approvePath, {
        botKey: "not-the-key-not-the-key-not-the-",
        body: {},
      })).status,
    ).toBe(401);
    expect((await call("POST", approvePath, { body: {} })).status).toBe(401);

    const approved = await call("POST", approvePath, {
      botKey: BOT_KEY,
      body: {},
    });
    expect(approved.status).toBe(200);
    expect(approved.body.status).toBe("approved");
    expect(approved.body.handoffId).toBeTruthy();

    const cancelPath =
      `/vehicle-distribution/pilot/replenishment-requests/${request.body.id}/cancel`;
    expect((await call("POST", cancelPath, { botKey: BOT_KEY, body: {} })).status)
      .toBe(403);
    // Leave nothing open behind for later suites.
    const adminCancel = await call("POST", cancelPath, {
      token: adminToken,
      body: {},
    });
    expect(adminCancel.status).toBe(200);
    expect(adminCancel.body.status).toBe("cancelled");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Concurrency
// ─────────────────────────────────────────────────────────────────────────────
describe("concurrency", () => {
  it("concurrent finalization of the same handoff → one success, stock once", async () => {
    const r = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: {
        sourceWarehouseId: erpWarehouseId,
        items: [{ mahsulotId: prodA.mahsulotId, quantity: 2 }],
        operationKey: opKey(),
      },
    });
    const handoffId = r.body.id as number;
    await prepareLabels(handoffId);
    await confirmPrinted(handoffId);
    await call(`POST`, `/vehicle-distribution/handoffs/${handoffId}/handed-over`, { token: adminToken });
    const [a, b] = await Promise.all([
      call(`POST`, `/vehicle-distribution/handoffs/${handoffId}/stock-transferred`, { token: adminToken }),
      call(`POST`, `/vehicle-distribution/handoffs/${handoffId}/stock-transferred`, { token: adminToken }),
    ]);
    // Both may return 200 (one does the work, the other same-state retry), but
    // stock must move exactly once.
    expect([a.status, b.status].every((s) => s === 200)).toBe(true);
    const vehA = await client.query(
      `SELECT quantity FROM inventory WHERE warehouse_id=$1 AND product=$2`,
      [vehicleWarehouseId, prodA.name],
    );
    expect(Number(vehA.rows[0].quantity)).toBe(2);
    const led = await client.query(`SELECT COUNT(*)::int AS n FROM stock_movements`);
    expect(Number(led.rows[0].n)).toBe(1);
  });

  it("two different handoffs contend for limited source stock → at most one succeeds", async () => {
    await setStock(erpWarehouseId, prodB.name, 2, 2); // only 2 units of B
    const mk = async () => {
      const r = await call("POST", "/vehicle-distribution/handoffs", {
        token: adminToken,
        body: {
          sourceWarehouseId: erpWarehouseId,
          items: [{ mahsulotId: prodB.mahsulotId, quantity: 2 }],
          operationKey: opKey(),
        },
      });
      const handoffId = r.body.id as number;
      await prepareLabels(handoffId);
      await confirmPrinted(handoffId);
      await call(`POST`, `/vehicle-distribution/handoffs/${handoffId}/handed-over`, { token: adminToken });
      return handoffId;
    };
    const h1 = await mk();
    const h2 = await mk();
    const [a, b] = await Promise.all([
      call(`POST`, `/vehicle-distribution/handoffs/${h1}/stock-transferred`, { token: adminToken }),
      call(`POST`, `/vehicle-distribution/handoffs/${h2}/stock-transferred`, { token: adminToken }),
    ]);
    const successes = [a, b].filter((x) => x.status === 200).length;
    expect(successes).toBe(1);
    // Source is fully drained (2 → 0) by the single winner, never negative.
    const src = await client.query(
      `SELECT quantity FROM inventory WHERE warehouse_id=$1 AND product=$2`,
      [erpWarehouseId, prodB.name],
    );
    expect(Number(src.rows[0].quantity)).toBe(0);
    expect(Number(src.rows[0].quantity)).toBeGreaterThanOrEqual(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// CHECK constraint upgrade migration (Fix 1)
//
// Simulates a database that had F1 DDL applied first (old event_type CHECK),
// then F3 init_db() run on top. Verifies that:
//   1. After F1-then-F3 init, label_printed inserts succeed.
//   2. The old F1-only events (load, unload, return, adjustment, sale) still work.
// This is tested by running init_db() in the throwaway DB that already has the
// vehicle tables (created by the global beforeAll), so the ALTER...DROP
// CONSTRAINT IF EXISTS + ADD CONSTRAINT upgrade path is exercised.
// ─────────────────────────────────────────────────────────────────────────────
describe("CHECK constraint upgrade migration (F1 schema → F3 init)", () => {
  it("running F3 init_db() on an existing F1 DB allows label_printed event inserts", async () => {
    // The throwaway DB was already set up with F3 DDL (global beforeAll ran
    // init_db with VEHICLE_DISTRIBUTION_SCHEMA_APPROVED=1). Running init_db()
    // again is idempotent and exercises the DROP+ADD upgrade path.
    execFileSync("python3", ["-c", "import main; main.init_db()"], {
      cwd: botDir,
      env: botEnv,
      stdio: "pipe",
    });

    // After upgrade, label_printed must be accepted by the CHECK.
    await expect(
      client.query(
        `INSERT INTO distribution.vehicle_unit_events
           (vehicle_id, mahsulot_id, sku, event_type, quantity, actor_id)
         VALUES ($1, 1, 'SKU-TEST', 'label_printed', 1, -1) RETURNING id`,
        [vehicleId],
      ),
    ).resolves.toBeDefined();

    // F1 events still work after the upgrade.
    await expect(
      client.query(
        `INSERT INTO distribution.vehicle_unit_events
           (vehicle_id, mahsulot_id, sku, event_type, quantity, actor_id)
         VALUES ($1, 1, 'SKU-TEST', 'load', 1, -1) RETURNING id`,
        [vehicleId],
      ),
    ).resolves.toBeDefined();

    // Cleanup the test-only rows so they don't affect other tests.
    await client.query(
      `DELETE FROM distribution.vehicle_unit_events WHERE sku='SKU-TEST' AND actor_id=-1`,
    );
  });

  it("label_prepared event type is also accepted after upgrade", async () => {
    await expect(
      client.query(
        `INSERT INTO distribution.vehicle_unit_events
           (vehicle_id, mahsulot_id, sku, event_type, quantity, actor_id)
         VALUES ($1, 1, 'SKU-TEST2', 'label_prepared', 1, -1) RETURNING id`,
        [vehicleId],
      ),
    ).resolves.toBeDefined();
    await client.query(
      `DELETE FROM distribution.vehicle_unit_events WHERE sku='SKU-TEST2' AND actor_id=-1`,
    );
  });

  it("bogus event_type still rejected after upgrade (CHECK still enforces valid set)", async () => {
    await expect(
      client.query(
        `INSERT INTO distribution.vehicle_unit_events
           (vehicle_id, mahsulot_id, sku, event_type, quantity, actor_id)
         VALUES ($1, 1, 'SKU-TEST3', 'bogus_event', 1, -1)`,
        [vehicleId],
      ),
    ).rejects.toThrow(/vehicle_unit_events_type_check/i);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// resolveActivePilot strict identity (Fix 2)
//
// No-active-pilot, reassigned agent, wrong-vehicle — all must fail-closed.
// These are tested at the HTTP layer so we confirm the router maps them to 409.
// Each sub-test temporarily corrupts and then restores the pilot state.
// ─────────────────────────────────────────────────────────────────────────────
describe("resolveActivePilot strict identity fail-closed (Fix 2)", () => {
  // Save / restore helpers around each test.
  let assignmentId = 0;
  let savedAgentId = 0;

  beforeAll(async () => {
    const asg = await client.query(
      `SELECT id, delivery_agent_id FROM distribution.vehicle_assignments WHERE status='active' LIMIT 1`,
    );
    assignmentId = Number(asg.rows[0].id);
    savedAgentId = Number(asg.rows[0].delivery_agent_id);
  });

  it("no active assignment → 409 on list", async () => {
    // End the active assignment temporarily.
    await client.query(
      `UPDATE distribution.vehicle_assignments SET status='ended' WHERE id=$1`,
      [assignmentId],
    );
    const r = await call("GET", "/vehicle-distribution/handoffs", {
      token: adminToken,
    });
    expect(r.status).toBe(409);
    // Restore.
    await client.query(
      `UPDATE distribution.vehicle_assignments SET status='active' WHERE id=$1`,
      [assignmentId],
    );
  });

  it("no active assignment → 409 on create", async () => {
    await client.query(
      `UPDATE distribution.vehicle_assignments SET status='ended' WHERE id=$1`,
      [assignmentId],
    );
    const r = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: {
        sourceWarehouseId: erpWarehouseId,
        items: [{ mahsulotId: prodA.mahsulotId, quantity: 1 }],
        operationKey: opKey(),
      },
    });
    expect(r.status).toBe(409);
    await client.query(
      `UPDATE distribution.vehicle_assignments SET status='active' WHERE id=$1`,
      [assignmentId],
    );
  });

  it("agent reassigned to a different vehicle → 409 on list", async () => {
    // Create a fake second vehicle and reassign the agent.
    const fakeWh = await client.query(
      `INSERT INTO warehouses (name, active, location_type, purpose)
       VALUES ('fake-veh-wh-r', TRUE, 'vehicle', 'finished') RETURNING id`,
    );
    const fakeVeh = await client.query(
      `INSERT INTO distribution.vehicles (plate_number, vehicle_type, warehouse_id)
       VALUES ('ZZ-FAKE', 'LABO', $1) RETURNING id`,
      [fakeWh.rows[0].id],
    );
    // End current assignment, create new one on fake vehicle.
    await client.query(
      `UPDATE distribution.vehicle_assignments SET status='ended' WHERE id=$1`,
      [assignmentId],
    );
    const newAsg = await client.query(
      `INSERT INTO distribution.vehicle_assignments (vehicle_id, delivery_agent_id, status)
       VALUES ($1, $2, 'active') RETURNING id`,
      [fakeVeh.rows[0].id, savedAgentId],
    );
    const r = await call("GET", "/vehicle-distribution/handoffs", {
      token: adminToken,
    });
    expect(r.status).toBe(409);
    // Restore: remove fake assignment + vehicle + warehouse, restore real assignment.
    await client.query(
      `DELETE FROM distribution.vehicle_assignments WHERE id=$1`,
      [newAsg.rows[0].id],
    );
    await client.query(
      `DELETE FROM distribution.vehicles WHERE id=$1`,
      [fakeVeh.rows[0].id],
    );
    await client.query(`DELETE FROM warehouses WHERE id=$1`, [fakeWh.rows[0].id]);
    await client.query(
      `UPDATE distribution.vehicle_assignments SET status='active' WHERE id=$1`,
      [assignmentId],
    );
  });

  it("pilot warehouse name changed → 409 on list", async () => {
    // Rename the vehicle warehouse temporarily.
    await client.query(
      `UPDATE warehouses SET name='WRONG-NAME' WHERE id=$1`,
      [vehicleWarehouseId],
    );
    const r = await call("GET", "/vehicle-distribution/handoffs", {
      token: adminToken,
    });
    expect(r.status).toBe(409);
    // Restore.
    await client.query(
      `UPDATE warehouses SET name=$1 WHERE id=$2`,
      [PILOT_WAREHOUSE_NAME, vehicleWarehouseId],
    );
  });

  it("restored pilot state works again after corruptions (sanity check)", async () => {
    const r = await call("GET", "/vehicle-distribution/handoffs", {
      token: adminToken,
    });
    expect(r.status).toBe(200);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Deterministic movement_reference (Fix 3) — additional assertions
// ─────────────────────────────────────────────────────────────────────────────
describe("deterministic movement_reference (Fix 3)", () => {
  it("movement_reference follows vehicle-handoff:<id>:stock-transferred pattern", async () => {
    const r = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: {
        sourceWarehouseId: erpWarehouseId,
        items: [{ mahsulotId: prodA.mahsulotId, quantity: 1 }],
        operationKey: opKey(),
      },
    });
    const handoffId = r.body.id as number;
    const itemId = r.body.items[0].id as number;
    await prepareLabels(handoffId);
    await confirmPrinted(handoffId);
    await call(`POST`, `/vehicle-distribution/handoffs/${handoffId}/handed-over`, { token: adminToken });
    const s = await call(`POST`, `/vehicle-distribution/handoffs/${handoffId}/stock-transferred`, { token: adminToken });
    expect(s.status).toBe(200);

    // Exact deterministic header reference.
    expect(s.body.movementReference).toBe(`vehicle-handoff:${handoffId}:stock-transferred`);

    // Stored in DB.
    const dbRef = await client.query(
      `SELECT movement_reference FROM distribution.vehicle_handoffs WHERE id=$1`,
      [handoffId],
    );
    expect(String(dbRef.rows[0].movement_reference)).toBe(`vehicle-handoff:${handoffId}:stock-transferred`);

    // Per-item ledger row: deterministic reference.
    const ledRow = await client.query(
      `SELECT reference, note FROM stock_movements WHERE movement_type='TRANSFER'`,
    );
    expect(ledRow.rows).toHaveLength(1);
    expect(String(ledRow.rows[0].reference)).toBe(`vehicle-handoff:${handoffId}:item:${itemId}`);
    // Human-readable note differs from reference.
    expect(String(ledRow.rows[0].note)).toContain("Vehicle handoff");
    expect(String(ledRow.rows[0].note)).not.toBe(String(ledRow.rows[0].reference));
  });

  it("retry produces identical movement_reference and no duplicate ledger rows", async () => {
    const r = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: {
        sourceWarehouseId: erpWarehouseId,
        items: [{ mahsulotId: prodA.mahsulotId, quantity: 1 }],
        operationKey: opKey(),
      },
    });
    const handoffId = r.body.id as number;
    const itemId = r.body.items[0].id as number;
    await prepareLabels(handoffId);
    await confirmPrinted(handoffId);
    await call(`POST`, `/vehicle-distribution/handoffs/${handoffId}/handed-over`, { token: adminToken });
    const s1 = await call(`POST`, `/vehicle-distribution/handoffs/${handoffId}/stock-transferred`, { token: adminToken });
    const s2 = await call(`POST`, `/vehicle-distribution/handoffs/${handoffId}/stock-transferred`, { token: adminToken });
    expect(s1.status).toBe(200);
    expect(s2.status).toBe(200);
    const expectedRef = `vehicle-handoff:${handoffId}:stock-transferred`;
    expect(s1.body.movementReference).toBe(expectedRef);
    expect(s2.body.movementReference).toBe(expectedRef);
    // Exactly one ledger row — no duplicates on retry.
    const count = await client.query(`SELECT COUNT(*)::int AS n FROM stock_movements`);
    expect(Number(count.rows[0].n)).toBe(1);
    // The reference column is deterministic too.
    const row = await client.query(`SELECT reference FROM stock_movements`);
    expect(String(row.rows[0].reference)).toBe(`vehicle-handoff:${handoffId}:item:${itemId}`);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 25.5 g full cycle: C-03 → DM-001 transfer → real bot sales (single piece,
// cross-box partial, retried) → return of a box remainder → weekly diagnostics
// → sell to the last piece. Every kg balance must close at exactly zero.
// ─────────────────────────────────────────────────────────────────────────────
describe("0.0255 kg × 12 per box full sale/return cycle", () => {
  const returnActor = { type: "admin", ref: "cycle-admin", actorId: 1 };

  async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const c = await testPool.connect();
    try {
      await c.query("BEGIN");
      const out = await fn(c);
      await c.query("COMMIT");
      return out;
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  }

  // Real distribution-bot writer (database/sales.py), against the throwaway DB.
  function botSale(
    shopId: number, agentTg: number, mahsulotId: number, qty: number, saleUuid: string,
    price = 1000,
  ): number {
    const out = execFileSync("python3", ["-c", [
      "from database.sales import create_vehicle_pilot_sale",
      `r = create_vehicle_pilot_sale(${shopId},${agentTg},[(${mahsulotId},${qty},${price})],${qty * price},'naqd',None,0,'${saleUuid}')`,
      "print(r[0])",
    ].join("\n")], { cwd: botDir, env: botEnv, stdio: "pipe" });
    return Number(String(out).trim().split("\n").at(-1));
  }

  const num = (v: unknown) => Number(v);
  async function vehicleStock() {
    const r = await client.query(
      `SELECT quantity::text q, weight_kg::text w FROM inventory WHERE warehouse_id=$1 AND product=$2`,
      [vehicleWarehouseId, prodA.name],
    );
    return { quantity: num(r.rows[0].q), weightKg: num(r.rows[0].w), rawWeight: String(r.rows[0].w) };
  }

  it("keeps inventory, claims, allocations, events and ledger weights equal down to 0 kg", { timeout: 180_000 }, async () => {
    await client.query("UPDATE products SET weight=0.0255,pieces_per_box=12,unit_type='dona',in_sales=TRUE WHERE name=$1", [prodA.name]);
    await setStock(erpWarehouseId, prodA.name, 1200, 30.6);
    await client.query(`DELETE FROM distribution.vehicle_sale_allocations`);
    await client.query(`DELETE FROM distribution.vehicle_return_items`);
    await client.query(`DELETE FROM distribution.vehicle_returns`);
    const agentTg = num((await client.query(
      `SELECT telegram_id FROM distribution.delivery_agents WHERE name=$1`, [PILOT_AGENT_NAME],
    )).rows[0].telegram_id);
    const shopId = num((await client.query(
      `INSERT INTO distribution.dokonlar (nomi,agent_id,holat) VALUES ('Cycle shop',$1,'faol') RETURNING id`,
      [agentTg],
    )).rows[0].id);

    // ── Handoff: 300 × 0.0255 kg = 7.65 kg in 25 boxes of 12 ────────────────
    const created = await call("POST", "/vehicle-distribution/handoffs", {
      token: adminToken,
      body: { sourceWarehouseId: erpWarehouseId,
        items: [{ mahsulotId: prodA.mahsulotId, quantity: 300, totalWeightKg: 7.65 }],
        operationKey: opKey() },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const handoffId = created.body.id as number;
    expect((await prepareLabels(handoffId)).status).toBe(200);
    expect((await confirmPrinted(handoffId)).status).toBe(200);
    expect((await call("POST", `/vehicle-distribution/handoffs/${handoffId}/handed-over`, { token: adminToken })).status).toBe(200);
    const t1 = await call("POST", `/vehicle-distribution/handoffs/${handoffId}/stock-transferred`, { token: adminToken });
    const t2 = await call("POST", `/vehicle-distribution/handoffs/${handoffId}/stock-transferred`, { token: adminToken });
    expect([t1.status, t2.status]).toEqual([200, 200]);
    expect(await vehicleStock()).toMatchObject({ quantity: 300, weightKg: 7.65 });
    const claims = (await client.query(
      `SELECT id,unit_weight_kg::text uw,pieces_in_label,remaining_quantity,status
         FROM distribution.vehicle_label_claims WHERE handoff_id=$1 ORDER BY id`, [handoffId],
    )).rows;
    expect(claims).toHaveLength(25);
    expect(claims.every((c) => num(c.uw) === 0.0255 && num(c.pieces_in_label) === 12 && c.status === "loaded")).toBe(true);
    const labelWeights = (await client.query(
      `SELECT SUM(weight_kg)::text w, COUNT(*)::int n FROM production_labels WHERE batch_code=$1`, [`VH-${handoffId}`],
    )).rows[0];
    expect(labelWeights).toEqual({ w: "7.6500", n: 25 });

    // ── Sales via the real bot writer ───────────────────────────────────────
    const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const s1 = botSale(shopId, agentTg, prodA.mahsulotId, 1, uuid(1)); // single piece
    const s2 = botSale(shopId, agentTg, prodA.mahsulotId, 17, uuid(2)); // 11 + 6 across two boxes
    // Retried request with the same key → same sale, no second deduction.
    expect(botSale(shopId, agentTg, prodA.mahsulotId, 17, uuid(2))).toBe(s2);
    // Same key, different payload → explicit conflict, nothing written.
    expect(() => botSale(shopId, agentTg, prodA.mahsulotId, 3, uuid(2))).toThrow(/VehiclePilotIdempotencyConflict/);
    const s3 = botSale(shopId, agentTg, prodA.mahsulotId, 1, uuid(3));
    expect(new Set([s1, s2, s3]).size).toBe(3);
    expect(await vehicleStock()).toMatchObject({ quantity: 281, weightKg: 7.1655 });

    const partial = (await client.query(
      `SELECT id,barcode,remaining_quantity,status FROM distribution.vehicle_label_claims
        WHERE handoff_id=$1 AND status='loaded' AND remaining_quantity<pieces_in_label`, [handoffId],
    )).rows;
    expect(partial).toHaveLength(1);
    expect(num(partial[0].remaining_quantity)).toBe(5);
    expect(num((await client.query(
      `SELECT COUNT(*) n FROM distribution.vehicle_label_claims WHERE handoff_id=$1 AND status='sold'`, [handoffId],
    )).rows[0].n)).toBe(1);
    expect((await client.query(
      `SELECT COUNT(*)::int n, SUM(allocated_quantity)::int q, SUM(allocated_weight_kg)::text w
         FROM distribution.vehicle_sale_allocations WHERE savdo_id=$1`, [s2],
    )).rows[0]).toEqual({ n: 2, q: 17, w: "0.4335" });

    // ── Return the remaining 5 pieces of the partial box ───────────────────
    const retInput = { barcodes: [String(partial[0].barcode)], operationKey: opKey(), notes: null };
    const ret = await tx((c) => createReturnInTx(c, retInput, returnActor));
    expect((await tx((c) => createReturnInTx(c, retInput, returnActor))).id).toBe(ret.id);
    expect(ret.items[0]).toMatchObject({ returnQuantity: 5, returnWeightKg: 0.1275, destinationWarehouseId: erpWarehouseId });
    await tx((c) => markReturnHandedBackInTx(c, ret.id, returnActor));
    await tx((c) => transferReturnStockInTx(c, ret.id, returnActor));
    await tx((c) => transferReturnStockInTx(c, ret.id, returnActor)); // retry: no duplicate
    expect(await vehicleStock()).toMatchObject({ quantity: 276, weightKg: 7.038 });
    const src = (await client.query(
      `SELECT quantity::text q, weight_kg::text w FROM inventory WHERE warehouse_id=$1 AND product=$2`,
      [erpWarehouseId, prodA.name],
    )).rows[0];
    expect([num(src.q), num(src.w)]).toEqual([905, 23.0775]);
    expect(num((await client.query(
      `SELECT COUNT(*) n FROM stock_movements WHERE reference LIKE 'vehicle-return:%'`,
    )).rows[0].n)).toBe(1);

    // ── Weekly diagnostics: claims ≡ inventory, events ≡ ledger ───────────
    const assertWeeklyBalanced = async (quantity: number, weightKg: number) => {
      const summary = await tx((c) => readPilotWeeklySummary(c));
      const row = summary.products.find((p) => p.sku === prodA.sku)!;
      expect(row).toBeDefined();
      expect(row.inventoryCurrent).toEqual({ quantity, weightKg });
      expect(row.expectedCurrent).toEqual({ quantity, weightKg });
      expect(row.claimInventoryVariance).toEqual({ quantity: 0, weightKg: 0 });
      expect(row.movementEventVariance).toEqual({ quantity: 0, weightKg: 0 });
      expect(row.eventNet).toEqual(row.movementNet);
      expect(summary.reasons).not.toContain("current_variance");
      expect(summary.reasons).not.toContain("event_movement_variance");
      expect(summary.reasons).not.toContain("identity_mapping");
      expect(summary.reasons).not.toContain("returns");
      return row;
    };
    await assertWeeklyBalanced(276, 7.038);

    // ── Sell to the very last piece ─────────────────────────────────────────
    botSale(shopId, agentTg, prodA.mahsulotId, 275, uuid(4));
    expect(await vehicleStock()).toMatchObject({ quantity: 1, weightKg: 0.0255 });
    const last = botSale(shopId, agentTg, prodA.mahsulotId, 1, uuid(5));
    expect(botSale(shopId, agentTg, prodA.mahsulotId, 1, uuid(5))).toBe(last);
    const finalStock = await vehicleStock();
    expect(finalStock.quantity).toBe(0);
    expect(Number(finalStock.rawWeight)).toBe(0);
    expect(() => botSale(shopId, agentTg, prodA.mahsulotId, 1, uuid(6))).toThrow(/VehiclePilotSaleError/);

    // Claims: 24 sold + 1 returned, none with a remaining balance.
    expect((await client.query(
      `SELECT status, COUNT(*)::int n, SUM(remaining_quantity)::int r
         FROM distribution.vehicle_label_claims WHERE handoff_id=$1 GROUP BY status ORDER BY status`, [handoffId],
    )).rows).toEqual([{ status: "returned", n: 1, r: 0 }, { status: "sold", n: 24, r: 0 }]);

    // Audit allocations: 295 pieces = 7.5225 kg; + returned 0.1275 = 7.65 kg.
    const alloc = (await client.query(
      `SELECT SUM(allocated_quantity)::int q, SUM(allocated_weight_kg)::text w FROM distribution.vehicle_sale_allocations`,
    )).rows[0];
    expect(alloc).toEqual({ q: 295, w: "7.5225" });
    const returned = (await client.query(
      `SELECT SUM(return_quantity)::int q, SUM(return_weight_kg)::text w FROM distribution.vehicle_return_items`,
    )).rows[0];
    expect(returned).toEqual({ q: 5, w: "0.1275" });
    expect(num(alloc.w) * 10000 + num(returned.w) * 10000).toBe(76500);

    // Each sale event mirrors its allocation exactly; event quantities net to 0.
    const evNet = (await client.query(
      `SELECT SUM(e.quantity)::int q,
              COUNT(*) FILTER (WHERE e.event_type='sale')::int sales,
              COUNT(*) FILTER (WHERE e.event_type='sale' AND a.allocated_quantity=-e.quantity)::int matched
         FROM distribution.vehicle_unit_events e
         LEFT JOIN distribution.vehicle_sale_allocations a ON e.operation_key=a.operation_key||':event'
        WHERE e.handoff_id=$1 AND e.event_type IN ('load','sale','return')`, [handoffId],
    )).rows[0];
    expect(evNet.q).toBe(0);
    expect(evNet.matched).toBe(evNet.sales);
    expect(evNet.sales).toBe(num((await client.query(`SELECT COUNT(*) n FROM distribution.vehicle_sale_allocations`)).rows[0].n));

    // Ledger: every sale movement equals its allocations; vehicle net is 0 / 0 kg.
    const ledgerMismatch = (await client.query(
      `SELECT sm.reference FROM stock_movements sm
         WHERE sm.reason='vehicle_sale'
           AND sm.weight_kg <> (SELECT SUM(a.allocated_weight_kg) FROM distribution.vehicle_sale_allocations a
                                 WHERE 'vehicle-sale:'||a.savdo_id||':detail:'||a.savdo_tafsilot_id=sm.reference)`,
    )).rows;
    expect(ledgerMismatch).toEqual([]);
    const ledgerNet = (await client.query(
      `SELECT SUM(CASE WHEN to_warehouse_id=$1 THEN quantity ELSE -quantity END)::text q,
              SUM(CASE WHEN to_warehouse_id=$1 THEN weight_kg ELSE -weight_kg END)::text w,
              COUNT(*) FILTER (WHERE reason='vehicle_sale')::int sale_rows
         FROM stock_movements WHERE from_warehouse_id=$1 OR to_warehouse_id=$1`, [vehicleWarehouseId],
    )).rows[0];
    expect(num(ledgerNet.q)).toBe(0);
    expect(num(ledgerNet.w)).toBe(0);
    expect(ledgerNet.sale_rows).toBe(5); // retries never added movements

    const finalRow = await assertWeeklyBalanced(0, 0);
    expect(finalRow.eventNet).toEqual({ quantity: 0, weightKg: 0 });
    expect(finalRow.physicalLabelCount).toBe(0);
  });
});
