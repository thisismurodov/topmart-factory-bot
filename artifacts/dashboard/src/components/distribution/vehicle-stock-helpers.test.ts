import { describe, expect, it } from "vitest";
import { classifyMovementType, isSaleMovement, formatQty, formatDateTime } from "./vehicle-stock-helpers";

describe("classifyMovementType", () => {
  it("faqat aniq sotuv turlarini sotuv deb belgilaydi", () => {
    expect(isSaleMovement("SALE")).toBe(true);
    expect(isSaleMovement(" sold ")).toBe(true);
    expect(isSaleMovement("VEHICLE_SALE")).toBe(true);
  });
  it("substring to'qnashuvlarini sotuv deb hisoblamaydi", () => {
    for (const t of ["TRANSFER", "TRANSFER_IN", "INBOUND", "RETURN_OUT", "PRESALE", "SALE_RETURN", "wholesale", "", null, undefined]) {
      expect(isSaleMovement(t as string)).toBe(false);
    }
  });
  it("yuklash/tushirishni aniq ajratadi", () => {
    expect(classifyMovementType("IN")).toBe("load");
    expect(classifyMovementType("OUT")).toBe("unload");
    expect(classifyMovementType("TRANSFER")).toBe("other");
    expect(classifyMovementType("INVENTORY")).toBe("other");
  });
});

describe("format", () => {
  it("noma'lum qiymat uchun tire", () => {
    expect(formatQty(undefined)).toBe("—");
    expect(formatQty(Number.NaN)).toBe("—");
    expect(formatDateTime(null)).toBe("—");
    expect(formatDateTime("2025-01-02T03:04:05Z")).toBe("2025-01-02 03:04");
  });
});
