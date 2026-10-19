import { describe, it, expect } from "vitest";
import { readDailySales, validSalesDate } from "../src/routes/vehicle-distribution/daily-sales";
import type { PoolClient } from "pg";

describe("vehicle daily sales", () => {
  it("rejects invalid and normalized dates", () => {
    for (const date of ["2026-02-30", "2026-13-01", "", undefined, ["2026-01-01"]])
      expect(validSalesDate(date)).toBe(false);
    expect(validSalesDate("2026-10-18")).toBe(true);
  });
  it("aggregates all rows, separates units and binds the local day", async () => {
    let statement = "";
    let params: unknown;
    const client = { query: async (sql: string, values: unknown) => {
      statement = sql; params = values;
      return { rows: [{ product: "Ip", unit: "kg", quantity: "3.5" },
        { product: "Qop", unit: "dona", quantity: "20" }] };
    } } as unknown as PoolClient;
    const result = await readDailySales(client, 37, "2026-10-18");
    expect(result.totalKg).toBe(3.5);
    expect(result.totalPieces).toBe(20);
    expect(params).toEqual([37, "2026-10-18"]);
    expect(statement).toContain("Asia/Tashkent");
    expect(statement).toContain("s.status='posted'");
    expect(statement).not.toMatch(/LIMIT|agent_id=/);
  });
});
