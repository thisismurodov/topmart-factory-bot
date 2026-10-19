import { expect, test } from "vitest";
import { formatFinanceDate } from "../../dashboard/src/lib/finance-date";

test("legacy local calendar text is not shifted five hours", () => {
  expect(formatFinanceDate("2026-10-19T09:00:00")).toBe("19.10.2026, 09:00");
  expect(formatFinanceDate("2026-10-19 09:00:00.123")).toBe("19.10.2026, 09:00");
  expect(formatFinanceDate("2026-10-19")).toBe("19.10.2026");
});
test("actual zoned timestamps are converted to Tashkent once", () => {
  expect(formatFinanceDate("2026-10-19T04:00:00Z")).toContain("09:00");
  expect(formatFinanceDate("2026-10-19T09:00:00+05:00")).toContain("09:00");
  expect(formatFinanceDate("")).toBe("");
});
