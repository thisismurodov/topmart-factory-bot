---
name: Remote label recovery operations
description: Avoid long cross-network transactions and preserve immutable passport identities during recovery.
---

For owner-authorized handoff recovery, prefer the deployed authenticated API over running hundreds of sequential database queries from the workspace inside one long transaction.

**Why:** A large label batch's cross-network create/prepare loop repeatedly exceeded shell-call windows and held inventory locks while other startup schema work waited. The same operation completed promptly through the deployed API.

**How to apply:** Use stable idempotency keys, verify current state after an interrupted call, and do not retry stock movement blindly. For an authorized replacement, prepare and verify the complete replacement before cancelling the untransferred original. Do not mark replacement labels printed until actual printing is confirmed. If atomic replacement is needed as a reusable feature, implement it server-side.

Issued passport weights are protected by database immutability checks, not just application conventions. Do not disable that protection to repair a bad snapshot; replacement passports require new barcodes.

**Why:** Preserving an old barcode while silently changing its printed weight would make the physical paper disagree with its recorded identity.
