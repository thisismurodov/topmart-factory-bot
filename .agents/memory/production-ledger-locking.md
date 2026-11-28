---
name: Production ledger row locking
description: Why the unified ledger writer locks warehouse rows with FOR NO KEY UPDATE, not FOR UPDATE.
---
Lock warehouse rows in the ledger writer with `FOR NO KEY UPDATE`, never `FOR UPDATE`.

**Why:** the same transaction (or a parallel one) inserts production_orders / stock_movements rows that FK-reference warehouses, which takes KEY SHARE on those rows. FOR UPDATE conflicts with KEY SHARE, so parallel "issue to production" calls deadlocked. FOR NO KEY UPDATE still serialises stock changes but is compatible with KEY SHARE.

**How to apply:** any new writer that locks a parent row and then inserts children referencing it (orders, movements) should use FOR NO KEY UPDATE.
