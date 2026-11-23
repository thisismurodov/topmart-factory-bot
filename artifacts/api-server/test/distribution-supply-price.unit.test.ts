import { expect, it } from "vitest";
import { resolveSupplyPrice, latestPurchaseJoin } from "../src/lib/distributionSupplyPrice";
const external = { in_production: false, currency_type: "UZS", cost_price: "100", topmart_supply_price: null };
it("shows receipt unit cost for unconfigured external products", () => {
  expect(resolveSupplyPrice(external, "2500.25")).toBe(2500.25);
});
it("preserves explicit pricing independently of later receipts", () => {
  expect(resolveSupplyPrice({ ...external, topmart_supply_price: "3000" }, "2500")).toBe(3000);
});
it("uses configured cost when there is no receipt and does not invent zero prices", () => {
  expect(resolveSupplyPrice(external, null)).toBe(100);
  expect(resolveSupplyPrice({ ...external, cost_price: 0 }, null)).toBeNull();
});
it("does not label UZS receipt cost as USD", () => {
  expect(resolveSupplyPrice({ ...external, currency_type: "USD", cost_price: "2" }, "25000")).toBe(2);
  expect(resolveSupplyPrice({ ...external, currency_type: "USD", cost_price: 0 }, "25000")).toBeNull();
});
it("keeps Diyor supply independent of external costs", () => {
  expect(resolveSupplyPrice({ ...external, in_production: true, default_sale_price: "4500" }, 2500)).toBe(4500);
});
it("uses sales unit and chronological receipt order, guarding zero divisors", () => {
  expect(latestPurchaseJoin).toContain("p.unit_type='kg' THEN r.total_weight_kg ELSE r.quantity");
  expect(latestPurchaseJoin).toContain("NULLIF");
  expect(latestPurchaseJoin).toContain("r.received_at DESC, r.id DESC");
});
