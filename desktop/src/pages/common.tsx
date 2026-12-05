import { Cover } from "../components/Cover";
import { IPause, IPlay, IShuffle, IWave } from "../components/icons";
import { type FlowSeed, useFlow, waveBy } from "../lib/flow";
import { usePlayer } from "../player/store";

/** Flat page header: cover + display-type title. No gradients or shadows outside "now playing". */
export function PageHeader({
  cover,
  covers,
  kind,
  title,
  meta,
  round,
  artist,
  onCoverMenu,
  children,
}: {
  /** right click on the picture (artist page: own photo) */
  onCoverMenu?: (e: React.MouseEvent) => void;
  cover?: string | null;
  covers?: (string | null)[];
  kind: string;
  title: string;
  meta?: React.ReactNode;
  glow?: string | null;
  /** artist page: round picture */
  round?: boolean;
  /** artist page: show their photo when there is one */
  artist?: string;
  children?: React.ReactNode;
}) {
  const four = !cover && covers && covers.filter(Boolean).length >= 4;
  return (
    <div className="flex items-end gap-6 border-b border-surface-2 px-6 pb-6 pt-4 @max-[700px]:gap-4 @max-[700px]:px-4">
      <div className="w-44 shrink-0 @max-[700px]:w-24" onContextMenu={onCoverMenu}>
        {four ? (
          <div className="grid aspect-square grid-cols-2 overflow-hidden rounded-[4px]">
            {covers!.slice(0, 4).map((c, i) => (
              <Cover key={i} hash={c} size={256} rounded="" className="h-full w-full" />
            ))}
          </div>
        ) : (
          <Cover hash={cover ?? covers?.find(Boolean)} size={512} rounded={round ? "rounded-full" : "rounded-[4px]"} className="w-full" artist={artist} />
        )}
      </div>
      <div className="min-w-0 pb-1">
        <div className="text-xs font-medium uppercase tracking-[0.14em] text-muted">{kind}</div>
        <h1 className="font-display mt-2 line-clamp-2 text-4xl font-semibold leading-[1.1] @max-[700px]:text-2xl">{title}</h1>
        <div className="mt-3 text-sm text-muted">{meta}</div>
        {children}
      </div>
    </div>
  );
}

/** Play + shuffle controls for a context (album/playlist/...). */
export function PlayControls({
  contextId,
  onPlay,
  disabled,
  children,
}: {
  contextId: string;
  onPlay: () => void;
  disabled?: boolean;
  children?: React.ReactNode;
}) {
  const playing = usePlayer((s) => s.playing && s.context?.id === contextId);
  const toggle = usePlayer((s) => s.toggle);
  const shuffle = usePlayer((s) => s.shuffle);
  const setShuffle = usePlayer((s) => s.setShuffle);
  return (
    <div className="flex items-center gap-4 px-6 py-4 @max-[700px]:px-4">
      <button
        disabled={disabled}
        onClick={() => (playing ? toggle() : onPlay())}
        className="flex h-11 w-11 items-center justify-center rounded-full bg-accent text-accent-fg transition-transform hover:scale-105 disabled:opacity-40"
        title={playing ? "Пауза" : shuffle ? "Играть вперемешку" : "Играть"}
      >
        {playing ? <IPause size={20} /> : <IPlay size={20} />}
      </button>
      <button
        onClick={() => setShuffle(!shuffle)}
        className={`rounded-full p-2 ${shuffle ? "text-accent" : "text-muted hover:text-fg"}`}
        title={shuffle ? "Перемешивание включено" : "Перемешать"}
      >
        <IShuffle size={20} />
      </button>
      {children}
    </div>
  );
}

/** Album/playlist tile: plain cover + two lines of text. */
export function Card({
  cover,
  title,
  sub,
  onClick,
  onPlay,
  round,
  artist,
}: {
  cover: string | null;
  title: string;
  sub: string;
  onClick: () => void;
  onPlay?: () => void;
  round?: boolean;
  /** an artist card: their photo when there is one */
  artist?: string;
}) {
  return (
    <div onClick={onClick} className="group min-w-0 cursor-pointer">
      <div className="relative mb-2">
        <Cover hash={cover} size={320} rounded={round ? "rounded-full" : "rounded-[4px]"} className="w-full" artist={artist} />
        {onPlay && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              onPlay();
            }}
            className="absolute bottom-2 right-2 flex h-10 w-10 items-center justify-center rounded-full bg-accent text-accent-fg opacity-0 transition-opacity group-hover:opacity-100"
            title="Играть"
          >
            <IPlay size={18} />
          </button>
        )}
      </div>
      <div className="truncate text-sm font-medium group-hover:underline">{title}</div>
      <div className="truncate text-xs text-muted">{sub}</div>
    </div>
  );
}

export function SectionTitle({ children, aside }: { children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <div className="mb-3 flex items-baseline justify-between gap-4 px-6 @max-[700px]:px-4">
      <h2 className="font-display text-lg font-semibold">{children}</h2>
      {aside && <span className="text-xs text-faint">{aside}</span>}
    </div>
  );
}

export const grid = "grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-x-4 gap-y-6 px-6 @max-[700px]:px-4";

/** «Волна по …»: an endless «Поток» leaning to this artist / album / track. */
export function WaveButton({ seed, label = "Волна" }: { seed: FlowSeed; label?: string }) {
  const loading = useFlow((s) => s.loading);
  return (
    <button
      disabled={loading}
      onClick={() => void waveBy(seed)}
      className="flex min-w-0 max-w-60 shrink items-center gap-2 whitespace-nowrap rounded-full border border-surface-3 px-3.5 py-1.5 text-sm text-muted hover:border-accent hover:text-fg disabled:opacity-50"
      title={
        seed.kind === "artist" && seed.only
          ? `Только ${seed.name}: его треки и фиты — из библиотеки и новые`
          : seed.kind === "new"
            ? "Все новинки ваших исполнителей одной волной"
            : `Бесконечная волна: ${seed.name} и похожее`
      }
    >
      <IWave size={16} className="shrink-0" />
      <span className="truncate">{label}</span>
    </button>
  );
}

/** Round ▶ that appears on hover over a cover (parent needs `group relative`). */
export function HoverPlay({ onPlay, small }: { onPlay: () => void; small?: boolean }) {
  return (
    <span
      role="button"
      onClick={(e) => {
        e.stopPropagation();
        onPlay();
      }}
      className={`absolute bottom-1 right-1 flex items-center justify-center rounded-full bg-accent text-accent-fg opacity-0 shadow transition-opacity group-hover:opacity-100 ${
        small ? "h-8 w-8" : "h-10 w-10"
      }`}
      title="Играть"
    >
      <IPlay size={small ? 14 : 18} />
    </span>
  );
}
