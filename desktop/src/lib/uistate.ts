// The interface's settings (localStorage) mirrored to <data>/ui-state.json (electron/uistate.ts), and taken back
// when this window's storage is empty: the move to the installed app, a new profile (owner 2026-12-18: «чтоб точно
// ни у кого ничего не потерялось»). Runs before any store reads localStorage (main.tsx imports the app after it).
const PREFIX = "hearth.";
const SAVE_MS = 60_000;

function snapshot(): string {
  const out: Record<string, string> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k?.startsWith(PREFIX)) out[k] = localStorage.getItem(k) ?? "";
  }
  return JSON.stringify({ savedAt: Date.now(), items: out });
}

/** true when settings were taken back from the file */
export function restoreUiState(): boolean {
  const bridge = window.hearth?.uiState;
  if (!bridge) return false;
  try {
    for (let i = 0; i < localStorage.length; i++) if (localStorage.key(i)?.startsWith(PREFIX)) return false; // ours are here
    const raw = bridge.load();
    if (!raw) return false;
    const { items } = JSON.parse(raw) as { items: Record<string, string> };
    let n = 0;
    for (const [k, v] of Object.entries(items ?? {})) {
      if (!k.startsWith(PREFIX)) continue;
      localStorage.setItem(k, v);
      n++;
    }
    return n > 0;
  } catch {
    return false;
  }
}

let last = "";
function save() {
  const s = snapshot();
  const body = s.slice(s.indexOf(',"items"')); // savedAt aside: unchanged settings are not written again
  if (body === last) return;
  last = body;
  window.hearth?.uiState?.save(s);
}

export function keepUiState() {
  if (!window.hearth?.uiState) return;
  setTimeout(save, 5000);
  setInterval(save, SAVE_MS);
  window.addEventListener("beforeunload", save);
  document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && save());
}
