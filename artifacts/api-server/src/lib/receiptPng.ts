// Savdo cheki PNG rasmi — qog'oz chek ko'rinishi (arqon tugun belgisi, monospace shrift).
// Bitta dizayn: Mini App savdosi, bot «🛒 Savdo» va dashboard «Chek» tugmasi shu rasmni ishlatadi.
// SVG → PNG: @resvg/resvg-js; shriftlar loyiha ichida (Docker slim'da tizim shriftlari yo'q).
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";
import type { SaleOut } from "./saleWriter";

export const RECEIPT_BRAND = "Diyor Mahsulotlari";
export const RECEIPT_PHONES = ["+998 90 109 55 44", "+998 88 557 71 17"];

const PAPER = "#fbf8f3";
const FRAME = "#161616";
const INK = "#141414";
const GRAY = "#6b6b6b";
const ORANGE = "#ea6a0c";
const BAND = "#fde8d2";
const DASH = "#9a9a9a";
const FONT = "DejaVu Sans Mono";
const FONT_FILES = ["DejaVuSansMono.ttf", "DejaVuSansMono-Bold.ttf", "DejaVuSansMono-Oblique.ttf"];

const W = 680; // umumiy kenglik (ramka bilan)
const M = 16; // qora ramka qalinligi
const L = 52; // matn chap chegarasi
const R = W - 52; // matn o'ng chegarasi
const CHAR = 0.602; // DejaVu Sans Mono belgi kengligi (font-size ulushi)

function fontDir(): string | null {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "../assets/fonts"), // dist/index.mjs
    path.resolve(here, "../../assets/fonts"), // src/lib/*.ts (testlar)
    path.resolve(process.cwd(), "assets/fonts"),
    path.resolve(process.cwd(), "artifacts/api-server/assets/fonts"),
  ];
  return candidates.find((d) => FONT_FILES.every((f) => existsSync(path.join(d, f)))) ?? null;
}

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const sym = (cur: string) => (["USD", "$"].includes((cur || "UZS").toUpperCase()) ? "$" : "so'm");
export function receiptMoney(amount: number, cur: string): string {
  if (sym(cur) === "$") return `${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} $`;
  return `${Math.round(amount).toLocaleString("en-US").replace(/,/g, " ")} so'm`;
}
export function receiptDate(iso: string): string {
  const d = new Date(new Date(iso).getTime() + 5 * 3600 * 1000);
  const p = (x: number) => String(x).padStart(2, "0");
  return `${p(d.getUTCDate())}.${p(d.getUTCMonth() + 1)}.${d.getUTCFullYear()}  ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}
const fmtQty = (q: number) => String(Number(q.toFixed(3)));
const textW = (s: string, size: number) => [...s].length * size * CHAR;
/** Matn berilgan kenglikka sig'maguncha shriftni kichraytiradi. */
const fit = (s: string, size: number, max: number, min = 14) => {
  let f = size;
  while (f > min && textW(s, f) > max) f -= 1;
  return f;
};
/** Mahsulot nomini so'zlar bo'yicha qatorlarga bo'ladi. */
function wrap(s: string, maxChars: number): string[] {
  const out: string[] = [];
  let cur = "";
  for (const word of s.split(/\s+/).filter(Boolean)) {
    let w = word;
    while ([...w].length > maxChars) { // juda uzun so'z — bo'lib tashlaymiz
      if (cur) { out.push(cur); cur = ""; }
      out.push([...w].slice(0, maxChars).join(""));
      w = [...w].slice(maxChars).join("");
    }
    if (!cur) cur = w;
    else if ([...cur].length + 1 + [...w].length <= maxChars) cur += " " + w;
    else { out.push(cur); cur = w; }
  }
  if (cur) out.push(cur);
  return out.length ? out : [""];
}

/** Arqon tugun belgisi (markaz cx, cy). Qalin qora chiziq + ichida "eshilgan" pattern. */
function ropeKnot(cx: number, cy: number): string {
  const rope = (d: string) =>
    `<path d="${d}" fill="none" stroke="${INK}" stroke-width="17" stroke-linecap="round" stroke-linejoin="round"/>`
    + `<path d="${d}" fill="none" stroke="${PAPER}" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/>`
    + `<path d="${d}" fill="none" stroke="${INK}" stroke-width="10" stroke-dasharray="3.2 4.2" stroke-linejoin="round"/>`;
  // ikki halqa bir-biriga kirgan tugun + ikki tomonga chiquvchi uchlar
  const left = "M -112 6 C -92 4, -78 2, -62 -6 C -40 -18, -30 -46, -2 -46 C 26 -46, 34 -14, 16 4 C 2 18, -24 34, -48 30 C -70 26, -74 4, -56 -6";
  const right = "M 112 -2 C 92 0, 78 2, 62 10 C 40 22, 30 46, 2 46 C -26 46, -34 14, -16 -4 C -2 -18, 24 -34, 48 -30 C 70 -26, 74 -4, 56 6";
  // kesishgan joyda ustki bo'lak (tugun effekti)
  const over = "M -16 -4 C -6 -14, 6 -22, 20 -26";
  const fray = (x: number, dir: number) =>
    [-9, -3, 3, 9].map((dy, i) =>
      `<line x1="${x}" y1="${dy + (dir < 0 ? 6 : -2)}" x2="${x + dir * (16 + (i % 2) * 8)}" y2="${dy * 1.5 + (dir < 0 ? 6 : -2)}" stroke="${INK}" stroke-width="2.6" stroke-linecap="round"/>`).join("");
  return `<g transform="translate(${cx} ${cy})">${rope(left)}${rope(right)}${rope(over)}${fray(-114, -1)}${fray(114, 1)}</g>`;
}

/** Telefon belgisi (24×24 maydon, chap-yuqori x,y). */
function phoneIcon(x: number, y: number, size = 24): string {
  const s = size / 24;
  return `<path transform="translate(${x} ${y}) scale(${s})" fill="${INK}" d="M6.6 10.8c1.4 2.8 3.8 5.1 6.6 6.6l2.2-2.2c.3-.3.7-.4 1-.2 1.1.4 2.3.6 3.6.6.6 0 1 .4 1 1V20c0 .6-.4 1-1 1C10.6 21 3 13.4 3 4c0-.6.4-1 1-1h3.5c.6 0 1 .4 1 1 0 1.3.2 2.5.6 3.6.1.3 0 .7-.2 1l-2.3 2.2z"/>`;
}

export function buildReceiptSvg(sale: SaleOut): { svg: string; height: number } {
  const p: string[] = [];
  const text = (
    x: number, y: number, s: string, size: number, fill: string,
    o: { bold?: boolean; italic?: boolean; anchor?: "start" | "middle" | "end"; spacing?: number } = {},
  ) => p.push(
    `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${size}" font-weight="${o.bold ? 700 : 400}"`
    + `${o.italic ? ` font-style="oblique"` : ""} fill="${fill}"${o.anchor ? ` text-anchor="${o.anchor}"` : ""}`
    + `${o.spacing ? ` letter-spacing="${o.spacing}"` : ""}>${esc(s)}</text>`,
  );
  const dashed = (y: number) =>
    p.push(`<line x1="${L - 4}" y1="${y}" x2="${R + 4}" y2="${y}" stroke="${DASH}" stroke-width="1.6" stroke-dasharray="7 5"/>`);
  const cur = sale.currency;

  // ── Sarlavha ──
  p.push(ropeKnot(W / 2, 76));
  text(W / 2, 168, RECEIPT_BRAND.toUpperCase(), fit(RECEIPT_BRAND, 36, R - L), INK, { bold: true, anchor: "middle" });
  const sub = "SAVDO CHEKI";
  text(W / 2, 208, sub, 20, "#3a3a3a", { anchor: "middle", spacing: 6 });
  const subHalf = (textW(sub, 20) + sub.length * 6) / 2 + 26;
  p.push(`<line x1="${L}" y1="201" x2="${W / 2 - subHalf}" y2="201" stroke="${INK}" stroke-width="1.6"/>`);
  p.push(`<line x1="${W / 2 + subHalf}" y1="201" x2="${R}" y2="201" stroke="${INK}" stroke-width="1.6"/>`);

  // ── Chek raqami, sana, mijoz ──
  let y = 268;
  text(L, y, `Chek №${sale.id}`, 30, INK, { bold: true });
  text(R, y - 2, receiptDate(sale.createdAt), 20, INK, { anchor: "end" });
  y += 42;
  const customer = sale.customerName || "—";
  const custSize = fit(`Mijoz: ${customer}`, 21, R - L);
  p.push(`<text x="${L}" y="${y}" font-family="${FONT}" font-size="${custSize}" fill="${INK}">Mijoz: <tspan font-weight="700">${esc(customer)}</tspan></text>`);
  y += 30;
  dashed(y);
  y += 44;

  // ── Mahsulotlar ──
  const nameSize = 24;
  const maxChars = Math.floor((R - L) / (nameSize * CHAR)) - 3;
  sale.items.forEach((it, i) => {
    const lines = wrap(it.productName, maxChars);
    const num = `${i + 1}. `;
    lines.forEach((ln, k) => {
      text(k === 0 ? L : L + textW(num, nameSize), y, k === 0 ? num + ln : ln, nameSize, INK, { bold: true });
      y += 34;
    });
    y += 6;
    const total = receiptMoney(it.lineTotal, it.currency);
    const totalSize = fit(total, 26, (R - L) * 0.5);
    const detail = `${fmtQty(Number(it.quantity))} ${it.saleType} × ${receiptMoney(it.unitPrice, it.currency)}`;
    text(L + textW(num, nameSize), y, detail, fit(detail, 18, (R - L) - textW(total, totalSize) - textW(num, nameSize) - 16), GRAY);
    text(R, y + 2, total, totalSize, INK, { bold: true, anchor: "end" });
    y += 46;
  });
  y -= 14;
  dashed(y);
  y += 20;

  // ── JAMI ──
  p.push(`<rect x="${L - 6}" y="${y}" width="${R - L + 12}" height="62" rx="8" fill="${BAND}"/>`);
  const total = receiptMoney(sale.totalAmount, cur);
  text(L + 12, y + 43, "JAMI", 32, INK, { bold: true });
  text(R - 6, y + 44, total, fit(total, 36, R - L - 140), ORANGE, { bold: true, anchor: "end" });
  y += 62 + 44;

  // ── To'lov ──
  const pay = sale.paymentType === "naqd" ? "Naqd" : sale.paymentType === "aralash" ? "Aralash" : "Nasiya";
  const rows: Array<[string, string, string]> = [["To‘lov turi:", pay, INK]];
  rows.push(["To‘langan:", receiptMoney(sale.paidAmount, cur), INK]);
  if (sale.debtAmount > 0.001) rows.push(["Nasiya (qarz):", receiptMoney(sale.debtAmount, cur), ORANGE]);
  for (const [l, v, c] of rows) {
    text(L, y, l, 21, INK);
    text(R, y, v, 22, c, { bold: true, anchor: "end" });
    y += 42;
  }
  y -= 14;

  if (sale.debtAmount > 0.001) {
    dashed(y);
    y += 58;
    const left = `QOLGAN TO‘LOV: ${receiptMoney(sale.debtAmount, cur)}`;
    text(W / 2, y, left, fit(left, 32, R - L), ORANGE, { bold: true, anchor: "middle" });
    y += 32;
  }

  // ── Pastki qism ──
  dashed(y);
  y += 52;
  text(W / 2, y, "Xaridingiz uchun rahmat!", 23, INK, { italic: true, anchor: "middle" });
  y += 30;
  p.push(`<line x1="${W / 2 - 34}" y1="${y}" x2="${W / 2 + 34}" y2="${y}" stroke="${INK}" stroke-width="1.6"/>`);
  y += 52;
  const phones = RECEIPT_PHONES.join("  ·  ");
  const phSize = fit(phones, 20, R - L - 44);
  const rowW = 30 + 14 + textW(phones, phSize);
  const x0 = W / 2 - rowW / 2;
  p.push(phoneIcon(x0, y - 23, 28));
  text(x0 + 44, y, phones, phSize, INK);
  y += 50;

  // ── Qog'oz: qora ramka + pastda tishli qirqim ──
  const paperBottom = y;
  const height = paperBottom + 22;
  const scallops: string[] = [];
  const r = 9;
  for (let x = M + r + 4; x < W - M; x += r * 3) scallops.push(`<circle cx="${x}" cy="${paperBottom}" r="${r}" fill="${FRAME}"/>`);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${height}" viewBox="0 0 ${W} ${height}">`
    + `<rect width="${W}" height="${height}" fill="${FRAME}"/>`
    + `<rect x="${M}" y="${M}" width="${W - 2 * M}" height="${paperBottom - M}" fill="${PAPER}"/>`
    + scallops.join("")
    + p.join("")
    + `</svg>`;
  return { svg, height };
}

export function renderReceiptPng(sale: SaleOut): Buffer {
  const dir = fontDir();
  if (!dir) throw new Error("Chek shrifti topilmadi (assets/fonts)");
  const { svg } = buildReceiptSvg(sale);
  const r = new Resvg(svg, {
    font: {
      loadSystemFonts: false,
      fontFiles: FONT_FILES.map((f) => path.join(dir, f)),
      defaultFontFamily: FONT,
    },
  });
  return r.render().asPng();
}
