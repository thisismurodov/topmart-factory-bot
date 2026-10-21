import { describe, expect, it } from "vitest";
import { describeSaleSaveError, findFractionalPieceItem } from "./sale-save-errors";

describe("describeSaleSaveError", () => {
  it("keeps the server's Uzbek reason and adds a hint for fractional dona", () => {
    const f = describeSaleSaveError(400, "Dona mahsulot miqdori butun son bo'lishi kerak: Nuxta Lenta Katta");
    expect(f.reason).toContain("Nuxta Lenta Katta");
    expect(f.hint).toMatch(/butun son/);
    expect(f.status).toBe(400);
  });

  it("translates known English server messages", () => {
    expect(describeSaleSaveError(400, "customerId required").reason).toMatch(/Mijoz tanlanmagan/);
  });

  it("never hides an unknown reason", () => {
    expect(describeSaleSaveError(500, "boom happened").reason).toBe("boom happened");
    expect(describeSaleSaveError(502, "").reason).toMatch(/HTTP 502/);
  });

  it("reports network failures separately", () => {
    expect(describeSaleSaveError(undefined, "Failed to fetch").title).toMatch(/aloqa/);
  });
});

describe("findFractionalPieceItem", () => {
  it("flags fractional quantities only for non-kg items", () => {
    const items = [
      { productName: "Arzon Lenta", saleType: "kg", quantity: 2.5 },
      { productName: "Nuxta Lenta Kichik", saleType: "dona", quantity: 20 },
      { productName: "Nuxta Lenta Katta", saleType: "dona", quantity: 1.5 },
    ];
    expect(findFractionalPieceItem(items)?.productName).toBe("Nuxta Lenta Katta");
    expect(findFractionalPieceItem(items.slice(0, 2))).toBeUndefined();
  });
});
