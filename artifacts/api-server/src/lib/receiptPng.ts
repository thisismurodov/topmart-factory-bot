// Savdo cheki PNG rasmi (bot receipt.render_receipt_png bilan bir xil ko'rinish).
// SVG → PNG: @resvg/resvg-js; shrift loyiha ichida (Docker slim'da tizim shriftlari yo'q).
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";
import type { SaleOut } from "./saleWriter";

export const RECEIPT_BRAND = "Diyor Mahsulotlari";
export const RECEIPT_PHONES = ["+998 90 109 55 44", "+998 88 557 71 17"];

const ORANGE = "#ea580c";
const ORANGE_LIGHT = "#ffedd5";
const DARK = "#171717";
const GRAY = "#737373";
const LINE = "#e0e0e0";
const W = 640;
const PAD = 40;

function fontDir(): string | null {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "../assets/fonts"), // dist/index.mjs
    path.resolve(here, "../../assets/fonts"), // src/lib/*.ts (testlar)
    path.resolve(process.cwd(), "assets/fonts"),
    path.resolve(process.cwd(), "artifacts/api-server/assets/fonts"),
  ];
  return candidates.find((d) => existsSync(path.join(d, "DejaVuSans.ttf"))) ?? null;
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
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

export function buildReceiptSvg(sale: SaleOut): { svg: string; height: number } {
  const parts: string[] = [];
  const text = (x: number, y: number, s: string, size: number, fill: string, opts: { bold?: boolean; anchor?: string } = {}) =>
    parts.push(
      `<text x="${x}" y="${y}" font-family="DejaVu Sans" font-size="${size}" font-weight="${opts.bold ? 700 : 400}" fill="${fill}"${opts.anchor ? ` text-anchor="${opts.anchor}"` : ""}>${esc(s)}</text>`,
    );
  const hr = (y: number) => parts.push(`<line x1="${PAD}" y1="${y}" x2="${W - PAD}" y2="${y}" stroke="${LINE}" stroke-width="2"/>`);

  const headerH = 168;
  parts.push(`<rect x="0" y="0" width="${W}" height="${headerH}" fill="${ORANGE}"/>`);
  text(W / 2, 62, RECEIPT_BRAND, 40, "#ffffff", { bold: true, anchor: "middle" });
  text(W / 2, 100, RECEIPT_PHONES.join(" · "), 21, "#ffffff", { anchor: "middle" });
  text(W / 2, 140, "SAVDO CHEKI", 20, ORANGE_LIGHT, { anchor: "middle" });

  let y = headerH + 48;
  for (const [label, val] of [["Chek", `#${sale.id}`], ["Sana", receiptDate(sale.createdAt)], ["Mijoz", clip(sale.customerName, 30)]]) {
    text(PAD, y, label, 22, GRAY);
    text(W - PAD, y, val, 22, DARK, { bold: true, anchor: "end" });
    y += 40;
  }
  y += 2;
  hr(y);
  y += 44;

  sale.items.forEach((it, i) => {
    text(PAD, y, clip(`${i + 1}. ${it.productName}`, 40), 23, DARK, { bold: true });
    y += 34;
    text(PAD + 18, y, `${Number(it.quantity)} ${it.saleType} × ${receiptMoney(it.unitPrice, it.currency)}`, 20, GRAY);
    text(W - PAD, y, receiptMoney(it.lineTotal, it.currency), 23, ORANGE, { bold: true, anchor: "end" });
    y += 44;
  });

  y -= 14;
  hr(y);
  y += 46;
  text(PAD, y, "JAMI", 24, DARK);
  text(W - PAD, y, receiptMoney(sale.totalAmount, sale.currency), 30, ORANGE, { bold: true, anchor: "end" });
  y += 44;

  const pay = sale.paymentType === "naqd" ? "Naqd" : sale.paymentType === "aralash" ? "Aralash" : "Nasiya";
  const payRows: Array<[string, string, string]> = [["To'lov turi", pay, DARK]];
  if (sale.paidAmount > 0 && sale.debtAmount > 0.001) payRows.push(["To'langan", receiptMoney(sale.paidAmount, sale.currency), "#16a34a"]);
  if (sale.debtAmount > 0.001) payRows.push(["Nasiya (qarz)", receiptMoney(sale.debtAmount, sale.currency), "#d97706"]);
  for (const [l, v, c] of payRows) {
    text(PAD, y, l, 20, GRAY);
    text(W - PAD, y, v, 20, c, { bold: true, anchor: "end" });
    y += 32;
  }

  y += 6;
  hr(y);
  y += 40;
  text(W / 2, y, "Xaridingiz uchun rahmat!", 20, GRAY, { anchor: "middle" });
  const height = y + PAD;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${height}" viewBox="0 0 ${W} ${height}">`
    + `<rect width="${W}" height="${height}" fill="#ffffff"/>${parts.join("")}</svg>`;
  return { svg, height };
}

export function renderReceiptPng(sale: SaleOut): Buffer {
  const dir = fontDir();
  if (!dir) throw new Error("Chek shrifti topilmadi (assets/fonts)");
  const { svg } = buildReceiptSvg(sale);
  const r = new Resvg(svg, {
    font: {
      loadSystemFonts: false,
      fontFiles: [path.join(dir, "DejaVuSans.ttf"), path.join(dir, "DejaVuSans-Bold.ttf")],
      defaultFontFamily: "DejaVu Sans",
    },
  });
  return r.render().asPng();
}
