---
name: Unified catalog migration gate
description: Durable constraints for activating the unified product catalog (kinds, permissions, profile, ID recipes).
---
**Rule:** the catalog schema is created only by the one-time cutover migration and only on production after the owner's separate GO; app code keeps legacy behaviour until the migration has fully completed. Never add catalog DDL to bot/API init or the Drizzle products schema.
**Why:** the owner forbade production writes/ALTERs before GO, and dev workflows plus the published app share the production DB.

**Rule:** fuzzy or unit-mismatched names never auto-link; they stop the migration until the owner resolves them, and a raw material may only map to a product with the same unit (no silent quantity reinterpretation). Raw-typed ledger rows take identity from the approved raw-material mapping, not from a same-name product.
**Why:** a code review rejected name-only backfill and unit swaps because they silently produce wrong identities and quantities.
**How to apply:** a rehearsal stopping at the review gate is the expected outcome until the owner answers; test full completion only on a throwaway loopback DB.
