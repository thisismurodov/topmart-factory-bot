"""Owner-authorized weight correction. Default dry run; --apply commits.
Only profiles and C-03/DM-001 balances; never edit sales or label passports.
"""
import os, sys, json
from decimal import Decimal as D, ROUND_HALF_UP
import psycopg2
from psycopg2.extras import RealDictCursor, Json

RATIOS = [
 ("10x10 Strupa Rangli",1,"0.13"),("20 x 5 strupa",1,"0.26"),
 ("Leska 100 gramm",120,"11"),("Leska 65 gramm",120,"8"),
 ("Leska Qopli",10,"0.5"),("Nuxta Arqon Kick",5,"0.5"),
 ("Nuxta Arqon O'rta",5,"1.1"),("Nuxta Arqon Katta",5,"1.5"),
 ("Nuxta Lenta Katta",5,"2"),("Nuxta Lenta Kichik",5,"1.5"),
 ("Nuxta Lenta O'rta",5,"1"),("Taroq Yumaloq 5 talik",1,"0.4"),
 ("Taroq Yumaloq 4 talik",1,"0.3"),("Taroq Yumaloq 6 talik",1,"0.5"),
 ("Taroq Perchatka",1,"0.3"),("Taroq Panshaxa",1,"0.3"),
 ("Taroq Britva",1,"0.2"),("Reja ip PP 115 gramm",10,"1.15"),
 ("Reja ip PP 50 gramm",10,"0.5"),("Reja ip PP 80 gramm",10,"0.8"),
]
TAG="owner-weight-correction-20261017"
def safe(value):
 return Json(json.loads(json.dumps(value,default=str)))

def main():
 c=psycopg2.connect(os.environ["RAILWAY_DATABASE_URL"],connect_timeout=10)
 try:
  with c.cursor(cursor_factory=RealDictCursor) as q:
   q.execute("SET LOCAL lock_timeout='10s'")
   q.execute("SET LOCAL statement_timeout='30s'")
   q.execute("SELECT pg_advisory_xact_lock(hashtext(%s))",(TAG,))
   q.execute("SELECT id FROM audit_logs WHERE action=%s LIMIT 1",(TAG,))
   if q.fetchone():
    print("Already applied; no changes.");c.rollback();return
   # More profile precision is necessary for 120 pieces = 11kg / 8kg.
   # Inventory totals still use exact supplied ratios, not rounded unit weight.
   q.execute("ALTER TABLE products ALTER COLUMN weight TYPE NUMERIC(17,8)")
   q.execute("SELECT id FROM warehouses WHERE id IN (9,37) ORDER BY id FOR UPDATE")
   changes=[]
   def audit(table,key,before,after):
    q.execute("""INSERT INTO audit_logs(table_name,action,record_id,changed_by,old_data,new_data)
      VALUES(%s,%s,%s,'owner-confirmed',%s,%s)""",(table,TAG,str(key),safe(before),safe(after)))
   for name,n,kg in RATIOS:
    q.execute("SELECT id,name,unit_type,weight,pieces_per_box FROM products WHERE name=%s AND active FOR UPDATE",(name,))
    rows=q.fetchall()
    assert len(rows)==1 and rows[0]["unit_type"]=="dona",name
    p=dict(rows[0]); unit=(D(kg)/n).quantize(D("0.00000001"),rounding=ROUND_HALF_UP)
    q.execute("UPDATE products SET weight=%s WHERE id=%s",(unit,p["id"]))
    audit("products",p["id"],p,dict(p,weight=unit,confirmed_quantity=n,confirmed_weight_kg=kg))
    q.execute("SELECT id,warehouse_id,product,quantity,weight_kg FROM inventory WHERE warehouse_id IN (9,37) AND product=%s ORDER BY warehouse_id FOR UPDATE",(name,))
    for row in q.fetchall():
     old=dict(row);qty=D(str(row["quantity"]));assert qty>=0,name
     new=(qty*D(kg)/n).quantize(D("0.0001"),rounding=ROUND_HALF_UP)
     delta=new-D(str(row["weight_kg"]))
     if delta==0:continue
     q.execute("UPDATE inventory SET weight_kg=%s,updated_at=NOW() WHERE id=%s",(new,row["id"]))
     q.execute("""INSERT INTO stock_movements(product,quantity,weight_kg,movement_type,
       from_warehouse_id,to_warehouse_id,note,created_by,product_type,reference)
       VALUES(%s,0,%s,%s,%s,%s,%s,'owner-confirmed','finished',%s)""",
       (name,abs(delta),"IN" if delta>0 else "OUT",
        row["warehouse_id"] if delta<0 else None,row["warehouse_id"] if delta>0 else None,
        f"Weight correction only; pieces unchanged. Owner confirmed {n} pieces = {kg} kg. {old['weight_kg']} -> {new} kg.",
        f"{TAG}:inventory:{row['id']}"))
     audit("inventory",row["id"],old,dict(old,weight_kg=new,reason="Owner confirmed unit/group weight"))
     changes.append({"product":name,"warehouse":row["warehouse_id"],"pieces":str(qty),"old_kg":str(old["weight_kg"]),"new_kg":str(new)})
   print(json.dumps({"profiles":len(RATIOS),"inventory_changes":changes,"apply":"--apply" in sys.argv},ensure_ascii=False))
  if "--apply" in sys.argv:c.commit()
  else:c.rollback()
 except:
  c.rollback();raise
 finally:c.close()
if __name__=="__main__":main()
