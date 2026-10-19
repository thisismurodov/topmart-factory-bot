import { Router } from "express";
import { pool } from "@workspace/db";
import { financeDates, readTopmartFinance } from "../lib/topmartFinance";

const router = Router();
// Mounted after requireAuth. Even the role lookup runs inside the read-only txn.
router.get("/topmart/finance", async (req, res) => {
  let dates;
  try { dates = financeDates(req.query.from, req.query.to); }
  catch { res.status(400).json({error:"Sana oralig‘i noto‘g‘ri"}); return; }
  const client = await pool.connect();
  try {
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query("SET LOCAL statement_timeout = '15s'");
    const auth = await client.query("SELECT role FROM admin_users WHERE id=$1",[req.userId ?? null]);
    if (auth.rows[0]?.role !== "admin") {
      await client.query("ROLLBACK");
      res.status(403).json({error:"Admin role required"}); return;
    }
    const result = await readTopmartFinance(client,dates.from,dates.to);
    await client.query("COMMIT");
    res.setHeader("Cache-Control","no-store");
    res.json(result);
  } catch (error) {
    await client.query("ROLLBACK");
    req.log.error({err:error},"Read-only finance failed");
    res.status(503).json({error:"Moliya ma’lumotlarini o‘qib bo‘lmadi. Nol qiymat bilan almashtirilmadi."});
  } finally { client.release(); }
});
export default router;
