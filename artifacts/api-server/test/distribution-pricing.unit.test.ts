import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

const db = vi.hoisted(() => ({ query: vi.fn(), connect: vi.fn(), release: vi.fn() }));
const fx = vi.hoisted(() => vi.fn());
vi.mock("@workspace/db", () => ({ pool: db }));
vi.mock("../src/lib/exchangeRate", () => ({ getUsdToUzsRate: fx }));
import router from "../src/routes/distribution-pricing";

let server: Server;
let url: string;
let role: string;
let failAudit: boolean;
let product: Record<string, unknown>;
let retail: number;
const body = () => ({
  supplyPrice: 10000, markupPercent: 12, expectedRetailPrice: 11000,
  expectedSupplyPrice: 10000, expectedMarkupPercent: 10,
  expectedCurrency: "UZS", expectedProduction: true,
});
const save = (data = body()) => fetch(url + "/distribution/pricing/1", {
  method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
});
const sqls = () => db.query.mock.calls.map(c => String(c[0]));

beforeAll(async () => {
  const app = express();
  app.use(express.json(), (req, _res, next) => {
    req.userId = 1;
    req.log = { error: vi.fn() } as unknown as typeof req.log;
    next();
  }, router);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>(resolve => server.close(() => resolve())));
beforeEach(() => {
  role = "admin"; failAudit = false; retail = 11000;
  product = { id: 1, sku: "TEST", in_production: true, default_sale_price: "10000",
    topmart_supply_price: "10000", topmart_markup_percent: "10", currency_type: "UZS" };
  db.query.mockReset();
  db.release.mockReset();
  db.connect.mockResolvedValue(db);
  fx.mockReset().mockResolvedValue({ rate: 12500, stale: false, source: "cbu.uz" });
  db.query.mockImplementation(async (sql: string) => {
    if (sql.includes("FROM admin_users")) return { rows: [{ role }] };
    if (sql.includes("SELECT * FROM products")) return { rows: [product] };
    if (sql.includes("SELECT id,narx")) return { rows: [{ id: 2, narx: retail }] };
    if (failAudit && sql.includes("INSERT INTO audit_logs")) throw Error("Audit unavailable");
    return { rows: [] };
  });
});

it("writes markup-based retail to the bot catalog and audit in one transaction", async () => {
  const response = await save();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ retailPrice: 11200 });
  expect(db.query.mock.calls.find(c => String(c[0]).startsWith("UPDATE distribution.mahsulotlar"))?.[1]).toEqual([2, 11200]);
  expect(sqls()).toContain("COMMIT");
  expect(sqls().join("\n")).not.toMatch(/UPDATE (?:inventory|sales|sale_items|distribution\.savdolar)/);
});
it("rejects a concurrent supply change even if retail stayed identical", async () => {
  product.default_sale_price = "9999";
  expect((await save()).status).toBe(409);
  expect(sqls().some(s => s.startsWith("UPDATE"))).toBe(false);
});
it("rejects a concurrent markup change even if retail stayed identical", async () => {
  product.topmart_markup_percent = "10.001";
  expect((await save()).status).toBe(409);
});
it("rejects a concurrent retail change", async () => {
  retail = 12000;
  expect((await save()).status).toBe(409);
});
it("blocks non-admin writes", async () => {
  role = "manager";
  expect((await save()).status).toBe(403);
  expect(sqls()).not.toContain("BEGIN");
});
it.each([0, -1, 1.001])("rejects invalid supply price %s", async value => {
  expect((await save({ ...body(), supplyPrice: value })).status).toBe(400);
});
it("accepts an explicit zero markup", async () => {
  const response = await save({ ...body(), markupPercent: 0 });
  expect(await response.json()).toEqual({ retailPrice: 10000 });
});
it("converts USD using fresh CBU rate", async () => {
  product.currency_type = "USD";
  const response = await save({ ...body(), supplyPrice: 1, expectedCurrency: "USD" });
  expect(await response.json()).toEqual({ retailPrice: 14000 });
});
it("fails closed on stale exchange rates", async () => {
  product.currency_type = "USD";
  fx.mockResolvedValue({ rate: 12500, stale: true, source: "cbu.uz" });
  expect((await save({ ...body(), expectedCurrency: "USD" })).status).toBe(503);
  expect(sqls()).toContain("ROLLBACK");
  expect(sqls()).not.toContain("COMMIT");
});
it("rolls back price changes if audit fails", async () => {
  failAudit = true;
  expect((await save()).status).toBe(503);
  expect(sqls()).toContain("ROLLBACK");
  expect(sqls()).not.toContain("COMMIT");
  expect(db.release).toHaveBeenCalledOnce();
});
it("uses external acquisition price independently of production supply", async () => {
  product.in_production = false;
  product.default_sale_price = 999;
  expect((await save({ ...body(), expectedProduction: false })).status).toBe(200);
});
