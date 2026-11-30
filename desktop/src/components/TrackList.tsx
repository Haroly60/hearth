import { memo } from "react";

import type { PlaylistItem, Track } from "../lib/api";
import { fmtTime } from "../lib/format";
import { useNav } from "../lib/nav";
import { useLike } from "../lib/queries";
import { usePlayer } from "../player/store";
import { useMenu } from "./ContextMenu";
import { Cover } from "./Cover";
import { IHeart, IPause, IPlay } from "./icons";

export interface TrackListProps {
  tracks: Track[];
  onPlay: (index: number) => void;
  showAlbum?: boolean;
  showCover?: boolean;
  numbering?: "index" | "track_no";
  playlistId?: string;
  renderRow?: (t: Track, i: number, row: React.ReactNode) => React.ReactNode;
}

export function TrackList({ tracks, onPlay, showAlbum = true, showCover = true, numbering = "index", playlistId, renderRow }: TrackListProps) {
  const curId = usePlayer((s) => s.queue[s.index]?.id);
  const playing = usePlayer((s) => s.playing);
  return (
    <div className="px-6 pb-8">
      <div
        className="grid items-center gap-4 border-b border-surface-3 px-3 pb-2 text-xs uppercase tracking-wider text-faint"
        style={{ gridTemplateColumns: showAlbum ? "2.5rem 6fr 4fr 3.5rem 4rem" : "2.5rem 1fr 3.5rem 4rem" }}
      >
        <span className="text-right">#</span>
        <span>Название</span>
        {showAlbum && <span>Альбом</span>}
        <span />
        <span className="text-right">⏱</span>
      </div>
      <div className="mt-2">
        {tracks.map((t, i) => {
          const row = (
            <Row
              key={(t as PlaylistItem).item_id ?? t.id}
              t={t}
              i={i}
              n={numbering === "track_no" ? (t.track_no ?? i + 1) : i + 1}
              active={t.id === curId}
              playing={playing && t.id === curId}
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
      className="track-row group grid h-14 items-center gap-4 rounded-md px-3 hover:bg-surface-2"
      style={{ gridTemplateColumns: showAlbum ? "2.5rem 6fr 4fr 3.5rem 4rem" : "2.5rem 1fr 3.5rem 4rem" }}
    >
      <div className="relative flex justify-end text-sm tabular-nums text-muted">
        <span className={`group-hover:invisible ${active ? "text-accent" : ""}`}>
          {playing ? <EqBars /> : n}
        </span>
        <button
          className="invisible absolute inset-y-0 right-0 flex items-center text-fg group-hover:visible"
          onClick={() => (active ? toggle() : onPlay(i))}
          title={playing ? "Пауза" : "Играть"}
        >
          {playing ? <IPause size={16} /> : <IPlay size={16} />}
        </button>
      </div>
      <div className="flex min-w-0 items-center gap-3">
        {showCover && <Cover hash={t.cover} size={96} px={40} rounded="rounded" />}
        <div className="min-w-0">
          <div className={`flex items-center gap-2 truncate text-[15px] ${active ? "text-accent" : "text-fg"}`}>
            <span className="truncate">{t.title}</span>
            {t.explicit && (
              <span className="shrink-0 rounded-sm bg-muted/70 px-1 text-[10px] font-bold leading-4 text-bg" title="Explicit">
                E
              </span>
            )}
          </div>
          <div className="truncate text-sm text-muted">
            {t.artists.map((a, k) => (
              <span key={a}>
                {k > 0 && ", "}
                <button className="hover:text-fg hover:underline" onClick={() => go({ page: "artist", name: a })}>
                  {a}
                </button>
              </span>
            ))}
          </div>
        </div>
      </div>
      {showAlbum && (
        <button
          className="truncate text-left text-sm text-muted hover:text-fg hover:underline"
          onClick={() => t.album_id && go({ page: "album", id: t.album_id })}
        >
          {t.album}
        </button>
      )}
      <button
        onClick={() => like.mutate({ id: t.id, value: t.liked > 0 ? 0 : 1 })}
        className={`justify-self-center ${t.liked > 0 ? "text-accent" : "invisible text-muted hover:text-fg group-hover:visible"}`}
        title={t.liked > 0 ? "Убрать из любимых" : "В любимые"}
      >
        <IHeart size={16} filled={t.liked > 0} />
      </button>
      <span className="text-right text-sm tabular-nums text-muted">{fmtTime(t.duration_ms)}</span>
    </div>
  );
});

export function EqBars() {
  return (
    <span className="inline-flex h-3.5 items-end gap-[2px] text-accent">
      {[0, 1, 2].map((k) => (
        <span
          key={k}
          className="w-[3px] origin-bottom rounded-sm bg-current"
          style={{ animation: `eqbar 0.${8 + k}s ${k * 0.15}s ease-in-out infinite alternate`, height: "100%" }}
        />
      ))}
    </span>
  );
}
