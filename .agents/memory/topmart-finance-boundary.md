---
name: Top Mart finance scope
description: User-required accounting separation, audit-first workflow, and production safety for the general finance module.
---

Top Mart is to be accounted for as an economic entity separate from Diyor. Diyor supplies are Top Mart purchases/payables, not Top Mart sales revenue. Transfers between Top Mart warehouses are neither revenue nor expense.

Foydalanuvchi tasdiqladi: “Top Mart’ga berilgan barcha mahsulotlar nasiyaga berilgan. Naqd deb belgilangan hujjatlar noto‘g‘ri tasniflangan; bu hujjatlar bo‘yicha haqiqiy naqd to‘lov bo‘lmagan.”

**Why:** Bu biznes dalili bazadagi naqd/paid belgisi o‘z-o‘zidan pul o‘tganini isbotlamasligini aniqlashtiradi.

**How to apply:** Tarixiy yetkazishlarni tekshirishda shu tasdiqqa tayanish; avval tuzatilgan nasiyani qayta qo‘shmaslik. Keyingi haqiqiy to‘lovlarni alohida dalil bilan tekshirish. Bu qoida production yozuvini tuzatishga ruxsat emas — har bir amalga alohida tasdiq kerak.

**Why:** The user explicitly requested an independent “Umumiy moliya” module and prioritizes correct calculations over merely finishing quickly.

**How to apply:** Reuse existing sales, payment, debt, inventory and costing sources rather than create competing balances. Keep revenue, cash received and profit separate. Missing or unproven amounts must be shown as insufficient data, never silently zero or estimated.

For this finance-module work, show the audit and implementation plan before coding. Do not modify production data or deploy.

**Why:** The user explicitly repeated these boundaries when authorizing the audit.

**How to apply:** Do not connect to the production database, even for inspection, under the current finance-work authorization. Inspect repository sources and use an isolated database for implementation and tests. Check existing startup migrations before starting any new service against a database. Production access, historical balance corrections, startup restructuring or rollout require separate authorization.

The user confirmed that the approved finance work remains read-only source integration and dashboard display, including phase 2. Do not add expense/cash-bank entry modules, new financial registers, a second FIFO engine or parallel debt/balance systems. Report test results and remaining gaps at each stage before progressing in the approved order.

**Why:** The user repeated that speed must not introduce incorrect accounting or duplicate sources of truth.

**How to apply:** Keep missing measures explicitly unavailable, especially net profit. Test both SQL/API behavior on an isolated database and the dashboard presentation; distinguish fixture-based verification from live integration.

For historical payment correction rehearsals, report balance/status correctness separately from cash/credit classification correctness.

**Why:** A narrowly authorized status/amount correction can leave a contradictory cash label. Passing the amount checks must not be presented as a complete classification fix or as production approval.

**How to apply:** Preserve the authorized field boundary, disclose any remaining classification mismatch, and use explicitly synthetic fixture evidence only for technical behavior, not as proof of actual historical items or dates.

The user accepts saved-audit amounts in synthetic local fixtures as evidence for a historical correction's technical behavior, with production correction always requiring separate approval.

**Why:** The user accepted the isolated rehearsal and separately authorized completing cash/credit classification in the test, not in production.

**How to apply:** Verify status, payment type, paid/debt amounts and the no-cash audit explanation together; report this as a local rehearsal, never as confirmation of current production balances.
