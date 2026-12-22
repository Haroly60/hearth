import { useEffect, useState } from "react";
import { CreditTitle, useCredits } from "./CreditTitle";
import { useShallow } from "zustand/react/shallow";

import { openComplaint, useComplaints } from "../lib/complaint";
import { useFlow, waveAfterCurrent } from "../lib/flow";
import { useFlowNote } from "../lib/flownote";
import { fmtTime, qualityLabel } from "../lib/format";
import { useOpt, useZone } from "../lib/layout";
import { api, type Track } from "../lib/api";
import { useNav, useUI } from "../lib/nav";
import { useAddFromFlow, useLike, useTracks } from "../lib/queries";
import { usePendingListen } from "../lib/listen";
import { togglePlay, usePreview } from "../lib/preview";
import { usePlayer } from "../player/store";
import { useMenu } from "./ContextMenu";
import { Cover } from "./Cover";
import { IAlert, IDisk, IHeart, IMic, INext, IPause, IPlay, IPrev, IQueue, IRepeat, IShuffle, IVolume, IWave } from "./icons";
import { Slider } from "./Slider";
const NO_TRACK = { title: "", artists: [] as string[] };

function Seek() {
  // the bar belongs to what is shown on the left: a snippet, a track still loading (nothing to seek), the player's
  const snippet = usePreview((s) => s.item !== null);
  const pending = usePendingListen() !== null && !snippet;
  const pvPos = usePreview((s) => s.posMs);
  const pvDur = usePreview((s) => s.durMs);
  const ownPos = usePlayer((s) => s.positionMs);
  const ownDur = usePlayer((s) => s.durationMs);
  const pos = snippet ? pvPos : pending ? 0 : ownPos;
  const dur = snippet ? pvDur : pending ? 0 : ownDur;
  const seek = (ms: number) => (snippet ? usePreview.getState().seek(ms) : usePlayer.getState().seek(ms));
  const [drag, setDrag] = useState<number | null>(null);
  const shown = drag ?? pos;
  return (
    <div
      className={`flex w-full items-center gap-2 text-xs tabular-nums text-muted ${pending ? "pointer-events-none opacity-40" : ""}`}
      aria-disabled={pending}
    >
      <span className="w-10 text-right">{fmtTime(shown)}</span>
      <Slider
        className="flex-1"
        min={0}
        max={dur || 1}
        step={100}
        value={shown}
        onChange={setDrag}
        onCommit={() => {
          if (drag !== null) seek(drag);
          setDrag(null);
        }}
      />
      <span className="w-10">{fmtTime(dur)}</span>
    </div>
  );
}

export function PlayerBar() {
  const t = usePlayer((s) => s.queue[s.index] ?? null);
  const c = useCredits(t ?? NO_TRACK);
  // only what the bar shows: the whole store would re-render it on every position tick (~7 % of a core, 2026-12-04)
  const p = usePlayer(
    useShallow((s) => ({
      context: s.context,
      muted: s.muted,
      playing: s.playing,
      repeat: s.repeat,
      settings: s.settings,
      shuffle: s.shuffle,
      volume: s.volume,
      cycleRepeat: s.cycleRepeat,
      next: s.next,
      prev: s.prev,
      setShuffle: s.setShuffle,
      setVolume: s.setVolume,
      toggleMute: s.toggleMute,
    })),
  );
  const addFromFlow = useAddFromFlow();
  const like = useLike();
  const go = useNav((s) => s.go);
  const ui = useUI();
  const right = useZone("player");
  const showMenu = useMenu((s) => s.show);
  const waveLoading = useFlow((s) => s.loading);
  // on «Поток» itself the picture says it
  const onFlow = useNav((s) => s.route.page === "flow");
  const flowNote = useFlowNote();
  const note = onFlow ? null : flowNote;
  const seekPct = useOpt<number>("window", "seek", "width");
  const addAt = useOpt<string>("window", "track", "add");
  const coverOpens = useOpt<string>("window", "track", "cover");
  const openNp = () => {
    if (ui.nowPlaying && (coverOpens === "last" || ui.npMode === coverOpens)) ui.setNowPlaying(false);
    else if (coverOpens === "last") ui.setNowPlaying(true);
    else ui.setNpMode(coverOpens as "viz" | "lyrics");
  };
  useJoinedLibrary();
  const complaint = useComplaints().data?.find((c) => c.track_id === t?.id && c.status === "searching");
  // a track of «Поток» that is not in the library yet
  const addNew = t?.preview ? (
    <div className={`flex shrink-0 text-xs font-semibold uppercase tracking-wide ${addAt === "beside" ? "ml-1 flex-col items-start gap-0.5" : "items-center gap-1.5"}`}>
      <span className="hidden text-accent @min-[300px]:inline" title="Трек из «Потока», ещё не в библиотеке">новое</span>
      <button
        onClick={() => addFromFlow.mutate(t.id)}
        className={`whitespace-nowrap rounded-full ${addAt === "beside" ? "bg-accent px-2.5 py-0.5 normal-case tracking-normal text-accent-fg" : "border border-surface-3 px-1.5 leading-4 text-muted hover:border-accent hover:text-accent"}`}
        title="Добавить в библиотеку (♥ тоже добавляет)"
      >
        + <span className="hidden @min-[300px]:inline">в библиотеку</span>
        <span className="@min-[300px]:hidden">добавить</span>
      </button>
    </div>
  ) : null;
  const vol = p.muted ? 0 : p.volume;
  // only «is there one»: the preview's position ticks re-render RemoteNow alone, not the whole bar
  const hasPreview = usePreview((s) => s.item !== null);
  const pvPlaying = usePreview((s) => s.playing);
  const shownPlaying = hasPreview ? pvPlaying : p.playing;
  const hasPending = usePendingListen() !== null;
  const remote = hasPreview || hasPending ? <RemoteNow /> : null;
  const btn = "rounded-full p-2 text-muted transition hover:text-fg disabled:opacity-40";
  return (
    <div
      className="grid h-[84px] shrink-0 items-center gap-4 border-t border-surface-2 bg-bg px-4"
      style={{ gridTemplateColumns: `minmax(0,1fr) minmax(0,${(2 * seekPct) / (100 - seekPct)}fr) minmax(0,1fr)` }}
    >
      {/* now playing */}
      <div className="@container flex min-w-0 items-center gap-3" onContextMenu={(e) => t && !remote && showMenu(e, [t])}>
        {remote}
        {!t && !remote && note && <span className="truncate text-sm text-accent">{note}</span>}
        {t && !remote && (
          <>
            <button className="shrink-0" onClick={openNp} title="Сейчас играет (V)">
              <Cover hash={t.cover} size={128} px={56} />
            </button>
            <div className="min-w-0">
              <div className="flex min-w-0 items-baseline gap-1.5">
                <button
                  className="block min-w-0 truncate text-sm text-fg title-link"
                  title={t.album ? `К альбому «${t.album}»` : undefined}
                  onClick={() => t.album_id && go({ page: "album", id: t.album_id })}
                >
                  <CreditTitle c={c} />
                </button>
                <SpeedFix rate={t.play_rate ?? t.play_tempo} pitchKept={!t.play_rate && !!t.play_tempo} />
              </div>
              {addAt === "under" && addNew}
              <div className={`truncate text-xs ${note ? "text-accent" : "text-muted"}`} title={note ?? undefined}>
                {note ?? c.artists.map((a, k) => (
                  <span key={a}>
                    {k > 0 && ", "}
                    <button className="hover:text-fg hover:underline" onClick={() => go({ page: "artist", name: a })}>
                      {a}
                    </button>
                  </span>
                ))}
              </div>
            </div>
            <button
              className={`ml-1 shrink-0 ${t.liked > 0 ? "text-accent" : "text-muted hover:text-fg"}`}
              onClick={() => like.mutate({ id: t.id, value: t.liked > 0 ? 0 : 1 })}
              title={t.liked > 0 ? "Убрать из любимых (L)" : "Добавить в любимые (L)"}
            >
              <IHeart size={18} filled={t.liked > 0} />
            </button>
            {addAt === "beside" && addNew}
            {(t.preview || complaint) && (
              <button
                onClick={() => !complaint && openComplaint(t)}
                className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs ${complaint ? "cursor-default text-accent" : "text-muted hover:text-fg"}`}
                title={complaint ? `Ищу другую версию${complaint.stage ? `: ${complaint.stage}` : ""}` : "Не та версия: цензура, обрезан, ускорен. Найти другую"}
              >
                {complaint ? <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-surface-3 border-t-accent" /> : <IAlert size={16} />}
                <span className="hidden @min-[400px]:inline">{complaint ? "ищу другую…" : "не та версия"}</span>
              </button>
            )}
          </>
        )}
      </div>

      {/* transport */}
      <div className="flex flex-col items-center gap-1">
        <div className="flex items-center gap-3">
          <button
            className={`${btn} relative ${p.shuffle ? "!text-accent" : ""}`}
            onClick={() => p.setShuffle(!p.shuffle)}
            title={p.shuffle ? `Перемешивание включено (S), ${p.settings.shuffleMode === "smart" ? "умное" : p.settings.shuffleMode === "favorites" ? "чаще любимые" : "обычное"}. Нажми, чтобы выключить` : "Перемешать (S)"}
          >
            <IShuffle size={18} />
            {p.shuffle && <OnDot />}
          </button>
          <button className={btn} onClick={p.prev} disabled={!t} title="Предыдущий трек (Ctrl+←)">
            <IPrev size={20} />
          </button>
          <button
            className="flex h-9 w-9 items-center justify-center rounded-full bg-fg text-bg transition hover:scale-105 disabled:opacity-40"
            onClick={togglePlay}
            disabled={!t && !hasPreview}
            title={shownPlaying ? "Пауза (Пробел)" : "Играть (Пробел)"}
          >
            {shownPlaying ? <IPause size={18} /> : <IPlay size={18} />}
          </button>
          <button className={btn} onClick={p.next} disabled={!t} title="Следующий трек (Ctrl+→)">
            <INext size={20} />
          </button>
          <button
            className={`${btn} relative ${p.repeat !== "off" ? "!text-accent" : ""}`}
            onClick={p.cycleRepeat}
            title={p.repeat === "one" ? "Повторяется этот трек. Нажми, чтобы выключить повтор" : p.repeat === "all" ? "Повторяется вся очередь. Нажми, чтобы повторять только этот трек" : "Повторять очередь"}
          >
            <IRepeat size={18} />
            {p.repeat === "one" && <span className="absolute right-0.5 top-0.5 text-[9px] font-bold">1</span>}
            {p.repeat !== "off" && <OnDot />}
          </button>
        </div>
        <Seek />
      </div>

      {/* right */}
      <div className="@container flex items-center justify-end gap-2">
        {/* the order and the set: Настройки → «Расположение» → «Плеер» → «Кнопки справа» */}
        {right.map((w) => {
          switch (w.id) {
            case "quality":
              return t ? (
                <span key={w.id} className="mr-2 hidden shrink-0 whitespace-nowrap text-xs text-faint @min-[440px]:block">
                  {qualityLabel(t)}
                </span>
              ) : null;
            case "viz":
              return (
                <button
                  key={w.id}
                  className={`${btn} ${ui.nowPlaying && ui.npMode === "viz" ? "!text-accent" : ""}`}
                  onClick={() => (ui.nowPlaying && ui.npMode === "viz" ? ui.setNowPlaying(false) : ui.setNpMode("viz"))}
                  disabled={!t}
                  title={ui.nowPlaying && ui.npMode === "viz" ? "Свернуть визуализатор (V)" : "Визуализатор (V)"}
                >
                  <IDisk size={20} />
                </button>
              );
            case "lyrics":
              return (
                <button
                  key={w.id}
                  className={`${btn} ${ui.nowPlaying && ui.npMode === "lyrics" ? "!text-accent" : ""}`}
                  onClick={() => (ui.nowPlaying && ui.npMode === "lyrics" ? ui.setNowPlaying(false) : ui.setNpMode("lyrics"))}
                  disabled={!t}
                  title="Текст песни"
                >
                  <IMic size={18} />
                </button>
              );
            case "flow":
              return (
                <button
                  key={w.id}
                  className={`${btn} ${p.context?.source === "wave" ? "!text-accent" : ""}`}
                  onClick={waveAfterCurrent}
                  disabled={!t || waveLoading}
                  title={t && p.context?.id === `track:${t.id}` ? "Дальше поток по этому треку. Нажми ещё раз, чтобы отменить" : "Поток по этому треку: начнётся после него"}
                >
                  <IWave size={18} />
                </button>
              );
            case "volume":
              return (
                <span key={w.id} className="flex items-center gap-2">
                  <button className={btn} onClick={p.toggleMute} title={p.muted ? "Включить звук" : "Выключить звук"}>
                    <IVolume size={18} level={vol} />
                  </button>
                  <Slider
                    className="w-28 shrink-0"
                    value={vol}
                    title={`Громкость ${Math.round(vol * 100)} % (можно колёсиком мыши)`}
                    onChange={p.setVolume}
                    onWheel={(e) => p.setVolume(p.volume - Math.sign(e.deltaY) * 0.05)}
                  />
                </span>
              );
            case "queue":
              return (
                <button key={w.id} className={`${btn} ${ui.queueOpen ? "!text-accent" : ""}`} onClick={() => ui.setQueueOpen(!ui.queueOpen)} title={ui.queueOpen ? "Скрыть очередь (Q)" : "Очередь (Q)"}>
                  <IQueue size={18} />
                </button>
              );
          }
          return null;
        })}
      </div>
    </div>
  );
}

/** Something heard that is not a downloaded track: a 30 s preview, or a track of an album turned on «целиком»
 * that is still loading. Shown instead of the current track (the player itself has nothing yet / is paused). */
function RemoteNow() {
  const pv = usePreview((s) => s.item);
  const pvPlaying = usePreview((s) => s.playing);
  const pvPos = usePreview((s) => s.posMs);
  const pending = usePendingListen();
  const go = useNav((s) => s.go);
  const it = pv ?? pending;
  if (!it) return null;
  const img = it.cover ? (
    <img src={it.cover} alt="" className="h-14 w-14 shrink-0 rounded-[4px] object-cover" />
  ) : (
    <div className="h-14 w-14 shrink-0 rounded-[4px] bg-surface-2" />
  );
  return (
    <>
      {pv ? (
        <button className="group relative shrink-0" onClick={() => usePreview.getState().toggle(pv)} title={pvPlaying ? "Пауза" : "Играть отрывок"}>
          {img}
          <span className="absolute inset-0 flex items-center justify-center rounded-[4px] bg-black/40 text-white opacity-0 group-hover:opacity-100">
            {pvPlaying ? <IPause size={18} /> : <IPlay size={18} />}
          </span>
        </button>
      ) : (
        <button className="relative shrink-0" onClick={() => pending?.page && go(pending.page)} title="К альбому">
          {img}
          {pending?.status !== "failed" && pending?.status !== "offer" && (
            <span className="absolute inset-0 flex items-center justify-center rounded-[4px] bg-black/45">
              <span className="h-5 w-5 animate-spin rounded-full border-2 border-white/30 border-t-white" />
            </span>
          )}
        </button>
      )}
      <div className="min-w-0">
        <div className="truncate text-sm text-fg">{it.title}</div>
        <div className="flex min-w-0 items-center gap-1.5 whitespace-nowrap text-xs font-semibold uppercase tracking-wide text-accent">
          {pv
            ? `отрывок ${fmtTime(pvPos)}`
            : pending?.status === "failed"
              ? "reason" in pending && pending.reason?.startsWith("YouTube")
                ? <span className="truncate" title={pending.reason}>YouTube не отвечает, попробуй позже</span>
                : "reason" in pending && pending.reason?.includes("попробуй позже")
                  ? <span className="truncate" title={pending.reason}>источники не отвечают, попробуй позже</span>
                  : "не удалось загрузить"
              : pending?.status === "offer"
                ? "оригинал не нашёлся"
              : pending?.status === "not_found"
                ? "не найден, дальше"
                : pending && "stage" in pending && pending.stage
                  ? <span className="truncate" title={pending.stage}>{pending.stage}…</span> // what Core is doing (owner 2026-12-06)
                  : "загружается…"}
          {!pv && pending && "hurry" in pending && pending.hurry && (
            <button
              className="ml-1 rounded-full bg-accent px-2 py-0.5 text-[10px] normal-case tracking-normal text-accent-fg"
              onClick={() => void api.listenHurry(pending.deezerId)}
              title="Включить лучшую из найденных версий сейчас. Проверка на цензуру продолжится в фоне и заменит файл, если в нём заглушены слова"
            >
              Играть сейчас
            </button>
          )}
          {pv && (
            <button className="ml-1 text-muted hover:text-fg" onClick={() => usePreview.getState().stop()} title="Закрыть отрывок">
              ✕
            </button>
          )}
        </div>
        <div className="truncate text-xs text-muted">{it.artists.join(", ")}</div>
      </div>
    </>
  );
}

/** The file is a sped-up upload played slower (Core: ingest/speedcheck.py): said, so a changed length is no mystery.
 * pitchKept: it was sped up with the pitch kept, Core streams a stretched copy. */
function SpeedFix({ rate, pitchKept = false }: { rate?: number | null; pitchKept?: boolean }) {
  if (!rate || Math.abs(rate - 1) < 0.001) return null;
  const pct = (1 / rate - 1) * 100;
  const n = Math.abs(pct).toFixed(1).replace(".", ",");
  return (
    <span
      className="shrink-0 whitespace-nowrap rounded border border-surface-3 px-1 text-[10px] leading-4 text-muted"
      title={
        pitchKept
          ? `Эта версия была ${pct > 0 ? "ускорена" : "замедлена"} на ${n} %, тон оставили прежним. Играет с поправкой темпа: как в оригинале`
          : `Эта версия была ${pct > 0 ? "ускорена" : "замедлена"} на ${n} % вместе с тоном. Играет с поправкой: скорость и тон как в оригинале`
      }
    >
      <span className="hidden @min-[300px]:inline">скорость </span>
      {pct > 0 ? "−" : "+"}
      {n} %
    </span>
  );
}

/** «On» without relying on colour: the accent of a grey cover is close to the grey of an «off» button. */
function OnDot() {
  return <span className="pointer-events-none absolute bottom-0 left-1/2 h-1 w-1 -translate-x-1/2 rounded-full bg-accent" />;
}

/** A queued «Поток» / «Слушать целиком» track that joined the library some other way (its album added, a sync): the
 * queue still held the old copy and showed «+ в библиотеку» (owner 2026-12-18). The library list says what is in. */
function useJoinedLibrary() {
  const lib = useTracks().data;
  useEffect(() => {
    if (!lib) return;
    const have = new Set(lib.map((t) => t.id));
    const p = usePlayer.getState();
    for (const id of new Set(p.queue.filter((t) => t.preview && have.has(t.id)).map((t) => t.id))) p.patchTrack(id, { preview: false });
    // …and a track changed in the library meanwhile (its cover set, its album found — «Найти оригинал», renamed):
    // the queue's copy takes the new look, not only after the next start (owner 2026-12-22)
    const byId = new Map(lib.map((t) => [t.id, t]));
    const keys = ["cover", "album", "album_id", "album_artists", "title", "artists", "year", "palette", "yt"] as const;
    for (const q of new Map(p.queue.map((t) => [t.id, t])).values()) {
      const t = byId.get(q.id);
      if (!t) continue;
      const diff: Partial<Track> = {};
      for (const k of keys) if (JSON.stringify(q[k]) !== JSON.stringify(t[k])) Object.assign(diff, { [k]: t[k] });
      if (Object.keys(diff).length) p.patchTrack(q.id, diff);
    }
  }, [lib]);
}
