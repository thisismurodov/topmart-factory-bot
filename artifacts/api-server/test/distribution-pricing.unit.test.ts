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
const save = (data: ReturnType<typeof body> & { retailPrice?: number; expectedExchangeRate?: number } = body()) => fetch(url + "/distribution/pricing/1", {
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
    topmart_supply_price: "10000", topmart_markup_percent: "10", currency_type: "UZS", topmart_bot_visible: true };
  db.query.mockReset();
  db.release.mockReset();
  db.connect.mockResolvedValue(db);
  fx.mockReset().mockResolvedValue({ rate: 12500, stale: false, source: "cbu.uz" });
  db.query.mockImplementation(async (sql: string) => {
    if (sql.includes("FROM admin_users")) return { rows: [{ role }] };
    if (sql.includes("SELECT * FROM products")) return { rows: [product] };
    if (sql.includes("SELECT topmart_bot_visible FROM products")) return { rows: [product] };
    if (sql.includes("SELECT id,narx")) return { rows: [{ id: 2, narx: retail }] };
    if (failAudit && sql.includes("INSERT INTO audit_logs")) throw Error("Audit unavailable");
    return { rows: [] };
  });
});
const setVisibility = (visible: boolean, expectedVisible = true) => fetch(url + "/distribution/pricing/1/bot-visibility", {
  method: "PUT", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ visible, expectedVisible }),
});
it("hides a bot product without changing SKU, stock, prices or Field availability", async () => {
  const response = await setVisibility(false);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ visible: false });
  expect(sqls().filter(s => s.startsWith("UPDATE"))).toEqual(["UPDATE products SET topmart_bot_visible=$2 WHERE id=$1"]);
  expect(sqls()).toContain("COMMIT");
});
it("can show a hidden product again", async () => {
  product.topmart_bot_visible = false;
  expect((await setVisibility(true, false)).status).toBe(200);
});
it("blocks stale visibility changes", async () => {
  product.topmart_bot_visible = false;
  expect((await setVisibility(false)).status).toBe(409);
  expect(sqls().some(s => s.startsWith("UPDATE"))).toBe(false);
});
it("requires admin for visibility changes", async () => {
  role = "manager";
  expect((await setVisibility(false)).status).toBe(403);
});
it("rolls visibility back when its audit write fails", async () => {
  failAudit = true;
  expect((await setVisibility(false)).status).toBe(503);
  expect(sqls()).toContain("ROLLBACK");
  expect(sqls()).not.toContain("COMMIT");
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
it("lists external receipt acquisition cost with its source", async () => {
  db.query.mockResolvedValueOnce({ rows: [{
    ...product, id: 1, name: "External", sku: "EXT", unit_type: "dona",
    in_production: false, topmart_supply_price: null, cost_price: 0,
    unit_cost: "2500", narx: "3000",
  }] });
  const response = await fetch(url + "/distribution/pricing");
  expect(response.status).toBe(200);
  const [row] = await response.json();
  expect(row.supplyPrice).toBe(2500);
  expect(row.lastPurchaseUnitCost).toBe(2500);
  expect(row.supplySource).toBe("receipt");
});
it("allows editing an external price initialized from a receipt", async () => {
  product.in_production = false;
  product.topmart_supply_price = null;
  const original = db.query.getMockImplementation()!;
  db.query.mockImplementation(async (sql: string, ...args: unknown[]) =>
    sql.startsWith("SELECT receipt.unit_cost") ? { rows: [{ unit_cost: "2500" }] } : original(sql, ...args));
  const response = await save({ ...body(), expectedProduction: false, expectedSupplyPrice: 2500 });
  expect(response.status).toBe(200);
});
it("preserves entered retail exactly and derives markup on the server", async () => {
  const response = await save({ ...body(), retailPrice: 12500, markupPercent: 0 });
  expect(await response.json()).toEqual({ retailPrice: 12500 });
  expect(db.query.mock.calls.find(c => String(c[0]).startsWith("UPDATE products"))?.[1]).toEqual([1, 10000, 25]);
});
it("derives USD markup after currency conversion", async () => {
  product.currency_type = "USD";
  const response = await save({ ...body(), supplyPrice: 2, retailPrice: 30000, expectedCurrency: "USD", expectedExchangeRate: 12500 });
  expect(response.status).toBe(200);
  expect(db.query.mock.calls.find(c => String(c[0]).startsWith("UPDATE products"))?.[1]).toEqual([1, 2, 20]);
});
it("rejects a changed exchange rate instead of saving an unexpected markup", async () => {
  product.currency_type = "USD";
  expect((await save({ ...body(), expectedCurrency: "USD", expectedExchangeRate: 12000 })).status).toBe(409);
  expect(sqls().some(s => s.startsWith("UPDATE"))).toBe(false);
});
it.each([0, 10000.5, 9999999999, 9999])("rejects invalid or below-cost retail %s", async retailPrice => {
  expect((await save({ ...body(), retailPrice })).status).toBe(400);
  expect(sqls().some(s => s.startsWith("UPDATE"))).toBe(false);
});
