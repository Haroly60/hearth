// «Слушать целиком»: the original of the next track was not found, only a censored / worse version (owner 2026-12-07).
import { useEffect, useState } from "react";

import { useListen, useListenOffer } from "../lib/listen";
import { useNav } from "../lib/nav";

const WAIT_S = 20; // nobody answers while the player is silent: the album goes on without the track

export function ListenOffer() {
  const o = useListenOffer();
  const id = o?.id;
  const counting = !!o?.autoSkip && !o.taking;
  const [left, setLeft] = useState(WAIT_S);
  useEffect(() => {
    setLeft(WAIT_S);
    if (!counting || id === undefined) return;
    const end = Date.now() + WAIT_S * 1000;
    const t = setInterval(() => {
      const s = Math.ceil((end - Date.now()) / 1000);
      setLeft(Math.max(0, s));
      if (s <= 0) {
        clearInterval(t);
        void useListen.getState().answer(id, false);
      }
    }, 500);
    return () => clearInterval(t);
  }, [id, counting]);
  if (!o) return null;
  const { offer } = o;
  const found = [offer.title, offer.source, offer.bitrate ? `${offer.bitrate} кбит/с` : null].filter(Boolean).join(" · ");
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-36 z-50 flex justify-center px-4">
      <div
        data-listen-offer
        role="dialog"
        aria-label="Оригинал не нашёлся"
        className="pointer-events-auto flex max-w-2xl flex-wrap items-center gap-x-4 gap-y-2 rounded-lg bg-surface-3 px-4 py-3 text-sm shadow-lg ring-1 ring-black/20"
      >
        <div className="min-w-0 flex-1 basis-64">
          <div className="truncate">«{o.title}»: оригинал не нашёлся</div>
          <div className="truncate text-xs text-muted" title={[found, ...offer.reasons].join("\n")}>
            Есть версия {offer.text}: {found}
          </div>
          {offer.down && (
            <div className="text-xs text-muted" data-offer-down>
              {offer.down.replace(/ — попробуй позже$/, "")}: оригинал, возможно, там — поищу его снова через 10 минут
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            disabled={o.taking}
            className="rounded-full bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-fg disabled:opacity-50"
            onClick={() => void useListen.getState().answer(o.id, true)}
          >
            {o.taking ? "Включаю…" : "Включить"}
          </button>
          <button
            disabled={o.taking}
            className="rounded-full border border-fg/20 px-3.5 py-1.5 text-xs tabular-nums hover:border-fg/50 disabled:opacity-50"
            onClick={() => void useListen.getState().answer(o.id, false)}
          >
            Пропустить{counting ? ` (${left})` : ""}
          </button>
          <button className="text-xs text-muted hover:text-fg hover:underline" onClick={() => useNav.getState().go({ page: "settings" })}>
            Настроить
          </button>
        </div>
      </div>
    </div>
  );
}
