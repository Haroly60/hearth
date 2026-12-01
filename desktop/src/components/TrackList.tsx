// Dense desktop-player track table: one 36px line per track, separate artist/album columns.
import { memo } from "react";

import type { PlaylistItem, Track } from "../lib/api";
import { fmtTime } from "../lib/format";
import { useNav } from "../lib/nav";
import { useLike } from "../lib/queries";
import { usePlayer } from "../player/store";
import { useWidth } from "../lib/useWidth";
import { useMenu } from "./ContextMenu";
import { Cover } from "./Cover";
import { IHeart, IPause, IPlay } from "./icons";

export interface TrackListProps {
  tracks: Track[];
  onPlay: (index: number) => void;
  showAlbum?: boolean;
  showArtist?: boolean;
  showCover?: boolean;
  numbering?: "index" | "track_no";
  playlistId?: string;
  renderRow?: (t: Track, i: number, row: React.ReactNode) => React.ReactNode;
}

function cols(showArtist: boolean, showAlbum: boolean) {
  return ["2.25rem", "minmax(0,5fr)", showArtist && "minmax(0,3fr)", showAlbum && "minmax(0,3fr)", "1.75rem", "3.25rem"]
    .filter(Boolean)
    .join(" ");
}

export function TrackList({
  tracks,
  onPlay,
  showAlbum = true,
  showArtist = true,
  showCover = true,
  numbering = "index",
  playlistId,
  renderRow,
}: TrackListProps) {
  const curId = usePlayer((s) => s.queue[s.index]?.id);
  const playing = usePlayer((s) => s.playing);
  const [ref, width] = useWidth<HTMLDivElement>();
  // columns give way as the window narrows: album first, then artist folds into the title cell
  if (width && width < 760) showAlbum = false;
  if (width && width < 520) showArtist = false;
  const grid = cols(showArtist, showAlbum);
  return (
    <div ref={ref} className="px-4 pb-8 @max-[700px]:px-2">
      <div
        className="grid h-8 items-center gap-3 border-b border-surface-2 px-2 text-[11px] font-medium uppercase tracking-[0.08em] text-faint"
        style={{ gridTemplateColumns: grid }}
      >
        <span className="text-right">#</span>
        <span className="truncate">Название</span>
        {showArtist && <span className="truncate">Исполнитель</span>}
        {showAlbum && <span className="truncate">Альбом</span>}
        <span />
        <span className="text-right">Время</span>
      </div>
      <div className="pt-1">
        {tracks.map((t, i) => {
          const row = (
            <Row
              key={(t as PlaylistItem).item_id ?? t.id}
              t={t}
              i={i}
              n={numbering === "track_no" ? (t.track_no ?? i + 1) : i + 1}
              active={t.id === curId}
              playing={playing && t.id === curId}
              grid={grid}
              showArtist={showArtist}
              showAlbum={showAlbum}
              showCover={showCover}
              onPlay={onPlay}
              playlistId={playlistId}
            />
          );
          return renderRow ? renderRow(t, i, row) : row;
        })}
      </div>
    </div>
  );
}

const Row = memo(function Row({
  t,
  i,
  n,
  active,
  playing,
  grid,
  showArtist,
  showAlbum,
  showCover,
  onPlay,
  playlistId,
}: {
  t: Track;
  i: number;
  n: number;
  active: boolean;
  playing: boolean;
  grid: string;
  showArtist: boolean;
  showAlbum: boolean;
  showCover: boolean;
  onPlay: (i: number) => void;
  playlistId?: string;
}) {
  const go = useNav((s) => s.go);
  const like = useLike();
  const showMenu = useMenu((s) => s.show);
  const toggle = usePlayer((s) => s.toggle);
  const item = t as PlaylistItem;
  return (
    <div
      onDoubleClick={() => onPlay(i)}
      onContextMenu={(e) => showMenu(e, [t], playlistId && item.item_id ? { id: playlistId, itemId: item.item_id } : undefined)}
      className={`track-row group grid h-9 items-center gap-3 rounded-sm px-2 text-sm ${
        active ? "bg-surface-2" : "hover:bg-surface-2"
      }`}
      style={{ gridTemplateColumns: grid }}
    >
      <div className="relative flex justify-end tnum text-[13px] text-faint">
        <span className={`group-hover:invisible ${active ? "text-accent" : ""}`}>{playing ? <EqBars /> : n}</span>
        <button
          className="invisible absolute inset-y-0 right-0 flex items-center text-fg group-hover:visible"
          onClick={() => (active ? toggle() : onPlay(i))}
          title={playing ? "Пауза" : "Играть"}
        >
          {playing ? <IPause size={14} /> : <IPlay size={14} />}
        </button>
      </div>
      <div className="flex min-w-0 items-center gap-2.5">
        {showCover && <Cover hash={t.cover} size={64} px={26} rounded="rounded-[3px]" />}
        <span
          className={`min-w-[3rem] truncate ${active ? "font-medium text-accent" : "text-fg"} ${t.album_id ? "cursor-pointer hover:underline" : ""}`}
          title={t.album ? `${t.title} — альбом «${t.album}»` : t.title}
          onClick={(e) => {
            const r = useNav.getState().route;
            if (!t.album_id || (r.page === "album" && r.id === t.album_id)) return;
            e.stopPropagation();
            useNav.getState().go({ page: "album", id: t.album_id });
          }}
        >
          {t.title}
        </span>
        {t.explicit && (
          <span className="shrink-0 rounded-[3px] border border-faint px-[3px] text-[9px] font-semibold leading-[13px] text-muted" title="Explicit">
            E
          </span>
        )}
        {!showArtist && <span className="min-w-0 shrink-[2] truncate text-muted">{t.artists.join(", ")}</span>}
      </div>
      {showArtist && (
        <div className="truncate text-muted">
          {t.artists.map((a, k) => (
            <span key={a}>
              {k > 0 && ", "}
              <button className="hover:text-fg hover:underline" onClick={() => go({ page: "artist", name: a })}>
                {a}
              </button>
            </span>
          ))}
        </div>
      )}
      {showAlbum && (
        <button
          className="truncate text-left text-muted hover:text-fg hover:underline"
          onClick={() => t.album_id && go({ page: "album", id: t.album_id })}
          title={t.album ?? ""}
        >
          {t.album}
        </button>
      )}
      <button
        onClick={() => like.mutate({ id: t.id, value: t.liked > 0 ? 0 : 1 })}
        className={`justify-self-center ${t.liked > 0 ? "text-accent" : "invisible text-faint hover:text-fg group-hover:visible"}`}
        title={t.liked > 0 ? "Убрать из любимых" : "В любимые"}
      >
        <IHeart size={14} filled={t.liked > 0} />
      </button>
      <span className="text-right tnum text-[13px] text-faint">{fmtTime(t.duration_ms)}</span>
    </div>
  );
});

export function EqBars() {
  return (
    <span className="inline-flex h-3 items-end gap-[2px] text-accent">
      {[0, 1, 2].map((k) => (
        <span
          key={k}
          className="w-[2px] origin-bottom rounded-[1px] bg-current"
          style={{ animation: `eqbar 0.${8 + k}s ${k * 0.15}s ease-in-out infinite alternate`, height: "100%" }}
        />
      ))}
    </span>
  );
}
