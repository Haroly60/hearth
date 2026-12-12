// «Проверить» → дубли: one artist written several ways, the same song imported from several files.
// Nothing merges by itself: the user picks the spelling / the file to keep, or says "это разные".
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { api, type DedupArtistGroup, type DedupInfo, type DedupTrack } from "../lib/api";
import { fmtTime } from "../lib/format";
import { useDedup, useTrackMap } from "../lib/queries";
import { usePlayer } from "../player/store";
import { Cover } from "./Cover";
import { IPlay, IX } from "./icons";

const btnMain = "rounded-full bg-accent px-4 py-1.5 text-xs font-semibold text-accent-fg disabled:opacity-50";
const btnSoft = "rounded-full bg-surface-3 px-4 py-1.5 text-xs hover:bg-surface-2 disabled:opacity-50";

function useRefresh() {
  const qc = useQueryClient();
  return () => {
    for (const k of ["dedup", "tracks", "albums", "favorites", "playlists", "playlist", "info", "review"])
      qc.invalidateQueries({ queryKey: [k] });
  };
}

function useBusy(): [boolean, (fn: () => Promise<unknown>) => () => Promise<void>] {
  const [busy, setBusy] = useState(false);
  const refresh = useRefresh();
  return [
    busy,
    (fn) => async () => {
      setBusy(true);
      try {
        await fn();
        refresh();
      } finally {
        setBusy(false);
      }
    },
  ];
}

function ArtistRow({ g }: { g: DedupArtistGroup }) {
  const [pick, setPick] = useState(g.suggested);
  const [busy, act] = useBusy();
  return (
    <div className="flex flex-wrap items-center gap-3 border-b border-surface-2 py-3">
      <div className="flex min-w-0 flex-1 flex-wrap gap-2">
        {g.variants.map((v) => (
          <button
            key={v.name}
            onClick={() => setPick(v.name)}
            title="Писать так"
            className={`rounded-full border px-3 py-1 text-sm transition-colors ${
              pick === v.name ? "border-accent bg-accent/15 font-semibold text-fg" : "border-surface-3 text-muted hover:text-fg"
            }`}
          >
            {v.name}
            <span className="ml-1.5 text-xs text-faint">{v.count}</span>
          </button>
        ))}
      </div>
      <div className="flex shrink-0 gap-2">
        <button disabled={busy} onClick={act(() => api.mergeArtists([{ key: g.key, name: pick }]))} className={btnMain}>
          Писать как «{pick}»
        </button>
        <button disabled={busy} onClick={act(() => api.dedupIgnore("artist", g.key))} className={btnSoft}>
          Это разные
        </button>
      </div>
    </div>
  );
}

function AlbumGroup({ g }: { g: DedupInfo["albums"][number] }) {
  const [target, setTarget] = useState(g.target);
  const [busy, act] = useBusy();
  return (
    <div className="flex flex-wrap items-center gap-3 border-b border-surface-2 py-3">
      <div className="flex min-w-0 flex-1 flex-wrap gap-2">
        {g.albums.map((a) => (
          <button
            key={a.id}
            onClick={() => setTarget(a.id)}
            title="Собрать сюда"
            className={`flex items-center gap-2 rounded-md border py-1 pl-1 pr-3 text-left text-sm ${
              target === a.id ? "border-accent bg-accent/15" : "border-surface-3 text-muted hover:text-fg"
            }`}
          >
            <Cover hash={a.cover} size={64} px={32} rounded="rounded-[3px]" />
            <span className="min-w-0">
              <span className="block max-w-56 truncate font-medium">{a.title}</span>
              <span className="block text-xs text-faint">
                {a.artists.join(", ")} · {a.tracks} {a.tracks === 1 ? "трек" : "трека"}
                {a.year ? ` · ${a.year}` : ""}
              </span>
            </span>
          </button>
        ))}
      </div>
      <div className="flex shrink-0 gap-2">
        <button
          disabled={busy}
          onClick={act(() => api.mergeAlbums([{ target, others: g.albums.filter((a) => a.id !== target).map((a) => a.id) }]))}
          className={btnMain}
        >
          Собрать в один
        </button>
        <button disabled={busy} onClick={act(() => api.dedupIgnore("album_name", g.key))} className={btnSoft}>
          Это разные
        </button>
      </div>
    </div>
  );
}

function quality(t: DedupTrack) {
  if (t.lossless) return (t.format ?? "").toUpperCase();
  return `${(t.format ?? "?").toUpperCase()} ${t.bitrate ? Math.round(t.bitrate / 1000) : "?"}k`;
}

function TrackGroup({ g }: { g: DedupInfo["tracks"][number] }) {
  const [keep, setKeep] = useState(g.keep);
  const [busy, act] = useBusy();
  const byId = useTrackMap();
  const play = usePlayer((s) => s.playContext);
  const first = g.tracks[0];
  return (
    <div className="border-b border-surface-2 py-3">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold">{first.title}</div>
          <div className="truncate text-sm text-muted">{first.artists.join(", ")}</div>
        </div>
        <button
          disabled={busy}
          onClick={act(() => api.mergeTracks([{ keep, drop: g.tracks.filter((t) => t.id !== keep).map((t) => t.id) }]))}
          className={btnMain}
        >
          Оставить отмеченный
        </button>
        <button disabled={busy} onClick={act(() => api.dedupIgnore("track", g.key))} className={btnSoft}>
          Не дубли
        </button>
      </div>
      <div className="mt-2 space-y-1">
        {g.tracks.map((t) => {
          const full = byId.get(t.id);
          return (
            <label key={t.id} className="flex cursor-pointer items-center gap-3 rounded-sm px-2 py-1 text-sm hover:bg-surface-2">
              <input type="radio" checked={keep === t.id} onChange={() => setKeep(t.id)} className="accent-[var(--h-accent)]" />
              <button
                className="text-muted hover:text-fg disabled:opacity-30"
                disabled={!full}
                title="Прослушать"
                onClick={(e) => {
                  e.preventDefault();
                  if (full) play([full], 0, { source: "library", id: null, name: "Проверить" });
                }}
              >
                <IPlay size={14} />
              </button>
              <span className="w-24 shrink-0 font-mono text-xs">{quality(t)}</span>
              <span className="w-12 shrink-0 text-xs text-muted">{fmtTime(t.duration_ms)}</span>
              <span className="min-w-0 flex-1 truncate text-xs text-faint" title={t.path ?? ""}>
                {t.album} · {t.path}
              </span>
              {t.liked > 0 && <span className="text-xs text-accent">♥</span>}
            </label>
          );
        })}
      </div>
    </div>
  );
}

export function Duplicates() {
  const { data } = useDedup();
  const [busy, act] = useBusy();
  if (!data) return null;
  const { artists, tracks, aliases, albums } = data;
  return (
    <>
      {albums.length > 0 && (
        <section>
          <div className="flex items-center gap-3">
            <h2 className="font-display flex-1 text-lg font-semibold">Альбомы с одинаковым названием · {albums.length}</h2>
            <button
              disabled={busy}
              onClick={act(() => api.mergeAlbums(albums.map((g) => ({ target: g.target, others: g.albums.filter((a) => a.id !== g.target).map((a) => a.id) }))))}
              className={btnSoft}
            >
              Собрать все
            </button>
          </div>
          <p className="mt-1 text-sm text-muted">
            Одно название (без учёта регистра и приписок «- EP», «- Single») и общий исполнитель. Отмеченный альбом остаётся, треки остальных переходят в него.
          </p>
          {albums.map((g) => (
            <AlbumGroup key={g.key} g={g} />
          ))}
        </section>
      )}
      {artists.length > 0 && (
        <section>
          <div className="flex items-center gap-3">
            <h2 className="font-display flex-1 text-lg font-semibold">Один исполнитель — разное написание · {artists.length}</h2>
            <button
              disabled={busy}
              onClick={act(() => api.mergeArtists(artists.map((g) => ({ key: g.key, name: g.suggested }))))}
              className={btnSoft}
            >
              Слить все как предложено
            </button>
          </div>
          <p className="mt-1 text-sm text-muted">
            Выбери, как писать имя. Программа запомнит это и будет так же писать имя у новых треков.
          </p>
          {artists.map((g) => (
            <ArtistRow key={g.key} g={g} />
          ))}
        </section>
      )}
      {tracks.length > 0 && (
        <section>
          <div className="flex items-center gap-3">
            <h2 className="font-display flex-1 text-lg font-semibold">Одинаковые треки · {tracks.length}</h2>
            <button
              disabled={busy}
              onClick={act(() =>
                api.mergeTracks(tracks.map((g) => ({ keep: g.keep, drop: g.tracks.filter((t) => t.id !== g.keep).map((t) => t.id) }))),
              )}
              className={btnSoft}
            >
              Слить все, оставив лучшее качество
            </button>
          </div>
          <p className="mt-1 text-sm text-muted">
            Лайки, плейлисты, история прослушиваний и текст переносятся на оставленный трек. Файлы на диске не удаляются.
          </p>
          {tracks.map((g) => (
            <TrackGroup key={g.key} g={g} />
          ))}
        </section>
      )}
      {aliases.length > 0 && (
        <details>
          <summary className="cursor-pointer font-display text-lg font-semibold">Одинаковые исполнители · {aliases.length}</summary>
          <p className="mt-1 text-sm text-muted">Разные написания одного имени, которые ты объединил. Встретив имя слева, Hearth пишет имя справа. × — забыть, новые треки будут писаться как есть.</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {aliases.map((a) => (
              <span key={a.key} className="flex items-center gap-1.5 rounded-full bg-surface-2 py-1 pl-3 pr-1.5 text-sm">
                <span className="text-muted">{a.variants.join(", ") || a.name}</span>
                <span className="text-faint">=</span>
                <span className="font-semibold">{a.name}</span>
                <button
                  disabled={busy}
                  onClick={act(() => api.dropAlias(a.key))}
                  title="Забыть (новые треки будут писаться как есть)"
                  className="rounded-full p-0.5 text-faint hover:bg-surface-3 hover:text-fg"
                >
                  <IX size={13} />
                </button>
              </span>
            ))}
          </div>
        </details>
      )}
    </>
  );
}
