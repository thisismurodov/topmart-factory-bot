---
name: Top Mart version freeze intent
description: User wants a complete readiness report before stopping feature updates.
---

Top Mart V1 is frozen for feature development. Only mandatory finalization is authorized: C-03 boundaries, employee access revocation, superadmin-only stock corrections, financial reconciliation, the existing vehicle pilot, and release/monitoring/backup verification.

**Why:** The user accepted the readiness report and explicitly authorized only its mandatory finalization work.

**How to apply:** No new AI, analytics, design, Field vehicle sales, multi-vehicle rollout, or full WIP. Do not deploy without separate permission or mutate production data. Use isolated test data, test changes, and report DONE / FAILED / NOT VERIFIED / PRODUCTION RISK / V1 RELEASE STATUS / NEXT ACTION. Ask before adding a feature needed for verification.

Readiness evidence must distinguish a passing defect-reproduction test from a passing acceptance test, and a synthetic backup restore from recovery of an actual production backup.

**Why:** Both checks can be green while the business requirement remains unmet; counting them as release approval would hide known accounting or recovery risks.

**How to apply:** Report reproduced defects under FAILED and unavailable production/printer evidence under NOT VERIFIED, even if the diagnostic suite passes.