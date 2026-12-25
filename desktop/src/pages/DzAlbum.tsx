// An album from Deezer that may not be in the library (owner 2026-12-05: «вышел альбом — удостовериться, что не
// понравится, не скачивая»). Rows play 30 s Deezer previews at once (no download); «Слушать целиком» fetches the
// full tracks into the «Поток» cache one after another while they play (lib/listen.ts).
import { CreditTitle, useAlbumTitle, useCredits } from "../components/CreditTitle";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";

import { useMenu } from "../components/ContextMenu";
import { ReleaseArt } from "../components/ReleaseArt";
import { useToast } from "../lib/toast";
import { ICheck, IEye, IEyeOff, IHeadphones, IMore, IPause, IPlay, IPlus, IRefresh, ICloud } from "../components/icons";
import { api, type DzAlbum, type DzAlbumCard, type DzTrack } from "../lib/api";
import { fmtTime, plural } from "../lib/format";
import { silentSources } from "../lib/sources";
import { ctxId, useListen } from "../lib/listen";
import { useNav } from "../lib/nav";
import { usePreview } from "../lib/preview";
import { useAddFromFlow, useTracks } from "../lib/queries";
import { usePlayer } from "../player/store";

export function DzAlbumPage({ id, sc = false }: { id: number; sc?: boolean }) {
  const shownTitle = useAlbumTitle();
  const {
    data: raw,
    isLoading,
    error,
  } = useQuery({
    queryKey: ["dzalbum", id, sc],
    queryFn: () => (sc ? api.scAlbum(id) : api.dzAlbum(id)),
    // Deezer preview links expire after 15 min: an open page renews them
    staleTime: 300_000,
    refetchInterval: sc ? false : 600_000,
  });
  // everyone on each track (the tracklist names the main artist only): after the page is shown, only for the
  // tracks not in the library, cached by Core for 30 days (owner 2026-12-22)
  const unknown = sc ? [] : (raw?.tracks ?? []).filter((t) => !t.in_library && t.deezer_id).map((t) => t.deezer_id);
  const { data: credits } = useQuery({
    queryKey: ["dzcredits", id],
    queryFn: () => api.dzCredits(unknown),
    enabled: unknown.length > 0,
    staleTime: Infinity,
  });
  const album = useMemo(
    () =>
      raw && credits
        ? { ...raw, tracks: raw.tracks.map((t) => (credits[t.deezer_id]?.length ? { ...t, artists: credits[t.deezer_id] } : t)) }
        : raw,
    [raw, credits],
  );
  const go = useNav((s) => s.go);
  const listen = useListen();
  const ctx = usePlayer((s) => s.context);
  const current = usePlayer((s) => s.queue[s.index]?.id ?? null);
  const playing = usePlayer((s) => s.playing);
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const keepFound = useAddFromFlow();
  const { data: libTracks } = useTracks();
  // ingest ids of «Добавить альбом» on this page (per album, kept across restarts: «Удалить» undoes only them)
  const key = `${sc ? "sc" : "dz"}:${id}`;
  const [sent, setSent] = useState<string[]>(() => sentFor(key));
  // track → its latest ingest id: the counter counts tracks, not requests (owner 2026-12-05: «Добавляется»
  // grew past the album's length after «скачать» + «Добавить альбом» / a second «Добавить недостающие»)
  const [byTrack, setByTrack] = useState<Record<string, string>>(() => byTrackFor(key));
  // «найти заново» on a library track (owner 2026-12-05): deezer id → its replace item; not part of `sent`
  // («Удалить» must not take tracks that were in the library before)
  const [redo, setRedo] = useState<Record<number, string>>({});
  const watched = [...sent, ...Object.values(redo)];
  const { data: items } = useQuery({
    queryKey: ["ingest"],
    queryFn: api.ingestList,
    enabled: watched.length > 0,
    staleTime: 30_000,
    // /ws brings each change; polled (a fallback) only while something of ours is still being fetched
    refetchInterval: (q) => ((q.state.data ?? []).some((it) => watched.includes(it.id) && ACTIVE.includes(it.status)) ? 15_000 : false),
  });
  const mineItems = (items ?? []).filter((it) => sent.includes(it.id));
  const latestIds = new Set(Object.values(byTrack));
  const latest = (items ?? []).filter((it) => latestIds.has(it.id));
  const running = latest.filter((it) => ACTIVE.includes(it.status)).length;
  const finished = latest.length - running;
  useEffect(() => {
    if (!finished) return; // a track came in: the album's «in library» marks change
    void qc.invalidateQueries({ queryKey: ["dzalbum", id] });
    void qc.invalidateQueries({ queryKey: ["tracks"] });
  }, [finished, id, qc]);
  const pv = usePreviewAudio(album);
  if (isLoading) return <p className="px-6 pt-6 text-sm text-muted">Загружаю альбом…</p>;
  if (error || !album) return <p className="px-6 pt-6 text-sm text-danger">{sc ? "SoundCloud" : "Deezer"} недоступен или альбома нет.</p>;
  const mine = ctx?.source === "listen" && ctx.id === ctxId(album);
  const full = (from = 0) => {
    pv.stop();
    listen.start(album, from);
  };
  const itemOf = (t: DzTrack) => {
    const iid = byTrack[String(t.deezer_id)];
    return iid ? (items ?? []).find((it) => it.id === iid) : undefined;
  };
  // already on its way: not asked again (a second click would only queue the same search twice)
  const pending = (t: DzTrack) => {
    const iid = byTrack[String(t.deezer_id)];
    if (!iid) return false;
    const it = itemOf(t);
    return it === undefined ? !items : ACTIVE.includes(it.status);
  };
  const record = (pairs: [number, string][]) => {
    if (!pairs.length) return;
    const allSent = [...sent, ...pairs.map(([, i]) => i)];
    const map = { ...byTrack };
    for (const [d, i] of pairs) map[String(d)] = i;
    saveSent(key, allSent, map);
    setSent(allSent);
    setByTrack(map);
    void qc.invalidateQueries({ queryKey: ["ingest"] });
  };
  // heard in «Поток»: the file is here already, this very one joins the library, nothing is looked for (owner 2026-12-25)
  const keep = async (list: DzTrack[]) => {
    const here = list.filter((t) => !t.in_library && t.track?.preview);
    for (const t of here) await keepFound.mutateAsync(t.track!.id).catch(() => {}); // it says itself what went wrong
    if (here.length) void qc.invalidateQueries({ queryKey: ["dzalbum", id] });
    return here;
  };
  /** `only`: «Искать снова» — the ones that were not found */
  const addAll = async (only?: DzTrack[]) => {
    setAdding(true);
    try {
      const kept = await keep(only ?? album.tracks);
      const want = (only ?? album.tracks).filter((t) => !t.in_library && !pending(t) && !kept.includes(t));
      const pairs: [number, string][] = [];
      const askedAt = Date.now();
      if (sc) {
        const res = await api.scAdd(
          album.deezer_id,
          want.map((t) => t.deezer_id),
        );
        for (const r of res) pairs.push([r.sc_id, r.id]);
      } else
        for (const t of want)
          pairs.push([t.deezer_id, (await api.ingest(`${t.artists.join(", ")} - ${t.title}`, String(t.deezer_id), askedAt, "album")).id]);
      record(pairs);
    } catch {
      notStarted(() => void addAll(only));
    } finally {
      setAdding(false);
    }
  };
  // «Скачать» one track (owner 2026-12-05): the same search as «Добавить альбом», counted with it for «Удалить»
  const one = async (t: DzTrack) => {
    if (pending(t) || (await keep([t])).length) return;
    try {
      const iid = sc
        ? (await api.scAdd(album.deezer_id, [t.deezer_id]))[0]?.id
        : (await api.ingest(`${t.artists.join(", ")} - ${t.title}`, String(t.deezer_id), undefined, "album")).id;
      if (iid) record([[t.deezer_id, iid]]);
    } catch {
      notStarted(() => void one(t));
    }
  };
  const research = async (t: DzTrack) => {
    if (!t.track_id) return;
    try {
      const { id: iid } = await api.replaceVersion(t.track_id);
      setRedo((m) => ({ ...m, [t.deezer_id]: iid }));
    } catch {
      return notStarted(() => void research(t));
    }
    void qc.invalidateQueries({ queryKey: ["ingest"] });
  };
  const redoStatus = (t: DzTrack) => {
    const iid = redo[t.deezer_id];
    if (!iid) return undefined;
    const st = (items ?? []).find((it) => it.id === iid)?.status ?? "queued";
    return ACTIVE.includes(st) ? "researching" : st === "done" ? "researched" : st === "review" ? "research_review" : "research_none";
  };
  const LOST = ["not_found", "failed"];
  const ownStatus = (t: DzTrack) => {
    if (!byTrack[String(t.deezer_id)] || t.in_library) return undefined;
    const st = itemOf(t)?.status ?? "queued";
    return LOST.includes(st) && t.track ? undefined : st; // not found once, but «Поток» has it: it may be playing right now
  };
  // only what «Добавить альбом» brought in: tracks that were in the library before stay (imported from files)
  const addedHere = new Set(mineItems.filter((it) => it.status === "done" && it.track_id).map((it) => it.track_id!));
  const owned = album.tracks.filter((t) => t.in_library && t.track_id && addedHere.has(t.track_id)).map((t) => t.track_id!);
  const remove = async () => {
    if (
      !confirm(
        `Удалить из библиотеки ${owned.length} ${plural(owned.length, "трек", "трека", "треков")}, добавленных из альбома «${album.title}», с этого и других устройств? 30 дней их можно будет вернуть: Библиотека → Удалённые.`,
      )
    )
      return;
    await api.removeTracks(owned);
    saveSent(key, [], {});
    setSent([]);
    setByTrack({});
    for (const k of ["dzalbum", "tracks", "albums", "favorites", "playlists", "trash"]) void qc.invalidateQueries({ queryKey: [k] });
  };
  const missing = album.tracks.filter((t) => !t.in_library).length;
  const lost = album.tracks.filter((t) => LOST.includes(ownStatus(t) ?? ""));
  const down = latest.map((it) => (ACTIVE.includes(it.status) || it.status === "done" ? null : silentSources(it.reasons_json?.join("; ")))).find(Boolean);
  const year = album.release_date?.slice(0, 4);
  return (
    <div className="pb-10">
      <div className="flex items-end gap-6 border-b border-surface-2 px-6 pb-6 pt-4 @max-[700px]:gap-4 @max-[700px]:px-4">
        <div className="w-44 shrink-0 @max-[700px]:w-24">
          <ReleaseArt a={album} big />
        </div>
        <div className="min-w-0">
          <div className="text-xs text-muted">
            {kindOf(album)}
            {sc ? " на SoundCloud" : ""} ·{" "}
            {!album.in_library_count ? "не в библиотеке" : album.in_library_count >= album.tracks.length ? "в библиотеке" : "частично в библиотеке"}
            {sc && album.url && (
              <a className="ml-2 underline hover:text-fg" href={album.url} target="_blank" rel="noreferrer">
                открыть на сайте
              </a>
            )}
          </div>
          <h1 className="font-display mt-1 truncate text-4xl font-bold @max-[700px]:text-2xl">{shownTitle(album.title)}</h1>
          <div className="mt-2 text-sm text-muted">
            {album.artists.map((a, k) => (
              <span key={a}>
                {k > 0 && ", "}
                <button className="hover:text-fg hover:underline" onClick={() => go({ page: "artist", name: a })} onContextMenu={(e) => useMenu.getState().showArtist(e, a)}>
                  {a}
                </button>
              </span>
            ))}
            {[year, album.genres[0], `${album.tracks.length} ${plural(album.tracks.length, "трек", "трека", "треков")}`]
              .filter(Boolean)
              .map((x) => ` · ${x}`)
              .join("")}
            {album.in_library_count ? ` · в библиотеке ${album.in_library_count}` : ""}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-4 px-6 py-4 @max-[700px]:px-4">
        <button
          onClick={() => (mine ? usePlayer.getState().toggle() : full())}
          className="flex h-11 items-center gap-2 rounded-full bg-accent px-5 text-sm font-medium text-accent-fg hover:scale-[1.03]"
          title="Полные треки: качаются по очереди, пока играют (≈5 МБ на трек), в библиотеку не попадают"
        >
          {mine && playing ? <IPause size={18} /> : <IPlay size={18} />}
          Слушать целиком
        </button>
        {running > 0 ? (
          <span
            className="flex items-center gap-2 rounded-full border border-surface-3 px-3.5 py-1.5 text-sm text-muted"
            title="Ищется и скачивается в фоне; можно уйти со страницы"
          >
            <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-surface-3 border-t-accent" />
            Добавляется {finished}/{latest.length}
          </span>
        ) : (
          missing > 0 && (
            <button
              disabled={adding}
              onClick={() => void addAll()}
              className="flex items-center gap-2 rounded-full border border-surface-3 px-3.5 py-1.5 text-sm text-muted hover:border-accent hover:text-fg disabled:opacity-50"
              title="Найти и добавить все треки альбома в библиотеку"
            >
              <IPlus size={16} />
              {adding ? "Ставлю в очередь…" : missing === album.tracks.length ? "Добавить альбом" : `Добавить недостающие (${missing})`}
            </button>
          )
        )}
        {owned.length > 0 && running === 0 && (
          <button
            onClick={() => void remove()}
            className="rounded-full border border-surface-3 px-3.5 py-1.5 text-sm text-muted hover:border-danger hover:text-danger"
            title="Если добавили случайно: убрать треки этого альбома из библиотеки"
          >
            {owned.length === album.tracks.length ? "Удалить из библиотеки" : `Удалить добавленное (${owned.length})`}
          </button>
        )}
        {/* before the words: they come and go, the button must not move (owner 2026-12-25) */}
        <button className="rounded-full p-2 text-muted hover:text-fg" onClick={(e) => showRelease(e, album)} title="Ещё: играть следующим, в конец очереди">
          <IMore size={20} />
        </button>
        {running === 0 && (lost.length > 0 || latest.some((it) => it.status === "review")) && (
          <span className="flex items-center gap-2 text-xs text-muted">
            {lost.length > 0
              ? `не нашлось: ${lost.length} ${plural(lost.length, "трек", "трека", "треков")}${down ? ` (${down})` : ""}`
              : "часть треков ждёт в «Проверить»"}
            {lost.length > 0 && (
              <button data-again-all disabled={adding} onClick={() => void addAll(lost)} className="rounded-full px-2.5 py-1 font-semibold text-accent hover:bg-fg/10 disabled:opacity-50">
                Искать снова
              </button>
            )}
          </span>
        )}
        <div className="flex-1" />
      </div>
      {album.altered && (
        <div className="mx-6 mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md bg-surface-2 px-4 py-2.5 text-sm @max-[700px]:mx-4">
          <span>Здесь треки в среднем {tempoText(album.altered.pct)}, чем в оригинальном альбоме.</span>
          <button
            className="text-accent hover:underline"
            onClick={() => go({ page: "dzalbum", id: album.altered!.deezer_id, title: album.altered!.title })}
          >
            Открыть оригинал
          </button>
        </div>
      )}
      <div className="px-4">
        {album.tracks.map((t, i) => (
          <Row
            key={t.deezer_id}
            t={t}
            previewing={pv.playing === t.deezer_id}
            onPreview={() => (sc ? full(i) : pv.toggle(t))}
            onFull={() => full(i)}
            state={
              redoStatus(t) ??
              ownStatus(t) ??
              (mine || (listen.album && ctxId(listen.album) === ctxId(album)) ? listen.state[t.deezer_id]?.status : undefined)
            }
            onDownload={t.in_library ? undefined : () => void one(t)}
            // the way it was asked for: added → searched again, turned on → turned on again, without the pause after a failure
            onAgain={ownStatus(t) ? () => void one(t) : () => (pv.stop(), listen.start(album, i, false, true))}
            onResearch={t.in_library && t.track_id ? () => void research(t) : undefined}
            onMenu={(e) => {
              const lt = t.in_library && t.track_id ? libTracks?.find((x) => x.id === t.track_id) : undefined;
              if (lt) useMenu.getState().show(e, [lt]); // a library track: play, playlists, delete…
            }}
            reason={listen.state[t.deezer_id]?.reason ?? itemOf(t)?.reasons_json?.join("; ")}
            sc={sc}
            current={!!t.track_id && t.track_id === current}
          />
        ))}
      </div>
      <p className="px-6 pt-4 text-xs text-faint">
        {sc
          ? "Клик по треку — слушать полностью с этого места (трек качается за пару секунд). ♥ во время прослушивания добавляет трек в библиотеку."
          : "Клик по треку — слушать полностью с этого места. «Отрывок» — 30 секунд из Deezer без загрузки. ♥ во время прослушивания добавляет трек в библиотеку."}
      </p>
    </div>
  );
}

function Row({
  t,
  previewing,
  onPreview,
  onFull,
  state,
  current,
  sc,
  reason,
  onDownload,
  onAgain,
  onResearch,
  onMenu,
}: {
  t: DzTrack;
  previewing: boolean;
  onPreview: () => void;
  onFull: () => void;
  state?: string;
  current: boolean;
  sc?: boolean;
  /** why it was not found */
  reason?: string | null;
  onDownload?: () => void;
  onAgain?: () => void;
  onResearch?: () => void;
  onMenu?: (e: React.MouseEvent) => void;
}) {
  const c = useCredits({ title: t.title, artists: t.artists, isrc: sc ? null : "store" }); // a store tracklist is a catalog
  const busy = state === "queued" || state === "resolving" || state === "searching" || state === "downloading" || state === "researching";
  const lost = state === "not_found" || state === "failed";
  const label =
    state === "researching"
      ? "ищу другую версию…"
      : state === "researched"
        ? "версия заменена"
        : state === "research_review"
          ? "нашёл, ждёт в «Проверить»"
          : state === "research_none"
            ? "другой не нашлось"
        : state === "queued" || state === "resolving" || state === "searching" || state === "downloading"
          ? "загружается…"
          : state === "not_found"
            ? (silentSources(reason) ?? "не найден")
            : state === "failed"
              ? "поиск сорвался"
            : state === "offer"
              ? "другая версия"
              : null;
  return (
    // one click on the row / ▶ = the full track from here (owner 2026-12-05); the 30 s snippet has its own button
    <div
      onClick={(e) => {
        if ((e.target as HTMLElement).closest("button")) return;
        onFull();
      }}
      onContextMenu={onMenu}
      className={`group grid cursor-default grid-cols-[2.5rem_minmax(0,1fr)_auto_auto_3.5rem] items-center gap-3 rounded-[4px] px-2 py-1.5 hover:bg-surface-2 ${current ? "text-accent" : ""}`}
    >
      <button
        onClick={onFull}
        className="flex h-8 w-8 items-center justify-center rounded-full text-muted hover:bg-surface-3 hover:text-fg"
        title="Слушать полностью с этого трека"
      >
        <span className="text-sm group-hover:hidden">{t.position}</span>
        <IPlay size={14} className="hidden group-hover:block" />
      </button>
      <div className="min-w-0">
        <div className="truncate text-sm">
          <CreditTitle c={c} />
          {t.explicit && <span className="ml-1.5 rounded-[2px] bg-surface-3 px-1 text-[9px] font-semibold text-muted">E</span>}
        </div>
        <div className="truncate text-xs text-muted">{c.artists.join(", ")}</div>
      </div>
      {!sc && t.preview ? (
        // the cell stays in the grid when the pill is hidden (display:none would shift the columns after it)
        <span>
          <button
            onClick={onPreview}
            className={`items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition ${
              previewing
                ? "flex border-accent bg-accent/15 text-fg"
                : "hidden border-surface-3 text-muted hover:border-fg/40 hover:text-fg group-hover:flex"
            }`}
            title="Послушать 30 секунд, не загружая трек"
          >
            {previewing ? <IPause size={12} /> : <IHeadphones size={12} />}
            {previewing ? "стоп" : "отрывок"}
          </button>
        </span>
      ) : (
        <span />
      )}
      <div className="flex items-center gap-2 text-xs text-muted">
        {onDownload && !busy && !lost && (
          <button
            onClick={onDownload}
            className="hidden items-center gap-1.5 rounded-full border border-surface-3 px-2.5 py-1 text-xs text-muted transition hover:border-fg/40 hover:text-fg group-hover:flex"
            title="Добавить трек в библиотеку (ищется оригинал без цензуры)"
          >
            <IPlus size={12} />
            добавить
          </button>
        )}
        {onResearch && !busy && (
          <button
            onClick={onResearch}
            className="hidden h-7 w-7 items-center justify-center rounded-full border border-surface-3 text-muted transition hover:border-fg/40 hover:text-fg group-hover:flex"
            title="Найти другую версию: если трек не тот, с цензурой или плохо звучит. Лайки, статистика и плейлисты останутся"
            aria-label="Найти другую версию"
          >
            <IRefresh size={14} />
          </button>
        )}
        {(label && <span className={state === "offer" ? "whitespace-nowrap group-hover:hidden" : ""} title={state === "not_found" || state === "offer" ? (reason ?? undefined) : undefined}>{label}</span>) ??
          (t.in_library ? (
            // hidden under the hover buttons: the title keeps its room in a narrow window
            <span className={`flex items-center gap-1 ${onResearch ? "group-hover:hidden" : ""}`} title="Есть в библиотеке">
              <ICheck size={14} /> в библиотеке
            </span>
          ) : null)}
        {lost && !t.in_library && (
          <button onClick={onAgain} className="whitespace-nowrap rounded-full px-2 py-1 font-semibold text-accent hover:bg-fg/10" title="Поискать этот трек ещё раз">
            искать снова
          </button>
        )}
      </div>
      <div className="text-right text-xs tabular-nums text-muted">{fmtTime(t.duration_ms)}</div>
    </div>
  );
}

const notStarted = (again: () => void) =>
  useToast.getState().show({ text: "Не получилось начать поиск", action: { label: "Повторить", run: again } });

const ACTIVE = ["queued", "resolving", "searching", "downloading"];

/** «Добавить альбом» per album page: its ingest ids (localStorage, small: a few albums × ~15 ids). */
const SENT_KEY = "hearth.albumAdds";
function loadSent(): Record<string, string[]> {
  try {
    return JSON.parse(localStorage.getItem(SENT_KEY) ?? "{}") as Record<string, string[]>;
  } catch {
    return {};
  }
}
const sentFor = (key: string) => loadSent()[key] ?? [];
/** per album: track id (Deezer / SoundCloud) → its latest ingest id */
const BY_TRACK_KEY = "hearth.albumAddsByTrack";
function loadByTrack(): Record<string, Record<string, string>> {
  try {
    return JSON.parse(localStorage.getItem(BY_TRACK_KEY) ?? "{}") as Record<string, Record<string, string>>;
  } catch {
    return {};
  }
}
const byTrackFor = (key: string) => loadByTrack()[key] ?? {};
function saveSent(key: string, ids: string[], byTrack: Record<string, string>) {
  const keep = <T,>(all: Record<string, T>, v: T, empty: boolean) => {
    if (!empty) all[key] = v;
    else delete all[key];
    const keys = Object.keys(all);
    for (const k of keys.slice(0, Math.max(0, keys.length - 50))) delete all[k]; // the 50 latest albums
    return all;
  };
  localStorage.setItem(SENT_KEY, JSON.stringify(keep(loadSent(), ids, !ids.length)));
  localStorage.setItem(BY_TRACK_KEY, JSON.stringify(keep(loadByTrack(), byTrack, !Object.keys(byTrack).length)));
}

/** The 30 s previews go through the global preview player (lib/preview.ts): the player bar shows them. */
function usePreviewAudio(album: DzAlbum | undefined) {
  const item = usePreview((s) => s.item);
  const on = usePreview((s) => s.playing);
  const toggle = (t: DzTrack) => {
    if (!t.preview) return;
    usePreview
      .getState()
      .toggle({ key: t.deezer_id, url: t.preview, title: t.title, artists: t.artists, cover: album?.cover_small ?? album?.cover ?? null });
  };
  return { playing: on && item ? item.key : null, toggle, stop: usePreview.getState().stop };
}

/** A Deezer album card (picture by URL, not a library cover hash). */
/** «быстрее на 6%» — a set that does not play at the original speed */
const tempoText = (pct: number) => `${pct > 0 ? "быстрее" : "медленнее"} на ${Math.abs(pct)}%`;

/** `noBadge`: in a list that is all SoundCloud (its heading says so) the «SC» mark on each cover is not repeated */
export function DzCard({ a, sub, noBadge }: { a: DzAlbumCard; sub?: string; noBadge?: boolean }) {
  const shownTitle = useAlbumTitle();
  const go = useNav((s) => s.go);
  const qc = useQueryClient();
  const sc = a.source === "soundcloud";
  const id = `${sc ? "sc" : "dz"}:${a.deezer_id}`;
  const on = usePlayer((s) => s.context?.source === "listen" && s.context.id === id);
  const playing = usePlayer((s) => s.playing);
  const [opening, setOpening] = useState(false);
  const loading = useListen((L) => !!L.album && ctxId(L.album) === id && L.done === 0) || opening;
  // ▶ on the cover (owner 2026-12-05): «Слушать целиком» right from the row, without opening the album
  const play = async () => {
    if (on) return usePlayer.getState().toggle();
    setOpening(true);
    try {
      const album = await qc.fetchQuery({
        queryKey: ["dzalbum", a.deezer_id, sc],
        queryFn: () => (sc ? api.scAlbum(a.deezer_id) : api.dzAlbum(a.deezer_id)),
        staleTime: 300_000,
      });
      usePreview.getState().stop();
      useListen.getState().start(album, 0);
    } finally {
      setOpening(false);
    }
  };
  return (
    <div
      onClick={() => go({ page: "dzalbum", id: a.deezer_id, title: a.title, sc: a.source === "soundcloud" })}
      onContextMenu={(e) => showRelease(e, a)}
      className="group min-w-0 cursor-pointer"
    >
      <div className="relative mb-2">
        <ReleaseArt a={a} />
        <button
          onClick={(e) => {
            e.stopPropagation();
            void play();
          }}
          className={`absolute bottom-2 right-2 flex h-10 w-10 items-center justify-center rounded-full bg-accent text-accent-fg shadow transition-opacity ${
            on || loading ? "opacity-100" : "opacity-0 group-hover:opacity-100"
          }`}
          title={on && playing ? "Пауза" : "Слушать целиком, не добавляя в библиотеку · правый клик: следующим или в конец очереди"}
        >
          {loading ? (
            <span className="h-4 w-4 animate-spin rounded-full border-2 border-accent-fg/30 border-t-accent-fg" />
          ) : on && playing ? (
            <IPause size={18} />
          ) : (
            <IPlay size={18} />
          )}
        </button>
        {!sc && !a.in_library && (
          // «не этого исполнителя» (owner 2026-12-06): Deezer glues a namesake's albums onto an artist
          <button
            onClick={(e) => {
              e.stopPropagation();
              void hideRelease(qc, a, !a.hidden);
            }}
            className={`absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full bg-black/60 text-white transition-opacity hover:bg-black/80 ${
              a.hidden ? "opacity-100" : "opacity-0 group-hover:opacity-100"
            }`}
            title={a.hidden ? "Вернуть: это релиз исполнителя" : "Скрыть: не этого исполнителя. Не будет в дискографии, новинках и «Потоке»"}
          >
            {a.hidden ? <IEye size={15} /> : <IEyeOff size={15} />}
          </button>
        )}
        {a.suspect && !a.hidden && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              void hideRelease(qc, a, false);
            }}
            className="absolute left-2 top-2 rounded-full bg-black/70 px-2 py-0.5 text-[11px] text-white hover:bg-black/90"
            title={`Похоже на тёзку: ${a.suspect}. Нажмите, если это всё-таки его релиз`}
          >
            Это его
          </button>
        )}
        {a.altered && (
          <span
            className="absolute left-2 top-2 rounded-full bg-black/70 px-2 py-0.5 text-[11px] text-white"
            title={`Треки ${tempoText(a.altered.pct)}, чем в оригинальном альбоме`}
          >
            {tempoText(a.altered.pct)}
          </span>
        )}
        {sc && !noBadge && (
          <span
            className="absolute bottom-2 left-2 flex items-center gap-1 rounded-full bg-black/55 px-1.5 py-0.5 text-[10px] font-medium text-white/85"
            title={a.exclusive ? "Есть только на SoundCloud: в Deezer такого релиза нет" : "Релиз с SoundCloud"}
          >
            <ICloud size={11} />
            {a.exclusive ? "только SC" : "SC"}
          </span>
        )}
        {a.new && <span className="absolute left-2 top-2 rounded-full bg-accent px-2 py-0.5 text-[11px] font-semibold text-accent-fg">новое</span>}
        {a.in_library && (
          <span className="absolute right-2 top-2 rounded-full bg-black/60 px-2 py-0.5 text-[11px] text-white">
            {a.partial ? `есть ${a.owned_count} из ${a.nb_tracks}` : "в библиотеке"}
          </span>
        )}
      </div>
      <div className="truncate text-sm font-medium group-hover:underline">{shownTitle(a.title)}</div>
      <div className="card-sub truncate text-xs text-muted">{sub ?? [a.artist, a.release_date?.slice(0, 4), kindOf(a)].filter(Boolean).join(" · ")}</div>
    </div>
  );
}

/** hide / show again a Deezer release (Core: library/hidden.py); the lists that show it are asked again */
export async function hideRelease(qc: ReturnType<typeof useQueryClient>, a: DzAlbumCard, hidden: boolean) {
  await api.hideRelease(`dz:${a.deezer_id}`, a.title, a.artist, hidden);
  for (const k of ["releases", "new-releases", "discover", "flow", "hidden-releases"]) void qc.invalidateQueries({ queryKey: [k] });
  // a hide by mistake is undone right here (owner 2026-12-06); later — «Проверить» → «Скрытые релизы»
  if (hidden)
    useToast.getState().show({
      text: `«${a.title}» скрыт`,
      action: { label: "Вернуть", run: () => void hideRelease(qc, a, false) },
    });
}

/** right click on a release that may not be in the library */
export const showRelease = (e: React.MouseEvent, a: DzAlbumCard) =>
  useMenu.getState().showList(e, {
    name: a.title,
    next: { kind: "release", id: a.deezer_id, sc: a.source === "soundcloud", title: a.title, artist: a.artist, cover: a.cover_small ?? a.cover },
    open: { label: "Открыть", to: { page: "dzalbum", id: a.deezer_id, title: a.title, sc: a.source === "soundcloud" } },
  });

export const kindOf = (a: DzAlbumCard) =>
  a.record_type === "single" ? "Сингл" : a.record_type === "ep" ? "EP" : a.record_type === "сет" ? "Сет" : "Альбом";

export type { DzAlbum };
