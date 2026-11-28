---
name: Full reset runs at the migration gate
description: Why the real-count full reset runs at the catalog-migration review gate, and why count writes must carry explicit product identity.
---
Run the full reset only after the catalog migration stops at its review gate, then resume the migration.
**Why:** a reset before the migration cannot resolve a raw-vs-product unit clash (e.g. "Qop ip 800 gramm": kg raw vs dona product) without a silent wrong-unit link; at the gate each open item gets its own exact-name identity instead. Never auto-link similar or case-only names.
**How to apply:** any script that moves stock after the migration must pass the row's own product_id explicitly — the fill trigger resolves by name and would pick the same-name identity of the other unit.
