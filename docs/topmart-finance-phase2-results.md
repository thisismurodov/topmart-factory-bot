# Top Mart finance phase 2 — isolated implementation evidence

## Boundary and result

Implemented documentary, read-only extensions to the existing finance endpoint.
No new register, FIFO engine, schema, startup migration, debt balance, expense
entry or cash/bank workflow. No production connection, restart or deployment.
The existing dashboard renders the additional metric cards and source details.
All figures below are artificial test fixtures, not production observations.

## A — sources and formulas

| Measure | Existing source / calculation | Limit |
|---|---|---|
| Diyor purchases | `sales` scoped by configured Top Mart customer AND warehouse, sum total_amount per currency | Documentary purchases, not revenue/cash/COGS; historical completeness unproven |
| External purchases | Central-warehouse `topmart_external_purchase_receipts.total_cost` in selected period | UZS purchase documents, not supplier debt/payment |
| Diyor payment documents | `sale_payments` joined to the same scoped sales, sum amount per currency | Initial paid_amount may not have a matching document; partial |
| Documented external cost | Existing allocated_cost joined to receipt/product and exact sale/detail, active/posted sales only | Partial allocated cost, never full COGS or proof of gross profit |
| Debt/advance/collection comparison | Existing nasiya, mijoz_balans and pul_olish documents listed separately with source-qualified IDs | Current debt/advance versus period collections explicitly distinguished; no derived balance/difference |

Timestamped purchase/payment documents use half-open Asia/Tashkent date
boundaries. Legacy distribution text dates retain stored calendar-date semantics.
No currency conversion or mixed-currency total is introduced.

Source review: distribution sale writing stores the sale and debt effects;
advance consumption mutates the current balance. Payment intent in an operation
fingerprint is not a complete historical cash journal. Vehicle allocation rows
store quantity/weight, which alone is not proof of historical purchase cost.
These limitations prevent a reliable full cash balance, full COGS or profit.

## B — purchases and payments

Actual API/browser on 2026-10-19:
- Diyor purchases 1,000 UZS, partial; documentary payment 200 UZS, partial.
- External purchases 60.25 UZS, document LOCAL-EXT-1, movement reference 10001.
- Top Mart revenue remains 100 UZS, not 1,100 or 1,160.25.
- 2026-10-18 has 250 UZS revenue and no purchase documents; 18–19 has
  350 UZS revenue and one Diyor purchase.
- Details expose document identifiers, source, formula and completeness notes.

## C — cost, valuation and gross profit

The existing allocation amount 3.123456 UZS was read unchanged by the real API.
UI money formatting displayed 3.12 UZS. The detail linked the sale, sale line,
receipt and receipt reference. It was explicitly partial, not full-period COGS.
The tester removed the temporary allocation/detail and confirmed no remaining
fixture rows; the metric then returned to unavailable.

Full COGS, inventory cost value, gross profit and net profit remain unavailable:
Diyor/return coverage and complete valuation history are not proven. No current
catalog price, quantity-only allocation or unsupported proportional estimate
was substituted. Computing complete totals remains a data-coverage limitation,
not an implemented or claimed capability.

## D — collections and debt

Added an expandable documentary comparison, without a total:
- `nasiya:<id>` — current debt;
- `avans:<id>` — current advance;
- `yigim:<id>` — selected-period collection.

No second debt ledger, historical balance reconstruction, subtraction of
collections from already-reduced current debt, or advance-as-revenue.
The comparison result remains unavailable until the complete links and opening
balances can be established from existing sources.

## E — verification

1. `topmart-finance-isolated.ts`: **20 checks passed**, using disposable
   loopback PostgreSQL and read-only transactions. Covers decimals, dates,
   currencies, customer/warehouse scope, cancelled and mislinked costs,
   source identifiers, non-netting, unknown profit and write rejection.
2. Existing isolated runner: **9 suites / 171 tests passed**:
   topmart-sale-credit, field-sale-parity,
   generic-inventory-vehicle-guard.integration, inventory-v2-movement-weight,
   vehicle-handoff, vehicle-handoff-f3-f4-upgrade, vehicle-daily-sales,
   batches-payroll-status, payroll-line-close.
3. Full actual Express app, actual auth, built dashboard and temporary PostgreSQL:
   finance HTTP 200; genuine viewer 403; unauthenticated request 401.
   No browser interception or mock API responses.
4. Backend and dashboard TypeScript checks, dashboard build, diff whitespace
   check passed.
5. Long source identifiers/detail tables initially caused mobile overflow.
   Constrained grid/card widths and wrapping fixed it. Focused real-browser
   retest: document/body 390px, cards contain their content; tables scroll only
   within their own wrappers.
6. Evidence review also caught a legacy offset-free timestamp displayed five
   hours later than its stored local time. Local wall-clock text is now displayed
   unchanged; timezone-bearing timestamps are converted to Tashkent once.
   `finance-date-format.test.ts`: **2 additional tests passed** without any
   database connection. Dashboard typecheck/build passed after this correction.

The real API rig is reproducible via `test/finance-real-api.ts`; it strips inherited
environment variables before application imports, prepares only loopback DBs,
and does not start notification/polling workers.

## Remaining limitations / excluded modules

No proof of production historical completeness was attempted or claimed.
Cash balance, complete cash receipts, other supplier debt, full cost valuation
and profits stay unavailable where the existing records cannot prove them.
Expense entry, delivery expense entry, cash/bank accounts and movements are
separate, unimplemented scope. Startup architecture is unchanged.
