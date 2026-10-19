"""Owner-requested Diyor -> Top Mart 12% price alignment; dry-run by default.

Only active, sale-enabled production products with canonical SKU links.
Default UZS; --usd uses the fetched CBU USD rate and records its date.
Never change Diyor supply prices, external goods, historical sales, or debts.
"""
import json
import os
import sys
import urllib.request
from decimal import Decimal
import psycopg2
from psycopg2.extras import RealDictCursor, Json

conn = psycopg2.connect(os.environ["RAILWAY_DATABASE_URL"])
try:
    usd = "--usd" in sys.argv
    rate, rate_date = Decimal(1), None
    if usd:
        with urllib.request.urlopen("https://cbu.uz/uz/arkhiv-kursov-valyut/json/USD/", timeout=15) as response:
            fx = json.load(response)[0]
        rate, rate_date = Decimal(fx["Rate"]), fx["Date"]
        assert rate.is_finite() and rate > 0
    with conn.cursor(cursor_factory=RealDictCursor) as cur:
        cur.execute("SET LOCAL lock_timeout='10s'")
        cur.execute("""SELECT p.id product_id,p.name,p.default_sale_price,m.id,
            m.narx old_price,round(p.default_sale_price*1.12*%s)::bigint new_price
          FROM products p JOIN distribution.mahsulotlar m ON m.sku=p.sku
          WHERE p.active AND p.in_sales AND p.in_production AND p.sku<>''
            AND p.currency_type=%s AND p.default_sale_price>0
            AND m.narx IS DISTINCT FROM round(p.default_sale_price*1.12*%s)
          ORDER BY p.id,m.id FOR UPDATE OF p,m""", (rate, "USD" if usd else "UZS", rate))
        rows = cur.fetchall()
        for row in rows:
            cur.execute("UPDATE distribution.mahsulotlar SET narx=%s WHERE id=%s",
                        (row["new_price"], row["id"]))
            cur.execute("""INSERT INTO audit_logs
              (table_name,action,record_id,changed_by,old_data,new_data)
              VALUES('distribution.mahsulotlar','topmart-markup-12-reconcile',%s,
              'owner-confirmed',%s,%s)""",
              (str(row["id"]), Json({"narx": row["old_price"]}),
               Json({"narx": row["new_price"], "supply_price": str(row["default_sale_price"]),
                     "product_id": row["product_id"], "multiplier": "1.12",
                     "fx_rate": str(rate), "fx_date": rate_date})))
        print(json.dumps({"changed": len(rows), "apply": "--apply" in sys.argv,
                          "items": rows}, default=str, ensure_ascii=False))
    if "--apply" in sys.argv:
        conn.commit()
    else:
        conn.rollback()
except BaseException:
    conn.rollback()
    raise
finally:
    conn.close()
