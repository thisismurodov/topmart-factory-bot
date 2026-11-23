---
name: Vehicle package-label quantities
description: Durable quantity semantics for box labels, partial sales, returns, and vehicle readiness.
---

For dona products, vehicle inventory, handoffs, sales, replenishment, and events are measured in pieces. A physical label claim represents one package: its initial piece count is immutable, while its remaining-piece balance decreases across partial sales. A claim closes as sold only at zero; a return transfers the complete remaining balance and its proportional weight.

Kg-only products must be available for loading when C-03 has positive kg even if piece quantity is zero. Their entered package count controls labels, not inventory pieces; transfer only the measured kg between warehouses.

**Why:** The user reported Shroki missing despite real kg stock and explicitly requested fixing loading without invented piece balances.

**How to apply:** Keep kg availability checks at both selection and final transfer. Do not interpret package count as saleable pieces, and price kg lines by measured weight. Do not assume the older piece-based sale/return/replenishment paths support kg label accounting without separately verifying them.

**Why:** Treating one label as one inventory piece made a 100-piece box produce 100 labels and made partial sales impossible without corrupting label ownership. Claim count and stock quantity are different units.

**How to apply:** Snapshot package capacity when the handoff item is created; prepare `ceil(piece quantity / package capacity)` labels, allowing a smaller final package. In production, verify the created handoff exposes the expected package-capacity snapshot before preparing labels; stop and cancel if it does not, because a stale deployment can otherwise create one label per piece. Allocate sales FIFO by load-event chronology, not claim ID. Aggregate readiness from remaining pieces and show physical-label count separately. Legacy claims remain one initial/remaining piece unless already sold or returned.

Explicit vehicle-loading total kg must be representable in 0.0001 kg units. Legacy piece/box requests must divide exactly by piece quantity; measured-package requests instead preserve the total through cumulative label-weight rounding and use each label's actual rounded weight for its claim.

**Why:** The user approved four-decimal precision after measuring 10 pieces at 255 grams: each piece must remain 0.0255 kg, including partial single-piece sales/returns. A display-only or profile-only precision change leaves ledger residue.

**How to apply:** Validate explicit totals before creating a handoff; derive per-piece values from integer 0.0001 kg units, never floating-point modulo. Preserve explicit-vs-profile-derived intent in idempotency fingerprints. Widen all affected snapshot columns together via an explicit transactional migration; do not recalculate old stocks or labels.

For kg products in the warehouse bot's vehicle-loading flow, ask for measured total kg first, then physical package count, and issue one label per entered package. For dona products, ask for actual pieces and derive kg and label count from the product's per-piece weight and pieces-per-box profile. Never interpret package count as pieces.

**Why:** The user clarified the distinction after the universal kg/package prompt misrepresented a piece-counted product. Measured 20.55 kg / 9 packages must preserve total kg; 1000 pieces at 0.115 kg and 100 pieces/box must yield 115 kg and ten labels without asking kg again.

**How to apply:** Display the division and rounding explanation. Six labels at 2.2833 kg and three at 2.2834 kg preserve this example's total. Preserve historical labels and existing inventory; other piece/box clients retain their existing behavior.

The owner explicitly confirmed the kg-product label rule: “Oram soni / Kg / Shu usulda kg/oramsoni ishlaydi bu kglik mahsulotlarda” — divide measured total kg by roll count for label weights, even when individual rolls can differ.

**Why:** The owner accepted the total-weight average after the difference from individually weighed roll labels was explained.

**How to apply:** Keep total-kg/roll-count allocation for kg products; do not introduce mandatory individual-roll weighing. Label weights are allocated averages, not claims that each roll was separately weighed.

The owner reaffirmed that dona products have a specified per-piece kg in the product profile; kg products commonly have “1 kg” in the profile, which is a sale-unit basis, not the weight of an actual roll. A roll named “4 kg” may weigh 4.3 kg or 3.8 kg. Do not add a mandatory measured-kg prompt to dona loading based on the earlier ambiguous approval.

**Why:** The owner corrected that interpretation immediately: entering measured kg and package count is the kg-product label flow, not a replacement for dona-profile calculations.

**How to apply:** Preserve dona count → profile/verified-receipt weight and package-capacity labels; preserve kg measured total → physical package count. Do not overwrite dona product profiles using vehicle physical-count averages. The owner confirmed Perchatka Zebra packaging is 12 sale units.

Replenishment targets must not cap vehicle loading. Keep real source-stock guards and shared locking, but do not compare package counts or requested pieces against a target as a maximum.

**Why:** The user explicitly asked to remove the loading limit after a multi-product cart failed at final submission.

**How to apply:** Targets may still support replenishment recommendations. Preserve failed carts on re-entry and archive legacy dona package inputs for correction rather than silently converting them to pieces.

## Kg allocation and cutover boundary

Kg claim balances use measured package total minus append-only allocated weight. The integer claim remainder is a package-presence marker, not kg. For kg allocations/events, quantity denotes package participation; only allocated weight is kg stock authority. Partial sales may reference the same package more than once.

**Why:** Existing claim remainder and return quantity are integer package counts, while kg sale allocations already store exact four-decimal weight. Reinterpreting those counts as kg would corrupt inventory and summaries.

**How to apply:** Close a kg claim only when its weight is exhausted. Kg returns move weight and zero inventory pieces. Aggregate report kg from allocation/return weights, not event count times nominal unit weight. Refuse inventory/claim weight mismatches until an approved physical-count cutover; never assign old unallocated sales to arbitrary packages.

## Physical opening stock provenance

Owner-authorized physical opening stock is not a purchase, production run, printed-label confirmation, or transfer out of C-03. Never invent one of those events to make sales accept the stock. Preserve historical sales and passports; retire prior active claims with an audit trail.

**Why:** The owner supplied an exhaustive count and explicitly confirmed it represents the current balance even after disclosed later-timestamped movements. Original source warehouses and physical label identities were not supplied. Inventing C-03 provenance would make returns move stock to an unverified destination.

**How to apply:** Opening accounting passports remain unprinted. Self-source opening records deliberately fail existing vehicle-to-vehicle return gates; establish verified return provenance before enabling those returns. Keep unknown-price new products out of the sales catalog until the owner supplies prices. Do not automatically re-enable deliberately hidden products during a stock reset.