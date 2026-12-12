// «Проверить» → альбомы, разбитые на синглы. Deezer says which album a recording is on; tracks that sit in
// singles while the album holds other tracks of yours are proposed to move there. Nothing moves by itself.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { api, type RegroupAlbum } from "../lib/api";
import { fmtAgo } from "../lib/format";

const btnMain = "rounded-full bg-accent px-4 py-1.5 text-xs font-semibold text-accent-fg disabled:opacity-50";
const btnSoft = "rounded-full bg-surface-3 px-4 py-1.5 text-xs hover:bg-surface-2 disabled:opacity-50";
const TYPE: Record<string, string> = { album: "Альбом", ep: "EP" };

function Row({ g, busy, act }: { g: RegroupAlbum; busy: boolean; act: (fn: () => Promise<unknown>) => () => void }) {
  return (
    <div className="flex gap-4 border-b border-surface-2 py-3">
      {g.cover_url ? (
        <img src={g.cover_url.replace("1000x1000", "250x250")} alt="" className="h-16 w-16 shrink-0 rounded-[4px] object-cover" />
      ) : (
        <div className="h-16 w-16 shrink-0 rounded-[4px] bg-surface-2" />
      )}
      <div className="min-w-0 flex-1">
        <div className="truncate font-semibold">{g.title}</div>
        <div className="truncate text-sm text-muted">
          {TYPE[g.record_type] ?? g.record_type} · {g.artist}
          {g.year ? ` · ${g.year}` : ""} · уже в альбоме: {g.already}
        </div>
        <div className="mt-1 space-y-0.5 text-xs text-faint">
          {g.moves.map((m) => (
            <div key={m.track_id} className="truncate">
              {m.track_no ? `${m.track_no}. ` : ""}
              <span className="text-fg">{m.title}</span>
              {m.from_album ? ` — сейчас в «${m.from_album}»` : ""}
            </div>
          ))}
        </div>
      </div>
      <div className="flex shrink-0 flex-col justify-center gap-2">
        <button disabled={busy} className={btnMain} onClick={act(() => api.regroupApply([g.deezer_id]))}>
          Собрать
        </button>
        <button disabled={busy} className={btnSoft} onClick={act(() => api.dedupIgnoreAlbum(g.deezer_id))}>
          Не надо
        </button>
      </div>
    </div>
  );
}

export function AlbumRegroup() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["regroup"], queryFn: api.regroup });
  const { data: jobs } = useQuery({
    queryKey: ["jobs"],
    queryFn: api.jobs,
    refetchInterval: (q) => (q.state.data?.some((j) => j.kind === "albums" && (j.status === "running" || j.status === "queued")) ? 1500 : false),
  });
  const job = jobs?.filter((j) => j.kind === "albums").at(-1);
  const scanning = job?.status === "running" || job?.status === "queued";
  const [busy, setBusy] = useState(false);
  const [wasScanning, setWasScanning] = useState(false);
  if (wasScanning && !scanning) {
    setWasScanning(false);
    qc.invalidateQueries({ queryKey: ["regroup"] });
  }
  const act = (fn: () => Promise<unknown>) => async () => {
    setBusy(true);
    try {
      await fn();
      for (const k of ["regroup", "tracks", "albums"]) qc.invalidateQueries({ queryKey: [k] });
    } finally {
      setBusy(false);
    }
  };
  const albums = data?.albums ?? [];
  return (
    <section>
      <div className="flex items-center gap-3">
        <h2 className="font-display flex-1 text-lg font-semibold">Альбомы, разбитые на синглы{albums.length ? ` · ${albums.length}` : ""}</h2>
        <button
          disabled={busy || scanning}
          className={btnSoft}
          onClick={async () => {
            await api.regroupScan();
            setWasScanning(true);
            qc.invalidateQueries({ queryKey: ["jobs"] });
          }}
        >
          {scanning ? `Проверяю… ${job?.total ? Math.round((job.done / job.total) * 100) : 0}%` : "Проверить альбомы"}
        </button>
        {albums.length > 1 && (
          <button disabled={busy} className={btnSoft} onClick={act(() => api.regroupApply(albums.map((g) => g.deezer_id)))}>
            Собрать все
          </button>
        )}
      </div>
      <p className="mt-1 text-sm text-muted">
        {albums.length
          ? "Эти треки лежат отдельными синглами, хотя на Deezer они в одном альбоме с другими твоими треками. «Собрать» перенесёт их в альбом."
          : "Таких нет: каждый трек в своём альбоме. Кнопка сверяет библиотеку с Deezer заново."}
        {data?.checked_at ? ` Проверено ${fmtAgo(data.checked_at)}.` : " Ещё не проверялось."}
      </p>
      {albums.map((g) => (
        <Row key={g.deezer_id} g={g} busy={busy} act={act} />
      ))}
    </section>
  );
}
