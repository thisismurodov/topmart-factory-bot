import yardPhoto from "@/assets/yard-photo.jpg";
import { VIEW_H, VIEW_W, YARD_SLOTS, type ViewBox, type YardSlot } from "./yard-layout";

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

/** Yorliq joyi: orqa qator — pol ustida 2 qatorda navbatma-navbat; ustidagilar — tepada; old — pastda. */
function chipPos(s: YardSlot, idx: number): { cx: number; cy: number } {
  if (s.row === "stack") return { cx: s.x + s.w / 2, cy: s.y - 16 };
  if (s.row === "back") return { cx: s.x + s.w / 2, cy: s.y + s.h + 20 + (idx % 2) * 30 };
  return { cx: s.x + s.w / 2, cy: s.y + s.h + 20 };
}

const CHIP_H = 24;
const CHIP_FS = 15;

export function YardScene({
  view, stockByName, selected, onSelect,
}: {
  view: ViewBox;
  stockByName: Map<string, YardStock>;
  selected: string | null;
  onSelect: (name: string | null) => void;
}) {
  const sel = selected ? YARD_SLOTS.find((s) => s.name === selected) : undefined;
  return (
    <svg
      viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
      preserveAspectRatio="xMidYMid meet"
      className="absolute inset-0 h-full w-full select-none"
      onClick={() => onSelect(null)}
      role="img"
      aria-label="Konteynerlar hovlisi"
    >
      <defs>
        <mask id="yd-spot">
          <rect x={0} y={0} width={VIEW_W} height={VIEW_H} fill="#fff" />
          {sel && <rect x={sel.x - 4} y={sel.y - 4} width={sel.w + 8} height={sel.h + 8} rx={4} fill="#000" />}
        </mask>
        <filter id="yd-glow" x="-30%" y="-30%" width="160%" height="160%">
          <feDropShadow dx="0" dy="0" stdDeviation="5" floodColor="#fde047" floodOpacity="1" />
        </filter>
      </defs>

      <image href={yardPhoto} x={0} y={0} width={VIEW_W} height={VIEW_H} preserveAspectRatio="none" />

      {/* Tanlanganda qolgan hovli xiralashadi */}
      <rect
        x={0} y={0} width={VIEW_W} height={VIEW_H}
        fill="#0b1220" mask="url(#yd-spot)"
        style={{ opacity: sel ? 0.5 : 0, transition: "opacity 450ms ease", pointerEvents: "none" }}
      />

      {YARD_SLOTS.map((s, i) => {
        const label = shortLabel(stockByName.get(s.name));
        const isSel = selected === s.name;
        const empty = label === "bo‘sh";
        const { cx, cy } = chipPos(s, i);
        const chipW = Math.max(46, label.length * CHIP_FS * 0.58 + 14);
        return (
          <g
            key={s.name}
            role="button"
            tabIndex={0}
            aria-label={`${s.name}: ${label}`}
            data-testid={`yard-slot-${s.name}`}
            className="yard-hotspot cursor-pointer outline-none"
            onClick={(e) => { e.stopPropagation(); onSelect(s.name); }}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(s.name); } }}
          >
            <title>{`${s.name} — ${label}`}</title>
            <rect
              className="yard-hotspot-frame"
              x={s.x} y={s.y} width={s.w} height={s.h} rx={3}
              fill="transparent"
              stroke={isSel ? "#fde047" : "#ffffff"}
              strokeWidth={isSel ? 4 : 3}
              filter={isSel ? "url(#yd-glow)" : undefined}
              style={{ strokeOpacity: isSel ? 1 : undefined }}
            />
            <g style={{ opacity: sel && !isSel ? 0.35 : 1, transition: "opacity 400ms ease" }}>
              {s.row === "back" && (
                <line x1={cx} y1={s.y + s.h} x2={cx} y2={cy - CHIP_H / 2} stroke="#fff" strokeOpacity={0.55} strokeWidth={1.2} />
              )}
              <rect
                x={cx - chipW / 2} y={cy - CHIP_H / 2} width={chipW} height={CHIP_H} rx={CHIP_H / 2}
                fill={isSel ? "#fde047" : empty ? "rgba(15,23,42,0.55)" : "rgba(5,46,22,0.82)"}
                stroke="rgba(255,255,255,0.65)" strokeWidth={1}
              />
              <text
                x={cx} y={cy + CHIP_FS * 0.36} textAnchor="middle" fontSize={CHIP_FS} fontWeight={700}
                fill={isSel ? "#1c1917" : empty ? "#cbd5e1" : "#ecfdf5"} fontFamily="inherit"
              >
                {label}
              </text>
            </g>
          </g>
        );
      })}
    </svg>
  );
}
