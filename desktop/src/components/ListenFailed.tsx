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
  const second = "rounded-full border border-fg/20 px-3.5 py-1.5 text-xs hover:border-fg/50";
  const close = () => useListen.setState({ failed: null });
  return (
    <div className={`pointer-events-none fixed inset-x-0 ${toast ? "bottom-36" : "bottom-[92px]"} z-40 flex justify-center px-4`}>
      <div
        data-listen-failed
        role="status"
        className="note-in pointer-events-auto flex max-w-3xl flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl bg-surface-2/95 py-2 pl-3.5 pr-2 text-[13px] text-fg/90 shadow-md ring-1 ring-fg/10"
      >
        <div className="min-w-0 flex-1 basis-72">
          <div className="truncate">«{t.title}» пока не включить</div>
          <div className="text-xs text-muted" title={f.reason ?? undefined}>
            {whyText(f)}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {t.preview && (
            <button
              className="rounded-full bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-fg"
              onClick={() => usePreview.getState().toggle({ key: t.deezer_id, url: t.preview!, title: t.title, artists: t.artists, cover: f.cover })}
            >
              {sounding ? "Пауза" : "Отрывок 30 с"}
            </button>
          )}
          {why?.drm_url && (
            <a className={second} href={why.drm_url} target="_blank" rel="noreferrer" title="Откроется в браузере">
              Слушать на SoundCloud
            </a>
          )}
          {/* a silent source would only be asked for nothing: it is searched again by itself */}
          {!f.retryAt && (
            <button className={second} onClick={() => useListen.getState().start(f.album, Math.max(0, f.album.tracks.indexOf(t)), false, true)}>
              Искать снова
            </button>
          )}
          <button
            className={second}
            onClick={() => {
              close();
              go({ page: "search", q: `${t.artists[0] ?? ""} ${t.title}`.trim() });
            }}
            title="Поиск: похожие записи на SoundCloud и YouTube, выбрать самому"
          >
            Выбрать другую запись
          </button>
          <button className="rounded-full p-1.5 text-muted hover:text-fg" onClick={close} title="Закрыть" aria-label="Закрыть">
            <IX size={14} />
          </button>
        </div>
      </div>
    </div>
  );
}
