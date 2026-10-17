---
name: DM-001 pilot scope freeze
description: Business scope explicitly approved for the first NAVRUZBEK / DM-001 pilot.
---

Two agent profiles share the same physical DM-001 vehicle. Both profiles' sales must deduct the same vehicle stock, and the agent catalog must show only actually loaded products with remaining stock.

**Why:** The user explicitly clarified that both agents use one vehicle, superseding the single-seller assumption.

**How to apply:** Shared access is limited to the two profiles explicitly identified by the user, not all agents. Preserve seller attribution and historical sales, and enforce shared stock checks transactionally. Prepared or merely printed handoffs are not loaded inventory.

The first pilot is limited to one loop: warehouse → individual labels → physical handoff → DM-001 stock → Distribution Bot sale → stock decrease → replenishment → one private warehouse Telegram recipient.

Field Assistant vehicle sales, general multi-agent/multi-vehicle rollout beyond the two explicitly authorized shared profiles, damaged or quarantine returns, advanced reconciliation stock adjustments, and new analytics are excluded. Normal returns and read-only weekly expected/physical/difference reporting remain in scope.

**Why:** The user froze scope to close only the private Telegram notification and real DTP-4207 acceptance blockers without further architecture expansion.

**How to apply:** Do not implement excluded capabilities as pilot prerequisites. Keep flags and bootstrap off until both blockers pass, deployment revision is verified, and the user separately issues NAVRUZBEK / DM-001 PILOT GO.

The user issued PILOT GO on 2026-08-28 after exact revision and zero-state verification. The NAVRUZBEK / DM-001 Distribution Bot gate is now intentionally enabled; do not treat the pilot as awaiting activation.

On 2026-10-09 the user confirmed that the earlier DM-001 loading of 200 pieces and sales of 170 pieces were only tests, not physical operations.

**Why:** The user had not physically handed over goods and wanted to start the real process after understanding it. The remaining 30-piece system balance must not be represented as verified physical stock.

**How to apply:** Before real loading, reconcile this test history and source warehouse physical counts. This confirmation does not authorize deleting sales, resetting inventory, or treating other products in the same sales as test data.

The user also stated on 2026-10-09 that no physical goods had yet been placed in C-03 and that its current goods balances would be corrected manually.

**Why:** Existing C-03 balances are not a verified physical opening count.

**How to apply:** Establish an explicitly approved opening-balance correction before guiding real receipts or vehicle loading. Do not interpret this statement alone as permission to delete history or reset production balances.

The user subsequently authorized safely zeroing C-03 and DM-001, with backup first and other warehouses and unrelated sales untouched.

**Why:** This is a narrow correction of test balances before physical operation, not a general inventory reset.

**How to apply:** Preserve sales history, account for live label claims and open loading requests, and do not silently expand to historical source warehouses. Do not misclassify a test write-off as a real sale or physical return merely to satisfy existing label statuses. A failed backup blocks execution.