import type { Request, Response, NextFunction } from "express";
import { getSystemMode } from "../lib/systemMode";

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Cutover paytida kirishga ruxsat beriladigan yozuvchi yo'llar: tizimga kirish
 * va chiqish (admin_sessions bazadagi guard'dan ham chiqarilgan).
 * Yo'llar `/api` ga nisbatan.
 */
const WRITE_ALLOWLIST = new Set(["/auth/login", "/auth/logout"]);

export async function systemModeGuard(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (READ_METHODS.has(req.method.toUpperCase()) || WRITE_ALLOWLIST.has(req.path)) {
    next();
    return;
  }
  const mode = await getSystemMode();
  if (mode.mode !== "maintenance") {
    next();
    return;
  }
  res.setHeader("Retry-After", "60");
  res.status(503).json({ error: mode.message, code: "SYSTEM_MAINTENANCE" });
}
