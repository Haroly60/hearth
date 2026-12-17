import { useQuery } from "@tanstack/react-query";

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
  const n = data?.items.length ?? 0;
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
      <div className="flex items-center gap-3 px-6 pb-4">
        <IYouTube size={20} style={{ color: YT_RED }} />
        {data?.artist ? (
          <button className="text-sm text-muted hover:text-fg hover:underline" onClick={() => go({ page: "artist", name: data.artist! })}>
            Исполнитель в библиотеке: {data.artist}
          </button>
        ) : (
          <span className="text-sm text-muted">Названия — как у видео, исполнитель — автор канала. ▶ слушает, не добавляя.</span>
        )}
      </div>
      {error && <p className="px-6 text-sm text-danger">{error instanceof Error ? error.message : "YouTube не ответил"}</p>}
      {data && !n && <p className="px-6 text-sm text-muted">На канале нет песен (ролики длиннее 7 минут и разговорные видео не показываются).</p>}
      <div className="px-4 pb-10">
        {data?.items.map((t) => (
          <YtRow key={t.id} t={t} author={false} />
        ))}
      </div>
    </div>
  );
}
