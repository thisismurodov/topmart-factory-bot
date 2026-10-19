/** Standalone integration rig. Never import app/db before sanitizing env. */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { writeFileSync } from "node:fs";
import { provisionLocalTestPostgres } from "../../../scripts/src/local-test-postgres";

// Allowlist, not a secret-name denylist: production credentials cannot survive.
for (const key of Object.keys(process.env)) {
  if (!["PATH","HOME","LANG","TMPDIR","NODE_PATH"].includes(key)) delete process.env[key];
}
const local = await provisionLocalTestPostgres();
if(new URL(local.url).hostname!=="127.0.0.1")throw new Error("Loopback required");
process.env.DATABASE_URL=local.url;
process.env.VEHICLE_TEST_DATABASE_ADMIN_URL=local.url;
process.env.VEHICLE_DISTRIBUTION_SCHEMA_APPROVED="1";
process.env.PRODUCTION_LABELS_SCHEMA_APPROVED="1";
process.env.TELEGRAM_BOT_TOKEN="123456:LOCAL_TEST_ONLY";
process.env.SESSION_SECRET="isolated-local-fixture-session";
process.env.NODE_ENV="test";
const root=path.resolve(import.meta.dirname,"../../..");
const setup=[
  ["artifacts/telegram-bot","python",["-c","from bot.database import init_db; init_db()"]],
  ["artifacts/distribution-bot","python",["-c","import main; main.init_db()"]],
  [".","pnpm",["--filter","@workspace/api-server","exec","tsx","src/run-init-db.ts"]],
] as const;
for(const [cwd,cmd,args] of setup){
  const r=spawnSync(cmd,[...args],{cwd:path.join(root,cwd),env:process.env,stdio:"inherit"});
  if(r.status!==0){await local.stop();throw new Error("Isolated schema setup failed");}
}
delete process.env.TELEGRAM_BOT_TOKEN; // No outbound bot functionality.
const {pool}=await import("@workspace/db");
const bcrypt=(await import("bcryptjs")).default;
const hash=await bcrypt.hash("LocalFixtureOnly!2026",10);
await pool.query(`INSERT INTO admin_users(username,password_hash,role) VALUES
 ('finance-local-admin',$1,'admin'),('finance-local-viewer',$1,'viewer')
 ON CONFLICT(username) DO UPDATE SET password_hash=$1`,[hash]);
const customer=(await pool.query("INSERT INTO customers(name) VALUES('Local finance customer') RETURNING id")).rows[0].id;
const wh=(await pool.query("INSERT INTO warehouses(name) VALUES('Local C03') RETURNING id")).rows[0].id;
await pool.query(`INSERT INTO distribution.topmart_config(id,customer_id,central_warehouse_id)
 VALUES(1,$1,$2) ON CONFLICT(id) DO UPDATE SET customer_id=$1,central_warehouse_id=$2`,[customer,wh]);
await pool.query(`INSERT INTO distribution.savdolar(jami_summa,tolov_turi,created_at,status) VALUES
 (100,'naqd','2026-10-19T09:00:00','posted'),
 (250,'nasiya','2026-10-18T09:00:00','active'),
 (999,'naqd','2026-10-19T10:00:00','cancelled')`);
const purchase=(await pool.query(`INSERT INTO sales
 (customer_id,product,topmart_warehouse_id,total_amount,currency,paid_amount,debt_amount,created_at)
 VALUES($1,'Local finance purchase',$2,1000,'UZS',200,800,'2026-10-19T09:00:00+05:00') RETURNING id`,
 [customer,wh])).rows[0].id;
await pool.query(`INSERT INTO sale_payments(sale_id,amount,currency,created_at)
 VALUES($1,200,'UZS','2026-10-19T09:00:00+05:00')`,[purchase]);
await pool.query(`INSERT INTO distribution.topmart_external_purchase_receipts
 (reference,reference_key,request_fingerprint,product_id,product_name,supplier,quantity,
 total_weight_kg,total_cost,c03_warehouse_id,stock_movement_id,received_by,received_at)
 VALUES('LOCAL-EXT-1','local-ext-1','local-fixture',10001,'Local external product',
 'Local supplier',10,1,60.25,$1,10001,'local fixture','2026-10-19T09:00:00+05:00')`,[wh]);
// Use the real Express app: real auth middleware, real router, real PostgreSQL.
const {default:app}=await import("../src/app");
const express=(await import("express")).default;
const publicDir=path.join(root,"artifacts/dashboard/dist/public");
app.use("/dashboard",express.static(publicDir));
app.get("/dashboard/{*path}",(_req,res)=>res.sendFile(path.join(publicDir,"index.html")));
const server=app.listen(43219,"0.0.0.0",()=>console.log("ISOLATED_FINANCE_READY http://127.0.0.1:43219/dashboard/finance"));
// Local control file has no production data. Used only for SQL error injection.
writeFileSync("/tmp/finance-real-api-local.json",JSON.stringify({url:local.url,port:43219}));
let closing=false;
async function close(){if(closing)return;closing=true;server.close();await pool.end();await local.stop();process.exit(0);}
process.on("SIGTERM",close);process.on("SIGINT",close);
