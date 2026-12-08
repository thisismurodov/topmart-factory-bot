import { describe, expect, it } from "vitest";
import { buildReceiptSvg, renderReceiptPng } from "../src/lib/receiptPng";
import { buildReceiptText } from "../src/lib/saleWriter";

const sale = {
  id: 42, customerId: 1, customerName: "Mijoz <&>", currency: "UZS", paymentType: "nasiya",
  totalAmount: 120000, paidAmount: 20000, debtAmount: 100000, status: "partial", note: "",
  createdAt: "2026-12-08T06:00:00.000Z",
  items: [{ productName: "Polipropilen ip 2 x 1500 / Oq", saleType: "kg", quantity: 6, unitPrice: 20000, currency: "UZS", lineTotal: 120000 }],
};

describe("savdo cheki", () => {
  it("Diyor Mahsulotlari nomi va ikkala telefon raqami bor, TopMart yo'q", () => {
    for (const out of [buildReceiptSvg(sale).svg, buildReceiptText(sale)]) {
      expect(out.toUpperCase()).toContain("DIYOR MAHSULOTLARI");
      expect(out).toContain("+998 90 109 55 44");
      expect(out).toContain("+998 88 557 71 17");
      expect(out).not.toContain("TopMart");
    }
    expect(buildReceiptSvg(sale).svg).toContain("Mijoz &lt;&amp;&gt;");
    expect(buildReceiptSvg(sale).svg).toContain("Nasiya (qarz)");
    expect(buildReceiptSvg(sale).svg).toContain("QOLGAN TO‘LOV: 100 000 so&#39;m");
  });

  it("PNG rasm chiqadi", () => {
    const png = renderReceiptPng(sale);
    expect(png.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    expect(png.length).toBeGreaterThan(5000);
  });
});
