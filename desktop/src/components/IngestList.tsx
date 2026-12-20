// «Добавления» (what was asked to be added) and the review cards for found candidates.
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { api, CORE, type IngestItem } from "../lib/api";
import { fmtTime } from "../lib/format";
import { useNav } from "../lib/nav";
import { useIngest, useTrackMap } from "../lib/queries";
import { silentSources } from "../lib/sources";
import { usePreviewGain } from "../lib/preview";
import { useToast } from "../lib/toast";
import { usePlayer } from "../player/store";
import { IPause, IPlay } from "./icons";

export const STATUS: Record<IngestItem["status"], string> = {
  queued: "в очереди",
  resolving: "ищу…",
  searching: "ищу и проверяю…",
  downloading: "скачиваю…",
  review: "нашёл, но не уверен",
  done: "в библиотеке",
  not_found: "не найден",
  failed: "ошибка",
  rejected: "отклонён",
  proposed: "есть версия получше",
};

export const adding = (s: IngestItem["status"]) =>
  ["queued", "resolving", "searching", "downloading"].includes(s);

/** What can be done with a request now: the same words in the search results and in «Добавления». */
export function IngestActions({ it }: { it: IngestItem }) {
  const qc = useQueryClient();
  const go = useNav((s) => s.go);
  const [sent, setSent] = useState(false);
  useEffect(() => setSent(false), [it.status]);
  const run = (fn: () => Promise<unknown>) => () => {
    setSent(true);
    fn()
      .catch(() => setSent(false))
      .finally(() => {
        qc.invalidateQueries({ queryKey: ["ingest"] });
        qc.invalidateQueries({ queryKey: ["tracks"] });
      });
  };
  const btn =
    "shrink-0 rounded-full border border-surface-3 px-2.5 py-1 text-xs text-muted hover:border-fg/40 hover:text-fg disabled:opacity-50";
  if (it.status === "review" || it.status === "proposed")
    return (
      <button className={btn} title="Послушать и решить, добавлять ли" onClick={() => go({ page: "review" })}>
        Проверить
      </button>
    );
  // a new search by the same request; «next» also skips the version that was found before
  if (it.status === "failed" || it.status === "not_found" || it.status === "rejected")
    return (
      <button
        disabled={sent}
        className={btn}
        onClick={run(() => (it.status !== "failed" && it.canon_json && !it.replace_track_id ? api.ingestNext(it.id) : api.ingestRetry(it.id)))}
      >
        Искать ещё раз
      </button>
    );
  if (it.status === "done" && it.candidate_json?.already)
    return (
      <button disabled={sent} className={btn} title="Найти и добавить вторую копию. Та, что есть, останется" onClick={run(() => api.ingestNext(it.id))}>
        Всё равно скачать
      </button>
    );
  if (it.status === "done" && it.canon_json && !it.replace_track_id)
    return (
      <button
        disabled={sent}
        className={btn}
        title="Убрать этот файл из библиотеки и найти другой вариант"
        onClick={run(() => api.ingestNext(it.id))}
      >
        Не тот трек
      </button>
    );
  return null;
}

/** «Поиск» → «Добавления»: everything asked to be added, newest first. */
export function IngestStatusList() {
  const { data } = useIngest();
  const qc = useQueryClient();
  const byId = useTrackMap();
  const playContext = usePlayer((s) => s.playContext);
  const [all, setAll] = useState(false);
  const items = (data ?? []).slice(0, all ? undefined : 30);
  if (!items.length)
    return (
      <p className="text-sm text-muted">
        Пока пусто. Найди трек и нажми «Добавить»: здесь будет видно, что скачивается, что добавлено и что не нашлось.
      </p>
    );
  const finished = (data ?? []).some((i) =>
    ["done", "not_found", "failed", "rejected"].includes(i.status),
  );
  return (
    <>
      <div className="divide-y divide-surface-2 border-y border-surface-2">
        {items.map((it) => {
          const bad = it.status === "failed" || it.status === "not_found";
          const why = (it.reasons_json ?? []).join("; ") || it.error || "";
          const already = it.status === "done" ? it.candidate_json?.already : undefined;
          const trackId = it.status === "done" ? (it.track_id ?? already) : undefined;
          const track = trackId ? byId.get(trackId) : undefined;
          return (
            <div key={it.id} data-adds className="flex min-h-12 items-center gap-3 py-1.5 text-sm">
              {track ? (
                <button
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted hover:bg-surface-3 hover:text-fg"
                  title="Слушать"
                  onClick={() => playContext([track], 0, { source: "search", id: null, name: "Добавления" })}
                >
                  <IPlay size={14} />
                </button>
              ) : (
                <span className="flex h-8 w-8 shrink-0 items-center justify-center">
                  {adding(it.status) && it.status !== "queued" ? (
                    <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-surface-3 border-t-accent" />
                  ) : (
                    <span className={`h-1.5 w-1.5 rounded-full ${bad ? "bg-danger" : "bg-faint"}`} />
                  )}
                </span>
              )}
              <div className="min-w-0 flex-1">
                <div className="truncate">
                  {it.canon_json
                    ? `${it.canon_json.artists.join(", ")} — ${it.canon_json.title}`
                    : it.query}
                </div>
                <div className={`truncate text-xs ${bad ? "text-danger" : "text-muted"}`} title={why}>
                  {already ? "уже была в библиотеке, не скачиваю" : it.replace_track_id ? (it.status === "done" ? "другая версия: готово" : `другая версия: ${STATUS[it.status]}`) : STATUS[it.status]}
                  {bad && why ? ` · ${why}` : ""}
                  {it.status === "review" && silentSources(why) ? ` · ${silentSources(why)}, попробуй позже` : ""}
                </div>
              </div>
              <IngestActions it={it} />
            </div>
          );
        })}
      </div>
      <div className="mt-3 flex gap-4 text-xs text-muted">
        {(data?.length ?? 0) > items.length && (
          <button className="hover:text-fg hover:underline" onClick={() => setAll(true)}>
            Показать все
          </button>
        )}
        {finished && (
          <button
            className="hover:text-fg hover:underline"
            title="Только список: добавленные треки останутся в библиотеке"
            onClick={() => api.ingestClearHistory().then(() => qc.invalidateQueries({ queryKey: ["ingest"] }))}
          >
            Очистить список
          </button>
        )}
      </div>
    </>
  );
}

/** The found file, not in the library yet. Never together with the player: it is paused and goes on afterwards. */
export function Preview({ id, label, from = 0 }: { id: string; label?: string; from?: number }) {
  const ref = useRef<HTMLAudioElement>(null);
  const [on, setOn] = useState(false);
  const vol = usePreviewGain();
  useEffect(() => {
    if (ref.current) ref.current.volume = vol;
  }, [vol]);
  const paused = useRef(false); // by us
  const giveBack = () => {
    if (paused.current && !usePlayer.getState().playing) usePlayer.getState().toggle();
    paused.current = false;
  };
  useEffect(() => {
    const a = ref.current;
    const off = usePlayer.subscribe((s, prev) => {
      if (!s.playing || prev.playing) return;
      paused.current = false;
      ref.current?.pause();
    });
    return () => {
      off();
      a?.pause(); // out of the page it would sound on
      giveBack(); // answered while it sounded
    };
  }, []);
  const toggle = () => {
    const a = ref.current;
    if (!a) return;
    if (!a.paused) return a.pause();
    const p = usePlayer.getState();
    if (p.playing) {
      p.pause();
      paused.current = true;
    }
    if (from && a.currentTime === 0) a.currentTime = from / 1000;
    a.play().catch(() => {
      setOn(false);
      giveBack();
      useToast.getState().show({ text: "Не получилось включить найденное" });
    });
  };
  return (
    <>
      <audio
        ref={ref}
        src={`${CORE}/ingest/${id}/audio`}
        preload="none"
        onEnded={() => setOn(false)}
        onPause={() => {
          setOn(false);
          giveBack();
        }}
        onPlay={() => setOn(true)}
      />
      <button
        onClick={toggle}
        className={
          label
            ? "rounded-full border border-fg/20 px-3.5 py-1.5 text-xs hover:border-fg/50"
            : "flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface-3 hover:bg-fg hover:text-bg"
        }
        title="Прослушать найденное"
      >
        {label ? (on ? "Стоп" : label) : on ? <IPause size={14} /> : <IPlay size={14} />}
      </button>
    </>
  );
}

export function IngestReview() {
  const { data } = useIngest();
  const qc = useQueryClient();
  const [pending, setPending] = useState<string | null>(null);
  const items = (data ?? []).filter(
    (i) => i.status === "review" || i.status === "proposed",
  );
  if (!items.length) return null;
  const act =
    (id: string, fn: (id: string) => Promise<unknown>) => async () => {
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
      <h2 className="font-display mb-2 text-lg font-semibold">
        Найденное · {items.length}
      </h2>
      {items.map((it) => {
        const c = it.candidate_json;
        const canon = it.canon_json;
        return (
          <div
            key={it.id}
            className="flex items-center gap-4 border-b border-surface-2 py-3"
          >
            {it.status === "review" ? (
              <Preview id={it.id} />
            ) : (
              <span className="w-8" />
            )}
            <div className="grid min-w-0 flex-1 grid-cols-2 gap-4 text-sm">
              <div className="min-w-0">
                <div className="text-xs uppercase tracking-[0.1em] text-faint">
                  {it.status === "proposed"
                    ? "Сейчас в библиотеке clean-версия"
                    : "Оригинал"}
                </div>
                <div className="truncate font-medium">
                  {canon?.title ?? it.query}
                </div>
                <div className="truncate text-muted">
                  {canon?.artists.join(", ")} ·{" "}
                  {fmtTime(canon?.duration_ms ?? 0)}{" "}
                  {canon?.explicit ? "· explicit" : ""}
                </div>
              </div>
              <div className="min-w-0">
                {it.status === "proposed" ? (
                  <div className="text-muted">
                    Найти и скачать explicit-версию; трек останется тем же
                    (лайки, статистика, плейлисты).
                  </div>
                ) : (
                  <>
                    <div className="text-xs uppercase tracking-[0.1em] text-faint">
                      Найдено · {c?.source} ·{" "}
                      {Math.round((it.score ?? 0) * 100)}%
                      {c?.fingerprint != null
                        ? ` · отпечаток ${c.fingerprint.toFixed(2)}`
                        : ""}
                    </div>
                    <div className="truncate font-medium">
                      {c?.extra?.video_title ?? c?.title}
                    </div>
                    <div className="truncate text-muted">
                      {c?.artists?.join(", ")} · {fmtTime(c?.duration_ms ?? 0)}
                      {c?.lossless
                        ? " · lossless"
                        : c?.bitrate
                          ? ` · ${c.bitrate} кбит/с`
                          : ""}
                    </div>
                    {!!it.reasons_json?.length && (
                      <div className="mt-0.5 text-xs text-danger">
                        {it.reasons_json.join("; ")}
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
            <div className="flex shrink-0 gap-2">
              <button
                disabled={pending === it.id}
                onClick={act(it.id, api.ingestAccept)}
                className="rounded-full bg-accent px-4 py-1.5 text-xs font-medium text-accent-fg disabled:opacity-50"
              >
                {it.status === "proposed" ? "Искать" : "Добавить"}
              </button>
              <button
                disabled={pending === it.id}
                onClick={act(it.id, api.ingestReject)}
                className="rounded-full bg-surface-3 px-4 py-1.5 text-xs disabled:opacity-50"
              >
                Отклонить
              </button>
            </div>
          </div>
        );
      })}
    </section>
  );
}
