import { pool } from "@workspace/db";
import { logger } from "./logger";

/**
 * Cutover yozishni to'xtatish rejimi.
 *
 * Manba: `public.system_mode` (bitta qator). Jadval faqat cutover runbookidagi
 * `scripts/cutover/sql/maintenance-on.sql` orqali yaratiladi — init-kod uni
 * yaratmaydi. Jadval yo'q bo'lsa tizim `active` hisoblanadi.
 *
 * Bot, API va dashboard bir xil jadvalni o'qiydi; bazadagi trigger esa
 * ilova tekshiruvidan qat'i nazar yozuvni rad etadi (ikkinchi himoya qatlami).
 */
export type SystemMode = { mode: "active" | "maintenance"; message: string | null };

export const MAINTENANCE_DEFAULT_MESSAGE =
  "Tizim yangilanmoqda. Hozircha ma'lumot kiritib bo'lmaydi, birozdan keyin qayta urinib ko'ring.";

/** Bazadagi guard trigger shu SQLSTATE bilan rad etadi. */
export const MAINTENANCE_SQLSTATE = "TM503";

const CACHE_MS = 3000;
let cached: { value: SystemMode; at: number } | null = null;

type Queryable = { query: (sql: string) => Promise<{ rows: Array<Record<string, unknown>> }> };

export async function readSystemMode(db: Queryable = pool): Promise<SystemMode> {
  const reg = await db.query(`SELECT to_regclass('public.system_mode') IS NOT NULL AS present`);
  if (!reg.rows[0]?.present) return { mode: "active", message: null };
  const r = await db.query(`SELECT mode, message FROM public.system_mode WHERE id = 1`);
  const row = r.rows[0];
  if (!row || row.mode !== "maintenance") return { mode: "active", message: null };
  return {
    mode: "maintenance",
    message: typeof row.message === "string" && row.message.trim() ? row.message : MAINTENANCE_DEFAULT_MESSAGE,
  };
}

export async function getSystemMode(): Promise<SystemMode> {
  const now = Date.now();
  if (cached && now - cached.at < CACHE_MS) return cached.value;
  try {
    const value = await readSystemMode();
    cached = { value, at: now };
    return value;
  } catch (err) {
    // Baza vaqtincha javob bermasa oxirgi ma'lum holat; hech qachon bo'lmasa
    // active (yozuvning o'zi bazada baribir trigger bilan tekshiriladi).
    logger.warn({ err }, "system_mode o'qilmadi");
    return cached?.value ?? { mode: "active", message: null };
  }
}

export function resetSystemModeCacheForTests(): void {
  cached = null;
}
