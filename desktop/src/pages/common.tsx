import { Cover } from "../components/Cover";
import { IPause, IPlay, IShuffle } from "../components/icons";
import { usePlayer } from "../player/store";

export function PageHeader({
  cover,
  covers,
  kind,
  title,
  meta,
  glow,
  children,
}: {
  cover?: string | null;
  covers?: (string | null)[];
  kind: string;
  title: string;
  meta?: React.ReactNode;
  glow?: string | null;
  children?: React.ReactNode;
}) {
  return (
    <div
      className="flex items-end gap-6 px-6 pb-6 pt-16"
      style={{ background: `linear-gradient(to bottom, ${glow ?? "#3a3a44"}aa, transparent)` }}
    >
      {covers && covers.filter(Boolean).length >= 4 ? (
        <div className="grid h-52 w-52 shrink-0 grid-cols-2 overflow-hidden rounded-md shadow-2xl shadow-black/50">
          {covers.slice(0, 4).map((c, i) => (
            <Cover key={i} hash={c} size={256} rounded="" className="h-full w-full" />
          ))}
        </div>
      ) : (
        <div className="shadow-2xl shadow-black/50">
          <Cover hash={cover ?? covers?.find(Boolean)} size={512} px={208} />
        </div>
      )}
      <div className="min-w-0 pb-1">
        <div className="text-sm font-medium">{kind}</div>
        <h1 className="my-2 line-clamp-2 text-5xl font-black leading-tight tracking-tight lg:text-6xl">{title}</h1>
        <div className="text-sm text-fg/80">{meta}</div>
        {children}
      </div>
    </div>
  );
}

/** Big play button + shuffle toggle for a context (album/playlist/...). */
export function PlayControls({ contextId, onPlay, disabled }: { contextId: string; onPlay: () => void; disabled?: boolean }) {
  const playing = usePlayer((s) => s.playing && s.context?.id === contextId);
  const toggle = usePlayer((s) => s.toggle);
  const shuffle = usePlayer((s) => s.shuffle);
  const setShuffle = usePlayer((s) => s.setShuffle);
  return (
    <div className="flex items-center gap-5 px-6 py-5">
      <button
        disabled={disabled}
        onClick={() => (playing ? toggle() : onPlay())}
        className="flex h-14 w-14 items-center justify-center rounded-full bg-accent text-accent-fg shadow-lg transition hover:scale-105 disabled:opacity-40"
        title={playing ? "Пауза" : "Играть"}
      >
        {playing ? <IPause size={24} /> : <IPlay size={24} />}
      </button>
      <button
        onClick={() => setShuffle(!shuffle)}
        className={shuffle ? "text-accent" : "text-muted hover:text-fg"}
        title="Перемешать"
      >
        <IShuffle size={28} />
      </button>
    </div>
  );
}

export function Card({ cover, title, sub, onClick, onPlay }: { cover: string | null; title: string; sub: string; onClick: () => void; onPlay?: () => void }) {
  return (
    <div onClick={onClick} className="group cursor-pointer rounded-lg p-3 transition hover:bg-surface-2">
      <div className="relative mb-3">
        <Cover hash={cover} size={320} className="w-full shadow-lg shadow-black/40" />
        {onPlay && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              onPlay();
            }}
            className="absolute bottom-2 right-2 flex h-11 w-11 translate-y-2 items-center justify-center rounded-full bg-accent text-accent-fg opacity-0 shadow-xl transition group-hover:translate-y-0 group-hover:opacity-100"
          >
            <IPlay size={20} />
          </button>
        )}
      </div>
      <div className="truncate text-sm font-semibold">{title}</div>
      <div className="truncate text-xs text-muted">{sub}</div>
    </div>
  );
}

export const grid = "grid grid-cols-[repeat(auto-fill,minmax(170px,1fr))] gap-1 px-3";
