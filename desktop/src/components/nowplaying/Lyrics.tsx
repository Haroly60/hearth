// Synced lyrics (SPEC §7.2 B). Timing comes straight from the AudioContext clock (minus output latency)
// on every animation frame, so the highlighted line follows what you actually hear.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { api, type Track } from "../../lib/api";
import { activeLine, parseLrc } from "../../lib/lrc";
import { engine } from "../../player/engine";
import { usePlayer } from "../../player/store";

function useOffset(track: Track, initial: number) {
  const [offset, setOffset] = useState(initial);
  const qc = useQueryClient();
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => setOffset(initial), [initial, track.id]);
  const change = (v: number) => {
    const next = Math.round(v / 100) * 100;
    setOffset(next);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      api.lyricsOffset(track.id, next).then(() => qc.invalidateQueries({ queryKey: ["lyrics", track.id] }));
    }, 500);
  };
  return [offset, change] as const;
}

export function Lyrics({ track }: { track: Track }) {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ["lyrics", track.id], queryFn: () => api.lyrics(track.id) });
  const parsed = useMemo(() => parseLrc(data?.text ?? ""), [data?.text]);
  const [offset, setOffset] = useOffset(track, data?.offset_ms ?? 0);
  const [active, setActive] = useState(-1);
  const [pos, setPos] = useState(0); // ms, only updated while a word-synced line is active
  const [busy, setBusy] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const seek = usePlayer((s) => s.seek);
  const offsetRef = useRef(offset);
  offsetRef.current = offset;

  // per-frame clock -> active line (state changes only when the line changes)
  useEffect(() => {
    if (!parsed.synced) return;
    let raf = 0;
    let lastIdx = -2;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      if (engine.currentId() !== track.id) return;
      const p = engine.audiblePosition() * 1000 - offsetRef.current;
      const idx = activeLine(parsed.lines, p);
      if (idx !== lastIdx) {
        lastIdx = idx;
        setActive(idx);
      }
      if (parsed.wordSynced) setPos(p);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [parsed, track.id]);

  // keep the active line vertically centred
  useLayoutEffect(() => {
    const box = listRef.current;
    const el = box?.querySelector<HTMLElement>(`[data-line="${Math.max(0, active)}"]`);
    if (!box || !el) return;
    box.style.transform = `translateY(${box.parentElement!.clientHeight / 2 - el.offsetTop - el.offsetHeight / 2}px)`;
  }, [active, parsed]);

  const refetch = async () => {
    setBusy(true);
    try {
      const r = await api.lyricsRefetch(track.id);
      qc.setQueryData(["lyrics", track.id], r);
      qc.invalidateQueries({ queryKey: ["tracks"] });
    } finally {
      setBusy(false);
    }
  };

  if (isLoading) return null;

  if (!parsed.lines.length)
    return (
      <div className="flex h-full flex-col items-start justify-center gap-4">
        <div className="font-display text-3xl font-semibold text-fg/90">Текст не найден</div>
        <div className="flex gap-3">
          <button onClick={refetch} disabled={busy} className="rounded-full bg-fg px-4 py-1.5 text-sm font-medium text-bg disabled:opacity-50">
            {busy ? "Ищу…" : "Найти ещё раз"}
          </button>
        </div>
      </div>
    );

  if (!parsed.synced)
    return (
      <div className="h-full overflow-y-auto py-[30vh] pr-4">
        <div className="mb-6 flex items-center gap-3 text-xs uppercase tracking-[0.12em] text-fg/50">
          Текст без синхронизации
          <button onClick={refetch} disabled={busy} className="normal-case tracking-normal underline hover:text-fg">
            {busy ? "ищу…" : "найти синхронизированный"}
          </button>
          <button disabled title="Выравнивание по аудио (stable-ts / WhisperX) выполняется на hub-е; появится позже" className="normal-case tracking-normal text-fg/30">
            синхронизировать по аудио
          </button>
        </div>
        {parsed.lines.map((l, i) => (
          <p key={i} className="font-display mb-3 text-2xl font-semibold leading-snug text-fg/80">
            {l.text}
          </p>
        ))}
      </div>
    );

  return (
    <div className="relative h-full">
      <div className="h-full overflow-hidden" style={{ maskImage: "linear-gradient(transparent, #000 18%, #000 82%, transparent)" }}>
      <div ref={listRef} className="will-change-transform" style={{ transition: "transform 0.55s cubic-bezier(.2,.7,.2,1)" }}>
        {parsed.lines.map((l, i) => {
          const isActive = i === active;
          const past = i < active;
          return (
            <p
              key={i}
              data-line={i}
              onClick={() => seek(l.t + offset + 1)}
              className={`font-display cursor-pointer py-2 text-[28px] font-semibold leading-snug transition-[color,opacity,transform] duration-300 hover:opacity-100 @max-[900px]:text-xl ${
                isActive ? "origin-left scale-[1.04] text-fg" : past ? "text-fg/35" : "text-fg/45"
              }`}
            >
              {l.text ? (
                isActive && l.words?.length ? (
                  l.words.map((w, k) => (
                    <span key={k} className={`transition-colors duration-150 ${w.t <= pos ? "text-fg" : "text-fg/40"}`}>
                      {w.text}
                    </span>
                  ))
                ) : (
                  l.text
                )
              ) : (
                <span className="tracking-[0.4em] text-fg/40">♪</span>
              )}
            </p>
          );
        })}
      </div>
      </div>
      <OffsetControl offset={offset} onChange={setOffset} />
    </div>
  );
}

function OffsetControl({ offset, onChange }: { offset: number; onChange: (v: number) => void }) {
  const fmt = (ms: number) => `${ms > 0 ? "+" : ""}${(ms / 1000).toFixed(1)} с`;
  const btn = "h-7 rounded-full px-2.5 text-xs text-fg/80 hover:bg-white/10 hover:text-fg";
  return (
    <div className="absolute bottom-3 right-0 flex items-center gap-1 rounded-full bg-black/35 px-1.5 py-1 text-fg">
      <button className={btn} onClick={() => onChange(offset - 100)} title="Текст раньше на 0,1 с">
        −0,1
      </button>
      <button className={`${btn} tnum min-w-16`} onClick={() => onChange(0)} title="Сдвиг текста (клик: сбросить)">
        {fmt(offset)}
      </button>
      <button className={btn} onClick={() => onChange(offset + 100)} title="Текст позже на 0,1 с">
        +0,1
      </button>
    </div>
  );
}
