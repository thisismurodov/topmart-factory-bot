---
name: Recipe consumption paused
description: Owner paused recipe-based component deduction on 2026-12-01 by removing all product_recipes rows; how to restore.
---
Egasi (2026-12-01): retsept bo'yicha sarf hozircha to'xtatilsin. Barcha 4 product_recipes qatori o'chirildi (kod o'zgarmadi — retsepti yo'q mahsulot sarf qilmaydi).
**Why:** Reja ip 100 gr Qora/Sariq retsepti bo'lim babinini talab qilardi; bo'limda qoldiq yo'q va line_id bo'sh → Risolat partiyasi saqlanmay qolardi.
**How to apply:** egasi so'ramaguncha retsept qo'shmang. Qaytarish uchun nusxa: .local/state/product-recipes-paused-2026-12-01.json (+ audit_logs RECIPE_DELETE). Qaytarilganda foyda hisobidagi xomashyo tannarxi ham qaytadi.
- Kurtka products (2026-12-03) are the owner-approved exception: they have recipes and deduct from their department.
