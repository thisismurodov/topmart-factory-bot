# Katalog migratsiyasi — tasdiqlash hisoboti

- Mahsulotlar: 344 → 344 (yangi xomashyo mahsuloti: 11)
- Retseptlar (ID): 4
- Joy × mahsulot qoldig'i o'zgargan: 0
- Ledger qatorlar soni o'zgargan jadvallar: yo‘q
- product_id bo'sh qatorlar: yo‘q
- Xomashyo qatorlari ID farqi: yo‘q; birlik farqi: yo‘q
- Natija: **MOS**

## Qadamlar

- `01_schema`: {"product_id_columns_added": ["main.inventory.product_id", "main.stock_movements.product_id", "main.batches.product_id", "main.sales.product_id", "main.sale_items.product_id", "main.wip_movements.product_id", "main.wip_movements.raw_material_product_id", "main.product_materials.product_id", "main.production_labels.product_id", "main.packer_product_assignments.product_id", "dist.vehicle_handoff_items.product_id", "dist.vehicle_sale_allocations.product_id", "dist.vehicle_stock_targets.product_id", "dist.vehicle_return_items.product_id", "dist.vehicle_replenishment_requests.product_id", "dist.vehicle_reconciliation_items.product_id"], "can_be_sold_from_in_sales": 127}
- `03_classify`: {"exact_links": ["FDY Igna Strupa", "1-5 metr Sholcha Sariq", "0.4 mm Babin Sariq", "0.4 mm Babin K/Qora", "0.6 mm Babin Sariq", "0.5 mm Babin Qora", "0.5 mm Babin Sariq", "Sholcha Maloshni", "Qop ip 1 kg", "Qop ip Qizil 2 kg", "Qop ip Yashil 2 kg", "Passport Tola ip"], "new_products": ["Polipropilen CF 1000D Ko'k", "Polipropilen CF 1000D Qizil", "Polipropilen CF 1000D Sariq", "Polipropilen CF 1000D Yashil", "Polipropilen CF 1500D Qora", "FDY Polyester (Raw)", "Polipropilen CF 1000D Qora", "Polipropilen CF 1500D Ko'k", "Polipropilen CF 1500D Qizil", "Polipropilen CF 1500D Sariq", "Polipropilen CF 1000D Oq"], "review_items": 143, "ledger_orphan_names": 142}
- `02_full_reset`: {"summary": {"deleted": 0, "archived": 37, "gate_closed": 143, "zeroed_rows": 169}, "reference": "full-reset:2026-11-28", "new_product_maps_at_reset": 11}
- `04_owner_links`: {"raw_links": 1, "name_aliases": 142}
- `05_backfill_product_id`: {"filled": {"main.inventory.product_id": 190, "main.stock_movements.product_id": 2023, "main.batches.product_id": 375, "main.sales.product_id": 0, "main.sale_items.product_id": 230, "main.wip_movements.product_id": 0, "main.wip_movements.raw_material_product_id": 0, "main.product_materials.product_id": 7, "main.production_labels.product_id": 12208, "main.packer_product_assignments.product_id": 41, "dist.vehicle_handoff_items.product_id": 310, "dist.vehicle_sale_allocations.product_id": 472, "dist.vehicle_stock_targets.product_id": 56, "dist.vehicle_return_items.product_id": 0, "dist.vehicle_replenishment_requests.product_id": 17, "dist.vehicle_reconciliation_items.product_id": 0}}
- `06_recipes`: {"recipes": 4, "skipped_self_consuming": ["#86 0.5 mm Babin Sariq", "#87 0.6 mm Babin Sariq", "#88 1-5 metr Sholcha Sariq"], "source_rows": 7}
- `07_production_ledger`: {"department_warehouses": [{"id": 38, "name": "Bo‘lim: Arqon Bo'lim 3", "production_line_id": 6}, {"id": 39, "name": "Bo‘lim: Lenta 1", "production_line_id": 8}, {"id": 40, "name": "Bo‘lim: Qop Ip", "production_line_id": 9}, {"id": 41, "name": "Bo‘lim: Arqon Bo'limi", "production_line_id": 10}, {"id": 42, "name": "Bo‘lim: Naycha", "production_line_id": 97}], "inventory_alias_duplicates": []}
