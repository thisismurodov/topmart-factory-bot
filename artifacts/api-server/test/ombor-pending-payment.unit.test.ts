import { beforeEach, describe, expect, it } from "vitest";
import {
  clearPendingPayment, loadPendingPayment, savePendingPayment,
} from "../../ombor/src/lib/pending-payment";

// Mini App nasiya to'lovi: javob yo'qolsa summa + clientOpId forma yopilgandan /
// sahifadan chiqilgandan keyin ham saqlanadi — qayta ochilganda o'sha kalit tiklanadi,
// shuning uchun ikkinchi (yangi kalitli) to'lov yozilmaydi. Savdolar bir-biriga aralashmaydi.
const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  } as Storage;
});

describe("Mini App kutilayotgan nasiya to'lovi", () => {
  it("forma qayta ochilganda o'sha summa va kalit tiklanadi; savdolar alohida", () => {
    savePendingPayment(11, { clientOpId: "op-aaaa-1111", amount: "10", at: 1 });
    // forma yopildi (komponent holati yo'qoldi) → qayta ochildi
    expect(loadPendingPayment(11)).toEqual({ clientOpId: "op-aaaa-1111", amount: "10", at: 1 });
    expect(loadPendingPayment(12)).toBeNull();
    clearPendingPayment(11);
    expect(loadPendingPayment(11)).toBeNull();
  });
  it("buzilgan yozuv e'tiborsiz qoldiriladi", () => {
    store.set("ombor-pending-pay:5", "{bad");
    expect(loadPendingPayment(5)).toBeNull();
    store.set("ombor-pending-pay:5", JSON.stringify({ clientOpId: 1, amount: "2" }));
    expect(loadPendingPayment(5)).toBeNull();
  });
});

// Mini App PayForm/sale-new bilan bir xil qaror: faqat aniq rad kalitni bo'shatadi.
import { isDefiniteReject } from "../../ombor/src/lib/write";

describe("Mini App: javob yo'qoldi → qayta urinish rad etildi → yana qayta urinish", () => {
  it("401/403/429/503/5xx kalitni bo'shatmaydi; faqat 400/404/409/422 bo'shatadi", () => {
    for (const s of [400, 404, 409, 422]) expect(isDefiniteReject(s)).toBe(true);
    for (const s of [undefined, 401, 403, 429, 500, 502, 503, 504]) expect(isDefiniteReject(s)).toBe(false);
  });
  it("ketma-ketlik: timeout → 503 → 429 → 401 → muvaffaqiyat; har safar bitta kalit", () => {
    // PayForm.submit mantig'i: yuborishdan oldin saqlash, aniq radda tozalash.
    const attempt = (status: number | undefined) => {
      const p = loadPendingPayment(7) ?? { clientOpId: `op-${Math.random()}`, amount: "20.00", at: 1 };
      savePendingPayment(7, p);
      if (status === 200) clearPendingPayment(7);
      else if (isDefiniteReject(status)) clearPendingPayment(7);
      return p.clientOpId;
    };
    const keys = [undefined, 503, 429, 401, 200].map(attempt);
    expect(new Set(keys).size).toBe(1);
    expect(loadPendingPayment(7)).toBeNull();
  });
});
