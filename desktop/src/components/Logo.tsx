// The app mark (same drawing as desktop/build/icon.svg): one glyph — an eighth note made of fire.
// Painted in the theme accent, so it follows niri / matugen / the cover accent live.
export function Logo({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="30 18 196 222" aria-hidden className="shrink-0">
      <path fill="var(--h-accent)" fillRule="evenodd" d="M150 24 C 182 40 212 66 204 116 C 196 94 180 80 164 76 C 160 108 168 142 164 178 C 164 214 134 236 100 234 C 64 232 42 206 50 174 C 54 158 62 148 72 140 C 72 154 78 162 86 166 C 92 146 112 136 132 138 C 138 139 143 141 148 144 C 146 104 140 64 150 24 Z M104 216 C 90 216 82 206 84 195 C 86 183 96 178 100 168 C 105 180 118 186 118 198 C 118 208 112 216 104 216 Z" />
    </svg>
  );
}
