import { useToast } from "../lib/toast";
import { IX } from "./icons";

/** lib/toast.ts: above the player bar, in the middle of the page */
export function ToastHost() {
  const t = useToast((s) => s.toast);
  const hide = useToast((s) => s.hide);
  const hold = useToast((s) => s.hold);
  if (!t) return null;
  return (
    <div data-toast className="pointer-events-none fixed inset-x-0 bottom-24 z-50 flex justify-center px-4">
      <div
        key={t.id}
        onMouseEnter={() => hold(true)}
        onMouseLeave={() => hold(false)}
        className="note-in pointer-events-auto flex max-w-xl items-center gap-1 rounded-2xl bg-surface-2/95 py-1 pl-3.5 pr-1.5 text-[13px] text-fg/90 shadow-md ring-1 ring-fg/10"
      >
        <span className="min-w-0 line-clamp-3">{t.text}</span>
        {t.action && (
          <button
            className="ml-1 shrink-0 rounded-full px-2.5 py-1 font-semibold text-accent hover:bg-fg/10"
            onClick={() => {
              t.action!.run();
              hide();
            }}
          >
            {t.action.label}
          </button>
        )}
        <button className="shrink-0 rounded-full p-1 text-muted hover:text-fg" onClick={hide} title="Закрыть">
          <IX size={12} />
        </button>
      </div>
    </div>
  );
}
