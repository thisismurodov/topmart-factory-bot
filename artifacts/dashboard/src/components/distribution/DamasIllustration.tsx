/** Clean side-profile vector of a Chevrolet Damas microvan (cab-forward, tall box body). */
export function DamasIllustration({ className = "", plate }: { className?: string; plate?: string }) {
  return (
    <svg viewBox="0 0 420 230" className={className} role="img" aria-label="Chevrolet Damas">
      <defs>
        <linearGradient id="damasBody" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fbfcfa" />
          <stop offset="0.65" stopColor="#e9eee9" />
          <stop offset="1" stopColor="#cfd8d1" />
        </linearGradient>
        <linearGradient id="damasGlass" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#3d5a4d" />
          <stop offset="0.55" stopColor="#1f3a2f" />
          <stop offset="1" stopColor="#14281f" />
        </linearGradient>
        <radialGradient id="damasShadow" cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stopColor="#0f2a1e" stopOpacity="0.28" />
          <stop offset="1" stopColor="#0f2a1e" stopOpacity="0" />
        </radialGradient>
      </defs>
      {/* ground shadow */}
      <ellipse cx="210" cy="206" rx="185" ry="14" fill="url(#damasShadow)" />
      {/* body: tall box, short sloped nose on the right */}
      <path
        d="M40 168 L40 62 Q40 40 62 38 L268 34 Q292 33 306 48 L352 104 Q362 114 372 120 L382 128 Q392 134 392 146 L392 168 Q392 178 382 178 L48 178 Q40 178 40 168 Z"
        fill="url(#damasBody)" stroke="#9fb0a5" strokeWidth="1.5"
      />
      {/* roof rails */}
      <rect x="70" y="30" width="190" height="5" rx="2.5" fill="#8c9c92" />
      {/* green brand stripe */}
      <path d="M40 130 L392 130 L392 140 L40 140 Z" fill="#14532d" opacity="0.92" />
      <path d="M40 142 L392 142 L392 145 L40 145 Z" fill="#facc15" />
      {/* windshield */}
      <path d="M282 50 Q292 50 300 60 L340 108 L282 108 Z" fill="url(#damasGlass)" />
      {/* front door window */}
      <path d="M212 50 L272 48 L272 108 L212 108 Z" fill="url(#damasGlass)" />
      {/* rear side windows */}
      <rect x="128" y="52" width="74" height="54" rx="6" fill="url(#damasGlass)" />
      <rect x="54" y="54" width="64" height="52" rx="8" fill="url(#damasGlass)" />
      {/* glass highlights */}
      <path d="M134 58 L160 58 L140 98 L134 98 Z" fill="#ffffff" opacity="0.12" />
      <path d="M218 56 L240 56 L222 96 L218 96 Z" fill="#ffffff" opacity="0.12" />
      <path d="M290 60 L302 62 L292 92 Z" fill="#ffffff" opacity="0.15" />
      {/* door seams */}
      <path d="M207 46 L207 176" stroke="#a9b8ae" strokeWidth="1.4" />
      <path d="M277 46 L277 176" stroke="#a9b8ae" strokeWidth="1.4" />
      <path d="M123 50 L123 176" stroke="#b8c4bb" strokeWidth="1" strokeDasharray="0" />
      {/* sliding door rail */}
      <rect x="128" y="112" width="74" height="3" rx="1.5" fill="#b3c0b7" />
      {/* handles */}
      <rect x="258" y="118" width="12" height="4" rx="2" fill="#7f9187" />
      <rect x="188" y="118" width="12" height="4" rx="2" fill="#7f9187" />
      {/* mirror */}
      <path d="M338 92 L350 88 L352 102 L340 104 Z" fill="#2f4a3d" />
      {/* headlamp + indicator */}
      <path d="M372 122 L388 134 L388 142 L372 142 Z" fill="#fef3c7" stroke="#d6b84a" strokeWidth="1" />
      <rect x="384" y="146" width="7" height="8" rx="2" fill="#f59e0b" />
      {/* bumpers */}
      <rect x="366" y="160" width="32" height="12" rx="5" fill="#5d6f64" />
      <rect x="32" y="158" width="20" height="14" rx="5" fill="#5d6f64" />
      {/* tail lamp */}
      <rect x="40" y="112" width="6" height="22" rx="2" fill="#dc2626" opacity="0.85" />
      {/* bowtie */}
      <path d="M380 112 l5 0 l1 -2 l4 0 l-1 2 l5 0 l-1 3 l-5 0 l-1 2 l-4 0 l1 -2 l-5 0 z" fill="#d4a017" />
      {/* plate */}
      {plate && (
        <g>
          <rect x="54" y="150" width="58" height="16" rx="3" fill="#fff" stroke="#14532d" strokeWidth="1.2" />
          <text x="83" y="162" textAnchor="middle" fontSize="10" fontWeight="700" fill="#14532d" fontFamily="ui-monospace, monospace">
            {plate.slice(0, 9)}
          </text>
        </g>
      )}
      {/* wheel arches */}
      <path d="M90 178 a34 34 0 0 1 68 0 Z" fill="#33463c" />
      <path d="M302 178 a34 34 0 0 1 68 0 Z" fill="#33463c" />
      {/* wheels */}
      {[124, 336].map((cx) => (
        <g key={cx}>
          <circle cx={cx} cy="180" r="27" fill="#1c2420" />
          <circle cx={cx} cy="180" r="15" fill="#c9d2cc" />
          <circle cx={cx} cy="180" r="5" fill="#6b7a71" />
          {[0, 72, 144, 216, 288].map((a) => (
            <circle key={a} cx={cx + 10 * Math.cos((a * Math.PI) / 180)} cy={180 + 10 * Math.sin((a * Math.PI) / 180)} r="1.6" fill="#6b7a71" />
          ))}
        </g>
      ))}
    </svg>
  );
}
