// Hovli joylashuvi — egasi yuborgan real ko'rinish (2026-12-08) asosida.
// Fon: src/assets/yard-photo.jpg (1774×887). Koordinatalar rasm pikselida.
// • Orqa qator o'ngdan chapga: C-01 … C-17 (C-04 va C-03 orasida raqamsiz tor konteyner bor).
// • Ustida: C-18 → C-03, C-19 → C-02, C-20 → C-01.
// • O'ng tarafdagi ayvon ostida chapdan o'ngga: C-21, A-3, C-22, A-2, C-23, A-1.
// • C-24…C-27 va Ayvon 4 rasmda yo'q — sahnadan tashqarida ro'yxatda.

export type YardSlot = {
  name: string;
  kind: "container" | "ayvon";
  x: number;
  y: number; // yuqori chekka
  w: number;
  h: number;
  row: "back" | "stack" | "front";
};

export const VIEW_W = 1774;
export const VIEW_H = 887;

// [nomi, chap x, o'ng x] — orqa qator (y 380…483)
const BACK: Array<[number, number, number]> = [
  [17, 168, 225], [16, 228, 283], [15, 286, 340], [14, 343, 396], [13, 399, 449],
  [12, 453, 506], [11, 510, 563], [10, 566, 621], [9, 625, 678], [8, 683, 736],
  [7, 739, 793], [6, 796, 847], [5, 850, 896], [4, 901, 947],
  [3, 973, 1034], [2, 1037, 1095], [1, 1098, 1149],
];
const BACK_TOP = 380;
const BACK_BOTTOM = 483;

const STACK: Array<[string, number, number]> = [
  ["C-18", 939, 1034], ["C-19", 1037, 1095], ["C-20", 1098, 1149],
];
const STACK_TOP = 303;

const FRONT: Array<[string, "container" | "ayvon", number, number, number, number]> = [
  ["C-21", "container", 1146, 407, 1195, 515],
  ["Ayvon 3", "ayvon", 1200, 402, 1272, 520],
  ["C-22", "container", 1275, 400, 1320, 528],
  ["Ayvon 2", "ayvon", 1330, 395, 1425, 530],
  ["C-23", "container", 1428, 390, 1495, 545],
  ["Ayvon 1", "ayvon", 1505, 385, 1655, 555],
];

function buildSlots(): YardSlot[] {
  const slots: YardSlot[] = BACK.map(([n, x1, x2]) => ({
    name: `C-${String(n).padStart(2, "0")}`, kind: "container",
    x: x1, y: BACK_TOP, w: x2 - x1, h: BACK_BOTTOM - BACK_TOP, row: "back",
  }));
  for (const [name, x1, x2] of STACK) {
    slots.push({ name, kind: "container", x: x1, y: STACK_TOP, w: x2 - x1, h: BACK_TOP - STACK_TOP - 2, row: "stack" });
  }
  for (const [name, kind, x1, y1, x2, y2] of FRONT) {
    slots.push({ name, kind, x: x1, y: y1, w: x2 - x1, h: y2 - y1, row: "front" });
  }
  return slots;
}

export const YARD_SLOTS: YardSlot[] = buildSlots();
export const PLACED_NAMES = new Set(YARD_SLOTS.map((s) => s.name));

export type ViewBox = { x: number; y: number; w: number; h: number };
export const FULL_VIEW: ViewBox = { x: 0, y: 0, w: VIEW_W, h: VIEW_H };

/** Ko'rinishni rasm chegarasidan chiqarmaslik (bo'sh joy ko'rinmasin). */
function clampView(v: ViewBox): ViewBox {
  const w = Math.min(v.w, VIEW_W);
  const h = Math.min(v.h, VIEW_H);
  const x = Math.max(0, Math.min(VIEW_W - w, v.x));
  const y = Math.max(0, Math.min(VIEW_H - h, v.y));
  return { x, y, w, h };
}

/**
 * Tanlangan joyga yaqinlashish. `aspect` — sahna elementining kenglik/balandlik nisbati.
 * Keng ekranda joy chap tomonda (panel o'ngda); tor ekranda panel sahna ostida, joy markazda.
 * Rasm sifati cheklangan, shuning uchun juda kuchli zoom qilinmaydi.
 */
export function focusView(slot: YardSlot, panelOnRight: boolean, aspect: number): ViewBox {
  const a = aspect > 0 ? aspect : VIEW_W / VIEW_H;
  let w: number, h: number;
  if (panelOnRight) {
    h = Math.max(slot.h * 3.2, 340);
    w = h * a;
  } else {
    w = Math.max(slot.w * 4, 380);
    h = w / a;
  }
  if (w > VIEW_W) { w = VIEW_W; h = w / a; }
  if (h > VIEW_H) { h = VIEW_H; w = h * a; }
  const cx = slot.x + slot.w / 2 + (panelOnRight ? w * 0.22 : 0);
  const cy = slot.y + slot.h / 2;
  return clampView({ x: cx - w / 2, y: cy - h / 2, w, h });
}
