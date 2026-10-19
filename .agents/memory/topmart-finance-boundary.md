---
name: Top Mart finance scope
description: User-required accounting separation, audit-first workflow, and production safety for the general finance module.
---

Top Mart is to be accounted for as an economic entity separate from Diyor. Diyor supplies are Top Mart purchases/payables, not Top Mart sales revenue. Transfers between Top Mart warehouses are neither revenue nor expense.

**Why:** The user explicitly requested an independent “Umumiy moliya” module and prioritizes correct calculations over merely finishing quickly.

**How to apply:** Reuse existing sales, payment, debt, inventory and costing sources rather than create competing balances. Keep revenue, cash received and profit separate. Missing or unproven amounts must be shown as insufficient data, never silently zero or estimated.

For this finance-module work, show the audit and implementation plan before coding. Do not modify production data or deploy.

**Why:** The user explicitly repeated these boundaries when authorizing the audit.

**How to apply:** Use read-only production inspection; implementation and write-path tests must use an isolated database. Check existing startup migrations before starting any new service against a database. Historical balance corrections or production rollout require separate authorization.
