// Hovli joylashuvi (foydalanuvchi tasviri bo'yicha, 2026-12-07):
// • Orqa qator: 17 konteyner, o'ngdan chapga — C-01 eng o'ngda, C-17 eng chapda.
// • Ustida: C-20 → C-01 ustida, C-19 → C-02 ustida, C-18 → C-03 ustida.
// • Old qator: C-01 oldidan o'ngga — C-21, Ayvon 3, C-22, Ayvon 2, C-23, Ayvon 1.
// • C-24…C-27 va Ayvon 4 joyi hali noma'lum — sahnadan tashqarida ro'yxatda.

export type YardSlot = {
  name: string;
  kind: "container" | "ayvon";
  x: number;
  y: number; // yuqori chekka
  w: number;
  h: number;
  row: "back" | "stack" | "front";
};

export const VIEW_W = 2140;
export const VIEW_H = 820;
export const HORIZON_Y = 430;

const BACK_W = 74;
const BACK_H = 86;
const BACK_GAP = 6;
const BACK_X0 = 70;
const BACK_BOTTOM = 572;

const FRONT_BOTTOM = 760;
const FRONT_X0 = 1336;
const FRONT_GAP = 10;
const FRONT_CONTAINER = { w: 92, h: 104 };
const FRONT_AYVON = { w: 140, h: 122 };

function backX(n: number) {
  return BACK_X0 + (17 - n) * (BACK_W + BACK_GAP);
}

function buildSlots(): YardSlot[] {
  const slots: YardSlot[] = [];
  for (let n = 17; n >= 1; n--) {
    slots.push({
      name: `C-${String(n).padStart(2, "0")}`,
      kind: "container",
      x: backX(n), y: BACK_BOTTOM - BACK_H, w: BACK_W, h: BACK_H, row: "back",
    });
  }
  const stacks: Array<[string, number]> = [["C-20", 1], ["C-19", 2], ["C-18", 3]];
  for (const [name, base] of stacks) {
    slots.push({
      name, kind: "container",
      x: backX(base), y: BACK_BOTTOM - BACK_H * 2 - 2, w: BACK_W, h: BACK_H, row: "stack",
    });
  }
  const front: Array<[string, "container" | "ayvon"]> = [
    ["C-21", "container"], ["Ayvon 3", "ayvon"], ["C-22", "container"],
    ["Ayvon 2", "ayvon"], ["C-23", "container"], ["Ayvon 1", "ayvon"],
  ];
  let x = FRONT_X0;
  for (const [name, kind] of front) {
    const size = kind === "ayvon" ? FRONT_AYVON : FRONT_CONTAINER;
    slots.push({ name, kind, x, y: FRONT_BOTTOM - size.h, w: size.w, h: size.h, row: "front" });
    x += size.w + FRONT_GAP;
  }
  return slots;
}

export const YARD_SLOTS: YardSlot[] = buildSlots();
export const PLACED_NAMES = new Set(YARD_SLOTS.map((s) => s.name));

// Draw order: orqa qator → ustidagilar → old qator (oldingilar ustida chiziladi).
export const DRAW_ORDER: YardSlot[] = [
  ...YARD_SLOTS.filter((s) => s.row === "back"),
  ...YARD_SLOTS.filter((s) => s.row === "stack"),
  ...YARD_SLOTS.filter((s) => s.row === "front"),
];

export type ViewBox = { x: number; y: number; w: number; h: number };
export const FULL_VIEW: ViewBox = { x: 0, y: 0, w: VIEW_W, h: VIEW_H };

/**
 * Tanlangan joyga yaqinlashish. `aspect` — sahna elementining haqiqiy kenglik/balandlik
 * nisbati (meet rejimida buzilmasin). Keng ekranda joy chapda (panel o'ngda),
 * tor ekranda joy yuqorida (panel pastda).
 */
export function focusView(slot: YardSlot, panelOnRight: boolean, aspect: number): ViewBox {
  const a = aspect > 0 ? aspect : VIEW_W / VIEW_H;
  let w: number, h: number;
  if (panelOnRight) {
    h = Math.max(slot.h * 2.9, (slot.w * 3.4) / a);
    w = h * a;
  } else {
    w = slot.w * 2.4;
    h = w / a;
  }
  const cx = slot.x + slot.w / 2 + (panelOnRight ? w * 0.2 : 0);
  const cy = slot.y + slot.h / 2 + (panelOnRight ? 0 : h * 0.3);
  return { x: cx - w / 2, y: cy - h / 2, w, h };
}
