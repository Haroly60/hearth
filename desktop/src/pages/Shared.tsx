// What a friend sent by «Поделиться» (owner 2026-12-08: «открывать их как альбомы, просматривать в нормальном виде, включать
// конкретный трек»): a page like an album's. A row plays in full from there without joining the library (lib/listen.ts, as
// «Слушать целиком»); «Добавить к себе» takes the tracks and, for a playlist, makes the same playlist here.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { useMenu } from "../components/ContextMenu";
import { Cover } from "../components/Cover";
import { ICheck, IPause, IPlay, IPlus, IShuffle, IX } from "../components/icons";
import { api, type SharedCard, type SharedPage as Page, type SharedTrack } from "../lib/api";
import { fmtTime, fmtTotal, plural } from "../lib/format";
import { ctxId, type Listenable, useListen } from "../lib/listen";
import { useNav } from "../lib/nav";
import { useToast } from "../lib/toast";
import { usePlayer } from "../player/store";
import { PageHeader } from "./common";

const ACTIVE = ["queued", "resolving", "searching", "downloading"];
const tracksN = (n: number) => `${n} ${plural(n, "трек", "трека", "треков")}`;
const titleOf = (c: SharedCard) => c.name || c.title || (c.count === 1 ? "Трек" : tracksN(c.count));
const kindOf = (c: SharedCard) => (c.kind === "album" ? "Альбом от друга" : c.kind === "playlist" ? "Плейлист от друга" : c.count === 1 ? "Трек от друга" : "Треки от друга");

const asAlbum = (p: Page, tracks: SharedTrack[]): Listenable => ({
  deezer_id: p.id, source: "shared", title: titleOf(p), artist: "", artists: [], genres: [], tracks,
  cover: null, cover_small: null, release_date: null, record_type: null, nb_tracks: p.count, explicit: null, in_library_count: 0,
});
const playable = (p: Page) => p.tracks.filter((t) => !t.gone);

function start(p: Page, from?: SharedTrack, shuffle = false) {
  const list = playable(p);
  if (shuffle)
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
  if (list.length) useListen.getState().start(asAlbum(p, list), from ? Math.max(0, list.indexOf(from)) : 0);
}

/** ▶ on a card */
export async function playShared(id: number) {
  try {
    start(await api.shared(id));
  } catch {
    useToast.getState().show({ text: "Не получилось включить. Попробуй ещё раз" });
  }
}

export function SharedPage({ id }: { id: number }) {
  const qc = useQueryClient();
  const go = useNav((s) => s.go);
  const { data: p, isLoading } = useQuery({
    queryKey: ["shared", id],
    queryFn: () => api.shared(id),
    // while names come in or tracks are being added
    refetchInterval: (q) => {
      const d = q.state.data;
      if (!d) return false;
      return d.unnamed || d.filling || d.adding ? 1500 : d.tracks.some((t) => ACTIVE.includes(t.status ?? "")) ? 3000 : false;
    },
  });
  const listen = useListen();
  const ctx = usePlayer((s) => s.context);
  const current = usePlayer((s) => s.queue[s.index]?.id ?? null);
  const playing = usePlayer((s) => s.playing);
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    // heard from the cache, then added: the player need not offer «+ добавить» any more
    const pl = usePlayer.getState();
    const mine = new Set(p?.tracks.filter((t) => t.in_library).map((t) => t.track_id));
    for (const q of pl.queue) if (q.preview && mine.has(q.id)) pl.patchTrack(q.id, { preview: false });
  }, [p]);
  if (isLoading) return <p className="px-6 pt-6 text-sm text-muted">Открываю…</p>;
  if (!p) return <p className="px-6 pt-6 text-sm text-muted">Этого списка уже нет. Вставь сообщение друга в поиск ещё раз.</p>;

  const mineId = ctxId(asAlbum(p, []));
  const mine = ctx?.source === "listen" && ctx.id === mineId;
  const session = listen.album && ctxId(listen.album) === mineId;
  const total = p.tracks.reduce((s, t) => s + t.duration_ms, 0);
  const have = p.tracks.filter((t) => t.in_library).length;
  const coming = p.tracks.filter((t) => ACTIVE.includes(t.status ?? "")).length;
  const review = p.tracks.filter((t) => t.status === "review").length;
  const missing = p.tracks.filter((t) => !t.in_library && !t.gone && t.status !== "review").length - coming;
  const one = p.tracks.length === 1;
  const toPlaylist = p.kind === "playlist" && !p.playlist_id;
  const add = async (keys?: number[]) => {
    setAsking(true);
    try {
      const { playlist_id } = await api.sharedAdd(id, keys);
      await qc.invalidateQueries({ queryKey: ["shared", id] });
      for (const k of ["playlists", "shared-lists", "ingest"]) void qc.invalidateQueries({ queryKey: [k] });
      if (!keys && toPlaylist && playlist_id)
        useToast.getState().show({ text: `Плейлист «${titleOf(p)}» создан, треки появятся в нём по мере загрузки`, action: { label: "Открыть", run: () => go({ page: "playlist", id: playlist_id }) } });
    } catch {
      useToast.getState().show({ text: "Не получилось добавить", action: { label: "Повторить", run: () => void add(keys) } });
    } finally {
      setAsking(false);
    }
  };
  const drop = async () => {
    if (session) listen.stop();
    await api.sharedRemove(id);
    void qc.invalidateQueries({ queryKey: ["shared-lists"] });
    go({ page: "friends" });
  };
  const pill = "flex items-center gap-2 rounded-full border border-surface-3 px-3.5 py-1.5 text-sm text-muted";
  return (
    <div className="pb-10">
      <PageHeader
        covers={p.covers}
        kind={kindOf(p)}
        title={titleOf(p)}
        meta={
          <>
            {tracksN(p.tracks.length)}, {fmtTotal(total)}
            {have > 0 && ` · в библиотеке ${have}`}
          </>
        }
      />
      <div className="flex flex-wrap items-center gap-4 px-6 py-4 @max-[700px]:gap-2 @max-[700px]:px-4">
        <button
          onClick={() => (mine ? usePlayer.getState().toggle() : start(p))}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg transition-transform hover:scale-105"
          title={mine && playing ? "Пауза" : "Слушать, не добавляя в библиотеку"}
        >
          {mine && playing ? <IPause size={20} /> : <IPlay size={20} />}
        </button>
        {!one && (
          <button onClick={() => start(p, undefined, true)} className="rounded-full p-2 text-muted hover:text-fg" title="Слушать вперемешку">
            <IShuffle size={20} />
          </button>
        )}
        {p.adding || coming > 0 ? (
          <span className={pill} title="Треки ищутся и скачиваются в фоне, со страницы можно уйти">
            <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-surface-3 border-t-accent" />
            {p.adding ? "Добавляю…" : `Добавляется, осталось ${coming}`}
          </span>
        ) : (
          (missing > 0 || toPlaylist) && (
            <button
              disabled={asking || p.unnamed > 0}
              onClick={() => void add()}
              className={`${pill} hover:border-accent hover:text-fg disabled:opacity-50`}
              title={toPlaylist ? "Такой же плейлист появится у тебя, а его треки в библиотеке" : "Треки появятся в твоей библиотеке"}
            >
              <IPlus size={16} />
              {toPlaylist ? "Добавить к себе" : have > 0 ? `Добавить недостающие (${missing})` : "Добавить в библиотеку"}
            </button>
          )
        )}
        {p.playlist_id && (
          <button className={`${pill} hover:border-accent hover:text-fg`} onClick={() => go({ page: "playlist", id: p.playlist_id! })}>
            Открыть мой плейлист
          </button>
        )}
        <div className="flex-1" />
        <button className="text-xs text-muted hover:text-danger" onClick={() => void drop()} title="Убрать из присланного. Добавленные треки и плейлист останутся">
          Убрать
        </button>
      </div>
      <div className="space-y-1 px-6 text-sm text-muted empty:hidden @max-[700px]:px-4">
        {p.missing_parts.length > 0 && (
          <p className="text-accent">
            {p.missing_parts.length === 1 ? `Не хватает части ${p.missing_parts[0]}` : `Не хватает частей ${p.missing_parts.join(", ")}`} из {p.parts}. Вставь в поиск{" "}
            {p.missing_parts.length === 1 ? "это сообщение" : "эти сообщения"} друга, треки добавятся сюда.
          </p>
        )}
        {p.unnamed > 0 && (
          <p>
            {p.silent && !p.filling
              ? "Каталог Deezer не отвечает, названия появятся, когда ответит. Проверь интернет."
              : `Узнаю названия: ${p.tracks.length - p.unnamed} из ${p.tracks.length}. Слушать уже можно.`}
          </p>
        )}
        {review > 0 && <p>Ждут твоего решения в «Проверить»: {review}</p>}
      </div>
      <div className="px-4 pt-2">
        {p.tracks.map((t) => (
          <Row
            key={t.deezer_id}
            t={t}
            listen={session ? listen.state[t.deezer_id]?.status : undefined}
            why={(session ? listen.state[t.deezer_id]?.reason : null) ?? t.reason}
            current={mine && !!current && (listen.state[t.deezer_id]?.track_id ?? t.track_id) === current}
            onPlay={() => start(p, t)}
            onAdd={() => void add([t.deezer_id])}
          />
        ))}
      </div>
      {have < p.tracks.length && (
        <p className="px-6 pt-4 text-xs text-faint">
          Клик по треку включает его и дальше по списку. {p.file ? "Музыка берётся из файла друга" : "Треки загружаются по одному, пока играют"}, в библиотеку ничего не попадает. ♥ во
          время прослушивания добавляет трек.
        </p>
      )}
    </div>
  );
}

function Row({ t, listen, why, current, onPlay, onAdd }: { t: SharedTrack; listen?: string; why?: string | null; current: boolean; onPlay: () => void; onAdd: () => void }) {
  const go = useNav((s) => s.go);
  const busy = ACTIVE.includes(t.status ?? "");
  const label = busy
    ? "добавляется…"
    : t.status === "review"
      ? "ждёт в «Проверить»"
      : listen && ACTIVE.includes(listen)
        ? "загружается…"
        : listen === "offer"
          ? "другая версия"
          : listen === "not_found" || listen === "failed" || (!t.in_library && (t.status === "not_found" || t.status === "failed"))
            ? why?.startsWith("YouTube") || why?.includes("попробуй позже")
              ? "источник не отвечает"
              : "не найден"
            : null;
  return (
    <div
      data-shared-row
      onClick={(e) => !(e.target as HTMLElement).closest("button") && !t.gone && onPlay()}
      onContextMenu={(e) => t.track && useMenu.getState().show(e, [t.track])}
      // a long list: rows out of sight are not laid out
      style={{ contentVisibility: "auto", containIntrinsicSize: "auto 52px" }}
      className={`group grid cursor-default grid-cols-[2.25rem_2.5rem_minmax(0,1fr)_auto_3.25rem] items-center gap-3 rounded-[4px] px-2 py-1.5 hover:bg-surface-2 ${current ? "text-accent" : ""} ${t.gone ? "opacity-50" : ""}`}
    >
      <button disabled={t.gone} onClick={onPlay} className="flex h-8 w-8 items-center justify-center rounded-full text-muted hover:text-fg" title="Слушать с этого трека">
        <span className={`text-sm tabular-nums ${t.gone ? "" : "group-hover:hidden"}`}>{t.position}</span>
        {!t.gone && <IPlay size={14} className="hidden group-hover:block" />}
      </button>
      <Cover hash={t.track?.cover ?? t.cover} size={128} px={40} rounded="rounded-[3px]" />
      <div className="min-w-0">
        <div className="truncate text-sm">
          {t.title || <span className="text-faint">{t.gone ? "Этого трека больше нет в каталоге" : "…"}</span>}
          {t.explicit && <span className="ml-1.5 rounded-[2px] bg-surface-3 px-1 text-[9px] font-semibold text-muted">E</span>}
        </div>
        <div className="truncate text-xs text-muted">
          {t.artists.map((a, i) => (
            <span key={a}>
              {i > 0 && ", "}
              <button className="hover:text-fg hover:underline" onClick={() => go({ page: "artist", name: a })}>
                {a}
              </button>
            </span>
          ))}
        </div>
      </div>
      <div className="flex items-center text-xs text-muted">
        {!t.in_library && !t.gone && !busy && t.status !== "review" && t.title && (
          <button
            onClick={onAdd}
            className="hidden items-center gap-1.5 rounded-full border border-surface-3 px-2.5 py-1 hover:border-fg/40 hover:text-fg group-hover:flex"
            title="Добавить трек в библиотеку"
          >
            <IPlus size={12} />
            добавить
          </button>
        )}
        {label ? (
          <span className={busy || t.status === "review" ? "" : "group-hover:hidden"} title={why ?? undefined}>
            {label}
          </span>
        ) : (
          t.in_library && (
            <span title="Есть в библиотеке">
              <ICheck size={14} />
            </span>
          )
        )}
      </div>
      <div className="text-right text-xs tabular-nums text-muted">{t.duration_ms ? fmtTime(t.duration_ms) : ""}</div>
    </div>
  );
}

/** «Друзья»: everything that was opened here */
export function SharedLists() {
  const qc = useQueryClient();
  const go = useNav((s) => s.go);
  const [all, setAll] = useState(false);
  const { data } = useQuery({ queryKey: ["shared-lists"], queryFn: api.sharedLists });
  if (!data?.length) return null;
  return (
    <section>
      <h2 className="font-display mb-2 text-lg font-semibold">Присланное</h2>
      {(all ? data : data.slice(0, 6)).map((c) => (
        <div key={c.id} onClick={() => go({ page: "shared", id: c.id })} className="group flex cursor-pointer items-center gap-3 rounded-[4px] px-2 py-1.5 hover:bg-surface-2">
          <Cover hash={c.covers[0]} size={128} px={40} rounded="rounded-[3px]" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm">{titleOf(c)}</div>
            <div className="truncate text-xs text-muted">
              {c.kind === "album" ? "Альбом · " : c.kind === "playlist" ? "Плейлист · " : ""}
              {tracksN(c.count)}
            </div>
          </div>
          <button
            className="hidden rounded-full p-1.5 text-muted hover:text-fg group-hover:block"
            title="Убрать из присланного. Добавленные треки останутся"
            onClick={async (e) => {
              e.stopPropagation();
              await api.sharedRemove(c.id);
              void qc.invalidateQueries({ queryKey: ["shared-lists"] });
            }}
          >
            <IX size={14} />
          </button>
        </div>
      ))}
      {data.length > 6 && !all && (
        <button className="px-2 pt-1 text-xs text-muted hover:text-fg" onClick={() => setAll(true)}>
          Показать все: {data.length}
        </button>
      )}
    </section>
  );
}
