// Savdo saqlanmaganda server qaytargan sababni foydalanuvchiga tushunarli
// o'zbekcha matnga aylantiradi. Noma'lum xabar o'zgartirilmasdan ko'rsatiladi,
// shunda haqiqiy sabab hech qachon yashirinmaydi.

export type SaleSaveFailure = {
  title: string;
  reason: string;
  hint?: string;
  status?: number;
  raw?: string;
};

const KNOWN: Array<{ match: RegExp; reason: string; hint?: string }> = [
  {
    match: /^customerId required/i,
    reason: "Mijoz tanlanmagan.",
    hint: "Yuqoridagi “Mijoz” maydonidan mijozni tanlang.",
  },
  {
    match: /^Customer not found/i,
    reason: "Tanlangan mijoz bazada topilmadi (o‘chirilgan bo‘lishi mumkin).",
    hint: "Sahifani yangilab, mijozni qayta tanlang.",
  },
  {
    match: /^items array required/i,
    reason: "Savdoda birorta ham mahsulot yo‘q.",
  },
  {
    match: /^quantity must be > 0/i,
    reason: "Mahsulot miqdori 0 dan katta bo‘lishi kerak.",
  },
  {
    match: /^Dona mahsulot miqdori butun son/i,
    reason: "", // server matni o'zi o'zbekcha
    hint: "Dona mahsulotga kasr son (masalan 2.5) kiritib bo‘lmaydi. Miqdorni butun son qilib tuzating.",
  },
  {
    match: /^Mahsulot topilmadi/i,
    reason: "",
    hint: "Mahsulot nomi o‘zgargan yoki o‘chirilgan bo‘lishi mumkin. Sahifani yangilab, qayta tanlang.",
  },
  {
    match: /turli valyutadagi/i,
    reason: "",
    hint: "UZS va USD mahsulotlarni alohida savdo qilib saqlang.",
  },
  {
    match: /operationKey replay has a different request fingerprint/i,
    reason: "Bu savdo oldin boshqa tarkib bilan yuborilgan.",
    hint: "Oynani yopib, savdoni qaytadan kiriting.",
  },
  {
    match: /valid operationKey is required/i,
    reason: "Top Mart savdosi uchun takrorlanishdan himoya kaliti yaroqsiz.",
    hint: "Sahifani yangilab, savdoni qaytadan kiriting.",
  },
  {
    match: /Top Mart central warehouse is unavailable/i,
    reason: "Top Mart markaziy ombori (C-03) faol emas yoki sozlanmagan.",
    hint: "Ombor sozlamalarini tekshirish kerak.",
  },
  {
    match: /No source warehouse is available/i,
    reason: "Mahsulotni chiqarish uchun faol zavod ombori topilmadi.",
  },
  {
    match: /paidAmount must be >= 0/i,
    reason: "Aralash to‘lovdagi naqd summa noto‘g‘ri.",
  },
];

export function describeSaleSaveError(status: number | undefined, rawMessage: string): SaleSaveFailure {
  const raw = rawMessage.trim();
  if (status === undefined) {
    return {
      title: "Server bilan aloqa yo‘q",
      reason: "So‘rov serverga yetib bormadi (internet yoki server ishlamayapti).",
      hint: "Internetni tekshirib, qayta “Saqlash”ni bosing. Savdo saqlanmadi.",
      raw: raw || undefined,
    };
  }
  if (status === 401) {
    return {
      title: "Tizimdan chiqib ketilgan",
      reason: "Sessiya tugagan.",
      hint: "Qayta kiring va savdoni yana saqlang.",
      status,
      raw: raw || undefined,
    };
  }
  for (const k of KNOWN) {
    if (k.match.test(raw)) {
      return {
        title: "Savdo saqlanmadi",
        reason: k.reason || raw,
        hint: k.hint,
        status,
        raw,
      };
    }
  }
  return {
    title: "Savdo saqlanmadi",
    reason: raw || `Server xatosi (HTTP ${status}).`,
    hint: status >= 500 ? "Serverda ichki xato. Savdo saqlanmadi; ma’lumotlarni o‘zgartirmasdan qayta urinib ko‘ring." : undefined,
    status,
    raw: raw || undefined,
  };
}

export class SaleSaveError extends Error {
  failure: SaleSaveFailure;
  constructor(failure: SaleSaveFailure) {
    super(failure.reason);
    this.failure = failure;
  }
}

// Dona (butun) mahsulotlarga kasr miqdor kiritilganini oldindan aniqlaydi.
export function findFractionalPieceItem<T extends { saleType: string; quantity: number; productName: string }>(
  items: T[],
): T | undefined {
  return items.find(
    (it) => String(it.saleType).toLowerCase() !== "kg" && !Number.isSafeInteger(Number(it.quantity)),
  );
}
