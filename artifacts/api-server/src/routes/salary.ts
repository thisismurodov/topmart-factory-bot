import { Router, type IRouter } from "express";
import { pool } from "@workspace/db";
import {
  GetSalaryReportQueryParams,
  GetSalaryReportResponse,
  MarkSalaryPaidBody,
  HealthCheckResponse,
} from "@workspace/api-zod";

const router: IRouter = Router();

router.get("/salary/report", async (req, res): Promise<void> => {
  // Oy Toshkent vaqti bo'yicha (UTC+5): server UTC da ishlaydi.
  const now = new Date(Date.now() + 5 * 3600 * 1000);
  const parsed = GetSalaryReportQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const year = parsed.data.year ?? now.getUTCFullYear();
  const month = parsed.data.month ?? now.getUTCMonth() + 1;
  const period = `${year}-${String(month).padStart(2, "0")}`;

  const [earningsResult, paymentsResult] = await Promise.all([
    // Partiya pullari (batches) + kunlik liniya pullari (salary_entries daily_shared).
    // Oy Toshkent vaqti bo'yicha. Bot «💰 Maosh» (get_monthly_salary_report) AYNAN shu manbani ishlatadi.
    pool.query(
      `SELECT worker, COALESCE(SUM(amt), 0.0) AS "totalEarnings"
       FROM (
         SELECT worker, earnings AS amt
         FROM batches
         WHERE TO_CHAR(created_at AT TIME ZONE 'Asia/Tashkent', 'YYYY-MM') = $1
         UNION ALL
         SELECT worker, amount AS amt
         FROM salary_entries
         WHERE source_type = 'daily_shared' AND TO_CHAR(work_date, 'YYYY-MM') = $1
       ) t
       GROUP BY worker
       ORDER BY worker`,
      [period]
    ),
    pool.query(
      `SELECT worker, paid_at FROM salary_payments WHERE year = $1 AND month = $2`,
      [year, month]
    ),
  ]);

  const paidMap = new Map(paymentsResult.rows.map((p) => [p.worker, p.paid_at]));

  const rows = earningsResult.rows.map((e) => {
    const raw = paidMap.get(e.worker);
    const paidAt = raw instanceof Date ? raw.toISOString() : (raw ?? null);
    return {
      worker: e.worker,
      totalEarnings: Number(e.totalEarnings),
      isPaid: paidMap.has(e.worker),
      paidAt,
    };
  });

  res.json(GetSalaryReportResponse.parse(rows));
});

router.post("/salary/pay", async (req, res): Promise<void> => {
  const parsed = MarkSalaryPaidBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const { worker, year, month, amount } = parsed.data;

  await pool.query(
    `INSERT INTO salary_payments (worker, year, month, amount)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (worker, year, month) DO UPDATE SET amount = $4, paid_at = NOW()`,
    [worker, year, month, amount]
  );

  res.json(HealthCheckResponse.parse({ status: "ok" }));
});

export default router;
