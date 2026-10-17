---
name: Vehicle package-label quantities
description: Durable quantity semantics for box labels, partial sales, returns, and vehicle readiness.
---

Vehicle inventory, handoffs, sales, replenishment, and events are always measured in pieces. A physical label claim represents one package: its initial piece count is immutable, while its remaining-piece balance decreases across partial sales. A claim closes as sold only at zero; a return transfers the complete remaining balance and its proportional weight.

**Why:** Treating one label as one inventory piece made a 100-piece box produce 100 labels and made partial sales impossible without corrupting label ownership. Claim count and stock quantity are different units.

**How to apply:** Snapshot package capacity when the handoff item is created; prepare `ceil(piece quantity / package capacity)` labels, allowing a smaller final package. In production, verify the created handoff exposes the expected package-capacity snapshot before preparing labels; stop and cancel if it does not, because a stale deployment can otherwise create one label per piece. Allocate sales FIFO by load-event chronology, not claim ID. Aggregate readiness from remaining pieces and show physical-label count separately. Legacy claims remain one initial/remaining piece unless already sold or returned.

Explicit vehicle-loading total kg must be representable in 0.0001 kg units. Legacy piece/box requests must divide exactly by piece quantity; measured-package requests instead preserve the total through cumulative label-weight rounding and use each label's actual rounded weight for its claim.

**Why:** The user approved four-decimal precision after measuring 10 pieces at 255 grams: each piece must remain 0.0255 kg, including partial single-piece sales/returns. A display-only or profile-only precision change leaves ledger residue.

**How to apply:** Validate explicit totals before creating a handoff; derive per-piece values from integer 0.0001 kg units, never floating-point modulo. Preserve explicit-vs-profile-derived intent in idempotency fingerprints. Widen all affected snapshot columns together via an explicit transactional migration; do not recalculate old stocks or labels.

For the warehouse bot's vehicle-loading flow, ask for measured total kg first, then physical package count, and issue one label per entered package. Do not use profile multiplication for this flow.

**Why:** The user superseded the earlier profile-based flow: 20.55 kg / 9 packages must produce 9 labels, preserving 20.55 kg overall.

**How to apply:** Display the division and rounding explanation. Six labels at 2.2833 kg and three at 2.2834 kg preserve this example's total. Preserve historical labels and existing inventory; other piece/box clients retain their existing behavior.