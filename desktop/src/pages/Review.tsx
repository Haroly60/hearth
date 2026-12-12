import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { Cover } from "../components/Cover";
import { AlbumRegroup } from "../components/AlbumRegroup";
import { Duplicates } from "../components/Duplicates";
import { ComplaintReview } from "../components/Complaint";
import { IngestReview } from "../components/IngestList";
import { MissingFiles, PendingDeletes } from "../components/Removals";
import { api, type ReviewTrack } from "../lib/api";
import { fmtAgo, fmtTime } from "../lib/format";
import { useNav, useUI } from "../lib/nav";
import { usePlayer } from "../player/store";

function Row({ t, onDone }: { t: ReviewTrack; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const p = t.proposal;
  const act = (fn: () => Promise<unknown>) => async () => {
    setBusy(true);
    try {
      await fn();
      onDone();
    } finally {
      setBusy(false);
    }
  };
  const playOne = usePlayer((s) => s.playContext);
  return (
    <div className="flex gap-4 border-b border-surface-2 py-4">
      <button onClick={() => playOne([t], 0, { source: "library", id: null, name: "Проверить" })} title="Прослушать">
        <Cover hash={t.cover} size={128} px={64} />
      </button>
      <div className="grid min-w-0 flex-1 grid-cols-2 gap-4 text-sm">
        <div className="min-w-0">
          <div className="text-xs uppercase tracking-wide text-faint">Сейчас в библиотеке</div>
          <div className="truncate font-semibold">{t.title}</div>
          <div className="truncate text-muted">{t.artists.join(", ")}</div>
          <div className="truncate text-xs text-faint">
            {t.album} · {fmtTime(t.duration_ms)}
          </div>
        </div>
        <div className="min-w-0">
          <div className="text-xs uppercase tracking-wide text-faint">
            {p?.title ? `Нашлось на ${p.source === "itunes" ? "iTunes" : "Deezer"} · похоже на ${Math.round((t.match_confidence ?? 0) * 100)}%` : "В каталогах не нашлось"}
          </div>
          {p?.title && (
            <>
              <div className="truncate font-semibold">{p.title}</div>
              <div className="truncate text-muted">{p.artists?.join(", ")}</div>
              <div className="truncate text-xs text-faint">
                {p.album} · {fmtTime(p.duration_ms ?? 0)}
              </div>
            </>
          )}
          {!!p?.reasons?.length && <div className="mt-1 text-xs text-danger">{p.reasons.join("; ")}</div>}
        </div>
      </div>
      <div className="flex shrink-0 flex-col justify-center gap-2">
        {p?.title && (
          <button
            disabled={busy}
            onClick={act(() => api.reviewAccept(t.id))}
            className="rounded-full bg-accent px-4 py-1.5 text-xs font-semibold text-accent-fg disabled:opacity-50"
          >
            Принять
          </button>
        )}
        <button
          disabled={busy}
          onClick={act(() => api.reviewKeep(t.id))}
          className="rounded-full bg-surface-3 px-4 py-1.5 text-xs hover:bg-surface-2 disabled:opacity-50"
        >
          Оставить как есть
        </button>
        <button onClick={() => useUI.getState().setEditing(t.id)} className="text-xs text-muted hover:text-fg">
          Редактировать…
        </button>
      </div>
    </div>
  );
}

export function Review() {
  const { data } = useQuery({ queryKey: ["review"], queryFn: api.review });
  const qc = useQueryClient();
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["review"] });
    qc.invalidateQueries({ queryKey: ["tracks"] });
    qc.invalidateQueries({ queryKey: ["info"] });
  };
  const review = (data ?? []).filter((t) => t.match_status === "review");
  const unmatched = (data ?? []).filter((t) => t.match_status === "unmatched");
  return (
    <div className="space-y-8 px-6 pb-10 pt-3">
      <div>
        <h1 className="font-display text-3xl font-semibold">Проверить</h1>
        <p className="mt-1 text-sm text-muted">То, что Hearth не стал делать сам, чтобы не ошибиться: найденные версии, в которых он не уверен, и треки, у которых непонятно название или обложка. Послушай и реши. Пока ты не решил, ничего не меняется.</p>
      </div>
      <PendingDeletes />
      <MissingFiles />
      <ComplaintReview />
      <IngestReview />
      <AlbumRegroup />
      <Duplicates />
      {review.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-display text-lg font-semibold">Название и обложка под вопросом · {review.length}</h2>
          <p className="text-sm text-muted">Для этих треков в каталоге нашлось похожее, но не точно то же. «Принять» возьмёт название, исполнителей и обложку из каталога, «Оставить как есть» — то, что записано в файле.</p>
          {review.map((t) => (
            <Row key={t.id} t={t} onDone={refresh} />
          ))}
        </section>
      )}
      {unmatched.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-display text-lg font-semibold">Нет в каталогах · {unmatched.length}</h2>
          <p className="text-sm text-muted">Эти треки не нашлись на Deezer и iTunes. Они играют как обычно; поправить название или обложку можно через «Редактировать…».</p>
          {unmatched.map((t) => (
            <Row key={t.id} t={t} onDone={refresh} />
          ))}
        </section>
      )}
      <HiddenReleases />
    </div>
  );
}

/** Releases hidden as «не этого исполнителя» (owner 2026-12-06): all in one place, to bring one back. */
function HiddenReleases() {
  const { data } = useQuery({ queryKey: ["hidden-releases"], queryFn: api.hiddenReleases });
  const qc = useQueryClient();
  const go = useNav((s) => s.go);
  if (!data?.length) return null;
  const back = async (key: string, title: string, artist: string) => {
    await api.hideRelease(key, title, artist, false);
    for (const k of ["releases", "new-releases", "discover", "flow", "hidden-releases"]) void qc.invalidateQueries({ queryKey: [k] });
  };
  return (
    <section className="space-y-2">
      <h2 className="font-display text-lg font-semibold">Скрытые релизы · {data.length}</h2>
      <p className="text-xs text-muted">Скрыты как «не этого исполнителя»: их нет в дискографии, новинках и «Потоке».</p>
      {data.map((r) => (
        <div key={r.key} className="flex items-center gap-3 rounded-md bg-surface-2 px-3 py-2">
          <button
            className="min-w-0 flex-1 text-left"
            onClick={() => r.key.startsWith("dz:") && go({ page: "dzalbum", id: Number(r.key.slice(3)), title: r.title })}
            title="Открыть альбом"
          >
            <div className="truncate text-sm font-medium hover:underline">{r.title || r.key}</div>
            <div className="truncate text-xs text-muted">
              {r.artist}
              {r.artist ? " · " : ""}скрыт {fmtAgo(r.added_at)}
            </div>
          </button>
          <button
            className="shrink-0 rounded-full bg-surface-3 px-3 py-1 text-xs hover:bg-accent hover:text-accent-fg"
            onClick={() => void back(r.key, r.title, r.artist)}
          >
            Вернуть
          </button>
        </div>
      ))}
    </section>
  );
}
