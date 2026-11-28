// Ombor Mini App routeri: (1) qoldiq faqat stock_by_location'dan o'qiladi —
// bot «📋 Qoldiqlar» (_LEDGER_INV_SRC) bilan bir manba; (2) hech qanday yozish yo'q.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const src = readFileSync(resolve(__dirname, "../src/routes/ombor-app.ts"), "utf8");
const botDb = readFileSync(
  resolve(__dirname, "../../telegram-bot/bot/database.py"),
  "utf8",
);

describe("ombor-app read-only + single stock source", () => {
  it("routerda yozuvchi SQL yo'q", () => {
    expect(src).not.toMatch(/\b(INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|TRUNCATE|ALTER\s+TABLE)\b/i);
    expect(src).not.toMatch(/router\.(post|put|patch|delete)\(/);
  });

  it("qoldiq stock_by_location'dan, inventory/batches'dan emas", () => {
    expect(src).toMatch(/FROM stock_by_location s/);
    expect(src).not.toMatch(/FROM\s+(inventory|batches|sales)\b/);
  });

  it("bot ham aynan stock_by_location'dan o'qiydi (parity manbasi)", () => {
    expect(botDb).toMatch(/_LEDGER_INV_SRC\s*=\s*"""\(SELECT[\s\S]*?FROM stock_by_location sbl\)"""/);
    // Bot filtri: quantity > 0 OR weight_kg > 0 — API ham shu filtr.
    expect(src).toMatch(/s\.quantity > 0 OR COALESCE\(s\.weight_kg, 0\) > 0/);
  });
});
