// Minimize / maximize / close. The window is frameless on Linux (niri draws no titlebar)
// and uses a hidden titlebar on Windows, so the app has to provide these itself.
import { IX } from "./icons";

const btn = "no-drag flex h-8 w-9 items-center justify-center rounded-sm text-muted transition-colors hover:bg-surface-2 hover:text-fg";

export function WindowControls({ onDark }: { onDark?: boolean }) {
  const w = window.hearth?.win;
  if (!w) return null;
  const tone = onDark ? "!text-white/75 hover:!bg-white/15 hover:!text-white" : "";
  return (
    <div className="no-drag flex items-center gap-0.5">
      <button className={`${btn} ${tone}`} onClick={() => w.minimize()} title="Свернуть">
        <svg width="14" height="14" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <path d="M5 12h14" />
        </svg>
      </button>
      <button className={`${btn} ${tone}`} onClick={() => w.maximize()} title="Развернуть">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <rect x="4" y="4" width="16" height="16" rx="2" />
        </svg>
      </button>
      <button
        className={`${btn} ${tone} hover:!bg-[#c42b1c] hover:!text-white`}
        onClick={() => w.close()}
        title="Закрыть"
      >
        <IX size={16} />
      </button>
    </div>
  );
}
