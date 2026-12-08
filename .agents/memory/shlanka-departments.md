---
name: Shlanka bo'limlari va dona+kg mahsulotlar
description: Shlanka 1/2 setup (2026-12-08), CF dona-sold/kg-paid rule, untouched Top Mart CF Oq, pending recipes
---
Live since 2026-12-08: lines «Shlanka 1»/«Shlanka 2», role `shlanka` product_rate_pooled; products have NO line_id (batch goes to the entering worker's department, like Kurtka). Owner: Marhabo + Malika → Shlanka 1 (not yet registered workers); Shlanka 2 empty for now.
- CF colors sell per **dona** (rangli 125 000, oq 120 000 so'm) but pay/recipe are per **kg** (unit_type='dona', rate_type='kg', 2500/kg). Polyester 7 colors: kg, 3.60 USD, 2500/kg.
- «Shlanka Polipropilen CF Oq» (kg, C-03/DM-001 stock) belongs to Top Mart — owner: "C-03 ga aralashmasligimiz kerak". New white is «… CF Oq (dona)».
- Recipes NOT set: raw not physically counted yet. Owner will send locations: CF Oq ← C-26 (1500 D White); other colors in C-10/11/12/15; Polyester ← Polyester FDY (location TBD). Recipe 1 kg → 1 kg; raw must be moved into the Shlanka department before batches or the bot blocks them.
**Why:** dona-sold/kg-paid needs rate_type≠unit_type; dashboard used to overwrite rate_type with unit_type on every save (fixed 12-08), and bot consumption used dona count for dona products (fixed to use kg when rate_type='kg').
**How to apply:** release bot (consumption fix) + API/dashboard before adding Shlanka recipes. Setup script: scripts/cutover/shlanka_setup.py (do not re-run).

2026-12-08 owner decisions:
- C-06 finished-goods count written (12 rows, 4797.20 kg; CF Sariq not counted = 0).
- Owner will send uncounted raw materials/products to add with FULL profile (price, unit, recipe usage, intended container) at qty 0. Recipes are written/prepared now but ENABLED only after the real count + transfer to department ("Sanoqdan keyin yoqamiz"). products has no storage-location column → keep intended containers as a count plan until counts arrive.
