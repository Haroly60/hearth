// The app mark (same drawing as desktop/build/icon.svg) in the theme's colours: flame and note take the
// accent, the logs the muted text colour — so it follows niri / matugen / the cover accent live.
export function Logo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="52 34 166 170" aria-hidden className="shrink-0">
      <g className="text-muted" fill="currentColor" opacity="0.75">
        <rect x="58" y="178" width="132" height="20" rx="10" transform="rotate(-9 124 188)" />
        <rect x="58" y="178" width="132" height="20" rx="10" transform="rotate(9 124 188)" opacity="0.8" />
      </g>
      <path
        fill="var(--h-accent)"
        d="M122 40 C 146 74 178 96 174 138 C 171 168 150 184 124 184 C 98 184 77 168 74 140 C 71 110 94 98 100 76 C 108 94 114 102 120 104 C 116 82 112 60 122 40 Z"
      />
      <path
        fill="var(--h-bg, #111)"
        opacity="0.55"
        d="M124 108 C 136 124 148 136 146 156 C 144 170 135 178 124 178 C 113 178 104 170 103 158 C 102 144 112 138 116 126 C 119 134 122 138 124 140 Z"
      />
      <g fill="var(--h-accent)">
        <ellipse cx="183" cy="90" rx="11" ry="8" transform="rotate(-22 183 90)" />
        <rect x="191" y="50" width="5" height="40" rx="2.5" />
        <path d="M193 50 C 206 56 214 64 209 80 C 207 70 201 64 193 62 Z" />
      </g>
    </svg>
  );
}
