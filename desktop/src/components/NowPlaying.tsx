// Fullscreen "now playing" shell. M2: blurred cover background + big cover + controls.
// M4 adds the visualizer and synced-lyrics modes on top of this.
import { coverUrl } from "../lib/api";
import { useUI } from "../lib/nav";
import { usePlayer } from "../player/store";
import { Cover } from "./Cover";
import { IChevron } from "./icons";

export function NowPlaying() {
  const open = useUI((s) => s.nowPlaying);
  const setOpen = useUI((s) => s.setNowPlaying);
  const t = usePlayer((s) => s.queue[s.index] ?? null);
  if (!open || !t) return null;
  const bg = coverUrl(t.cover, 640);
  const glow = t.palette?.[0] ?? "#333";
  return (
    <div className="absolute inset-0 z-30 overflow-hidden bg-bg">
      {bg && (
        <div
          className="absolute -inset-16 bg-cover bg-center"
          style={{
            backgroundImage: `url(${bg})`,
            filter: "blur(40px) brightness(0.65)",
            animation: "breathe 9s ease-in-out infinite alternate",
          }}
        />
      )}
      <div className="absolute inset-0 bg-black/35" />
      <button
        className="absolute left-6 top-6 z-10 rounded-full bg-black/30 p-2 text-fg hover:bg-black/50"
        onClick={() => setOpen(false)}
        title="Свернуть (V / Esc)"
      >
        <IChevron dir="down" size={22} />
      </button>
      <div className="relative flex h-full flex-col items-center justify-center gap-8">
        <div
          className="rounded-xl"
          style={{
            boxShadow: `0 0 0 1px ${glow}22, 0 20px 60px ${glow}66, 0 0 120px ${glow}55`,
          }}
        >
          <Cover hash={t.cover} size={1000} px={Math.min(440, window.innerHeight * 0.5)} rounded="rounded-xl" />
        </div>
        <div className="max-w-[80vw] text-center">
          <div className="truncate text-4xl font-bold drop-shadow">{t.title}</div>
          <div className="mt-2 truncate text-xl text-fg/80">{t.artists.join(", ")}</div>
          {t.album && <div className="mt-1 truncate text-sm text-fg/60">{t.album}</div>}
        </div>
      </div>
    </div>
  );
}
