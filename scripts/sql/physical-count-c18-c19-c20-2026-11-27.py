"""C-18 / C-19 / C-20 real sanoq: eski nomlarni o'chirish, sanoqdagi nomlarni qo'yish.

Egasi ko'rsatmasi (2026-11-27): shu 3 konteynerdagi barcha eski nomlar o'chiriladi,
sanoqdagi nomlar kg + qop/o'ram soni bilan qo'yiladi; narx va profilni egasi o'zi to'ldiradi.
Boshqa konteynerlar tegilmaydi. Ishga tushirish: python3 <file> [--commit]
"""
import json, os, sys
from decimal import Decimal as D
import psycopg2, psycopg2.extras

COMMIT = "--commit" in sys.argv
BY = "owner-confirmed-physical-count"
STATE = "/home/runner/workspace/.local/state"

# (nom, qop/o'ram, kg, product_type)
COUNTS = {
    "C-18": ("2026-11-25", "attached_assets/1_IMG_9953_1795801723911.jpeg", [
        ("PP Arqon 1Q 14mm Qizil", 40, "402.25"), ("PP Arqon 1Q 14mm Qora", 44, "449.80"),
        ("PP Arqon 1Q 12mm Qizil", 10, "61.75"), ("PP Arqon 1Q 14mm Oq", 17, "108.85"),
        ("PP Arqon 1Q 16mm Oq", 5, "62.05"), ("PP Arqon 1Q 16mm Qora (PA-Sariq)", 102, "1370.75"),
        ("PP Arqon 1Q 10mm Sariq", 27, "152.90"), ("FDY Yumaloq Fil 14mm", 38, "320.00"),
        ("FDY Tros 12mm", 40, "214.10"), ("PP Arqon 1Q 12mm Chupor (PA-Sariq)", 59, "315.00"),
        ("PP Arqon 1Q 14mm Qora (PA-Sariq)", 133, "979.30"), ("PP Arqon 1Q Aralash Oq (PA-Oq)", 226, "2770.70"),
        ("PP Arqon 1Q Ko‘k BSF (PA-Sariq)", 38, "371.65"), ("Polyamide Arqon 1Q Oq", 32, "166.80"),
        ("PP Arqon 1Q Pushti (PA-Oq)", 16, "105.35"), ("Polyamide Arqon 1Q Oq 16mm (PA-Zubr)", 39, "609.70"),
        ("Polyamide Arqon 1Q Oq 14mm", 75, "790.80"), ("PP Arqon 1Q Oq 18mm", 43, "327.35"),
        ("Alpinist 14mm", 71, "690.10"), ("Alpinist 16mm", 12, "162.30"), ("Alpinist 12mm", 17, "110.75"),
        ("PP Arqon 1Q 18mm Qora (PA-Sariq)", 27, "273.40"), ("PP Arqon 1Q 12mm Oq", 131, "933.05"),
    ], 1242, "11748.70"),
    "C-19": ("2026-11-27", "attached_assets/0_IMG_0008_1795801239286.jpeg", [
        ("Qop ip Qizil 2 kg", 31, "760.95"), ("Qop ip Yashil 2 kg", 92, "2261.00"),
        ("Passport Tola ip", 13, "648.50"), ("Polyamide Sariq 187", 5, "45.50"),
        ("Polyamide Qizil 187", 9, "75.35"), ("Polyamide Ko‘k 187", 11, "96.15"),
        ("Polyamide Oq 144", 11, "51.05"), ("Polyamide Oq 187", 3, "23.25"),
    ], 175, "3961.75"),
    "C-20": ("2026-11-26", "attached_assets/0_IMG_0009_1795801723911.jpeg", [
        ("Nylon 210/45", 13, "26.00"), ("Nylon 210/60", 604, "1208.00"), ("Nylon 210/90", 80, "160.00"),
        ("FDY Igna Strupa", 361, "6104.40"), ("Strupa 12 talik Sariq PA", 110, "2505.80"),
        ("Passport Strupa / 24 talik", 24, "201.00"), ("Yashil Strupa 16 talik", 7, "206.40"),
        ("Passport Strupa / 16 talik", 7, "70.00"), ("Yashil Strupa 24 talik", 45, "600.00"),
    ], 1251, "11081.60"),
}
# Avvalgi turini saqlaydigan nomlar (qolganlari 'finished'); xom/yarim tayyor xomashyo bo'limida ham ko'rinadi.
TYPES = {"Qop ip Qizil 2 kg": "pre-finished", "Qop ip Yashil 2 kg": "pre-finished",
         "Passport Tola ip": "raw", "FDY Igna Strupa": "pre-finished"}
# Yangi ro'yxatda aynan shu nom bilan bor — profili (narxi) saqlanadi.
KEEP_PRODUCT = {"FDY Igna Strupa"}

conn = psycopg2.connect(os.environ["RAILWAY_DATABASE_URL"])
cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
cur.execute("SET lock_timeout = '20s'"); print("locking", flush=True)
cur.execute("""LOCK TABLE public.inventory, public.stock_movements, public.products,
               public.raw_materials, public.audit_logs, public.warehouses IN SHARE ROW EXCLUSIVE MODE""")
cur.execute("SELECT now() ts")
ts = cur.fetchone()["ts"]; print("locked", ts, flush=True)
report = {"time": str(ts), "containers": {}}

for wh, (count_date, photo, rows, bags_total, kg_total) in COUNTS.items():
    assert sum(r[1] for r in rows) == bags_total and sum(D(r[2]) for r in rows) == D(kg_total), wh
    print("start", wh, flush=True)
    ref = f"physical-count:{wh}:{count_date}:replace-names"
    cur.execute("SELECT id FROM public.warehouses WHERE name=%s", (wh,))
    wid = cur.fetchone()["id"]
    snap = json.load(open(f"{STATE}/{wh}-system-before-count-20261127.json"))
    cur.execute("SELECT id,product,quantity,weight_kg,product_type,item_id FROM public.inventory WHERE warehouse_id=%s ORDER BY product FOR UPDATE", (wid,))
    live = cur.fetchall()
    assert json.loads(json.dumps(live, default=str)) == snap["rows"], f"{wh}: snapshotdan keyin o'zgargan"
    # 1) eski qatorlarni chiqarish va o'chirish
    old_names = set()
    for r in live:
        old_names.add(r["product"])
        if r["quantity"] or r["weight_kg"]:
            cur.execute("""INSERT INTO public.stock_movements(product,quantity,movement_type,from_warehouse_id,note,created_by,created_at,product_type,item_id,weight_kg,reference,reason)
                VALUES (%s,%s,'OUT',%s,%s,%s,%s,%s,%s,%s,%s,'physical_count_adjustment')""",
                (r["product"], r["quantity"], wid, f"{wh}: real sanoq — eski nom o‘chirildi (savdo yoki xarid emas)",
                 BY, ts, r["product_type"], r["item_id"], r["weight_kg"], ref))
        cur.execute("""INSERT INTO public.audit_logs(table_name,action,record_id,changed_by,old_data,new_data,created_at)
            VALUES ('inventory','DELETE',%s,%s,%s,%s,%s)""",
            (str(r["id"]), BY, json.dumps({**r, "warehouse_id": wid}, default=str, ensure_ascii=False),
             json.dumps({"count_reference": ref, "reason": "eski nom o‘chirildi"}, ensure_ascii=False), ts))
        cur.execute("DELETE FROM public.inventory WHERE id=%s", (r["id"],))
    # 2) faqat shu konteynerlarda yashagan eski nomlarni katalogdan o'chirish
    deleted_products, deleted_raw, kept = [], [], []
    for name in sorted(old_names - KEEP_PRODUCT):
        cur.execute("SELECT count(*) n FROM public.inventory WHERE product=%s", (name,))
        if cur.fetchone()["n"]:
            kept.append(name); continue  # boshqa konteynerda turibdi — tegilmaydi
        for table, key, bucket in (("products", "name", deleted_products), ("raw_materials", "name", deleted_raw)):
            cur.execute(f"DELETE FROM public.{table} WHERE {key}=%s RETURNING *", (name,))
            for d in cur.fetchall():
                bucket.append(name)
                cur.execute("""INSERT INTO public.audit_logs(table_name,action,record_id,changed_by,old_data,new_data,created_at)
                    VALUES (%s,'DELETE',%s,%s,%s,%s,%s)""", (table, str(d["id"]), BY,
                    json.dumps(d, default=str, ensure_ascii=False), json.dumps({"count_reference": ref}), ts))
    # 3) sanoqdagi nomlarni qo'yish
    for name, bags, kg in rows:
        kg = D(kg); ptype = TYPES.get(name, "finished")
        cur.execute("SELECT 1 FROM public.products WHERE name=%s", (name,))
        if not cur.fetchone():
            assert name not in KEEP_PRODUCT
            cur.execute("""INSERT INTO public.products(name,sku,unit_type,rate_type,rate,default_sale_price,weight,in_sales,in_production,active)
                VALUES (%s,'','kg','kg',0,0,1,false,false,true)""", (name,))
        else:
            assert name in KEEP_PRODUCT, f"{name} katalogda allaqachon bor"
        if ptype != "finished":
            cur.execute("SELECT id FROM public.raw_materials WHERE name=%s", (name,))
            if cur.fetchone():
                cur.execute("""UPDATE public.raw_materials SET current_stock=(SELECT COALESCE(SUM(weight_kg),0) FROM public.inventory WHERE product=%s)+%s WHERE name=%s""", (name, kg, name))
            else:
                cur.execute("""INSERT INTO public.raw_materials(name,unit,unit_type,default_cost,current_stock,minimum_stock,currency,active)
                    VALUES (%s,'kg','kg',0,%s,0,'USD',true)""", (name, kg))
        cur.execute("""INSERT INTO public.inventory(warehouse_id,product,quantity,weight_kg,product_type)
            VALUES (%s,%s,%s,%s,%s) RETURNING id""", (wid, name, bags, kg, ptype))
        iid = cur.fetchone()["id"]
        cur.execute("""INSERT INTO public.stock_movements(product,quantity,movement_type,to_warehouse_id,note,created_by,created_at,product_type,weight_kg,reference,reason)
            VALUES (%s,%s,'IN',%s,%s,%s,%s,%s,%s,%s,'physical_count_adjustment')""",
            (name, bags, wid, f"{wh}: real sanoq — {bags} qop/o‘ram, {kg} kg (savdo yoki xarid emas)", BY, ts, ptype, kg, ref))
        cur.execute("""INSERT INTO public.audit_logs(table_name,action,record_id,changed_by,old_data,new_data,created_at)
            VALUES ('inventory','INSERT',%s,%s,NULL,%s,%s)""", (str(iid), BY, json.dumps({
                "product": name, "warehouse_id": wid, "quantity": bags, "bags": bags, "weight_kg": str(kg),
                "product_type": ptype, "count_reference": ref, "count_date": count_date, "count_photo": photo,
                "source_snapshot_at": snap["snapshot_at"]}, ensure_ascii=False), ts))
    cur.execute("SELECT count(*) n, SUM(quantity) q, SUM(weight_kg) kg FROM public.inventory WHERE warehouse_id=%s", (wid,))
    chk = cur.fetchone()
    assert chk["n"] == len(rows) and chk["q"] == bags_total and chk["kg"] == D(kg_total), (wh, chk)
    report["containers"][wh] = {"reference": ref, "old_rows_removed": len(live), "new_rows": len(rows),
        "bags": bags_total, "kg": kg_total, "deleted_products": deleted_products,
        "deleted_raw_materials": deleted_raw, "kept_old_names_elsewhere": kept}

print(json.dumps(report, ensure_ascii=False, indent=1))
if COMMIT:
    conn.commit()
    json.dump(report, open(f"{STATE}/C18-C19-C20-sanoq-20261127-applied.json", "w"), ensure_ascii=False, indent=1)
    print("COMMITTED")
else:
    conn.rollback(); print("DRY RUN — ROLLBACK")
