# Top Mart finance phase 2 — approved scope

Approved by the user before implementation. Isolated implementation and evidence
are recorded in `topmart-finance-phase2-results.md`. Unsupported financial
totals remain unavailable; this does not approve production deployment.

## Boundary

Extend only the existing read-only finance endpoint and display, after approval.
No production connection, restart, deployment, data correction, startup change,
new balance/register, or change to sales, inventory, payroll or vehicle behavior.
The accepted phase-1 test results are in `topmart-finance-startup-audit.md`.

## Ordered work

1. **Source and coverage map, without production access.** Inspect schema,
   readers and write paths in the repository; verify semantics with isolated
   fixtures. For every candidate document the formula, entity boundary,
   currency, date basis, cancellation/return handling, duplicate prevention,
   historical coverage and missing fields. Schema existence alone does not prove
   historical completeness. Do not claim production coverage from fixture tests.
2. **Documented purchases and payments.** Reuse configured Diyor-to-Top-Mart
   sales/item records for purchase amounts; external receipt records for
   external purchases. Summarize existing supplier payment documents by currency,
   separately from purchases and debt. Missing payment history is not zero debt
   and is not evidence that a purchase was unpaid.
3. **Receipts and cost coverage.** Trace existing external cost allocations and
   vehicle sale allocations to their actual purchase documents. Reuse existing
   costing logic; do not rebuild allocations, invent a second FIFO engine or
   substitute current catalog prices for historical cost. Vehicle allocation
   quantities alone do not prove cost. Show supported cost and coverage/gaps;
   expose a full-period COGS total only if the entire relevant scope is supported.
4. **Conditional inventory valuation and gross profit.** Value only balances
   traceable to supported historical cost. Otherwise retain unavailable or
   clearly labelled partial coverage. Gross profit requires revenue and complete
   COGS for the same scope, period and currency. A covered subset is not total
   profit. Never double-count warehouse transfers or returns.
5. **Collections and debt reconciliation.** Check cash-sale, collection,
   advance-use and debt/payment links in existing writers. Present only
   provably non-overlapping monetary entries; otherwise retain separate partial
   measures. Preserve the existing current debt source. Do not fabricate
   historical opening/closing debt or cash balances from current snapshots.
6. **API/UI and isolated verification.** Reuse existing contracts and detail
   pattern. Keep formula/source/status and period/current distinctions visible.
   Test actual API with real auth and disposable PostgreSQL, dates including
   Tashkent boundaries, cancellation/returns, currencies, advance use,
   duplication, incomplete cost and permissions/errors. Re-run relevant sales,
   inventory, payroll and vehicle regression tests entirely in isolation.

## Separate work — not approved for phase 2

New expense entry, delivery expense entry, cash/bank accounts, opening balances,
cash/bank movements and transfers, and missing supplier payment-entry workflows
are **separate write modules**. Before any such implementation, inspect existing
equivalents and propose how to reuse them without competing balances.

Net profit remains unavailable until cost and Top Mart expense completeness is
established. Do not import Diyor payroll/production expenses into Top Mart finance.
No expense module, new journal or bank integration is implicitly authorized here.

## Acceptance criteria

- Every added figure has a verified source, formula, currency/date basis and
  explicit completeness status; unknown values are not silently zero.
- Details reconcile to their displayed totals without duplicate transactions.
- Unsupported figures remain unavailable with a precise missing-data reason.
- Actual API/browser evidence and relevant isolated regression results reported.
- No production interaction or existing operational behavior changed.
- Report remaining gaps before proposing any next implementation phase.
