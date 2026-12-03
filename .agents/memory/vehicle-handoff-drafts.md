---
name: Vehicle loading-cart drafts
description: Why DM-001 Telegram loading carts persist server-side and the rules that keep finalization from duplicating handoffs.
---
Rule: the DM-001 loading cart is a server-side, operator-owned draft, never only bot user_data. Drafts are stock-neutral; every write is revision-guarded (stale → 409) and discard/finalize leave a tombstone instead of deleting, so a late save cannot resurrect a cart.

**Why:** PicklePersistence/session clears and restarts lost half-built carts; review found that any fallback idempotency key or an unlocked create lets one cart become two handoffs.

**How to apply:**
- The bot may create a handoff ONLY with the server-issued draft key of a successfully saved revision — never a session-token fallback; an unsaved/timeout save blocks create (a 409 whose server draft equals the local cart may be adopted).
- Draft-key creates must lock the draft row in the same transaction, require active+matching revision unless replaying an existing handoff, and finalize the draft atomically; reads still self-heal by key.
- Legacy package-as-piece rows are kept verbatim for manual re-entry, never auto-converted.
