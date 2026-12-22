import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { create } from "zustand";

import { api, type Track, type YtChannel, type YtTrack } from "../lib/api";
import { fmtTime, plural } from "../lib/format";
import { useNav } from "../lib/nav";
import { useTrackMap } from "../lib/queries";
import { usePlayer } from "../player/store";
import { addBtn, Asked, useAsk } from "./Asked";
import { ICheck, IPause, IPlay, IPlus, IYouTube } from "./icons";

export const YT_RED = "#ff0033";

/** ▶ on a YouTube video (owner 2026-12-18): its sound goes to the «Поток» cache and plays; «+ в библиотеку» in the
 * player keeps it. Core answers at once, the row asks again until the file is there. */
type Listening = { status: "loading" | "failed"; reason?: string | null; since: number };
export const useYtListen = create<{ state: Record<string, Listening> }>(() => ({ state: {} }));
type ListenAnswer = { status: "loading" | "ready" | "failed"; track: Track | null; reason: string | null };

/** one song heard without adding (YouTube video, SoundCloud upload: owner 2026-12-22): asks Core until the file is
 * there, then plays it — unless something else was started meanwhile */
export async function listenCached(key: string, ask: (again: boolean) => Promise<ListenAnswer>, name: string, again = false, failWhy = "не отдал звук") {
  const set = (v: Listening | null) =>
    useYtListen.setState((s) => {
      const state = { ...s.state };
      if (v) state[key] = v;
      else delete state[key];
      return { state };
    });
  const since = Date.now();
  set({ status: "loading", since });
  const ctx = usePlayer.getState().context;
  for (let i = 0; i < 200; i++) {
    let r;
    try {
      r = await ask(again && i === 0);
    } catch {
      r = null; // Core busy: ask again
    }
    if (r?.status === "ready" && r.track) {
      set(null);
      // started something else meanwhile: that one stays
      if (usePlayer.getState().context === ctx) usePlayer.getState().playContext([r.track], 0, { source: "search", id: null, name });
      return;
    }
    if (r?.status === "failed") return set({ status: "failed", reason: r.reason, since });
    await new Promise((ok) => setTimeout(ok, 1500));
  }
  set({ status: "failed", reason: `слишком долго, ${failWhy}`, since });
}

const listenYt = (t: YtTrack, again = false) =>
  listenCached(t.id, (a) => api.ytListen(t, a), `YouTube: ${t.uploader}`, again, "YouTube не отдал звук");

const followers = (n: number | null) =>
  n == null ? null : n >= 1000 ? `${(n / 1000).toLocaleString("ru", { maximumFractionDigits: 1 })} тыс. подписчиков` : `${n} ${plural(n, "подписчик", "подписчика", "подписчиков")}`;

/** One video: ▶ (no picture: YouTube's are not loaded), title, author (→ their page), «Добавить». `author=false`: on
 * the author's own page the name would only repeat. */
export function YtRow({ t, author = true }: { t: YtTrack; author?: boolean }) {
  const go = useNav((s) => s.go);
  const byId = useTrackMap();
  const own = t.track_id ? byId.get(t.track_id) : undefined;
  const { it, ask, sending, failed } = useAsk(`yt:${t.id}`, `${t.artists.join(", ")} - ${t.title}`, undefined, () => api.ytTrackAdd(t));
  const ls = useYtListen((s) => s.state[t.id]);
  const cur = usePlayer((s) => s.queue[s.index]);
  const on = !!cur && (cur.id === own?.id || (cur.title === t.title && cur.artists[0] === t.artists[0]));
  const playing = usePlayer((s) => s.playing);
  const [, tick] = useState(0);
  useEffect(() => {
    if (ls?.status !== "loading") return;
    const h = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(h);
  }, [ls?.status]);
  const play = () => {
    if (on) return usePlayer.getState().toggle();
    if (own) usePlayer.getState().playContext([own], 0, { source: "search", id: null, name: `YouTube: ${t.uploader}` });
    else if (ls?.status !== "loading") void listenYt(t, ls?.status === "failed");
  };
  const long = ls?.status === "loading" && Date.now() - ls.since > 5000;
  return (
    <div data-yt
      onClick={(e) => !(e.target as HTMLElement).closest("button, a") && play()}
      className={`group flex cursor-default items-center gap-3 rounded-[4px] px-2 py-1.5 hover:bg-surface-2 ${on ? "text-accent" : ""}`}
    >
      <button
        onClick={play}
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[3px] bg-surface-3 text-muted group-hover:text-fg"
        title={own ? "Слушать" : "Слушать, не добавляя: звук скачается во временный кэш, «+ в библиотеку» в плеере оставит его"}
      >
        {ls?.status === "loading" ? (
          <span className="h-4 w-4 animate-spin rounded-full border-2 border-surface-2 border-t-accent" />
        ) : on && playing ? (
          <IPause size={16} />
        ) : (
          <IPlay size={16} />
        )}
      </button>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm">{t.title}</div>
        <div className="truncate text-xs text-muted">
          {ls?.status === "loading" ? (
            <span className="text-accent">{long ? "качаю звук с YouTube, обычно 5–30 с…" : "качаю звук…"}</span>
          ) : ls?.status === "failed" ? (
            <span className="text-danger">Не вышло: {ls.reason ?? "YouTube не отдал звук"}. Нажми ▶, чтобы попробовать ещё раз</span>
          ) : author && t.channel_id ? (
            <button className="hover:text-fg hover:underline" onClick={() => go({ page: "ytchannel", id: t.channel_id!, name: t.uploader })} title="Все песни этого автора на YouTube">
              {t.uploader}
            </button>
          ) : author ? (
            t.uploader
          ) : null}
        </div>
      </div>
      {it ? (
        <Asked it={it} />
      ) : own ? (
        <span className="flex shrink-0 items-center gap-1 text-xs text-muted">
          <ICheck size={14} /> в библиотеке
        </span>
      ) : (
        <button disabled={sending} className={addBtn} onClick={() => void ask()} title="Добавить в библиотеку: название как у видео, исполнитель — кто загрузил">
          <IPlus size={13} />
          {failed ? "Не вышло, ещё раз" : "Добавить"}
        </button>
      )}
      <span className="w-10 shrink-0 text-right text-xs tabular-nums text-muted">{fmtTime(t.duration_ms)}</span>
    </div>
  );
}

/** «Автор с YouTube»: the mark next to a name (owner 2026-12-18). */
export function YtAuthor({ c, onClick }: { c: YtChannel; onClick?: () => void }) {
  const sub = [c.handle, followers(c.followers)].filter(Boolean).join(" · ");
  return (
    <button onClick={onClick} className="mx-6 mt-1 flex items-center gap-3 rounded-md bg-surface-2 px-3 py-2 text-left hover:bg-surface-3">
      <IYouTube size={22} style={{ color: YT_RED }} className="shrink-0" />
      <span className="min-w-0">
        <span className="block truncate text-sm">{c.name}</span>
        <span className="block truncate text-xs text-muted">автор с YouTube{sub ? ` · ${sub}` : ""}</span>
      </span>
    </button>
  );
}

const h3 = "px-6 pb-2 pt-5 text-sm font-medium text-muted";
const looksLikeChannel = (q: string) => /^@[\w.-]{3,40}$/.test(q.trim()) || /youtube\.com\/(channel\/|@|c\/|user\/)/.test(q);

/** «Поиск» → «Видео с YouTube»: plain YouTube, not YouTube Music (owner 2026-12-17) — leaks, covers, songs only put out
 * as a video. Asked for by a button (a YouTube search takes seconds and may be refused); a channel link / @handle opens
 * by itself: YouTube's own search does not find small authors by their nick (cherilady → Modern Talking). */
export function OnYouTube({ q, open }: { q: string; /** the catalogs have nothing: asked by itself */ open?: boolean }) {
  const go = useNav((s) => s.go);
  const channel = looksLikeChannel(q);
  const [asked, setAsked] = useState(channel);
  useEffect(() => setAsked(looksLikeChannel(q)), [q]);
  // owner 2026-12-20: the full name of a snippet was pasted, the catalogs had nothing and YouTube was one more click
  // away. A second after typing stops, not at every pause: each one is a request to YouTube
  const unreleased = /snippet|сниппет|unreleased|leak/i.test(q);
  useEffect(() => {
    if (!open && !unreleased) return;
    const t = setTimeout(() => setAsked(true), 1000);
    return () => clearTimeout(t);
  }, [q, open, unreleased]);
  const yt = useQuery({ queryKey: ["yttracks", q], queryFn: () => api.ytTracks(q), enabled: asked, staleTime: 600_000 });
  if (!asked)
    return (
      <button className="mx-6 mt-2 block text-sm text-muted hover:text-fg hover:underline" onClick={() => setAsked(true)}>
        Показать видео с YouTube (каверы, сливы, лайвы — то, чего нет в YouTube Music). Автора можно найти по ссылке на канал или @нику
      </button>
    );
  const items = yt.data?.items ?? [];
  const ch = yt.data?.channel;
  const who = ch ?? yt.data?.author;
  return (
    <>
      <h3 className={`${h3} flex items-center gap-2`}>
        <IYouTube size={16} style={{ color: YT_RED }} />
        {ch ? "Автор с YouTube" : "Видео с YouTube"}
        <span className="text-xs font-normal">
          {yt.isLoading
            ? channel
              ? "открываю канал…"
              : "ищу на YouTube, это несколько секунд…"
            : yt.isError
              ? "Core не ответил"
              : yt.data?.error
                ? yt.data.error
                : items.length
                  ? "добавится звук именно этого видео"
                  : "ничего не нашлось"}
        </span>
      </h3>
      {who && <YtAuthor c={who} onClick={() => go({ page: "ytchannel", id: who.id, name: who.name })} />}
      {!!items.length && (
        <div className="px-4 pt-1">
          {items.map((t) => (
            <YtRow key={t.id} t={t} author={!ch} />
          ))}
        </div>
      )}
    </>
  );
}

/** «На YouTube» on an artist page — only for a YouTube author (a video of theirs was added or heard); ordinary artists
 * get nothing, not even a request to YouTube (owner 2026-12-18). */
export function YtOnArtist({ name }: { name: string }) {
  const go = useNav((s) => s.go);
  const { data } = useArtistYoutube(name);
  const [all, setAll] = useState(false);
  if (!data?.channel) return null;
  const songs = data.items.filter((t) => !t.short);
  const missing = songs.filter((t) => !t.track_id);
  const list = all ? songs : missing.slice(0, 10);
  return (
    <section className="pb-10 pt-2">
      <div className="mb-2 flex flex-wrap items-baseline gap-x-3 gap-y-1 px-6">
        <h2 className="flex items-center gap-2 whitespace-nowrap text-xl font-bold">
          <IYouTube size={20} style={{ color: YT_RED }} className="self-center" />
          На YouTube
        </h2>
        <span className="whitespace-nowrap text-xs text-faint">
          {data.error ?? `песни с канала · нет в библиотеке: ${missing.length}`}
        </span>
        <button className="ml-auto whitespace-nowrap text-xs text-muted hover:text-fg" onClick={() => go({ page: "ytchannel", id: data.channel!.id, name: data.channel!.name })}>
          Канал
        </button>
        {songs.length > list.length || all ? (
          <button className="whitespace-nowrap text-xs text-muted hover:text-fg" onClick={() => setAll(!all)}>
            {all ? "Только недостающее" : `Все (${songs.length})`}
          </button>
        ) : null}
      </div>
      <div className="px-4">
        {list.map((t) => (
          <YtRow key={t.id} t={t} author={false} />
        ))}
      </div>
    </section>
  );
}

export const useArtistYoutube = (name: string) =>
  useQuery({ queryKey: ["artist-yt", name], queryFn: () => api.artistYoutube(name), staleTime: 600_000 });
