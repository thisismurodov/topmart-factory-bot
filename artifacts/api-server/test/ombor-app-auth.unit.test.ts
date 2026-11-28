// Ombor Mini App auth: Telegram initData HMAC (TELEGRAM_BOT_TOKEN) + user_roles
// rol tekshiruvi. DB'siz — lookupRole inject qilinadi.
import { describe, it, expect } from "vitest";
import crypto from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import { makeOmborAppAuth, type OmborAppRequest } from "../src/middleware/telegramInitData";

const TOKEN = "123456:TEST-ombor-bot-token";

function sign(fields: Record<string, string>, token = TOKEN): string {
  const dcs = Object.keys(fields)
    .sort()
    .map((k) => `${k}=${fields[k]}`)
    .join("\n");
  const secret = crypto.createHmac("sha256", "WebAppData").update(token).digest();
  const hash = crypto.createHmac("sha256", secret).update(dcs).digest("hex");
  return new URLSearchParams({ ...fields, hash }).toString();
}

function initDataFor(userId: number, authDate = Math.floor(Date.now() / 1000), token = TOKEN) {
  return sign(
    { auth_date: String(authDate), query_id: "AAE", user: JSON.stringify({ id: userId, first_name: "T" }) },
    token,
  );
}

const ROLES: Record<number, { role: string; name: string }> = {
  1: { role: "admin", name: "Superadmin" },
  2: { role: "omborchi", name: "Ombor" },
  3: { role: "blocked", name: "Bloklangan" },
  4: { role: "worker", name: "Ishchi" },
};

function makeAuth(opts: { token?: string | undefined; dev?: boolean } = {}) {
  return makeOmborAppAuth({
    getBotToken: () => ("token" in opts ? opts.token : TOKEN),
    lookupRole: async (id) => ROLES[id] ?? null,
    devBypassEnabled: () => opts.dev ?? false,
  });
}

async function run(auth: ReturnType<typeof makeAuth>, headers: Record<string, string>) {
  const req = { headers, log: { error: () => {} } } as unknown as Request;
  let status = 200;
  let body: unknown = null;
  let nextCalled = false;
  const res = {
    status(c: number) { status = c; return this; },
    json(b: unknown) { body = b; return this; },
  } as unknown as Response;
  await auth(req, res, (() => { nextCalled = true; }) as NextFunction);
  return { status, body, nextCalled, user: (req as OmborAppRequest).omborUser };
}

describe("omborAppAuth", () => {
  it("to'g'ri imzo + admin → o'tadi", async () => {
    const r = await run(makeAuth(), { "x-telegram-init-data": initDataFor(1) });
    expect(r.nextCalled).toBe(true);
    expect(r.user).toEqual({ telegramId: 1, name: "Superadmin", role: "admin" });
  });

  it("to'g'ri imzo + omborchi → o'tadi", async () => {
    const r = await run(makeAuth(), { "x-telegram-init-data": initDataFor(2) });
    expect(r.nextCalled).toBe(true);
    expect(r.user?.role).toBe("omborchi");
  });

  it("header yo'q → 401", async () => {
    const r = await run(makeAuth(), {});
    expect(r.status).toBe(401);
    expect(r.nextCalled).toBe(false);
  });

  it("boshqa bot tokeni bilan imzolangan → 401", async () => {
    const r = await run(makeAuth(), {
      "x-telegram-init-data": initDataFor(1, undefined, "999:distribution-token"),
    });
    expect(r.status).toBe(401);
    expect(r.nextCalled).toBe(false);
  });

  it("imzodan keyin user o'zgartirilgan → 401", async () => {
    const good = new URLSearchParams(initDataFor(2));
    good.set("user", JSON.stringify({ id: 1, first_name: "T" }));
    const r = await run(makeAuth(), { "x-telegram-init-data": good.toString() });
    expect(r.status).toBe(401);
  });

  it("eskirgan auth_date (>24 soat) → 401", async () => {
    const old = Math.floor(Date.now() / 1000) - 25 * 3600;
    const r = await run(makeAuth(), { "x-telegram-init-data": initDataFor(1, old) });
    expect(r.status).toBe(401);
    expect(String((r.body as { error: string }).error)).toMatch(/eskirgan/);
  });

  it("blocked rol → 403", async () => {
    const r = await run(makeAuth(), { "x-telegram-init-data": initDataFor(3) });
    expect(r.status).toBe(403);
    expect(r.nextCalled).toBe(false);
  });

  it("boshqa rol (worker) → 403", async () => {
    const r = await run(makeAuth(), { "x-telegram-init-data": initDataFor(4) });
    expect(r.status).toBe(403);
  });

  it("noma'lum foydalanuvchi → 403", async () => {
    const r = await run(makeAuth(), { "x-telegram-init-data": initDataFor(777) });
    expect(r.status).toBe(403);
  });

  it("token sozlanmagan → 503", async () => {
    const r = await run(makeAuth({ token: undefined }), { "x-telegram-init-data": initDataFor(1) });
    expect(r.status).toBe(503);
  });

  it("dev header bypass o'chiq bo'lsa e'tiborsiz → 401", async () => {
    const r = await run(makeAuth({ dev: false }), { "x-ombor-dev-id": "1" });
    expect(r.status).toBe(401);
  });

  it("dev bypass yoqilgan bo'lsa ham rol tekshiriladi", async () => {
    expect((await run(makeAuth({ dev: true }), { "x-ombor-dev-id": "2" })).nextCalled).toBe(true);
    expect((await run(makeAuth({ dev: true }), { "x-ombor-dev-id": "3" })).status).toBe(403);
  });
});
