import { Router, type IRouter } from "express";
import { pool } from "@workspace/db";

// Mahsulot rasmi: fayl App Storage'da (presigned yuklash), bu yerda faqat ob'ekt yo'li.
// Auth wall ORTIDA mount qilinadi (dashboard sessiyasi).
const router: IRouter = Router();
const OBJECT_PATH_RE = /^\/objects\/uploads\/[A-Za-z0-9-]{8,80}$/;

export function productImageUrl(objectPath: string | null | undefined): string | null {
  return objectPath ? `/api/storage${objectPath}` : null;
}

router.get("/product-images", async (_req, res): Promise<void> => {
  const { rows } = await pool.query(
    `SELECT product_id, object_path, updated_at FROM product_images ORDER BY product_id`,
  );
  res.json(rows.map((r) => ({
    productId: Number(r.product_id),
    imageUrl: productImageUrl(r.object_path),
    updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at),
  })));
});

router.put("/product-images/:productId", async (req, res): Promise<void> => {
  const productId = Number(req.params.productId);
  const objectPath = typeof req.body?.objectPath === "string" ? req.body.objectPath : "";
  if (!Number.isInteger(productId) || productId <= 0 || !OBJECT_PATH_RE.test(objectPath)) {
    res.status(400).json({ error: "Noto‘g‘ri mahsulot yoki rasm yo‘li" });
    return;
  }
  const p = await pool.query(`SELECT 1 FROM products WHERE id=$1`, [productId]);
  if (!p.rows.length) { res.status(404).json({ error: "Mahsulot topilmadi" }); return; }
  const by = (req as unknown as { username?: string }).username ?? null;
  await pool.query(
    `INSERT INTO product_images (product_id, object_path, updated_by, updated_at)
     VALUES ($1,$2,$3,NOW())
     ON CONFLICT (product_id) DO UPDATE
       SET object_path=EXCLUDED.object_path, updated_by=EXCLUDED.updated_by, updated_at=NOW()`,
    [productId, objectPath, by],
  );
  res.json({ productId, imageUrl: productImageUrl(objectPath) });
});

router.delete("/product-images/:productId", async (req, res): Promise<void> => {
  const productId = Number(req.params.productId);
  if (!Number.isInteger(productId) || productId <= 0) { res.status(400).json({ error: "bad id" }); return; }
  await pool.query(`DELETE FROM product_images WHERE product_id=$1`, [productId]);
  res.json({ productId, imageUrl: null });
});

export default router;
