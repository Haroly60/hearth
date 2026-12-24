// The window is being closed for the first time while music plays: said once what happens, and the other way is one press away.
import { useEffect, useState } from "react";

export function CloseAsk() {
  const [ask, setAsk] = useState<{ tray: boolean } | null>(null);
  useEffect(() => window.hearth?.win.onCloseAsk?.(setAsk), []);
  const say = (a: "stay" | "quit" | "cancel") => {
    setAsk(null);
    window.hearth?.win.closeAnswer?.(a);
  };
  useEffect(() => {
    if (!ask) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      say("cancel");
    };
    window.addEventListener("keydown", esc, true);
    return () => window.removeEventListener("keydown", esc, true);
  }, [ask]);
  if (!ask) return null;
  return (
    <div data-close-ask className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-6" onMouseDown={(e) => e.target === e.currentTarget && say("cancel")}>
      <div role="dialog" aria-modal className="w-full max-w-md rounded-xl bg-surface p-6 shadow-2xl ring-1 ring-fg/10">
        <h2 className="font-display text-xl font-semibold">Музыка будет играть дальше</h2>
        <p className="mt-3 text-sm text-muted">
          Закроется только окно. {ask.tray
            ? `Вернуть его, поставить на паузу или выйти совсем можно значком Hearth в трее${window.hearth?.platform === "win32" ? " (Windows может прятать его под стрелкой ˄ возле часов)" : ""}.`
            : "Чтобы вернуть его, запусти Hearth снова. Пауза и выход — на панели плеера системы."}
        </p>
        <p className="mt-2 text-sm text-muted">Это можно поменять: «Настройки → Программа».</p>
        <div className="mt-6 flex flex-wrap justify-end gap-2">
          <button className="rounded-full bg-surface-3 px-4 py-2 text-sm hover:bg-surface-2" onClick={() => say("quit")}>
            Всегда закрывать совсем
          </button>
          <button autoFocus className="rounded-full bg-accent px-4 py-2 text-sm font-semibold text-accent-fg" onClick={() => say("stay")}>
            Закрыть окно
          </button>
        </div>
      </div>
    </div>
  );
}
