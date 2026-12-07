---
name: Legacy BOM ghost consumption rows
description: Why "Ishlab chiqarish:" raw OUT rows appeared after cutover and how it was stopped
---
API initDb had a legacy backfill (batches × product_materials) that kept inserting warehouse-less raw OUT rows for NEW post-cutover batches on every API boot (dev or Railway — both use the prod DB). No stock effect, but it polluted outflow history.
2026-12-07 (owner GO): backfill now skips when migration_runs has 99_complete; the 6 post-cutover ghost rows were deleted (copies saved in audit_logs, changed_by owner-go-bom-ghost-20261207). Railway API pinned to branch release/api-no-bom-ghost-20261207.
**Why:** product_materials is write-blocked by a legacy trigger, so the fix had to be in code, not data.
**How to apply:** any future API release branch must include this guard; pre-cutover ghost/backfill rows are legacy history — leave them.
