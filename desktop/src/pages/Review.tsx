import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { Cover } from "../components/Cover";
import { AlbumRegroup } from "../components/AlbumRegroup";
import { Duplicates } from "../components/Duplicates";
import { IngestReview } from "../components/IngestList";
import { MissingFiles, PendingDeletes } from "../components/Removals";
import { UpdateCheck } from "../components/UpdateCheck";
import { api, type ReviewTrack } from "../lib/api";
import { fmtTime } from "../lib/format";
import { useUI } from "../lib/nav";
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
          <div className="text-xs uppercase tracking-wide text-faint">Сейчас</div>
          <div className="truncate font-semibold">{t.title}</div>
          <div className="truncate text-muted">{t.artists.join(", ")}</div>
          <div className="truncate text-xs text-faint">
            {t.album} · {fmtTime(t.duration_ms)}
          </div>
        </div>
        <div className="min-w-0">
          <div className="text-xs uppercase tracking-wide text-faint">
            {p?.title ? `Предложение (${p.source}) · ${Math.round((t.match_confidence ?? 0) * 100)}%` : "Совпадение не найдено"}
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
          <button disabled={busy} onClick={act(() => api.reviewAccept(t.id))} className="rounded-full bg-accent px-4 py-1.5 text-xs font-semibold text-accent-fg disabled:opacity-50">
            Принять
          </button>
        )}
        <button disabled={busy} onClick={act(() => api.reviewKeep(t.id))} className="rounded-full bg-surface-3 px-4 py-1.5 text-xs hover:bg-surface-2 disabled:opacity-50">
          Оставить мои теги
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
        <p className="mt-1 text-sm text-muted">Сомнительные совпадения не попадают в метаданные автоматически: ложное срабатывание хуже пропуска.</p>
      </div>
      <UpdateCheck />
      <PendingDeletes />
      <MissingFiles />
      <IngestReview />
      <AlbumRegroup />
      <Duplicates />
      <section className="space-y-2">
        <h2 className="font-display text-lg font-semibold">Низкая уверенность · {review.length}</h2>
        {review.map((t) => (
          <Row key={t.id} t={t} onDone={refresh} />
        ))}
      </section>
      <section className="space-y-2">
        <h2 className="font-display text-lg font-semibold">Не сопоставлены · {unmatched.length}</h2>
        {unmatched.map((t) => (
          <Row key={t.id} t={t} onDone={refresh} />
        ))}
      </section>
    </div>
  );
}
