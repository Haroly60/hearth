// The app mark (same drawing as desktop/build/icon.svg): a campfire on stones whose right tongue rises as
// notes. Flame and notes take the theme accent (follows niri / matugen / the cover live), stones the muted ink.
const NOTE = "M9 -44 C 22 -38 29 -28 24 -12 C 22 -22 16 -28 9 -30 Z";

function Note({ transform, opacity }: { transform: string; opacity?: number }) {
  return (
    <g transform={transform} opacity={opacity}>
      <ellipse cx="0" cy="0" rx="11" ry="8" transform="rotate(-22)" />
      <rect x="6.5" y="-44" width="5" height="44" rx="2.5" />
      <path d={NOTE} />
    </g>
  );
}

export function Logo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="36 4 200 236" aria-hidden className="shrink-0">
      <g className="text-muted" fill="currentColor">
        <ellipse cx="64" cy="218" rx="27" ry="12" opacity="0.7" />
        <ellipse cx="160" cy="218" rx="27" ry="12" opacity="0.7" />
        <ellipse cx="112" cy="223" rx="31" ry="14" />
      </g>
      <g fill="var(--h-accent)">
        <path fillRule="evenodd" d="M112 206 C 76 206 52 184 52 154 C 52 130 64 114 74 100 C 78 118 86 126 94 130 C 90 100 96 72 112 44 C 122 70 134 84 142 96 C 152 84 162 72 178 62 C 188 96 186 128 176 156 C 166 186 144 206 112 206 Z M112 194 C 96 194 86 184 86 170 C 86 156 96 148 102 136 C 104 146 110 152 116 154 C 114 146 116 138 120 132 C 132 146 140 158 138 172 C 136 186 126 194 112 194 Z" />
        <Note transform="translate(194 60) rotate(16) scale(0.72)" />
        <Note transform="translate(220 34) rotate(22) scale(0.48)" opacity={0.8} />
      </g>
    </svg>
  );
}
