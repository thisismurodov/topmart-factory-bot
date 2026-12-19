/** No application bootstrap imports: it contains live migrations. */
import assert from "node:assert/strict";
import { Client } from "pg";
import express from "express";
import { writeFileSync } from "node:fs";
import { provisionLocalTestPostgres } from "../../../scripts/src/local-test-postgres";
import { financeDates, readTopmartFinance } from "../src/lib/topmartFinance";

for (const key of Object.keys(process.env))
  if (/DATABASE.*URL|BOT.*TOKEN|BOT.*KEY/.test(key)) delete process.env[key];
const db = await provisionLocalTestPostgres();
assert.equal(new URL(db.url).hostname, "127.0.0.1");
process.env.DATABASE_URL = db.url;
const client = new Client({connectionString:db.url});
let server: ReturnType<ReturnType<typeof express>["listen"]> | undefined;
let appPool: {end(): Promise<void>} | undefined;
try {
  await client.connect();
  await client.query(`
    CREATE SCHEMA distribution;
    CREATE TABLE admin_users(id int,role text);
    INSERT INTO admin_users VALUES(1,'admin'),(2,'viewer');
    CREATE TABLE distribution.topmart_config(id int,customer_id int,central_warehouse_id int);
    INSERT INTO distribution.topmart_config VALUES(1,7,9);
    CREATE TABLE distribution.dokonlar(id int,nomi text);
    INSERT INTO distribution.dokonlar VALUES(1,'Local fixture');
    CREATE TABLE distribution.savdolar(id int,dokon_id int,created_at text,jami_summa numeric,status text);
    INSERT INTO distribution.savdolar VALUES
      (1,1,'2026-10-19T00:00:00',100.10,'posted'),
      (2,1,'2026-10-19T23:59:59',0.20,'active'),
      (3,1,'2026-10-20T00:00:00',999,'posted'),
      (4,1,'2026-10-19T12:00:00',999,'cancelled');
    CREATE TABLE distribution.pul_olish(id int,dokon_id int,created_at text,summa numeric);
    INSERT INTO distribution.pul_olish VALUES(1,1,'2026-10-19T12:00:00',20);
    CREATE TABLE distribution.nasiya(id int,dokon_id int,created_at text,qoldiq numeric);
    INSERT INTO distribution.nasiya VALUES(1,1,'2026-09-01',40);
    CREATE TABLE distribution.mijoz_balans(id int,dokon_id int,balans numeric);
    INSERT INTO distribution.mijoz_balans VALUES(1,1,10);
    CREATE TABLE sales(id int,customer_id int,topmart_warehouse_id int,created_at timestamptz,
      total_amount numeric,paid_amount numeric,debt_amount numeric,currency text);
    INSERT INTO sales VALUES
      (1,7,9,'2026-10-18',1000,200,800,'UZS'),
      (2,7,9,'2026-10-18',20,0,20,'USD'),
      (3,8,9,'2026-10-18',9000,0,9000,'UZS');
    CREATE TABLE sale_payments(id int,sale_id int,created_at timestamptz,amount numeric,currency text);
    INSERT INTO sale_payments VALUES
      (1,1,'2026-10-18T19:00:00Z',200,'UZS'),
      (2,1,'2026-10-19T19:00:00Z',500,'UZS');
    CREATE TABLE warehouses(id int,name text);
    INSERT INTO warehouses VALUES(9,'C-03'),(37,'DM-001'),(99,'Not Top Mart');
    CREATE TABLE inventory(id int,warehouse_id int,product text,quantity numeric,weight_kg numeric,updated_at timestamptz);
    INSERT INTO inventory VALUES(1,9,'A',5,1,now()),(2,37,'A',5,1,now()),(3,99,'A',999,999,now());
    CREATE TABLE distribution.vehicle_handoffs(source_warehouse_id int,vehicle_warehouse_id int,status text);
    INSERT INTO distribution.vehicle_handoffs VALUES(9,37,'stock_transferred'),(9,37,'stock_transferred'),(9,99,'prepared');
    CREATE TABLE distribution.topmart_external_purchase_receipts(
      id int,reference text,supplier text,product_name text,product_id int,
      stock_movement_id int,total_cost numeric,c03_warehouse_id int,received_at timestamptz);
    INSERT INTO distribution.topmart_external_purchase_receipts VALUES
      (1,'EXT-1','Supplier','A',10,50,60.25,9,'2026-10-18T19:00:00Z'),
      (2,'OTHER','Other','B',11,51,9999,99,'2026-10-19T10:00:00Z'),
      (3,'NEXT','Supplier','A',10,52,9999,9,'2026-10-19T19:00:00Z');
    CREATE TABLE distribution.savdo_tafsilot(id int,savdo_id int);
    INSERT INTO distribution.savdo_tafsilot VALUES(10,1),(40,4);
    CREATE TABLE distribution.topmart_external_cost_allocations(
      id int,receipt_id int,product_id int,savdo_tafsilot_id int,savdo_id int,
      allocated_quantity numeric,allocated_cost numeric);
    INSERT INTO distribution.topmart_external_cost_allocations VALUES
      (1,1,10,10,1,1,3.123456),(2,1,10,40,4,1,999),
      (3,2,11,10,1,1,999),(4,1,10,10,99,1,999);
  `);
  let checks=0;
  const check = (name:string, test:()=>void) => {test();checks++;console.log("PASS",name);};
  check("invalid dates and reversed range",()=>{
    for(const [a,b] of [["2026-02-30","2026-03-01"],["2026-11-01","2026-10-01"],["bad","bad"]])
      assert.throws(()=>financeDates(a,b));
    assert.equal(financeDates("2024-02-29","2024-02-29").from,"2024-02-29");
  });
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  const result=await readTopmartFinance(client,"2026-10-19","2026-10-19");
  writeFileSync("/tmp/topmart-finance-isolated-response.json",JSON.stringify(result));
  const m=(id:string)=>result.metrics.find(x=>x.id===id)!;
  check("exact decimals, cancellations and date boundaries",()=>assert.equal(m("revenue").values[0].value,"100.30"));
  check("collections are partial, not cash sales plus collections",()=>{
    assert.equal(m("collections").values[0].value,"20");
    assert.equal(m("collections").status,"partial");
  });
  check("current debt and advances separate from selected period",()=>{
    assert.equal(m("receivables").values[0].value,"40");assert.equal(m("receivables").scope,"current");
    assert.equal(m("advances").values[0].value,"10");
  });
  check("supplier scope and currencies never mixed",()=>{
    assert.equal(m("diyor").values.length,2);
    assert.equal(m("diyor").values.find(v=>v.currency==="UZS")?.value,"800");
  });
  check("Tashkent payment date half-open interval",()=>assert.deepEqual(m("diyorPayments").details.map(x=>x.reference),["1"]));
  check("payment summaries are documentary, not a cash balance",()=>{
    assert.equal(m("diyorPayments").values[0].value,"200");
    assert.equal(m("diyorPayments").status,"partial");
  });
  check("external purchases filter warehouse and Tashkent boundaries",()=>{
    assert.equal(m("externalPurchases").values[0].value,"60.25");
    assert.deepEqual(m("externalPurchases").details.map(d=>d.reference),["1"]);
    assert.match(m("externalPurchases").details[0].label,/EXT-1.*harakat #50/);
  });
  check("documented costs preserve decimals, reject cancelled/mislinked/outside receipts",()=>{
    assert.equal(m("documentedExternalCost").values[0].value,"3.123456");
    assert.equal(m("documentedExternalCost").details.length,1);
    assert.match(m("documentedExternalCost").details[0].label,/Savdo #1.*satr #10.*kirim #1/);
    assert.equal(m("documentedExternalCost").status,"partial");
  });
  check("comparison does not subtract collections again or net advances",()=>{
    assert.equal(m("reconciliation").status,"unavailable");
    assert.deepEqual(m("reconciliation").values,[]);
    assert.deepEqual(m("reconciliation").details.map(d=>d.reference).sort(),["avans:1","nasiya:1","yigim:1"]);
  });
  const purchases=await readTopmartFinance(client,"2026-10-18","2026-10-19");
  check("Diyor purchases preserve currencies and exclude other customers",()=>{
    const p=purchases.metrics.find(x=>x.id==="diyorPurchases")!;
    assert.equal(p.values.find(v=>v.currency==="UZS")?.value,"1000");
    assert.equal(p.values.find(v=>v.currency==="USD")?.value,"20");
    assert.equal(p.details.length,2);
  });
  check("transfer never duplicates stock or includes unlinked warehouse",()=>assert.equal(m("inventory").details.length,2));
  check("missing costs and expenses never produce profit or zero estimates",()=>{
    for(const id of ["inventory","cash","cogs","grossProfit","netProfit","expenses"]) {
      assert.equal(m(id).status,"unavailable");assert.deepEqual(m(id).values,[]);
    }
  });
  check("every metric explains formula, source and completeness",()=>{
    for(const item of result.metrics) assert.ok(item.formula && item.source && item.note);
  });
  const empty=await readTopmartFinance(client,"2020-01-01","2020-01-01");
  check("empty recorded period does not hide unknown profit",()=>{
    assert.equal(empty.metrics.find(x=>x.id==="revenue")?.values[0].value,"0");
    assert.equal(empty.metrics.find(x=>x.id==="netProfit")?.status,"unavailable");
  });
  await assert.rejects(client.query("UPDATE inventory SET quantity=0"),/read-only/);checks++;
  await client.query("ROLLBACK");
  await client.query(`INSERT INTO warehouses VALUES (14,'C-08'); UPDATE inventory SET warehouse_id=14 WHERE warehouse_id=9; UPDATE distribution.topmart_config SET central_warehouse_id=14 WHERE id=1`);
  const moved=await readTopmartFinance(client,"2026-10-19","2026-10-19");
  check("prior Diyor debt, supplier receipts and loaded vehicles survive relocation",()=>{
    for(const metric of moved.metrics) {
      assert.deepEqual(metric.values,m(metric.id).values);
      if(metric.id==="inventory")assert.deepEqual(metric.details.map(d=>d.label),["C-08 / A","DM-001 / A"]);
      else assert.deepEqual(metric.details,m(metric.id).details);
    }
  });
  const {default:router}=await import("../src/routes/topmart-finance");
  const {pool}=await import("@workspace/db");appPool=pool;
  const app=express();
  app.use((req,_res,next)=>{req.userId=Number(req.headers["x-test-user"] ?? 0);next();});
  app.use(router);server=app.listen(0,"127.0.0.1");
  await new Promise<void>(resolve=>server!.once("listening",resolve));
  const address=server.address();assert.ok(address && typeof address!=="string");
  const url=`http://127.0.0.1:${address.port}/topmart/finance?from=2026-10-19&to=2026-10-19`;
  for(const id of ["0","2"]) {
    assert.equal((await fetch(url,{headers:{"x-test-user":id}})).status,403);checks++;
  }
  const response=await fetch(url,{headers:{"x-test-user":"1"}});
  assert.equal(response.status,200);assert.equal(response.headers.get("cache-control"),"no-store");
  assert.equal((await response.json()).metrics.length,result.metrics.length);checks++;
  assert.equal((await client.query("SELECT sum(quantity) total FROM inventory")).rows[0].total,"1009");checks++;
  console.log(`${checks} isolated checks passed; only loopback PostgreSQL used.`);
} finally {
  if(server)await new Promise<void>((resolve,reject)=>server!.close(e=>e?reject(e):resolve()));
  await appPool?.end();await client.end();await db.stop();
}
