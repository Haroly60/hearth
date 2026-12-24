import { showWave, useMenu } from "../components/ContextMenu";
import { Cover } from "../components/Cover";
import type { ShareKind } from "../components/Share";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { IChevron, IMore, IPause, IPlay, IShare, IShuffle, IWave } from "../components/icons";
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
  onMenu,
  children,
  backdrop,
  below,
}: {
  /** artist page (owner 2026-12-21): Genius's header picture behind it, sharp or blurred */
  backdrop?: { url: string; blur: boolean };
  /** right click on the picture (artist page: own photo) */
  onCoverMenu?: (e: React.MouseEvent) => void;
  /** right click anywhere on the header (album page: play / delete) */
  onMenu?: (e: React.MouseEvent) => void;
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
  /** under the picture and the title, the whole width (artist page: the unfolded description) */
  below?: React.ReactNode;
}) {
  const four = !cover && covers && covers.filter(Boolean).length >= 4;
  return (
    <div onContextMenu={onMenu} className={`relative isolate overflow-hidden border-b border-surface-2 px-6 pb-6 @max-[700px]:px-4 ${backdrop ? "pt-14" : "pt-4"}`}>
      {backdrop && (
        <div aria-hidden className="pointer-events-none absolute inset-0 -z-10">
          <img src={backdrop.url} alt="" className={`h-full w-full object-cover ${backdrop.blur ? "scale-110 opacity-70 blur-2xl saturate-150" : "opacity-60"}`} />
          {/* the title and the counts stay readable over any picture */}
          <div className="absolute inset-0 bg-gradient-to-t from-bg via-bg/60 to-bg/20" />
        </div>
      )}
      <div className="flex items-end gap-6 @max-[700px]:gap-4">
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
      <div className="min-w-0 flex-1 pb-1">
        <div className="text-xs font-medium uppercase tracking-[0.14em] text-muted">{kind}</div>
        <h1 className="font-display mt-2 line-clamp-2 text-4xl font-semibold leading-[1.1] @max-[700px]:text-2xl">{title}</h1>
        <div className="mt-3 text-sm text-muted">{meta}</div>
        {children}
      </div>
      </div>
      {below}
    </div>
  );
}

/** Play + shuffle controls for a context (album/playlist/...). */
export function PlayControls({
  contextId,
  onPlay,
  disabled,
  onMenu,
  children,
}: {
  contextId: string;
  onPlay: () => void;
  /** «⋯»: the menu of the whole page (next, at the end of the queue, waves): not everyone tries the right click */
  onMenu?: (e: React.MouseEvent) => void;
  disabled?: boolean;
  children?: React.ReactNode;
}) {
  const playing = usePlayer((s) => s.playing && s.context?.id === contextId);
  const toggle = usePlayer((s) => s.toggle);
  const shuffle = usePlayer((s) => s.shuffle);
  const setShuffle = usePlayer((s) => s.setShuffle);
  return (
    <div className="flex flex-wrap items-center gap-4 px-6 py-4 @max-[700px]:gap-2 @max-[700px]:px-4">
      <button
        disabled={disabled}
        onClick={() => (playing ? toggle() : onPlay())}
        onContextMenu={onMenu}
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg transition-transform hover:scale-105 disabled:opacity-40"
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
      {onMenu && (
        <button className="rounded-full p-2 text-muted hover:text-fg" onClick={onMenu} title="Ещё: играть следующим, в конец очереди">
          <IMore size={20} />
        </button>
      )}
      {children}
    </div>
  );
}

/** the same menu as by the right click: not everyone looks there */
export function ShareButton({ name, ids, kind }: { name: string; ids: string[]; kind: ShareKind }) {
  if (!ids.length) return null;
  return (
    <button className="rounded-full p-2 text-muted hover:text-fg" title="Поделиться" onClick={(e) => useMenu.getState().showShare(e, name, ids, kind)}>
      <IShare size={20} />
    </button>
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
  onMenu,
}: {
  cover: string | null;
  title: string;
  sub: string;
  onClick: () => void;
  onPlay?: () => void;
  /** right click (album cards: play / delete) */
  onMenu?: (e: React.MouseEvent) => void;
  round?: boolean;
  /** an artist card: their photo when there is one */
  artist?: string;
}) {
  return (
    <div onClick={onClick} onContextMenu={onMenu} className="group min-w-0 cursor-pointer">
      <div className="relative mb-2">
        <Cover hash={cover} size={320} rounded={round ? "rounded-full" : "rounded-[4px]"} className="w-full" artist={artist} />
        {onPlay && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              onPlay();
            }}
            className="absolute bottom-2 right-2 flex h-10 w-10 items-center justify-center rounded-full bg-accent text-accent-fg opacity-0 transition-opacity group-hover:opacity-100"
            title={onMenu ? PLAY_HINT : "Играть"}
          >
            <IPlay size={18} />
          </button>
        )}
      </div>
      <div className="truncate text-sm font-medium group-hover:underline">{title}</div>
      <div className="card-sub truncate text-xs text-muted">{sub}</div>
    </div>
  );
}

export function SectionTitle({ children, aside }: { children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <div className="mb-3 flex items-baseline justify-between gap-4 px-6 @max-[700px]:px-4">
      <h2 className="font-display shrink-0 text-lg font-semibold">{children}</h2>
      {/* narrow (half of a row): the note is cut, the title stays on one line */}
      {aside && <span className="min-w-0 truncate text-xs text-faint" title={typeof aside === "string" ? aside : undefined}>{aside}</span>}
    </div>
  );
}

export const grid = "grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-x-4 gap-y-6 px-6 @max-[700px]:px-4";

/** «Волна по …»: an endless «Поток» leaning to this artist / album / track. */
export function WaveButton({ seed, label = "Поток" }: { seed: FlowSeed; label?: string }) {
  const loading = useFlow((s) => s.loading);
  return (
    <button
      disabled={loading}
      data-wave
      onClick={() => void waveBy(seed)}
      onContextMenu={(e) => showWave(e, seed, label)}
      className="flex min-w-0 max-w-60 shrink items-center gap-2 whitespace-nowrap rounded-full border border-surface-3 px-3.5 py-1.5 text-sm text-muted hover:border-accent hover:text-fg disabled:opacity-50"
      title={
        seed.kind === "artist" && seed.only
          ? `Только ${seed.name}: свои треки и фиты — из библиотеки и новые. Правый клик: после этого трека или в конец очереди`
          : `Без конца: ${seed.name} и похожее. Правый клик: после этого трека или в конец очереди`
      }
    >
      <IWave size={16} className="shrink-0" />
      <span className="truncate">{label}</span>
    </button>
  );
}

/** Round ▶ that appears on hover over a cover (parent needs `group relative`). */
export const PLAY_HINT = "Играть · правый клик: следующим или в конец очереди";

/** `menu`: right click opens the menu with «Играть следующим» / «В конец очереди» (the hint says so) */
export function HoverPlay({ onPlay, small, menu }: { onPlay: () => void; small?: boolean; menu?: boolean }) {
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
      title={menu ? PLAY_HINT : "Играть"}
    >
      <IPlay size={small ? 14 : 18} />
    </span>
  );
}

/** A horizontal row of cards (owner 2026-12-05): arrows instead of guessing what is cut off. «Next» while there is
 * more to the right, «back» once moved from the start; at the end «next» goes away and the faded edge with it —
 * the row visibly ends. Even one card cut off by a few px gets the arrow. `arrowTop`: the cards' cover middle. */
export function ScrollRow({ children, arrowTop = 80, pad = "scroll-px-6 px-6" }: { children: React.ReactNode; arrowTop?: number; pad?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [edge, setEdge] = useState({ start: true, end: true });
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const start = el.scrollLeft <= 2;
    atStart.current = start;
    const end = el.scrollLeft + el.clientWidth >= el.scrollWidth - 2;
    setEdge((e) => (e.start === start && e.end === end ? e : { start, end }));
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    for (const c of Array.from(el.children)) ro.observe(c); // cards appear / load
    el.addEventListener("scroll", measure, { passive: true });
    return () => {
      ro.disconnect();
      el.removeEventListener("scroll", measure);
    };
  }, [measure, children]);
  // A new card at the start (a song just played): the browser holds the card that was there and puts the new one off the screen, one
  // more each time (owner 2026-12-24). Standing at the start, the row stays there; moved by hand, it is left alone
  const head = useRef<Element | null>(null);
  const atStart = useRef(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || el.firstElementChild === head.current) return;
    head.current = el.firstElementChild;
    if (!atStart.current) return;
    el.scrollLeft = 0;
    const f = requestAnimationFrame(() => (el.scrollLeft = 0)); // it is held once more when the frame is laid out
    return () => cancelAnimationFrame(f);
  });
  const page = (dir: 1 | -1) => {
    const el = ref.current;
    if (el) el.scrollBy({ left: dir * Math.max(160, el.clientWidth - 176), behavior: "smooth" }); // a card stays in view
  };
  // the edge fades only where there is more
  const mask = `linear-gradient(to right, ${edge.start ? "#000" : "transparent"} 0, #000 ${edge.start ? 0 : 40}px, #000 calc(100% - ${edge.end ? 0 : 40}px), ${edge.end ? "#000" : "transparent"} 100%)`;
  const arrow = "absolute z-10 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-surface-3/95 text-fg shadow-lg ring-1 ring-black/20 transition hover:scale-110 hover:bg-accent hover:text-accent-fg";
  return (
    <div className="relative">
      <div ref={ref} className={`no-scrollbar flex snap-x gap-4 overflow-x-auto pb-2 ${pad}`} style={{ maskImage: mask, WebkitMaskImage: mask }}>
        {children}
      </div>
      {!edge.start && (
        <button className={`${arrow} left-2`} style={{ top: arrowTop }} onClick={() => page(-1)} title="Листать назад">
          <IChevron dir="left" size={18} />
        </button>
      )}
      {!edge.end && (
        <button className={`${arrow} right-2`} style={{ top: arrowTop }} onClick={() => page(1)} title="Листать дальше">
          <IChevron dir="right" size={18} />
        </button>
      )}
    </div>
  );
}
