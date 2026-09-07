import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import pg from "pg";
import {
  childDbUrl,
  requireVehicleTestAdminUrl,
  sslFor,
} from "./helpers/vehicle-test-db";

// A PostgreSQL schema is not sufficient isolation here: `distribution` is a
// real schema name and therefore collides with concurrent tests sharing the
// same database. Provision a whole temporary database before @workspace/db is
// imported, matching the distribution integration-test convention.
const { Client } = pg;
const originalRailwayUrl = process.env.RAILWAY_DATABASE_URL;
const originalDatabaseUrl = process.env.DATABASE_URL;
const adminUrl = requireVehicleTestAdminUrl();
const TMP_DB = `topmart_external_purchase_${process.pid}_${Date.now()}`;
const tmpUrl = childDbUrl(adminUrl, TMP_DB);

let pool: pg.Pool;
let server: Server;
let apiUrl: string;
let eligibleId: number;
let ineligibleId: number;
let c03Id: number;

async function dropTmpDb(): Promise<void> {
  const admin = new Client({ connectionString: adminUrl, ssl: sslFor(adminUrl) });
  await admin.connect();
  await admin.query(
    `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
      WHERE datname=$1 AND pid <> pg_backend_pid()`,
    [TMP_DB],
  );
  await admin.query(`DROP DATABASE IF EXISTS ${TMP_DB}`);
  await admin.end();
}

async function request(path: string, method = "GET", body?: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(`${apiUrl}${path}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, json: await response.json() as any };
}

beforeAll(async () => {
  await dropTmpDb();
  {
    const admin = new Client({ connectionString: adminUrl, ssl: sslFor(adminUrl) });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${TMP_DB}`);
    await admin.end();
  }
  // Must be assigned before the first @workspace/db import, whose pool reads
  // its URL during module initialization.
  // @workspace/db enables TLS whenever RAILWAY_DATABASE_URL is present.
  // The isolated loopback PostgreSQL started by global setup is non-TLS.
  delete process.env.RAILWAY_DATABASE_URL;
  process.env.DATABASE_URL = tmpUrl;
  const db = await import("@workspace/db");
  pool = db.pool as unknown as pg.Pool;
  await pool.query(`
    CREATE TABLE products (
      id SERIAL PRIMARY KEY, name TEXT UNIQUE NOT NULL, sku TEXT NOT NULL DEFAULT '',
      unit_type TEXT NOT NULL DEFAULT 'dona', active BOOLEAN NOT NULL,
      in_sales BOOLEAN NOT NULL, in_production BOOLEAN NOT NULL
    );
    CREATE TABLE warehouses (
      id SERIAL PRIMARY KEY, name TEXT UNIQUE NOT NULL, active BOOLEAN NOT NULL,
      purpose TEXT NOT NULL, location_type TEXT NOT NULL DEFAULT 'general'
    );
    CREATE TABLE inventory (
      id SERIAL PRIMARY KEY, warehouse_id INTEGER NOT NULL, product TEXT NOT NULL,
      quantity NUMERIC NOT NULL DEFAULT 0, weight_kg NUMERIC NOT NULL DEFAULT 0,
      product_type TEXT NOT NULL DEFAULT 'finished', updated_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE (warehouse_id, product)
    );
    CREATE TABLE stock_movements (
      id SERIAL PRIMARY KEY, product TEXT NOT NULL, quantity NUMERIC NOT NULL,
      movement_type TEXT NOT NULL, from_warehouse_id INTEGER, to_warehouse_id INTEGER,
      note TEXT NOT NULL, created_by TEXT NOT NULL, product_type TEXT NOT NULL,
      weight_kg NUMERIC, reference TEXT, reason TEXT, created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE admin_users (id SERIAL PRIMARY KEY, username TEXT NOT NULL, role TEXT NOT NULL);
    CREATE TABLE user_roles (chat_id BIGINT PRIMARY KEY, worker_name TEXT NOT NULL, role TEXT NOT NULL);
    CREATE SCHEMA distribution;
    CREATE TABLE distribution.topmart_external_purchase_receipts (
      id SERIAL PRIMARY KEY, reference TEXT NOT NULL, reference_key TEXT UNIQUE NOT NULL,
      request_fingerprint TEXT NOT NULL, product_id INTEGER NOT NULL, product_name TEXT NOT NULL,
      supplier TEXT NOT NULL, quantity INTEGER NOT NULL, total_weight_kg NUMERIC NOT NULL,
      total_cost NUMERIC NOT NULL, c03_warehouse_id INTEGER NOT NULL,
      stock_movement_id INTEGER UNIQUE NOT NULL, received_by TEXT NOT NULL,
      received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await pool.query(`INSERT INTO user_roles(chat_id, worker_name, role) VALUES (100, 'Canonical Omborchi', 'omborchi'), (101, 'Denied Worker', 'worker')`);
  await pool.query(`INSERT INTO admin_users(username, role) VALUES ('admin-user', 'admin'), ('viewer', 'viewer')`);
  ({ rows: [{ id: eligibleId }] } = await pool.query(
    `INSERT INTO products(name,active,in_sales,in_production)
     VALUES ('External',TRUE,TRUE,FALSE) RETURNING id`,
  ));
  ({ rows: [{ id: ineligibleId }] } = await pool.query(
    `INSERT INTO products(name,active,in_sales,in_production)
     VALUES ('Factory',TRUE,TRUE,TRUE) RETURNING id`,
  ));
  ({ rows: [{ id: c03Id }] } = await pool.query(
    `INSERT INTO warehouses(name,active,purpose) VALUES ('C-03',TRUE,'finished') RETURNING id`,
  ));
  const { topmartExternalPurchaseRouter } = await import("../src/routes/topmart");
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const id = req.headers["x-test-admin-id"];
    if (typeof id === "string") req.userId = Number(id);
    next();
  });
  app.use(topmartExternalPurchaseRouter);
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
  });
  apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 120_000);

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  if (pool) await pool.end();
  if (originalRailwayUrl == null) delete process.env.RAILWAY_DATABASE_URL;
  else process.env.RAILWAY_DATABASE_URL = originalRailwayUrl;
  if (originalDatabaseUrl == null) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalDatabaseUrl;
  await dropTmpDb();
}, 60_000);

function payload(reference: string) {
  return {
    productId: eligibleId, supplier: "Import LLC", quantity: 7,
    totalWeightKg: 12.25, totalCost: 400000, receiptReference: reference,
  };
}

describe("Top Mart external purchase receipts", () => {
  it("lists only active sales-only external products", async () => {
    const response = await request("/topmart/external-products", "GET", undefined, {
      "x-telegram-chat-id": "100",
    });
    expect(response.status).toBe(200);
    expect(response.json.map((row: any) => row.id)).toEqual([eligibleId]);
  });

  it("credits canonical C-03 and writes exactly one auditable IN", async () => {
    const response = await request("/topmart/external-purchases", "POST", payload("INV-1"), {
      "x-telegram-chat-id": "100",
    });
    expect(response.status).toBe(201);
    expect(response.json.warehouseId).toBe(c03Id);
    const stock = await pool.query(`SELECT * FROM inventory WHERE product='External'`);
    expect(stock.rows).toHaveLength(1);
    expect(Number(stock.rows[0].quantity)).toBe(7);
    expect(Number(stock.rows[0].weight_kg)).toBe(12.25);
    const movements = await pool.query(`SELECT * FROM stock_movements WHERE reference=$1`, ["topmart-external:inv-1"]);
    expect(movements.rows).toHaveLength(1);
    expect(movements.rows[0].movement_type).toBe("IN");
    expect(movements.rows[0].reason).toBe("external_purchase");
    expect(movements.rows[0].created_by).toBe("Canonical Omborchi");
  });

  it("replays the same payload, conflicts on different payload, and never mutates twice", async () => {
    const replay = await request("/topmart/external-purchases", "POST", payload(" inv-1 "), {
      "x-telegram-chat-id": "100",
    });
    expect(replay.status).toBe(200);
    expect(replay.json.replayed).toBe(true);
    const conflict = await request("/topmart/external-purchases", "POST", {
      ...payload("INV-1"), quantity: 8,
    }, { "x-telegram-chat-id": "100" });
    expect(conflict.status).toBe(409);
    const stock = await pool.query(`SELECT quantity FROM inventory WHERE product='External'`);
    expect(Number(stock.rows[0].quantity)).toBe(7);
  });

  it("serializes concurrent duplicates into one mutation", async () => {
    const [first, second] = await Promise.all([
      request("/topmart/external-purchases", "POST", payload("INV-concurrent"), { "x-telegram-chat-id": "100" }),
      request("/topmart/external-purchases", "POST", payload("INV-concurrent"), { "x-telegram-chat-id": "100" }),
    ]);
    expect([first.status, second.status].sort()).toEqual([200, 201]);
    const receipts = await pool.query(
      `SELECT COUNT(*)::int count FROM distribution.topmart_external_purchase_receipts
       WHERE reference_key='inv-concurrent'`,
    );
    expect(receipts.rows[0].count).toBe(1);
  });

  it("rejects ineligible products and rolls back when C-03 is inactive", async () => {
    const badProduct = await request("/topmart/external-purchases", "POST", {
      ...payload("INV-ineligible"), productId: ineligibleId,
    }, { "x-telegram-chat-id": "100" });
    expect(badProduct.status).toBe(404);
    await pool.query(`UPDATE warehouses SET active=FALSE WHERE id=$1`, [c03Id]);
    const before = await pool.query(`SELECT COUNT(*)::int count FROM stock_movements`);
    const unavailable = await request("/topmart/external-purchases", "POST", payload("INV-no-c03"), { "x-telegram-chat-id": "100" });
    expect(unavailable.status).toBe(409);
    const after = await pool.query(`SELECT COUNT(*)::int count FROM stock_movements`);
    expect(after.rows[0].count).toBe(before.rows[0].count);
    await pool.query(`UPDATE warehouses SET active=TRUE WHERE id=$1`, [c03Id]);
  });

  it("authorizes only admin sessions or mapped Telegram admins/omborchis and ignores spoofed operator", async () => {
    expect((await request("/topmart/external-products")).status).toBe(403);
    expect((await request("/topmart/external-products", "GET", undefined, { "x-telegram-chat-id": "101" })).status).toBe(403);
    expect((await request("/topmart/external-products", "GET", undefined, { "x-test-admin-id": "2" })).status).toBe(403);
    expect((await request("/topmart/external-products", "GET", undefined, { "x-test-admin-id": "1" })).status).toBe(200);
    const accepted = await request("/topmart/external-purchases", "POST", {
      ...payload("INV-spoof"), operator: "Mallory",
    }, { "x-telegram-chat-id": "100" });
    expect(accepted.status).toBe(201);
    const movement = await pool.query(`SELECT created_by FROM stock_movements WHERE reference='topmart-external:inv-spoof'`);
    expect(movement.rows[0].created_by).toBe("Canonical Omborchi");
  });

  it("rejects exponent, blank, overprecision and out-of-range decimal input", async () => {
    for (const [reference, patch] of [
      ["INV-exp", { totalWeightKg: "1e2" }],
      ["INV-weight-scale", { totalWeightKg: "1.0001" }],
      ["INV-cost-scale", { totalCost: "1.001" }],
      ["INV-blank", { totalCost: "" }],
      ["INV-limit", { totalWeightKg: "1000000000" }],
    ]) {
      const response = await request("/topmart/external-purchases", "POST", {
        ...payload(reference), ...patch,
      }, { "x-telegram-chat-id": "100" });
      expect(response.status).toBe(400);
    }
  });
});