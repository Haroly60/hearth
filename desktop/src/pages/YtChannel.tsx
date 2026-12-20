import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { SearchField } from "../components/TrackFilter";

import { IYouTube } from "../components/icons";
import { YT_RED, YtRow } from "../components/YouTube";
import { api } from "../lib/api";
import { plural } from "../lib/format";
import { useNav } from "../lib/nav";
import { PageHeader } from "./common";

/** A YouTube author (owner 2026-12-18): the songs among the channel's videos (Core: youtube.is_song — 1–7 min, no
 * talks), each to hear or add. A library artist of the same name: a link to their page. */
export function YtChannelPage({ id, name }: { id: string; name?: string }) {
  const go = useNav((s) => s.go);
  const { data, isLoading, error } = useQuery({ queryKey: ["ytchannel", id], queryFn: () => api.ytChannel(id), staleTime: 600_000 });
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim().length > 1 ? text.trim() : ""), 500);
    return () => clearTimeout(t);
  }, [text]);
  // the channel's own search: the page holds only the newest videos (owner 2026-12-20)
  const found = useQuery({ queryKey: ["ytchannel", id, q], queryFn: () => api.ytChannel(id, q), enabled: !!q, staleTime: 600_000 });
  const songs = data?.items.filter((t) => !t.short) ?? [];
  const pieces = data?.items.filter((t) => t.short) ?? [];
  const n = songs.length;
  const have = data?.items.filter((t) => t.track_id).length ?? 0;
  return (
    <div>
      <PageHeader
        kind="Автор с YouTube"
        title={data?.name ?? name ?? "YouTube"}
        meta={
          data
            ? [data.handle, `${n} ${plural(n, "песня", "песни", "песен")} на канале`, have ? `${have} в библиотеке` : null].filter(Boolean).join(" · ")
            : isLoading
              ? "открываю канал, это несколько секунд…"
              : null
        }
      />
      <div className="flex items-center gap-3 px-6 py-4">
        <IYouTube size={20} style={{ color: YT_RED }} />
        {data?.artist ? (
          <button className="text-sm text-muted hover:text-fg hover:underline" onClick={() => go({ page: "artist", name: data.artist! })}>
            Исполнитель в библиотеке: {data.artist}
          </button>
        ) : null}
        <div className="flex-1" />
        <SearchField value={text} onChange={setText} placeholder="Найти на канале" folded={false} />
      </div>
      {error && <p className="px-6 text-sm text-danger">{error instanceof Error ? error.message : "YouTube не ответил"}</p>}
      {q && (
        <div data-yt-found className="px-4 pb-10">
          {found.isLoading && <p className="px-2 text-sm text-muted">Ищу на канале…</p>}
          {found.isError && <p className="px-2 text-sm text-danger">YouTube не ответил. Попробуй ещё раз чуть позже</p>}
          {found.data && !found.data.items.length && <p className="px-2 text-sm text-muted">На канале ничего не нашлось.</p>}
          {found.data?.items.map((t) => (
            <YtRow key={t.id} t={t} author={false} />
          ))}
        </div>
      )}
      {!q && data && !n && !pieces.length && <p className="px-6 text-sm text-muted">На канале нет песен (ролики длиннее 7 минут и разговорные видео не показываются).</p>}
      {!q && (
      <div className="px-4 pb-10">
        {songs.map((t) => (
          <YtRow key={t.id} t={t} author={false} />
        ))}
        {pieces.length > 0 && <h2 className="px-2 pb-2 pt-6 text-lg font-bold">Сниппеты и отрывки</h2>}
        {pieces.map((t) => (
          <YtRow key={t.id} t={t} author={false} />
        ))}
      </div>
      )}
    </div>
  );
}
