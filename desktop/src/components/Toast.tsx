import { useToast } from "../lib/toast";
import { IX } from "./icons";

/** lib/toast.ts: above the player bar, in the middle of the page */
export function ToastHost() {
  const t = useToast((s) => s.toast);
  const hide = useToast((s) => s.hide);
  if (!t) return null;
  return (
    <div data-toast className="pointer-events-none fixed inset-x-0 bottom-24 z-50 flex justify-center px-4">
      <div
        key={t.id}
        className="pointer-events-auto flex max-w-xl items-center gap-3 rounded-3xl bg-surface-3 py-2 pl-4 pr-2 text-sm shadow-lg ring-1 ring-black/20"
      >
        <span className="min-w-0 line-clamp-3">{t.text}</span>
        {t.action && (
          <button
            className="shrink-0 rounded-full bg-accent px-3 py-1 text-xs font-semibold text-accent-fg"
            onClick={() => {
              t.action!.run();
              hide();
            }}
          >
            {t.action.label}
          </button>
        )}
        <button className="shrink-0 rounded-full p-1 text-muted hover:text-fg" onClick={hide} title="Закрыть">
          <IX size={14} />
        </button>
      </div>
    </div>
  );
}
