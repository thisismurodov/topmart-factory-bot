---
name: Strupa bo'limi
description: Strupa department setup (2026-12-07) and how the two Dildoras must be registered
---
Live since 2026-12-07: line «Strupa», role `producer` pay_mode individual 3000 so'm/kg, 2 seats; 5 kg products bound (Sariq PA 12 talik, Passport 16/24, Yashil 16/24). Owner chose one rate for all.
Workers not yet registered: owner names them «Dildora 1» and «Dildora 2».
**Why:** workers PK is name and bot registration uses Telegram name — two «Dildora» would collide (second chat links to first worker).
**How to apply:** approve one at a time; rename fresh worker to «Dildora N» (workers + user_roles) before the next /start, then `scripts/cutover/strupa_setup.py --add-worker` with owner GO.
