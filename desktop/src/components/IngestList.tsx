// «Найти и добавить» status list and the review cards for found candidates.
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { api, CORE, type IngestItem } from "../lib/api";
import { fmtTime } from "../lib/format";
import { useIngest } from "../lib/queries";
import { IPause, IPlay } from "./icons";

const STATUS: Record<IngestItem["status"], string> = {
  queued: "в очереди",
  resolving: "определяю оригинал",
  searching: "ищу и проверяю",
  downloading: "скачиваю",
  review: "проверить",
  done: "добавлен",
  not_found: "не найден",
  failed: "ошибка",
  rejected: "отклонён",
  proposed: "предложена замена",
};

const busy = (s: IngestItem["status"]) => ["queued", "resolving", "searching", "downloading"].includes(s);

export function IngestStatusList({ limit = 12 }: { limit?: number }) {
  const { data } = useIngest();
  const qc = useQueryClient();
  const items = (data ?? []).slice(0, limit);
  if (!items.length) return null;
  return (
    <div className="mt-3 divide-y divide-surface-2 border-y border-surface-2">
      {items.map((it) => (
        <div key={it.id} className="flex h-10 items-center gap-3 text-sm">
          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${it.status === "done" ? "bg-accent" : busy(it.status) ? "animate-pulse bg-muted" : it.status === "review" ? "bg-fg" : "bg-faint"}`} />
          <span className="min-w-0 flex-1 truncate">{it.canon_json ? `${it.canon_json.artists.join(", ")} — ${it.canon_json.title}` : it.query}</span>
          {it.replace_track_id && <span className="text-xs text-faint">замена</span>}
          <span className={`shrink-0 text-xs ${it.status === "failed" || it.status === "not_found" ? "text-danger" : "text-muted"}`} title={(it.reasons_json ?? []).join("; ") || it.error || ""}>
            {STATUS[it.status]}
            {it.score != null && !busy(it.status) ? ` · ${Math.round(it.score * 100)}%` : ""}
          </span>
          {(it.status === "failed" || it.status === "not_found") && (
            <button className="text-xs text-muted underline hover:text-fg" onClick={() => api.ingestRetry(it.id).then(() => qc.invalidateQueries({ queryKey: ["ingest"] }))}>
              ещё раз
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

function Preview({ id }: { id: string }) {
  const ref = useRef<HTMLAudioElement>(null);
  const [on, setOn] = useState(false);
  return (
    <>
      <audio ref={ref} src={`${CORE}/ingest/${id}/audio`} preload="none" onEnded={() => setOn(false)} onPause={() => setOn(false)} onPlay={() => setOn(true)} />
      <button
        onClick={() => (on ? ref.current?.pause() : ref.current?.play())}
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface-3 hover:bg-fg hover:text-bg"
        title="Прослушать найденное"
      >
        {on ? <IPause size={14} /> : <IPlay size={14} />}
      </button>
    </>
  );
}

export function IngestReview() {
  const { data } = useIngest();
  const qc = useQueryClient();
  const [pending, setPending] = useState<string | null>(null);
  const items = (data ?? []).filter((i) => i.status === "review" || i.status === "proposed");
  if (!items.length) return null;
  const act = (id: string, fn: (id: string) => Promise<unknown>) => async () => {
    setPending(id);
    try {
      await fn(id);
    } finally {
      setPending(null);
      qc.invalidateQueries({ queryKey: ["ingest"] });
      qc.invalidateQueries({ queryKey: ["tracks"] });
    }
  };
  return (
    <section className="space-y-0">
      <h2 className="font-display mb-2 text-lg font-semibold">Найденное · {items.length}</h2>
      {items.map((it) => {
        const c = it.candidate_json;
        const canon = it.canon_json;
        return (
          <div key={it.id} className="flex items-center gap-4 border-b border-surface-2 py-3">
            {it.status === "review" ? <Preview id={it.id} /> : <span className="w-8" />}
            <div className="grid min-w-0 flex-1 grid-cols-2 gap-4 text-sm">
              <div className="min-w-0">
                <div className="text-[11px] uppercase tracking-[0.1em] text-faint">{it.status === "proposed" ? "Сейчас в библиотеке clean-версия" : "Оригинал"}</div>
                <div className="truncate font-medium">{canon?.title ?? it.query}</div>
                <div className="truncate text-muted">
                  {canon?.artists.join(", ")} · {fmtTime(canon?.duration_ms ?? 0)} {canon?.explicit ? "· explicit" : ""}
                </div>
              </div>
              <div className="min-w-0">
                {it.status === "proposed" ? (
                  <div className="text-muted">Найти и скачать explicit-версию; трек останется тем же (лайки, статистика, плейлисты).</div>
                ) : (
                  <>
                    <div className="text-[11px] uppercase tracking-[0.1em] text-faint">
                      Найдено · {c?.source} · {Math.round((it.score ?? 0) * 100)}%
                      {c?.fingerprint != null ? ` · отпечаток ${c.fingerprint.toFixed(2)}` : ""}
                    </div>
                    <div className="truncate font-medium">{c?.extra?.video_title ?? c?.title}</div>
                    <div className="truncate text-muted">
                      {c?.artists?.join(", ")} · {fmtTime(c?.duration_ms ?? 0)}
                      {c?.lossless ? " · lossless" : c?.bitrate ? ` · ${c.bitrate} кбит/с` : ""}
                    </div>
                    {!!it.reasons_json?.length && <div className="mt-0.5 text-xs text-danger">{it.reasons_json.join("; ")}</div>}
                  </>
                )}
              </div>
            </div>
            <div className="flex shrink-0 gap-2">
              <button disabled={pending === it.id} onClick={act(it.id, api.ingestAccept)} className="rounded-full bg-accent px-4 py-1.5 text-xs font-medium text-accent-fg disabled:opacity-50">
                {it.status === "proposed" ? "Искать" : "Добавить"}
              </button>
              <button disabled={pending === it.id} onClick={act(it.id, api.ingestReject)} className="rounded-full bg-surface-3 px-4 py-1.5 text-xs disabled:opacity-50">
                Отклонить
              </button>
            </div>
          </div>
        );
      })}
    </section>
  );
}
