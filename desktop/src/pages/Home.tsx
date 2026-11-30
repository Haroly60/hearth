import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { IWave } from "../components/icons";
import { api, type Track } from "../lib/api";
import { useNav } from "../lib/nav";
import { useAlbums, usePlaylists, useTracks } from "../lib/queries";
import { usePlayer } from "../player/store";
import { Card, grid } from "./common";

function greeting() {
  const h = new Date().getHours();
  return h < 5 ? "Доброй ночи" : h < 12 ? "Доброе утро" : h < 18 ? "Добрый день" : "Добрый вечер";
}

export function Home() {
  const { data: albums } = useAlbums();
  const { data: tracks } = useTracks();
  const { data: playlists } = usePlaylists();
  const { data: jobs } = useQuery({ queryKey: ["jobs"], queryFn: api.jobs, refetchInterval: 3000 });
  const go = useNav((s) => s.go);
  const playContext = usePlayer((s) => s.playContext);

  const byAlbum = useMemo(() => {
    const m = new Map<string, Track[]>();
    for (const t of tracks ?? []) {
      if (!t.album_id) continue;
      if (!m.has(t.album_id)) m.set(t.album_id, []);
      m.get(t.album_id)!.push(t);
    }
    for (const l of m.values()) l.sort((a, b) => (a.disc_no ?? 1) - (b.disc_no ?? 1) || (a.track_no ?? 0) - (b.track_no ?? 0));
    return m;
  }, [tracks]);

  const recentAlbums = useMemo(() => {
    const added = new Map<string, number>();
    for (const t of tracks ?? []) if (t.album_id) added.set(t.album_id, Math.max(added.get(t.album_id) ?? 0, t.added_at));
    return [...(albums ?? [])].sort((a, b) => (added.get(b.id) ?? 0) - (added.get(a.id) ?? 0)).filter((a) => a.track_count > 1).slice(0, 12);
  }, [albums, tracks]);

  const running = (jobs ?? []).find((j) => j.status === "running");
  const empty = tracks && tracks.length === 0;

  return (
    <div className="pb-10">
      <div className="bg-gradient-to-b from-accent/25 to-transparent px-6 pb-6 pt-14">
        <h1 className="text-3xl font-bold">{greeting()}</h1>
      </div>
      {running && (
        <div className="mx-6 mb-6 rounded-lg bg-surface-2 p-4 text-sm">
          Импорт: {running.done}/{running.total}
          <div className="mt-2 h-1 rounded bg-surface-3">
            <div className="h-1 rounded bg-accent" style={{ width: `${running.total ? (running.done / running.total) * 100 : 0}%` }} />
          </div>
        </div>
      )}
      {empty && (
        <div className="mx-6 mb-6 rounded-lg bg-surface-2 p-6">
          <div className="text-lg font-bold">Библиотека пуста</div>
          <p className="mt-1 text-sm text-muted">Импортируйте папку с музыкой: файлы останутся на месте, в библиотеку попадут жёсткие ссылки.</p>
          <button className="mt-4 rounded-full bg-accent px-5 py-2 text-sm font-semibold text-accent-fg" onClick={() => go({ page: "settings" })}>
            Открыть настройки
          </button>
        </div>
      )}
      <div className="mx-6 mb-8 flex items-center gap-6 rounded-xl bg-gradient-to-r from-accent/40 via-surface-2 to-surface-2 p-6 opacity-70">
        <div className="flex h-20 w-20 items-center justify-center rounded-full bg-accent/30">
          <IWave size={40} />
        </div>
        <div>
          <div className="text-2xl font-bold">Поток</div>
          <div className="text-sm text-muted">Персональная бесконечная волна. Появится на этапе M8.</div>
        </div>
      </div>
      {!!playlists?.length && (
        <section className="mb-8">
          <h2 className="mb-2 px-6 text-xl font-bold">Ваши плейлисты</h2>
          <div className={grid}>
            {playlists.slice(0, 12).map((p) => (
              <Card key={p.id} cover={p.cover} title={p.name} sub={`${p.count} треков`} onClick={() => go({ page: "playlist", id: p.id })} />
            ))}
          </div>
        </section>
      )}
      <section>
        <h2 className="mb-2 px-6 text-xl font-bold">Недавно добавленные альбомы</h2>
        <div className={grid}>
          {recentAlbums.map((a) => (
            <Card
              key={a.id}
              cover={a.cover}
              title={a.title}
              sub={[a.year, a.artists.join(", ")].filter(Boolean).join(" · ")}
              onClick={() => go({ page: "album", id: a.id })}
              onPlay={() => playContext(byAlbum.get(a.id) ?? [], 0, { source: "album", id: a.id, name: a.title })}
            />
          ))}
        </div>
      </section>
    </div>
  );
}
