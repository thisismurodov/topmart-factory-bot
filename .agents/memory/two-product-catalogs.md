---
name: Master product record (ERP vs savdo bot)
description: One master product with module flags; sales catalog is a downstream projection
---
# Master product / projection decision

## User-controlled Top Mart markup

The user wants a dashboard products section showing acquisition price, Top Mart selling price, and an editable per-product percentage. They clarified the percentage means profit added on top of acquisition cost (markup), not gross margin divided by selling price. Saved prices must feed the sales bot.

**Why:** The user wants to decide the markup in the dashboard rather than keep a fixed 12% rule.

**How to apply:** Keep acquisition and resale prices distinct; preserve historical receipt and sale prices. Existing 12% behavior is a legacy default, not a mandatory percentage for every product.

The user also requires bidirectional editing: entering a selling price calculates markup; entering markup calculates the selling price.

**Why:** The user wants to set either the final selling price or the percentage, not be forced to calculate one manually.

**How to apply:** Treat the last edited pricing field as authoritative and convert USD acquisition cost to UZS before calculating markup.

## Top Mart bot-only visibility

The user approved a separate visibility switch for the Top Mart sales bot. Hiding a product must not hide it from the Field agent app, delete its SKU, change stock, or change historical sales. Already selected cart items remain intact; new bot selections must respect the switch.

**Why:** One product and one SKU must support different channel selections without duplicating the product or disabling all sales.

**How to apply:** Keep the existing general sales eligibility independent of this bot-only setting. Hidden products remain manageable and can be shown again from the dashboard.

## External receipt price display

Use the latest receipt's unit cost as an external acquisition-price suggestion only when no explicit Top Mart acquisition price exists. Show the receipt cost separately when an explicit price exists. Receipt totals are UZS; never label them as USD based on the product profile.

**Why:** Receipt entry must not silently replace a deliberately configured price or reprice the sales catalog. Acquisition display had omitted receipt costs altogether.

**How to apply:** Divide receipt total by pieces for dona or measured weight for kg, order by receipt time then ID, and preserve receipt history.

## Diyor / Top Mart pricing distinction

External purchase receipt entry should suggest total acquisition cost from the dashboard's manually entered unit cost, multiplying by pieces for dona or measured kg for kg. The warehouse operator must be able to confirm or override it; absent cost requires manual entry, not a silently saved zero.

**Why:** The user explicitly approved dashboard-derived suggestions with operator confirmation; receipt cost is not retail price or proof of payment.

The user clarified the rule with an explicit example: Diyor supplies at 10,000 UZS and Top Mart sells at 11,200 UZS. Top Mart retail is Diyor supply × 1.12, NOT a 12% discount off retail. To preserve current C-03 retail prices when aligning existing Diyor profiles, divide retail by 1.12.

For an explicitly requested markup repair, preserve Diyor's stated supply price and correct the downstream retail price instead; do not divide supply prices merely to preserve an erroneous retail price. USD supply prices need CBU conversion as well as markup on existing catalog rows, not only newly created rows. Do not use an estimated fallback exchange rate for writing retail prices.

**Why:** The user reiterated that some Top Mart products were still selling at Diyor's unmarked-up price. Preserving that retail price would defeat the requested correction; silently using a guessed FX rate would introduce another incorrect price.

**Why:** These represent different commercial prices (Diyor supply versus Top Mart resale), not duplicate copies of one price.

**How to apply:** Preserve product identity linking; production products derive retail from the Diyor supply price. For external purchases, the user wants receipt cost and entered retail price kept separate, without automatic 12% markup. Do not rewrite historical sale amounts or debt. Publish the new synchronization rule before aligning live supply prices, so the old synchronization code cannot overwrite preserved retail prices on the next edit.

- The ERP product table is the ONE master; per-module participation flags say where each product is used. The distribution sales catalog is a downstream projection keyed by SKU — never a second source of truth.
- **Why:** two independently-edited catalogs required manual "Bog'lash" linking and produced dozens of orphaned sales products; projection-side edits silently diverged from ERP.
- **How to apply:**
  - Create/edit products only through the master API; projections update via sync. Direct projection edits are reserved for legacy unlinked rows (migration only).
  - A module flag must be enforced in that module's *selection and pricing* queries everywhere (dashboard, API, both Telegram bots) — a flag that is stored and displayed but not filtered on is a lie in the UI and will be rejected in review.
  - Historical/report queries stay unfiltered; flags gate selection, not history.

**Update 2026-08-17 (catalog cleanup):** public.products is now a strict bot-subset (58 of 70 bot names) + 3 pre-finished non-sale items; raw_materials rebuilt from live container stock (9 rows: 3 pre-finished + 6 raws). See catalog-cleanup.md.
