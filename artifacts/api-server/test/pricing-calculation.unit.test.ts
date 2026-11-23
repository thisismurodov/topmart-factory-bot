import { expect, it } from "vitest";
import { pricingFields } from "../../dashboard/src/components/distribution/pricing-calculation";

it("derives retail when markup is edited", () => {
  expect(pricingFields("markup", 10000, 1, "20", "11000").retailValue).toBe("12000");
});
it("derives markup when retail is edited", () => {
  expect(pricingFields("retail", 10000, 1, "20", "12500").markupValue).toBe("25");
});
it("preserves the last edited field when acquisition price changes", () => {
  expect(pricingFields("retail", 12500, 1, "20", "15000").markupValue).toBe("20");
  expect(pricingFields("markup", 12500, 1, "20", "15000").retailValue).toBe("15000");
});
it("uses converted acquisition cost for USD markup", () => {
  expect(pricingFields("retail", 2, 12500, "", "30000").markupValue).toBe("20");
});
it("does not invent exchange rates or values for empty input", () => {
  expect(pricingFields("markup", 2, null, "20", "").retailValue).toBe("");
  expect(pricingFields("retail", 0, 1, "", "12000").markupValue).toBe("");
  expect(pricingFields("markup", 10000, 1, "", "").retailValue).toBe("");
});
it("accepts zero markup and comma decimals and rounds to whole UZS", () => {
  expect(pricingFields("markup", 10000, 1, "0", "").retailValue).toBe("10000");
  expect(pricingFields("markup", 4464.29, 1, "10,5", "").retailValue).toBe("4933");
});
