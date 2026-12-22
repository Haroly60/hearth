// «Найти оригинал» (owner 2026-12-22): a single / album downloaded from somebody's re-upload on YouTube kept the
// video's title, the channel as the artist and the video's picture. One quiet line under the header; a click looks
// the tracks up in the catalogs (by what they are called now — fix the title / artist first if the video named
// them wrong) and shows what they would become; «Сделать так» turns them into the store's release and drops the
// link to the uploader's channel. Nothing found: they can still be let go by their own tags.
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { api, type OriginalRow, type Track } from "../lib/api";
import { useNav } from "../lib/nav";
import { useToast } from "../lib/toast";
import { addBtn } from "./Asked";
import { IYouTube } from "./icons";

type State = { step: "idle" } | { step: "looking" } | { step: "found"; rows: OriginalRow[] } | { step: "failed"; why: string } | { step: "applying" };

export function FromYouTube({ albumId, tracks }: { albumId: string; tracks: Track[] }) {
  const [st, setSt] = useState<State>({ step: "idle" });
  const qc = useQueryClient();
  if (!tracks.some((t) => t.yt)) return null;
  const look = async () => {
    setSt({ step: "looking" });
    try {
      setSt({ step: "found", rows: (await api.albumOriginal(albumId)).tracks });
    } catch (e) {
      setSt({ step: "failed", why: String((e as Error)?.message ?? e) });
    }
  };
  const apply = async (rows: OriginalRow[], plain: boolean) => {
    setSt({ step: "applying" });
    try {
      const picks = rows.flatMap((r) => (r.candidate ? [{ ...r.candidate, track_id: r.track_id }] : []));
      const { album_id } = await api.albumOriginalApply(albumId, plain ? [] : picks, plain || picks.length < rows.length);
      await Promise.all([qc.invalidateQueries({ queryKey: ["tracks"] }), qc.invalidateQueries({ queryKey: ["albums"] })]);
      useToast.getState().show({ text: plain ? "Связь с каналом YouTube убрана, название и исполнитель — как у трека" : "Теперь как в оригинале" });
      if (album_id && album_id !== albumId) useNav.getState().replace({ page: "album", id: album_id });
      setSt({ step: "idle" });
    } catch (e) {
      setSt({ step: "failed", why: String((e as Error)?.message ?? e) });
    }
  };
  const line = "mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted";
  if (st.step === "idle" || st.step === "failed")
    return (
      <div className={line}>
        <IYouTube size={13} />
        <span>Скачано с YouTube: название, исполнитель и обложка — как у видео</span>
        <button className="text-fg hover:underline" onClick={() => void look()} title="Поискать эту песню в каталогах и сделать релиз таким, как у исполнителя">
          Найти оригинал
        </button>
        {st.step === "failed" && <span className="text-danger">Не вышло: {st.why}</span>}
      </div>
    );
  if (st.step === "looking" || st.step === "applying")
    return (
      <div className={line}>
        <span className="h-3 w-3 animate-spin rounded-full border-2 border-surface-2 border-t-accent" />
        {st.step === "looking" ? "Ищу оригинал в каталогах и сверяю звук, обычно 3–10 с…" : "Переделываю…"}
      </div>
    );
  const rows = st.rows;
  const found = rows.filter((r) => r.candidate);
  return (
    <div className="mt-4 max-w-[640px] rounded-[6px] bg-surface-2 p-3 text-sm">
      {found.length > 0 ? (
        <div className="mb-2 text-xs text-muted">Станет так:</div>
      ) : (
        <div className="mb-2 text-xs text-muted">
          В каталогах не нашёл. Если видео назвало песню неточно, поправь название и исполнителя трека (правый клик → «Изменить») и
          поищи снова. Или отпусти как есть: релиз назовётся как трек, связь с каналом уйдёт.
        </div>
      )}
      {rows.map((r) => (
        <div key={r.track_id} className="flex items-center gap-3 py-1">
          {r.candidate?.cover_url ? (
            <img src={r.candidate.cover_url} alt="" className="h-10 w-10 shrink-0 rounded-[3px] object-cover" />
          ) : (
            <div className="h-10 w-10 shrink-0 rounded-[3px] bg-surface-3" />
          )}
          <div className="min-w-0 flex-1">
            {r.candidate ? (
              <>
                <div className="truncate">
                  {r.candidate.title} <span className="text-muted">— {r.candidate.artists.join(", ")}</span>
                </div>
                <div className="truncate text-xs text-muted" title={r.candidate.reasons.join("\n")}>
                  {r.candidate.album ? `«${r.candidate.album}»` : ""}
                  {r.candidate.year ? ` · ${r.candidate.year}` : ""}
                  {r.candidate.reasons.some((x) => x.startsWith("отпечаток совпал")) ? " · звук совпал" : ""}
                  {r.candidate.source === "genius" ? " · в магазинах нет, по Genius" : ""}
                </div>
              </>
            ) : (
              <>
                <div className="truncate">
                  {r.title} <span className="text-muted">— {r.artists.join(", ")}</span>
                </div>
                <div className="truncate text-xs text-muted">не нашёл — останется как есть</div>
              </>
            )}
          </div>
        </div>
      ))}
      <div className="mt-2 flex flex-wrap gap-2">
        {found.length > 0 && (
          <button className={addBtn} onClick={() => void apply(rows, false)}>
            Сделать так
          </button>
        )}
        {found.length === 0 && (
          <button className={addBtn} onClick={() => void apply(rows, true)} title="Название и исполнитель релиза — как у трека; «На YouTube» у исполнителя больше не покажет этот канал">
            Отпустить как есть
          </button>
        )}
        <button className={addBtn} onClick={() => void look()}>
          Поискать снова
        </button>
        <button className="px-2 text-xs text-muted hover:text-fg" onClick={() => setSt({ step: "idle" })}>
          Не то
        </button>
      </div>
    </div>
  );
}
