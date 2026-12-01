// The app mark (same drawing as desktop/build/icon.svg): a flame with a note cut out of it, one colour —
// the theme accent, so it follows niri / matugen / the cover accent live.
export function Logo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="40 14 176 228" aria-hidden className="shrink-0">
      <path fill="var(--h-accent)" fillRule="evenodd" d="M132 18 C 150 58 206 92 206 156 C 206 204 172 238 128 238 C 84 238 50 204 50 160 C 50 120 74 98 92 70 C 96 96 104 108 116 116 C 112 82 116 48 132 18 Z M139 104 L 151 104 L 151 112 C 166 118 178 128 176 148 C 170 136 162 130 151 128 L 151 182 C 151 198 136 210 118 210 C 102 210 92 202 92 190 C 92 176 106 166 122 166 C 128 166 134 168 139 171 Z" />
    </svg>
  );
}
