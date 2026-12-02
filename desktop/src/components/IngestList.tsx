// «Найти и добавить» status list and the review cards for found candidates.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { api, CORE, type IngestItem, type SongOption } from "../lib/api";
import { fmtTime } from "../lib/format";
import { useIngest, useTrackMap } from "../lib/queries";
import { usePlayer } from "../player/store";
import { IPause, IPlay, IVolume } from "./icons";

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

const busy = (s: IngestItem["status"]) =>
  ["queued", "resolving", "searching", "downloading"].includes(s);

export function IngestStatusList({ limit = 12 }: { limit?: number }) {
  const { data } = useIngest();
  const qc = useQueryClient();
  const byId = useTrackMap();
  const playContext = usePlayer((s) => s.playContext);
  const items = (data ?? []).slice(0, limit);
  if (!items.length) return null;
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["ingest"] });
    qc.invalidateQueries({ queryKey: ["tracks"] });
  };
  const finished = (data ?? []).some((i) =>
    ["done", "not_found", "failed", "rejected"].includes(i.status),
  );
  return (
    <div className="mt-3">
      <div className="flex items-center justify-between pb-1 text-xs text-muted">
        <span>История поиска</span>
        {finished && (
          <button
            className="hover:text-fg hover:underline"
            onClick={() => api.ingestClearHistory().then(refresh)}
          >
            Очистить историю
          </button>
        )}
      </div>
      <div className="divide-y divide-surface-2 border-y border-surface-2">
        {items.map((it) => (
          <div key={it.id} className="flex h-10 items-center gap-3 text-sm">
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${it.status === "done" ? "bg-accent" : busy(it.status) ? "animate-pulse bg-muted" : it.status === "review" ? "bg-fg" : "bg-faint"}`}
            />
            <span className="min-w-0 flex-1 truncate">
              {it.canon_json
                ? `${it.canon_json.artists.join(", ")} — ${it.canon_json.title}`
                : it.query}
            </span>
            {it.replace_track_id && (
              <span className="text-xs text-faint">замена</span>
            )}
            <span
              className={`shrink-0 text-xs ${it.status === "failed" || it.status === "not_found" ? "text-danger" : "text-muted"}`}
              title={(it.reasons_json ?? []).join("; ") || it.error || ""}
            >
              {STATUS[it.status]}
              {it.score != null && !busy(it.status)
                ? ` · ${Math.round(it.score * 100)}%`
                : ""}
            </span>
            {it.status === "done" && it.track_id && byId.get(it.track_id) && (
              <button
                className="text-muted hover:text-fg"
                title="Прослушать добавленное"
                onClick={() =>
                  playContext([byId.get(it.track_id!)!], 0, {
                    source: "search",
                    id: null,
                    name: "Найдено",
                  })
                }
              >
                <IPlay size={14} />
              </button>
            )}
            {(it.status === "done" ||
              it.status === "not_found" ||
              it.status === "rejected") &&
              it.canon_json &&
              !it.replace_track_id && (
                <button
                  className="text-xs text-muted underline hover:text-fg"
                  title={
                    it.status === "done"
                      ? "Убрать добавленное и найти следующий вариант"
                      : "Поискать другие варианты"
                  }
                  onClick={() => api.ingestNext(it.id).then(refresh)}
                >
                  {it.status === "done"
                    ? "не тот — искать дальше"
                    : "искать дальше"}
                </button>
              )}
            {it.status === "failed" && (
              <button
                className="text-xs text-muted underline hover:text-fg"
                onClick={() => api.ingestRetry(it.id).then(refresh)}
              >
                ещё раз
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

const PV_KEY = "hearth.previewVolume";

/** Volume of the 30-second snippets: separate from the main one, remembered. */
function usePreviewVolume(): [number, (v: number) => void] {
  const [v, setV] = useState(() => {
    try {
      const n = Number(localStorage.getItem(PV_KEY));
      return localStorage.getItem(PV_KEY) !== null && n >= 0 && n <= 1 ? n : 0.7;
    } catch {
      return 0.7;
    }
  });
  const set = (n: number) => {
    setV(n);
    try {
      localStorage.setItem(PV_KEY, String(n));
    } catch {
      /* ignore */
    }
  };
  return [v, set];
}

/** «Какой это трек?»: songs share titles, so a text query is resolved by the user, not guessed. */
export function SongPicker({
  query,
  onPick,
  onCancel,
}: {
  query: string;
  onPick: (o: SongOption | null) => void;
  onCancel: () => void;
}) {
  const { data, isLoading, error } = useQuery({
    queryKey: ["options", query],
    queryFn: () => api.ingestOptions(query),
    staleTime: 300_000,
  });
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const [vol, setVol] = usePreviewVolume();
  const listen = (o: SongOption) => {
    const a = audio.current;
    if (!a || !o.preview) return;
    a.volume = vol;
    if (playing === o.deezer_id) {
      a.pause();
      return;
    }
    a.src = o.preview;
    void a.play();
    setPlaying(o.deezer_id);
  };
  return (
    <div className="mt-4 rounded-md bg-surface-2 p-4">
      <audio
        ref={audio}
        onEnded={() => setPlaying(null)}
        onPause={() => setPlaying(null)}
      />
      <div className="flex items-center justify-between gap-4">
        <div className="text-sm font-medium">Какой это трек?</div>
        <div className="flex items-center gap-4">
          <label className="flex items-center gap-2 text-xs text-muted" title="Громкость 30-секундных отрывков (отдельно от основной)">
            <IVolume size={16} level={vol} />
            Громкость предпрослушивания
            <input
              type="range"
              className="slider w-24"
              min={0}
              max={1}
              step={0.01}
              value={vol}
              style={{ "--pct": `${vol * 100}%` } as React.CSSProperties}
              onChange={(e) => {
                setVol(+e.target.value);
                if (audio.current) audio.current.volume = +e.target.value;
              }}
            />
          </label>
          <button className="text-xs text-muted hover:text-fg" onClick={onCancel}>
            Отмена
          </button>
        </div>
      </div>
      {isLoading && (
        <div className="mt-3 text-sm text-muted">Ищу варианты…</div>
      )}
      {error && (
        <div className="mt-3 text-sm text-danger">
          Deezer недоступен. Можно искать прямо по тексту запроса.
        </div>
      )}
      <div className="mt-2 space-y-1">
        {(data ?? []).map((o) => (
          <div
            key={o.deezer_id ?? o.title}
            className="flex items-center gap-3 rounded-sm px-1 py-1 hover:bg-surface-3"
          >
            <button
              onClick={() => listen(o)}
              disabled={!o.preview}
              className="relative h-11 w-11 shrink-0 overflow-hidden rounded-[3px] bg-surface-3 disabled:cursor-default"
              title={o.preview ? "Отрывок 30 с" : "Отрывка нет"}
            >
              {o.cover_url && (
                <img
                  src={o.cover_url.replace("1000x1000", "120x120")}
                  alt=""
                  className="h-full w-full object-cover"
                />
              )}
              {o.preview && (
                <span className="absolute inset-0 flex items-center justify-center bg-black/35 text-white opacity-0 hover:opacity-100">
                  {playing === o.deezer_id ? (
                    <IPause size={16} />
                  ) : (
                    <IPlay size={16} />
                  )}
                </span>
              )}
            </button>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 truncate text-sm font-medium">
                <span className="truncate">{o.title}</span>
                {o.explicit && (
                  <span className="shrink-0 rounded-[3px] border border-faint px-[3px] text-[9px] leading-[13px] text-muted">
                    E
                  </span>
                )}
                {o.in_library && (
                  <span className="shrink-0 text-[10px] text-accent">
                    уже в библиотеке
                  </span>
                )}
              </div>
              <div className="truncate text-xs text-muted">
                {o.artists.join(", ")}
                {o.album ? ` · ${o.album}` : ""}
                {o.year ? ` · ${o.year}` : ""}
              </div>
            </div>
            <span className="shrink-0 text-xs tabular-nums text-faint">
              {fmtTime(o.duration_ms)}
            </span>
            <button
              onClick={() => {
                audio.current?.pause();
                onPick(o);
              }}
              className="shrink-0 rounded-full bg-accent px-3 py-1 text-xs font-semibold text-accent-fg"
            >
              Этот
            </button>
          </div>
        ))}
      </div>
      {!isLoading && (
        <button
          className="mt-2 text-xs text-muted underline hover:text-fg"
          onClick={() => onPick(null)}
        >
          {data?.length
            ? "Нет нужного — искать прямо по тексту запроса"
            : "Вариантов нет — искать по тексту запроса"}
        </button>
      )}
    </div>
  );
}

function Preview({ id }: { id: string }) {
  const ref = useRef<HTMLAudioElement>(null);
  const [on, setOn] = useState(false);
  return (
    <>
      <audio
        ref={ref}
        src={`${CORE}/ingest/${id}/audio`}
        preload="none"
        onEnded={() => setOn(false)}
        onPause={() => setOn(false)}
        onPlay={() => setOn(true)}
      />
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
                <div className="text-[11px] uppercase tracking-[0.1em] text-faint">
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
                    <div className="text-[11px] uppercase tracking-[0.1em] text-faint">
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
