// «Добавления» (what was asked to be added) and the review cards for found candidates.
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { api, CORE, type IngestItem } from "../lib/api";
import { fmtAgo, fmtTime } from "../lib/format";
import { useNav } from "../lib/nav";
import { useIngest, useTrackMap, useTracks } from "../lib/queries";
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
      <>
        {!!it.candidate_json?.refused && (
          <button disabled={sent} className={btn} title="Искать заново и снова предлагать версии, которые ты отклонил" onClick={run(() => api.ingestRetry(it.id, true))}>
            Вернуть отклонённые
          </button>
        )}
        <button
          disabled={sent}
          className={btn}
          title={it.status === "rejected" ? "Искать другую версию. Отклонённую не предложу" : undefined}
          onClick={run(() => (it.status !== "failed" && it.canon_json && !it.replace_track_id ? api.ingestNext(it.id) : api.ingestRetry(it.id)))}
        >
          {it.status === "rejected" ? "Искать другую" : "Искать ещё раз"}
        </button>
      </>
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

const SOURCE: Record<string, string> = { youtube: "YouTube", soundcloud: "SoundCloud", hitparad: "hitparad.fm", friend: "у друга", soulseek: "Soulseek", inbox: "«Входящие»" };
const AGAIN = { same: "нашлась та же версия", other: "эта подходит лучше прежней", none: "лучше этой не нашлось" };
const bare = (t: string) => t.toLowerCase().replace(/\s*[([][^)\]]*[)\]]/g, "").trim() || t.toLowerCase();

/** «Проверить» → «Найденное»: every button says what it does, and the line over them what is in the library now
 * (owner 2026-12-22: «Добавить» / «Отклонить» — one more version or instead of mine? is my track deleted?). */
export function IngestReview() {
  const { data } = useIngest();
  const items = (data ?? []).filter((i) => i.status === "review" || i.status === "proposed");
  if (!items.length) return null;
  return (
    <section>
      <h2 className="font-display text-lg font-semibold">Найденное · {items.length}</h2>
      <p className="mb-1 mt-1 text-sm text-muted">Просил одно, нашлось похожее. Отвечать сразу не нужно: предложение подождёт здесь.</p>
      {items.map((it) => (
        <Offer key={it.id} it={it} searching={(data ?? []).some((x) => adding(x.status) && x.canon_json?.extra?.again_of === it.id)} />
      ))}
    </section>
  );
}

function Offer({ it, searching }: { it: IngestItem; searching: boolean }) {
  const qc = useQueryClient();
  const { data: tracks } = useTracks();
  const [busy, setBusy] = useState(false);
  const c = it.candidate_json;
  const canon = it.canon_json;
  const proposed = it.status === "proposed";
  const swap = !!it.replace_track_id;
  const name = canon?.title ?? it.query;
  const refresh = () => {
    for (const k of ["ingest", "tracks", "albums"]) void qc.invalidateQueries({ queryKey: [k] });
  };
  const act = (fn: () => Promise<unknown>, then?: () => void) => async () => {
    setBusy(true);
    try {
      await fn();
      then?.();
    } catch {
      useToast.getState().show({ text: `«${name}»: не получилось. Попробуй ещё раз` });
    } finally {
      setBusy(false);
      refresh();
    }
  };
  const refused = () =>
    useToast.getState().show({
      text: proposed ? `«${name}»: трек остался как был` : `«${name}»: эту версию больше не предложу`,
      action: {
        label: "Вернуть",
        run: () =>
          void api
            .ingestRestore(it.id)
            .catch(() => useToast.getState().show({ text: "Не получилось вернуть предложение" }))
            .finally(refresh),
      },
    });
  // other versions of the song that are in the library already
  const own = (tracks ?? []).filter((t) => canon && bare(t.title) === bare(canon.title) && t.artists[0]?.toLowerCase() === canon.artists[0]?.toLowerCase());
  const now = swap
    ? "Трек уже в библиотеке: сменится только его файл, лайки и плейлисты останутся."
    : own.length
      ? `В библиотеке есть ${own
          .slice(0, 2)
          .map((t) => `«${t.title}» (${fmtTime(t.duration_ms)})`)
          .join(" и ")}: не изменится, эта встанет рядом.`
      : "Этого трека в библиотеке пока нет.";
  const main = "rounded-full bg-accent px-4 py-1.5 text-xs font-semibold text-accent-fg disabled:opacity-50";
  const plain = "rounded-full border border-fg/20 px-4 py-1.5 text-xs hover:border-fg/50 disabled:opacity-50";
  return (
    <div data-offer className="flex gap-4 border-b border-surface-2 py-4">
      {proposed ? <span className="w-8 shrink-0" /> : <Preview id={it.id} />}
      <div className="min-w-0 flex-1">
        <div className="grid grid-cols-2 gap-4 text-sm @max-[600px]:grid-cols-1">
          <div className="min-w-0">
            <div className="text-xs text-faint">{swap ? "Сейчас в библиотеке" : "Ты искал"}</div>
            <div className="truncate font-medium" title={name}>
              {name}
            </div>
            <div className="truncate text-muted">{[canon?.artists.join(", "), canon?.duration_ms ? fmtTime(canon.duration_ms) : null].filter(Boolean).join(" · ")}</div>
          </div>
          {proposed ? (
            <div className="min-w-0 text-muted">Похоже, это версия с цензурой. Могу поискать оригинал.</div>
          ) : (
            <div className="min-w-0">
              <div className="text-xs text-faint" title={c?.fingerprint != null ? `Сходство звука с оригиналом: ${c.fingerprint.toFixed(2)}` : undefined}>
                Нашлось · {SOURCE[c?.source ?? ""] ?? c?.source} · похоже на {Math.round((it.score ?? 0) * 100)}%
              </div>
              <div className="truncate font-medium" title={c?.extra?.video_title ?? c?.title}>
                {c?.extra?.video_title ?? c?.title}
              </div>
              <div className="truncate text-muted">
                {c?.artists?.join(", ")} · {fmtTime(c?.duration_ms ?? 0)}
                {c?.lossless ? " · lossless" : c?.bitrate ? ` · ${c.bitrate} кбит/с` : ""}
              </div>
            </div>
          )}
        </div>
        {!!it.reasons_json?.length && !proposed && <div className="mt-1.5 text-xs text-muted">Сомневаюсь, потому что: {it.reasons_json.join("; ")}</div>}
        {c?.again && !searching && (
          <div className="mt-1 text-xs text-muted" data-offer-again>
            Искал ещё раз {fmtAgo(c.again.at)}: {AGAIN[c.again.found]}
            {c.again.why ? ` (${c.again.why})` : ""}
          </div>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <button
              disabled={busy}
              onClick={act(() => api.ingestAccept(it.id))}
              className={main}
              title={proposed ? "Найти и скачать версию без цензуры. Трек останется тем же" : swap ? "Поставить этот файл вместо нынешнего" : "Добавить эту версию в библиотеку"}
            >
              {proposed ? "Искать оригинал" : swap ? "Заменить на эту" : "Выбрать эту версию"}
            </button>
            {!proposed && (
              <button
                disabled={busy || searching || !canon}
                onClick={act(() => api.ingestAgain(it.id))}
                className={`${plain} flex items-center gap-1.5`}
                title="Поискать версию получше. Эта пока останется здесь, а точную, если найдётся, возьму сразу"
              >
                {searching && <span className="h-3 w-3 animate-spin rounded-full border-2 border-fg/20 border-t-accent" />}
                {searching ? "Ищу ещё…" : "Искать ещё"}
              </button>
            )}
            <button
              disabled={busy}
              onClick={act(() => api.ingestReject(it.id), refused)}
              className={plain}
              title={proposed ? "Ничего не менять" : "Убрать только это предложение. Из библиотеки ничего не удалится, эту версию больше не предложу"}
            >
              {proposed ? "Оставить как есть" : "Отклонить"}
            </button>
          </div>
          <span className="text-xs text-muted">{now}</span>
        </div>
      </div>
    </div>
  );
}
