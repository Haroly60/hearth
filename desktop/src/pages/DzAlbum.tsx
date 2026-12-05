// An album from Deezer that may not be in the library (owner 2026-12-05: «вышел альбом — удостовериться, что не
// понравится, не скачивая»). Rows play 30 s Deezer previews at once (no download); «Слушать целиком» fetches the
// full tracks into the «Поток» cache one after another while they play (lib/listen.ts).
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { usePreviewVolume } from "../components/IngestList";
import { Slider } from "../components/Slider";
import { ICheck, IPause, IPlay, IPlus, IVolume } from "../components/icons";
import { api, type DzAlbum, type DzAlbumCard, type DzTrack } from "../lib/api";
import { fmtTime, plural } from "../lib/format";
import { useListen } from "../lib/listen";
import { useNav } from "../lib/nav";
import { usePlayer } from "../player/store";

export function DzAlbumPage({ id }: { id: number }) {
  const { data: album, isLoading, error } = useQuery({ queryKey: ["dzalbum", id], queryFn: () => api.dzAlbum(id), staleTime: 600_000 });
  const go = useNav((s) => s.go);
  const listen = useListen();
  const ctx = usePlayer((s) => s.context);
  const current = usePlayer((s) => s.queue[s.index]?.id ?? null);
  const playing = usePlayer((s) => s.playing);
  const pv = usePreviewAudio();
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  if (isLoading) return <p className="px-6 pt-6 text-sm text-muted">Загружаю альбом…</p>;
  if (error || !album) return <p className="px-6 pt-6 text-sm text-danger">Deezer недоступен или альбома нет.</p>;
  const mine = ctx?.source === "listen" && ctx.id === `dz:${album.deezer_id}`;
  const full = (from = 0) => {
    pv.stop();
    listen.start(album, from);
  };
  const addAll = async () => {
    setAdding(true);
    try {
      for (const t of album.tracks) if (!t.in_library) await api.ingest(`${t.artists.join(", ")} - ${t.title}`, String(t.deezer_id));
      void qc.invalidateQueries({ queryKey: ["ingest"] });
    } finally {
      setAdding(false);
    }
  };
  const missing = album.tracks.filter((t) => !t.in_library).length;
  const year = album.release_date?.slice(0, 4);
  return (
    <div className="pb-10">
      {pv.audio}
      <div className="flex items-end gap-6 border-b border-surface-2 px-6 pb-6 pt-4 @max-[700px]:gap-4 @max-[700px]:px-4">
        <div className="w-44 shrink-0 @max-[700px]:w-24">
          {album.cover ? <img src={album.cover} alt="" className="aspect-square w-full rounded-[4px] object-cover" /> : <div className="aspect-square rounded-[4px] bg-surface-2" />}
        </div>
        <div className="min-w-0">
          <div className="text-xs text-muted">{album.record_type === "single" ? "Сингл" : album.record_type === "ep" ? "EP" : "Альбом"} · не в библиотеке</div>
          <h1 className="font-display mt-1 truncate text-4xl font-bold @max-[700px]:text-2xl">{album.title}</h1>
          <div className="mt-2 text-sm text-muted">
            {album.artists.map((a, k) => (
              <span key={a}>
                {k > 0 && ", "}
                <button className="hover:text-fg hover:underline" onClick={() => go({ page: "artist", name: a })}>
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
        {missing > 0 && (
          <button
            disabled={adding}
            onClick={() => void addAll()}
            className="flex items-center gap-2 rounded-full border border-surface-3 px-3.5 py-1.5 text-sm text-muted hover:border-accent hover:text-fg disabled:opacity-50"
            title="Найти и добавить все треки альбома в библиотеку"
          >
            <IPlus size={16} />
            {adding ? "Ставлю в очередь…" : missing === album.tracks.length ? "Добавить альбом" : `Добавить недостающие (${missing})`}
          </button>
        )}
        <div className="flex-1" />
        <label className="flex items-center gap-2 text-xs text-muted" title="Громкость 30-секундных отрывков (отдельно от основной)">
          <IVolume size={16} level={pv.vol} />
          Отрывки
          <Slider className="w-24 shrink-0" value={pv.vol} onChange={pv.setVol} />
        </label>
      </div>
      <div className="px-4">
        {album.tracks.map((t, i) => (
          <Row
            key={t.deezer_id}
            t={t}
            previewing={pv.playing === t.deezer_id}
            onPreview={() => pv.toggle(t)}
            onFull={() => full(i)}
            state={mine || listen.album?.deezer_id === album.deezer_id ? listen.state[t.deezer_id]?.status : undefined}
            current={!!t.track_id && t.track_id === current && mine}
          />
        ))}
      </div>
      <p className="px-6 pt-4 text-xs text-faint">
        ▶ на строке — отрывок 30 с из Deezer, без загрузки. Двойной клик — полный трек с этого места. ♥ во время прослушивания добавляет трек в библиотеку.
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
}: {
  t: DzTrack;
  previewing: boolean;
  onPreview: () => void;
  onFull: () => void;
  state?: string;
  current: boolean;
}) {
  const label =
    state === "queued" || state === "resolving" || state === "searching" || state === "downloading"
      ? "загружается…"
      : state === "not_found"
        ? "не найден"
        : null;
  return (
    <div
      onDoubleClick={onFull}
      className={`group grid grid-cols-[2.5rem_minmax(0,1fr)_auto_3.5rem] items-center gap-3 rounded-[4px] px-2 py-1.5 hover:bg-surface-2 ${current ? "text-accent" : ""}`}
    >
      <button
        onClick={onPreview}
        disabled={!t.preview}
        className="flex h-8 w-8 items-center justify-center rounded-full text-muted hover:bg-surface-3 hover:text-fg disabled:opacity-30"
        title={t.preview ? "Отрывок 30 с" : "Отрывка нет"}
      >
        {previewing ? <IPause size={14} /> : <span className="text-sm group-hover:hidden">{t.position}</span>}
        {!previewing && <IPlay size={14} className="hidden group-hover:block" />}
      </button>
      <div className="min-w-0">
        <div className="truncate text-sm">
          {t.title}
          {t.explicit && <span className="ml-1.5 rounded-[2px] bg-surface-3 px-1 text-[9px] font-semibold text-muted">E</span>}
        </div>
        <div className="truncate text-xs text-muted">{t.artists.join(", ")}</div>
      </div>
      <div className="text-xs text-muted">
        {label ??
          (t.in_library ? (
            <span className="flex items-center gap-1" title="Есть в библиотеке">
              <ICheck size={14} /> в библиотеке
            </span>
          ) : null)}
      </div>
      <div className="text-right text-xs tabular-nums text-muted">{fmtTime(t.duration_ms)}</div>
    </div>
  );
}

/** One <audio> for the 30 s previews; the main player pauses while one plays. */
function usePreviewAudio() {
  const ref = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState<number | null>(null);
  const [vol, setVolRaw] = usePreviewVolume();
  useEffect(() => () => ref.current?.pause(), []);
  const setVol = (v: number) => {
    setVolRaw(v);
    if (ref.current) ref.current.volume = v;
  };
  const toggle = (t: DzTrack) => {
    const a = ref.current;
    if (!a || !t.preview) return;
    if (playing === t.deezer_id) {
      a.pause();
      return;
    }
    const p = usePlayer.getState();
    if (p.playing) p.pause();
    a.volume = vol;
    a.src = t.preview;
    void a.play();
    setPlaying(t.deezer_id);
  };
  const stop = () => ref.current?.pause();
  const audio = <audio ref={ref} onEnded={() => setPlaying(null)} onPause={() => setPlaying(null)} />;
  return { audio, playing, toggle, stop, vol, setVol };
}

/** A Deezer album card (picture by URL, not a library cover hash). */
export function DzCard({ a, sub }: { a: DzAlbumCard; sub?: string }) {
  const go = useNav((s) => s.go);
  return (
    <div onClick={() => go({ page: "dzalbum", id: a.deezer_id, title: a.title })} className="group min-w-0 cursor-pointer">
      <div className="relative mb-2">
        {a.cover_small || a.cover ? (
          <img src={a.cover_small ?? a.cover ?? ""} alt="" loading="lazy" className="aspect-square w-full rounded-[4px] object-cover" />
        ) : (
          <div className="aspect-square w-full rounded-[4px] bg-surface-2" />
        )}
        {a.new && <span className="absolute left-2 top-2 rounded-full bg-accent px-2 py-0.5 text-[11px] font-semibold text-accent-fg">новое</span>}
        {a.in_library && <span className="absolute right-2 top-2 rounded-full bg-black/60 px-2 py-0.5 text-[11px] text-white">в библиотеке</span>}
      </div>
      <div className="truncate text-sm font-medium group-hover:underline">{a.title}</div>
      <div className="truncate text-xs text-muted">{sub ?? [a.artist, a.release_date?.slice(0, 4), kindOf(a)].filter(Boolean).join(" · ")}</div>
    </div>
  );
}

export const kindOf = (a: DzAlbumCard) => (a.record_type === "single" ? "Сингл" : a.record_type === "ep" ? "EP" : "Альбом");

export type { DzAlbum };
