---
name: Reja ip department payroll
description: product_rate_pooled pay mode and Reja ip line setup state
---
Reja ip line (prod id 196, warehouse 43) pays role reja_ip via pay_mode 'product_rate_pooled': Σ(units × products.rate) ÷ role members; batch enterer (Risolat/omborchi) gets nothing.
**Why:** owner rule 2026-12-02; workers Dilnozaxon (not Arqon's Dilnoza), Gulhumor, Zuhraxon3.
**How to apply:** old code treats unknown pay_mode as pooled × lrc.rate (0) → switch the 9 Reja ip products to ROLE_BASED_KG/line 196 only AFTER bot+API release (.local/state/reja-ip-stage2-products.sql).
