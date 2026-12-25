// What was turned on cannot be played (owner 2026-12-23: «появляется, пишет, что не нашло, пропадает — что делать дальше,
// непонятно»): why, when it is searched again, and what can be done now. Stays while the player is silent.
import { useListen, whyText } from "../lib/listen";
import { useNav } from "../lib/nav";
import { usePreview } from "../lib/preview";
import { useToast } from "../lib/toast";
import { IX } from "./icons";

export function ListenFailed() {
  const f = useListen((L) => (L.album ? null : L.failed));
  const go = useNav((s) => s.go);
  const toast = useToast((s) => !!s.toast); // it lies right above the bar too
  const sounding = usePreview((s) => s.playing && s.item?.key === f?.track.deezer_id);
  if (!f) return null;
  const { track: t, why } = f;
  const act = "whitespace-nowrap rounded-full px-2.5 py-1 font-semibold text-accent hover:bg-fg/10"; // as in Toast
  const close = () => useListen.setState({ failed: null });
  return (
    <div className={`pointer-events-none fixed inset-x-0 ${toast ? "bottom-36" : "bottom-[92px]"} z-40 flex justify-center px-4`}>
      <div
        data-listen-failed
        role="status"
        className="note-in pointer-events-auto flex max-w-3xl items-center gap-2 rounded-2xl bg-surface-2/95 py-1 pl-3.5 pr-1.5 text-[13px] text-fg/90 shadow-md ring-1 ring-fg/10"
      >
        {/* as wide as its words: it used to take a third of the window for two short lines (owner 2026-12-24) */}
        <div className="min-w-0 max-w-80">
          <div className="truncate">«{t.title}» пока не включить</div>
          <div className="line-clamp-3 text-xs text-muted" title={f.reason ?? undefined}>
            {whyText(f)}
          </div>
        </div>
        <div className="flex shrink-0 items-center">
          {t.preview && (
            <button
              className={act}
              onClick={() => usePreview.getState().toggle({ key: t.deezer_id, url: t.preview!, title: t.title, artists: t.artists, cover: f.cover })}
            >
              {sounding ? "Пауза" : "Отрывок 30 с"}
            </button>
          )}
          {why?.drm_url && (
            <a className={act} href={why.drm_url} target="_blank" rel="noreferrer" title="Послушать на SoundCloud, откроется в браузере">
              SoundCloud
            </a>
          )}
          {why?.yt && (
            <a className={act} href={why.yt.url} target="_blank" rel="noreferrer" title={why.yt.there ? "Послушать на YouTube Music, откроется в браузере" : "Поискать на YouTube Music, откроется в браузере"}>
              YouTube
            </a>
          )}
          {!f.searching && (
            <button className={act} onClick={() => useListen.getState().start(f.album, Math.max(0, f.album.tracks.indexOf(t)), false, true)}>
              Искать снова
            </button>
          )}
          <button
            className={act}
            onClick={() => {
              close();
              go({ page: "search", q: `${t.artists[0] ?? ""} ${t.title}`.trim() });
            }}
            title="Выбрать другую запись: похожие записи на SoundCloud и YouTube, выбрать самому"
          >
            Другая запись
          </button>
          <button className="rounded-full p-1 text-muted hover:text-fg" onClick={close} title="Закрыть" aria-label="Закрыть">
            <IX size={12} />
          </button>
        </div>
      </div>
    </div>
  );
}
