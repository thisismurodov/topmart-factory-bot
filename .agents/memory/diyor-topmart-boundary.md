---
name: Diyor Mahsulotlari ERP and Top Mart boundary
description: Confirmed business identity, catalog flags, C-03 ownership, and Telegram vehicle-label lifecycle.
---

Diyor Mahsulotlari ERP is the factory system. Top Mart is Diyor Mahsulotlari's own fixed distributor/customer, mapped to the canonical C-03 finished-goods warehouse rather than a user-selectable customer or warehouse.

**Why:** The user explicitly separated factory accounting from distribution accounting. A Diyor-to-Top-Mart sale is a real completed ERP sale and credits C-03; agent-to-shop sales remain only in Top Mart distribution analytics.

**How to apply:** Keep Top Mart/C-03 configuration read-only and fail closed if either identity changes. Diyor products retain their production flag; Top-Mart-only external products are sellable but must stay out of factory production.

On 2026-10-17 the user clarified that all products supplied to Top Mart up to that point were supplied on credit, including sales mistakenly marked as cash.

**Why:** The user explicitly said “Top Martga berilgan hamma mahsulotlar nasiyaga berilgan naqdga berilganlarni ham nasiyaga o'tqaz”.

**How to apply:** Treat this as the business explanation for historical payment corrections, not authorization to reset later genuine payments or force future sales to credit.

The user now requires the bot's “Tovar kiritish” production flow to record a Diyor-to-Top-Mart credit sale whenever C-03 is selected as the destination.

The user explicitly chose: show the warning first; “Tasdiqlasam nasiya savdoni yozsin.” Do not silently create the debt merely upon warehouse selection.

**Why:** C-03 belongs to Top Mart; production entry must not bypass Top Mart's purchase debt. The selected worker receives production attribution, not the customer debt.

**How to apply:** This is a requested future-flow rule, not evidence that it is implemented. Preserve production/payroll accounting, credit C-03 stock only once, and keep the sale and debt atomic. Do not reinterpret external supplier purchases as Diyor sales or rewrite previous receipts without separate authorization.

Vehicle loading is Telegram-first and limited to an omborchi role (admins may also operate it). A new barcode label is generated for each physical package using the product's package capacity; operator-entered quantity and total kg are allocated across those labels.

**Why:** This final policy supersedes the earlier plan to reuse production barcodes during vehicle loading.

**How to apply:** Preparing or printing labels never moves inventory. C-03 decreases and vehicle stock increases only after the final physical stock-transfer confirmation. Preserve authentic historical handoffs in their stored generated/existing mode; never blanket-backfill label modes.

Superadmin must retain every omborchi capability. Omborchi may use warehouse receipts, issues, and inter-warehouse transfers like the superadmin, without receiving unrelated admin-panel permissions.

**Why:** The user explicitly requested warehouse-operation parity for these roles.

**How to apply:** Keep warehouse menus and permission checks aligned for admin and omborchi; do not confuse this with granting global administration or bypassing vehicle final-transfer rules.