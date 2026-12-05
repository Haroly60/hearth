import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";

import { TrackList } from "../components/TrackList";
import { ISearch, IX } from "../components/icons";
import type { Track } from "../lib/api";
import { useQuickPlay } from "../lib/play";
import { useMenu } from "../components/ContextMenu";
import { useNav } from "../lib/nav";
import { fresh } from "../lib/pagememory";
import { useAlbums, useTracks } from "../lib/queries";
import { usePlayer } from "../player/store";
import { IngestStatusList, SongPicker } from "../components/IngestList";
import { api } from "../lib/api";
import { Card, grid } from "./common";
import { DzCard } from "./DzAlbum";

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ё/g, "е");

// the last query: back from an album / artist (or «Поиск» in the sidebar) shows the same results (owner 2026-12-05);
// forgotten «Память страниц» seconds after leaving the search (owner 2026-12-06)
let lastQ = "";
let leftAt: number | null = null;

export function Search({ initial }: { initial?: string }) {
  const quick = useQuickPlay();
  const [q, setQState] = useState(() => (lastQ = initial ?? (fresh(leftAt) ? lastQ : "")));
  const setQ = (v: string) => {
    lastQ = v;
    setQState(v);
  };
  useEffect(() => () => void (leftAt = Date.now()), []);
  const input = useRef<HTMLInputElement>(null);
  const dq = useDeferredValue(q);
  const { data: tracks } = useTracks();
  const { data: albums } = useAlbums();
  const go = useNav((s) => s.go);
  const playContext = usePlayer((s) => s.playContext);

  const res = useMemo(() => {
    const words = norm(dq).split(/\s+/).filter(Boolean);
    if (!words.length) return null;
    const hit = (hay: string) => words.every((w) => hay.includes(w));
    const tr: Track[] = [];
    for (const t of tracks ?? []) {
      const hay = norm(`${t.title} ${t.artists.join(" ")} ${t.album ?? ""}`);
      if (hit(hay)) tr.push(t);
    }
    // title matches first
    tr.sort((a, b) => Number(hit(norm(b.title))) - Number(hit(norm(a.title))));
    const al = (albums ?? []).filter((a) => hit(norm(`${a.title} ${a.artists.join(" ")}`))).slice(0, 12);
    const ar = new Map<string, number>();
    for (const t of tracks ?? []) for (const a of t.artists) if (hit(norm(a))) ar.set(a, (ar.get(a) ?? 0) + 1);
    return { tracks: tr.slice(0, 50), albums: al, artists: [...ar.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10) };
  }, [dq, tracks, albums]);

  return (
    <div className="pb-10">
      <div className="sticky top-12 z-10 border-b border-surface-2 bg-surface px-6 py-3">
        <div className="flex max-w-xl items-center gap-3 rounded-full bg-surface-2 px-4 py-2.5 focus-within:ring-1 focus-within:ring-accent">
          <ISearch size={20} className="text-muted" />
          <input
            id="search-input"
            ref={input}
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Что хотите послушать?"
            className="flex-1 bg-transparent text-sm outline-none placeholder:text-faint"
          />
          {q && (
            <button
              title="Очистить"
              onClick={() => {
                setQ("");
                input.current?.focus();
              }}
              className="-mr-1.5 rounded-full p-1 text-muted hover:bg-surface-3 hover:text-fg"
            >
              <IX size={16} />
            </button>
          )}
        </div>
      </div>
      {!res && (
        <>
          <p className="px-6 pt-4 text-sm text-muted">Поиск по библиотеке: название, исполнитель, альбом. Ниже — найти и добавить новое.</p>
          <FindAndAdd query="" />
        </>
      )}
      {res && (
        <>
          {res.artists.length > 0 && (
            <div className="flex flex-wrap gap-2 px-6 pb-2 pt-4">
              {res.artists.map(([a, n]) => (
                <button key={a} onClick={() => go({ page: "artist", name: a })} className="rounded-full bg-surface-2 px-4 py-1.5 text-sm hover:bg-surface-3">
                  {a} <span className="text-faint">· {n}</span>
                </button>
              ))}
            </div>
          )}
          <h2 className="font-display px-6 pb-2 pt-4 text-lg font-semibold">Треки в библиотеке</h2>
          {res.tracks.length ? (
            <TrackList tracks={res.tracks} onPlay={(i) => playContext(res.tracks, i, { source: "search", id: null, name: `Поиск «${dq}»` })} />
          ) : (
            <p className="px-6 pb-6 text-sm text-muted">Ничего не найдено.</p>
          )}
          {res.albums.length > 0 && (
            <>
              <h2 className="font-display px-6 pb-2 text-lg font-semibold">Альбомы</h2>
              <div className={grid}>
                {res.albums.map((a) => (
                  <Card
                    key={a.id}
                    cover={a.cover}
                    title={a.title}
                    sub={a.artists.join(", ")}
                    onClick={() => go({ page: "album", id: a.id })}
                    onPlay={() => quick.album(a.id, a.title)}
                    onMenu={(e) => useMenu.getState().showAlbum(e, a.id, a.title)}
                  />
                ))}
              </div>
            </>
          )}
          <DeezerAlbums query={dq} />
          <FindAndAdd query={dq} />
        </>
      )}
    </div>
  );
}

/** Albums on Deezer for the query: open one to hear previews or the whole album without adding it. */
function DeezerAlbums({ query }: { query: string }) {
  const q = query.trim();
  const { data } = useQuery({ queryKey: ["dzalbums", q], queryFn: () => api.dzAlbums(q), enabled: q.length >= 3, staleTime: 600_000 });
  // SoundCloud sets: albums released only there («wenaro — 27mix»), or a pasted set link
  const { data: sc } = useQuery({ queryKey: ["scalbums", q], queryFn: () => api.scAlbums(q), enabled: q.length >= 3, staleTime: 600_000 });
  if (!data?.length && !sc?.length) return null;
  return (
    <>
      {!!data?.length && (
        <section className="pt-6">
          <h2 className="font-display px-6 pb-1 text-lg font-semibold">Альбомы в Deezer</h2>
          <p className="px-6 pb-3 text-xs text-muted">Послушать, не добавляя: отрывки сразу, целиком — подгружаются по очереди.</p>
          <div className={grid}>
            {data.slice(0, 6).map((a) => (
              <DzCard key={a.deezer_id} a={a} />
            ))}
          </div>
        </section>
      )}
      {!!sc?.length && (
        <section className="pt-6">
          <h2 className="font-display px-6 pb-1 text-lg font-semibold">Альбомы и сеты на SoundCloud</h2>
          <p className="px-6 pb-3 text-xs text-muted">То, чего нет в Deezer. Можно вставить ссылку на сет.</p>
          <div className={grid}>
            {sc.slice(0, 6).map((a) => (
              <DzCard key={`sc${a.deezer_id}`} a={a} />
            ))}
          </div>
        </section>
      )}
    </>
  );
}

/** «Найти и добавить»: search the sources for the original version (SPEC §6). */
function FindAndAdd({ query }: { query: string }) {
  const qc = useQueryClient();
  const [sent, setSent] = useState<string | null>(null);
  const [picking, setPicking] = useState<string | null>(null);
  const q = query.trim();
  const direct = /open\.spotify\.com|^[A-Za-z]{2}-?[A-Za-z0-9]{3}-?\d{2}-?\d{5}$/.test(q);
  const send = async (deezerId?: string) => {
    await api.ingest(q, deezerId);
    setSent(q);
    setPicking(null);
    qc.invalidateQueries({ queryKey: ["ingest"] });
  };
  return (
    <section className="mx-6 mt-8 border-t border-surface-2 pt-5">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-lg font-semibold">Найти и добавить</h2>
          <p className="text-sm text-muted">Оригинальная версия: explicit, со всеми исполнителями, без sped up и clean. Можно вставить ссылку Spotify или ISRC.</p>
        </div>
        <button
          disabled={!q || sent === q || picking === q}
          onClick={() => (direct ? void send() : setPicking(q))}
          className="shrink-0 rounded-full bg-accent px-4 py-1.5 text-sm font-medium text-accent-fg disabled:opacity-40"
        >
          {sent === q ? "В очереди" : `Найти «${q.length > 24 ? q.slice(0, 24) + "…" : q}»`}
        </button>
      </div>
      {picking && picking === q && (
        <SongPicker query={q} onCancel={() => setPicking(null)} onPick={(o) => void send(o?.deezer_id ?? undefined)} />
      )}
      <IngestStatusList />
    </section>
  );
}
