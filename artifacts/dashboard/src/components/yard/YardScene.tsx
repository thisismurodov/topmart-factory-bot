import { memo } from "react";
import { DRAW_ORDER, HORIZON_Y, VIEW_H, VIEW_W, type ViewBox, type YardSlot } from "./yard-layout";

export type YardStock = { id: number; totalWeightKg: number; totalQty: number; skuCount: number };

export function fmtKg(kg: number): string {
  if (kg <= 0) return "bo‘sh";
  if (kg >= 1000) return `${(kg / 1000).toLocaleString("uz-UZ", { maximumFractionDigits: 1 })} t`;
  return `${Math.round(kg).toLocaleString("uz-UZ")} kg`;
}

function shortLabel(s: YardStock | undefined): string {
  if (!s || s.skuCount === 0) return "bo‘sh";
  if (s.totalWeightKg > 0) return fmtKg(s.totalWeightKg);
  return `${Math.round(s.totalQty).toLocaleString("uz-UZ")} qop`;
}

// ── Sahna fon qismlari ───────────────────────────────────────────────────────

const Backdrop = memo(function Backdrop() {
  return (
    <g aria-hidden>
      <defs>
        <linearGradient id="yd-sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#1677e8" />
          <stop offset="0.55" stopColor="#4aa8ff" />
          <stop offset="1" stopColor="#bfe4ff" />
        </linearGradient>
        <linearGradient id="yd-ground" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#d8ceb6" />
          <stop offset="1" stopColor="#c2b597" />
        </linearGradient>
        <radialGradient id="yd-sun" cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stopColor="#fffbe6" />
          <stop offset="0.45" stopColor="#ffe680" />
          <stop offset="1" stopColor="#ffe680" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="yd-green" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#1f7a3f" />
          <stop offset="0.5" stopColor="#2e9a52" />
          <stop offset="1" stopColor="#1c6e39" />
        </linearGradient>
        <pattern id="yd-ribs" width="7" height="10" patternUnits="userSpaceOnUse">
          <rect width="7" height="10" fill="transparent" />
          <rect x="0" width="2.2" height="10" fill="#000" opacity="0.13" />
          <rect x="3.2" width="1" height="10" fill="#fff" opacity="0.08" />
        </pattern>
        <pattern id="yd-brick" width="22" height="12" patternUnits="userSpaceOnUse">
          <rect width="22" height="12" fill="#f5f2ec" />
          <path d="M0 0.5H22M0 6.5H22M5.5 0.5V6.5M16.5 6.5V12" stroke="#d9d2c4" strokeWidth="1" />
        </pattern>
        <filter id="yd-shadow" x="-20%" y="-20%" width="140%" height="160%">
          <feDropShadow dx="0" dy="6" stdDeviation="5" floodColor="#1d2b1a" floodOpacity="0.28" />
        </filter>
        <filter id="yd-glow" x="-40%" y="-40%" width="180%" height="180%">
          <feDropShadow dx="0" dy="0" stdDeviation="7" floodColor="#fde047" floodOpacity="0.95" />
        </filter>
      </defs>

      <rect x={-2000} y={-1200} width={VIEW_W + 4000} height={HORIZON_Y + 1200} fill="url(#yd-sky)" />
      <circle cx={1880} cy={110} r={150} fill="url(#yd-sun)" />
      <circle cx={1880} cy={110} r={42} fill="#fff7c2" />

      <g className="yard-clouds" fill="#fff">
        <g opacity="0.95"><ellipse cx="260" cy="120" rx="90" ry="28" /><ellipse cx="310" cy="100" rx="60" ry="32" /><ellipse cx="210" cy="108" rx="48" ry="24" /></g>
        <g opacity="0.85"><ellipse cx="900" cy="80" rx="110" ry="26" /><ellipse cx="960" cy="62" rx="64" ry="30" /><ellipse cx="850" cy="70" rx="50" ry="22" /></g>
        <g opacity="0.9"><ellipse cx="1450" cy="160" rx="80" ry="22" /><ellipse cx="1490" cy="144" rx="50" ry="26" /></g>
        <g opacity="0.75"><ellipse cx="560" cy="230" rx="70" ry="16" /><ellipse cx="600" cy="220" rx="40" ry="18" /></g>
      </g>

      {/* Uzoqdagi daraxtlar qatori */}
      <g fill="#3f8a4a">
        {Array.from({ length: 34 }).map((_, i) => (
          <ellipse key={i} cx={i * 66 + (i % 3) * 9} cy={HORIZON_Y - 8 - (i % 4) * 6} rx={46 + (i % 5) * 4} ry={34 + (i % 3) * 8} opacity={0.75 + (i % 2) * 0.15} />
        ))}
      </g>
      <rect x={-2000} y={HORIZON_Y - 4} width={VIEW_W + 4000} height={30} fill="#9fb4a0" />
      {/* Devor */}
      <rect x={-2000} y={HORIZON_Y + 6} width={VIEW_W + 4000} height={22} fill="#e9e3d6" />
      <rect x={-2000} y={HORIZON_Y + 26} width={VIEW_W + 4000} height={4} fill="#b9ae98" />

      <rect x={-2000} y={HORIZON_Y + 30} width={VIEW_W + 4000} height={VIEW_H - HORIZON_Y + 1200} fill="url(#yd-ground)" />
      <path d={`M-2000 ${VIEW_H - 30} C 600 ${VIEW_H - 70}, 1400 ${VIEW_H - 20}, ${VIEW_W + 2000} ${VIEW_H - 60}`} stroke="#b3a585" strokeWidth="10" fill="none" opacity="0.5" />
      <path d={`M-2000 ${VIEW_H - 4} C 700 ${VIEW_H - 40}, 1500 ${VIEW_H + 6}, ${VIEW_W + 2000} ${VIEW_H - 30}`} stroke="#b3a585" strokeWidth="8" fill="none" opacity="0.45" />
    </g>
  );
});

// ── Konteyner va ayvon ───────────────────────────────────────────────────────

function ContainerShape({ s, label, big }: { s: YardSlot; label: string; big: boolean }) {
  const { x, y, w, h } = s;
  const fs = big ? 15 : 12;
  return (
    <g>
      <ellipse cx={x + w / 2} cy={y + h + 2} rx={w * 0.55} ry={5} fill="#1d2b1a" opacity="0.18" />
      <rect x={x} y={y} width={w} height={h} rx={2} fill="url(#yd-green)" />
      <rect x={x} y={y} width={w} height={h} fill="url(#yd-ribs)" />
      <rect x={x} y={y} width={w} height={5} fill="#155c30" />
      <rect x={x} y={y + h - 5} width={w} height={5} fill="#155c30" />
      <rect x={x} y={y} width={4} height={h} fill="#155c30" />
      <rect x={x + w - 4} y={y} width={4} height={h} fill="#155c30" />
      {/* Eshik qulf tayoqchalari */}
      {[0.3, 0.42, 0.58, 0.7].map((f) => (
        <rect key={f} x={x + w * f - 1} y={y + 8} width={2} height={h - 16} fill="#0f4a26" opacity="0.7" />
      ))}
      {/* Yorliq plastinkasi */}
      <rect x={x + 6} y={y + h * 0.26} width={w - 12} height={big ? 44 : 38} rx={5} fill="#fff" opacity="0.94" />
      <text x={x + w / 2} y={y + h * 0.26 + (big ? 18 : 15)} textAnchor="middle" fontSize={fs} fontWeight={800} fill="#0f3d22" fontFamily="inherit">
        {s.name}
      </text>
      <text x={x + w / 2} y={y + h * 0.26 + (big ? 35 : 30)} textAnchor="middle" fontSize={fs - 2} fontWeight={600} fill={label === "bo‘sh" ? "#8a958d" : "#1f7a3f"} fontFamily="inherit">
        {label}
      </text>
    </g>
  );
}

function AyvonShape({ s, label }: { s: YardSlot; label: string }) {
  const { x, y, w, h } = s;
  return (
    <g>
      <ellipse cx={x + w / 2} cy={y + h + 2} rx={w * 0.55} ry={6} fill="#1d2b1a" opacity="0.18" />
      <rect x={x - 6} y={y} width={w + 12} height={10} rx={2} fill="#8f8a80" />
      <rect x={x} y={y + 10} width={w} height={h - 10} fill="url(#yd-brick)" />
      <rect x={x} y={y + 10} width={w} height={h - 10} fill="none" stroke="#cfc6b4" />
      {/* Ochiq ayvon qismi */}
      <rect x={x + w * 0.46} y={y + 30} width={w * 0.46} height={h - 30} fill="#4a4740" opacity="0.85" />
      <rect x={x + w * 0.46} y={y + 30} width={w * 0.46} height={6} fill="#2f2d29" opacity="0.6" />
      {/* Bitta deraza */}
      <rect x={x + 12} y={y + 30} width={w * 0.26} height={30} fill="#9fd3f5" stroke="#6b6459" strokeWidth="3" />
      <line x1={x + 12 + w * 0.13} y1={y + 30} x2={x + 12 + w * 0.13} y2={y + 60} stroke="#6b6459" strokeWidth="2" />
      <rect x={x + 8} y={y + h - 38} width={w * 0.34} height={30} rx={5} fill="#fff" opacity="0.95" />
      <text x={x + 8 + w * 0.17} y={y + h - 25} textAnchor="middle" fontSize={12} fontWeight={800} fill="#3b3630" fontFamily="inherit">
        {s.name.replace("Ayvon ", "A-")}
      </text>
      <text x={x + 8 + w * 0.17} y={y + h - 12} textAnchor="middle" fontSize={10} fontWeight={600} fill={label === "bo‘sh" ? "#8a958d" : "#1f7a3f"} fontFamily="inherit">
        {label}
      </text>
    </g>
  );
}

export function YardScene({
  view, stockByName, selected, onSelect,
}: {
  view: ViewBox;
  stockByName: Map<string, YardStock>;
  selected: string | null;
  onSelect: (name: string | null) => void;
}) {
  return (
    <svg
      viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
      preserveAspectRatio="xMidYMid meet"
      className="absolute inset-0 h-full w-full select-none"
      onClick={() => onSelect(null)}
      role="img"
      aria-label="Konteynerlar hovlisi"
    >
      <Backdrop />
      {DRAW_ORDER.map((s) => {
        const stock = stockByName.get(s.name);
        const label = shortLabel(stock);
        const isSel = selected === s.name;
        const dim = selected !== null && !isSel;
        return (
          <g
            key={s.name}
            role="button"
            tabIndex={0}
            aria-label={`${s.name}: ${label}`}
            data-testid={`yard-slot-${s.name}`}
            className="yard-slot cursor-pointer outline-none"
            style={{ opacity: dim ? 0.55 : 1, transition: "opacity 400ms ease" }}
            filter={isSel ? "url(#yd-glow)" : "url(#yd-shadow)"}
            onClick={(e) => { e.stopPropagation(); onSelect(s.name); }}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(s.name); } }}
          >
            <title>{`${s.name} — ${label}`}</title>
            {s.kind === "ayvon"
              ? <AyvonShape s={s} label={label} />
              : <ContainerShape s={s} label={label} big={s.row === "front"} />}
          </g>
        );
      })}
    </svg>
  );
}
