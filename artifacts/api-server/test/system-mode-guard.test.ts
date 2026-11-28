import { describe, it, expect, vi, beforeEach } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";

// Bazaga ulanmaydi: rejim manbasi mock qilinadi (maintenance-on.sql butun
// public sxemani bloklaydi — umumiy test bazasida parallel testlarni buzadi).
const modeState: { mode: "active" | "maintenance"; message: string | null } = { mode: "active", message: null };
vi.mock("../src/lib/systemMode", () => ({
  getSystemMode: vi.fn(async () => ({ ...modeState })),
}));

const { systemModeGuard } = await import("../src/middleware/systemModeGuard");
const { readSystemMode } = await vi.importActual<typeof import("../src/lib/systemMode")>("../src/lib/systemMode");

async function call(method: string, path: string) {
  const a = express();
  a.use(express.json());
  a.use("/api", systemModeGuard);
  a.all("/api/*splat", (_req, res) => { res.json({ ok: true }); });
  const server = a.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  try {
    const { port } = server.address() as AddressInfo;
    const r = await fetch(`http://127.0.0.1:${port}${path}`, {
      method, headers: { "content-type": "application/json" }, body: method === "GET" ? undefined : "{}",
    });
    return { status: r.status, body: await r.json(), retryAfter: r.headers.get("retry-after") };
  } finally {
    server.close();
  }
}

describe("systemModeGuard", () => {
  beforeEach(() => { modeState.mode = "active"; modeState.message = null; });

  it("active rejimda yozuvchi so'rovlar o'tadi", async () => {
    expect((await call("POST", "/api/customers")).status).toBe(200);
  });

  it("maintenance rejimda POST/PATCH/DELETE 503 SYSTEM_MAINTENANCE qaytaradi", async () => {
    modeState.mode = "maintenance";
    modeState.message = "Tizim yangilanmoqda";
    for (const m of ["POST", "PATCH", "PUT", "DELETE"]) {
      const r = await call(m, "/api/customers/1");
      expect(r.status).toBe(503);
      expect(r.body).toEqual({ error: "Tizim yangilanmoqda", code: "SYSTEM_MAINTENANCE" });
      expect(r.retryAfter).toBe("60");
    }
  });

  it("maintenance rejimda o'qish, kirish va chiqish ishlaydi", async () => {
    modeState.mode = "maintenance";
    expect((await call("GET", "/api/products")).status).toBe(200);
    expect((await call("POST", "/api/auth/login")).status).toBe(200);
    expect((await call("POST", "/api/auth/logout")).status).toBe(200);
  });
});

describe("readSystemMode", () => {
  const fake = (present: boolean, row?: { mode: string; message: string | null }) => ({
    query: vi.fn(async (sql: string) =>
      sql.includes("to_regclass") ? { rows: [{ present }] } : { rows: row ? [row] : [] }),
  });

  it("jadval yo'q bo'lsa active (init-kod jadval yaratmaydi)", async () => {
    const db = fake(false);
    expect(await readSystemMode(db)).toEqual({ mode: "active", message: null });
    expect(db.query).toHaveBeenCalledTimes(1);
  });

  it("maintenance qatori xabar bilan qaytadi, bo'sh xabarga standart matn", async () => {
    expect(await readSystemMode(fake(true, { mode: "maintenance", message: "X" }))).toEqual({ mode: "maintenance", message: "X" });
    const r = await readSystemMode(fake(true, { mode: "maintenance", message: " " }));
    expect(r.mode).toBe("maintenance");
    expect(r.message).toMatch(/Tizim yangilanmoqda/);
  });

  it("active qatori active", async () => {
    expect(await readSystemMode(fake(true, { mode: "active", message: null }))).toEqual({ mode: "active", message: null });
  });
});
