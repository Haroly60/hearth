import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { FilterButton, useTrackFilter } from "../components/TrackFilter";
import { TrackList } from "../components/TrackList";
import { api } from "../lib/api";
import { fmtTotal, nameKey, plural } from "../lib/format";
import { moved } from "../lib/rows";
import { sharePlaylist, useMenu } from "../components/ContextMenu";
import { useZone } from "../lib/layout";
import { useNav } from "../lib/nav";
import { useAlbums, useArtistCovers, usePlaylists, useTrackOrder, useTracks } from "../lib/queries";
import { useQuickPlay } from "../lib/play";
import { usePlayer } from "../player/store";
import { Card, PlayControls, grid } from "./common";
import { playShared } from "./Shared";

type Tab = "tracks" | "albums" | "artists" | "liked" | "playlists";
export function Library({ tab: initialTab }: { tab?: Tab }) {
  const tabOrder = useZone("library");
  const tab = initialTab ?? ((tabOrder[0]?.id ?? "tracks") as Tab); // Настройки → «Расположение»: the first tab
  const go = useNav((s) => s.go);
  const { data: tracks } = useTracks();
  const scope = tab === "liked" ? "liked" : "library";
  const { data: order } = useTrackOrder(scope);
  const qc = useQueryClient();
  const { data: albums } = useAlbums();
  const { data: playlists } = usePlaylists();
  const { data: shared } = useQuery({ queryKey: ["shared-lists"], queryFn: api.sharedLists });
  const playContext = usePlayer((s) => s.playContext);
  const [filter, setFilter] = useState("");

  const f = filter.toLowerCase().trim();
  const base = useMemo(() => {
    let l = tracks ?? [];
    if (tab === "liked") l = l.filter((t) => t.liked > 0);
    if (f) l = l.filter((t) => `${t.title} ${t.artists.join(" ")} ${t.album ?? ""} ${t.year ?? ""}`.toLowerCase().includes(f));
    // the user's own order; newest first until something is moved (and for a track Core has not listed yet)
    const at = new Map((order ?? []).map((id, i) => [id, i]));
    return [...l].sort((a, b) => (at.get(a.id) ?? -1) - (at.get(b.id) ?? -1) || b.added_at - a.added_at);
  }, [tracks, tab, f, order]);
  const flt = useTrackFilter(base);
  const move = async (ids: string[], after: string | null) => {
    qc.setQueryData<string[]>(["tracks", "order", scope], (old) => old && moved(old, (x) => x, ids, after));
    try {
      await api.moveTracks(scope, ids, after);
    } finally {
      void qc.invalidateQueries({ queryKey: ["tracks", "order", scope] });
    }
  };
  const list = flt.list;

  const avatars = useArtistCovers();
  const quick = useQuickPlay();
  const artists = useMemo(() => {
    // one card per artist even before the spellings are merged in «Проверить»: the most used spelling wins
    const m = new Map<string, { n: number; cover: string | null; names: Map<string, number> }>();
    for (const t of tracks ?? [])
      for (const a of new Set(t.artists.map(nameKey))) {
        const e = m.get(a) ?? { n: 0, cover: t.cover, names: new Map() };
        e.n++;
        m.set(a, e);
      }
    for (const t of tracks ?? [])
      for (const a of t.artists) {
        const names = m.get(nameKey(a))!.names;
        names.set(a, (names.get(a) ?? 0) + 1);
      }
    return [...m.values()]
      .map((e) => [[...e.names].sort((x, y) => y[1] - x[1])[0][0], e] as const)
      .map(([name, e]) => [name, { ...e, cover: avatars.get(nameKey(name)) ?? e.cover }] as const)
      .filter(([a]) => !f || a.toLowerCase().includes(f))
      .sort((a, b) => b[1].n - a[1].n);
  }, [tracks, f, avatars]);

  const names: Record<Tab, string> = { tracks: "Треки", albums: "Альбомы", artists: "Исполнители", liked: "Любимые", playlists: "Плейлисты" };
  // a hidden tab still opens from a link (sidebar item, «Любимые треки»): then it shows while open
  const tabs: [Tab, string][] = tabOrder.map((i) => [i.id as Tab, names[i.id as Tab]]);
  if (!tabs.some(([k]) => k === tab)) tabs.push([tab, names[tab]]);
  const ctxName = tab === "liked" ? "Любимые треки" : "Библиотека";
  const total = list.reduce((s, t) => s + t.duration_ms, 0);

  return (
    <div className="pb-10">
      <div className="sticky top-12 z-10 flex flex-wrap items-center gap-2 border-b border-surface-2 bg-surface px-6 py-3">
        {tabs.map(([k, label]) => (
          <button
            key={k}
            onClick={() => go({ page: "library", tab: k })}
            className={`rounded-full px-3.5 py-1 text-sm ${tab === k ? "bg-fg text-bg" : "bg-surface-2 text-fg hover:bg-surface-3"}`}
          >
            {label}
          </button>
        ))}
        <div className="flex-1" />
        <input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Фильтр"
          className="w-48 rounded-md bg-surface-2 px-3 py-1.5 text-sm outline-none placeholder:text-faint focus:ring-1 focus:ring-fg/50"
        />
        {(tab === "tracks" || tab === "liked") && (
          <FilterButton state={flt.state} setState={flt.setState} defaultLabel="Свой порядок (перетаскивание)" withText={false} />
        )}
      </div>

      {(tab === "tracks" || tab === "liked") && (
        <>
          <div className="flex items-center">
            <PlayControls contextId={tab} disabled={!list.length} onPlay={() => playContext(list, null, { source: "library", id: tab, name: ctxName })} />
            <span className="text-sm text-muted">
              {list.length} {plural(list.length, "трек", "трека", "треков")} · {fmtTotal(total)}
            </span>
          </div>
          <TrackList
            key={tab}
            tracks={list}
            onPlay={(i) => playContext(list, i, { source: "library", id: tab, name: ctxName })}
            onMove={flt.active || f || !order ? undefined : (ids, after) => void move(ids, after)}
          />
        </>
      )}

      {tab === "albums" && (
        <div className={`${grid} pt-4`}>
          {(albums ?? [])
            .filter((a) => !f || `${a.title} ${a.artists.join(" ")}`.toLowerCase().includes(f))
            .sort((a, b) => (a.artists[0] ?? "").localeCompare(b.artists[0] ?? "", "ru") || (b.year ?? 0) - (a.year ?? 0))
            .map((a) => (
              <Card
                key={a.id}
                cover={a.cover}
                title={a.title}
                sub={[a.year, a.artists.join(", ")].filter(Boolean).join(" · ")}
                onClick={() => go({ page: "album", id: a.id })}
                onPlay={() => quick.album(a.id, a.title)}
                onMenu={(e) => useMenu.getState().showAlbum(e, a.id, a.title)}
              />
            ))}
        </div>
      )}

      {tab === "playlists" && (
        <div className={`${grid} pt-4`}>
          {(playlists ?? [])
            .filter((p) => !f || p.name.toLowerCase().includes(f))
            .map((p) => (
              <Card key={p.id} cover={p.cover} title={p.name} sub={`${p.count} ${plural(p.count, "трек", "трека", "треков")}`} onClick={() => go({ page: "playlist", id: p.id })} onMenu={(e) => sharePlaylist(e, p)} />
            ))}
          {(shared ?? [])
            // once added it is one of the playlists above
            .filter((p) => p.kind === "playlist" && !p.playlist_id && (!f || p.name.toLowerCase().includes(f)))
            .map((p) => (
              <Card key={p.id} cover={p.covers[0]} title={p.name || "Плейлист друга"} sub={`От друга · ${p.count} ${plural(p.count, "трек", "трека", "треков")}`} onClick={() => go({ page: "shared", id: p.id })} onPlay={() => void playShared(p.id)} />
            ))}
        </div>
      )}

      {tab === "artists" && (
        <div className={`${grid} pt-4`}>
          {artists.map(([name, { n, cover }]) => (
            <Card
              key={name}
              round
              artist={name}
              cover={cover}
              title={name}
              sub={`${n} ${plural(n, "трек", "трека", "треков")}`}
              onClick={() => go({ page: "artist", name })}
              onPlay={() => quick.artist(name)}
            />
          ))}
        </div>
      )}
    </div>
  );
}
