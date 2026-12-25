// Synced lyrics (SPEC §7.2 B). Timing comes straight from the AudioContext clock (minus output latency)
// many times a second, so the highlighted line follows what you actually hear.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type WheelEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { api, type Track } from "../../lib/api";
import { activeLine, parseLrc } from "../../lib/lrc";
import { useToast } from "../../lib/toast";
import { useUI } from "../../lib/nav";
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

const GLIDE = (byHand: boolean) => `transform ${byHand ? "0.12s ease-out" : "0.55s cubic-bezier(.2,.7,.2,1)"}`;

export function Lyrics({ track, centered }: { track: Track; centered?: boolean }) {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ["lyrics", track.id], queryFn: () => api.lyrics(track.id) });
  const parsed = useMemo(() => parseLrc(data?.text ?? ""), [data?.text]);
  const [offset, setOffset] = useOffset(track, data?.offset_ms ?? 0);
  const [active, setActive] = useState(-1);
  const [words, setWords] = useState(0); // of the active line: how many are sung already
  const [busy, setBusy] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const seek = usePlayer((s) => s.seek);
  const offsetRef = useRef(offset);
  offsetRef.current = offset;

  // clock -> active line (state changes only when the line, or the word, changes)
  useEffect(() => {
    if (!parsed.synced) return;
    let timer = 0;
    let lastIdx = -2;
    // line by line: 10 times a second is enough to switch lines on time; word by word: 30 (a word lights up over 150 ms). Until
    // 2026-12-24 the whole text was rendered anew on every frame of the screen for it
    const tick = () => {
      timer = window.setTimeout(tick, parsed.wordSynced ? 33 : 100);
      if (engine.currentId() !== track.id) return;
      const p = engine.audiblePosition() * 1000 - offsetRef.current;
      const idx = activeLine(parsed.lines, p);
      if (idx !== lastIdx) {
        lastIdx = idx;
        setActive(idx);
      }
      if (parsed.wordSynced) setWords(parsed.lines[idx]?.words?.filter((w) => w.t <= p).length ?? 0);
    };
    tick();
    return () => clearTimeout(timer);
  }, [parsed, track.id]);

  // the wheel scrolls the synced text too (owner 2026-12-05): the active line stops being followed while you
  // read ahead / back, and the view returns to it 4 s after the last wheel turn (or at once with «к текущей»)
  const [view, setView] = useState<number | null>(null); // the text's point (px) held at the centre; null = follow
  const idle = useRef<number | undefined>(undefined);
  const snap = useUI((u) => u.lyricsSnap); // Настройки → «Возвращать текст к текущей строке»
  const back = () => {
    window.clearTimeout(idle.current);
    setView(null);
  };
  useEffect(() => back, [track.id]);
  // the point held in place is the middle of the line's FIRST row: however the text wraps, a line starts where the
  // one before it started (owner 2026-12-23)
  const activeMid = () => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-line="${Math.max(0, active)}"]`);
    if (!el) return 0;
    const cs = getComputedStyle(el);
    return el.offsetTop + parseFloat(cs.paddingTop) + (parseFloat(cs.lineHeight) || el.offsetHeight) / 2;
  };
  const onWheel = (e: WheelEvent) => {
    const box = listRef.current;
    if (!box) return;
    const dy = e.deltaMode === 1 ? e.deltaY * 32 : e.deltaY;
    setView((v) => Math.max(0, Math.min(box.scrollHeight, (v ?? activeMid()) + dy)));
    window.clearTimeout(idle.current);
    if (snap) idle.current = window.setTimeout(back, 4000);
  };

  // keep the active line (or the point scrolled to) vertically centred
  const place = useRef((_glide: boolean) => {});
  place.current = (glide) => {
    const box = listRef.current;
    if (!box) return;
    if (!glide) box.style.transition = "none";
    box.style.transform = `translateY(${box.parentElement!.clientHeight / 2 - (view ?? activeMid())}px)`;
    if (!glide) {
      void box.offsetHeight; // applied without the glide, before it is back
      box.style.transition = GLIDE(view !== null);
    }
  };
  const shownFor = useRef<unknown>(null);
  useLayoutEffect(() => {
    place.current(shownFor.current === parsed); // a text just opened stands in its place at once
    shownFor.current = parsed;
  }, [active, parsed, view]);
  // the queue opened / the window resized: the text wraps anew, and the line flew away until the next one came (owner
  // 2026-12-23). An observer runs before the frame is painted: the line does not move at all
  useLayoutEffect(() => {
    const box = listRef.current;
    if (!box) return;
    let was = box.scrollHeight;
    const ro = new ResizeObserver(() => {
      const now = box.scrollHeight;
      const k = was ? now / was : 1;
      was = now;
      place.current(false);
      if (k !== 1) setView((v) => (v === null ? null : v * k)); // scrolled by hand: about the same words stay
    });
    ro.observe(box);
    ro.observe(box.parentElement!);
    return () => ro.disconnect();
  }, [parsed, isLoading]);

  // never looked up / stale «not found»: one background lookup, the panel shows «Ищу текст…» meanwhile
  const auto = !!data?.retry;
  useEffect(() => {
    if (!auto) return;
    let alive = true;
    setBusy(true);
    api
      .lyricsRefetch(track.id, true)
      .then((r) => alive && qc.setQueryData(["lyrics", track.id], r))
      .catch(() => {})
      .finally(() => alive && setBusy(false));
    return () => {
      alive = false;
    };
  }, [auto, track.id, qc]);

  const shown = useRef<string | null>(null); // whose words are on the screen now
  useEffect(() => {
    shown.current = track.id;
    return () => void (shown.current = null);
  }, [track.id]);
  const refetch = async () => {
    setBusy(true);
    // said only where it was asked: a minute later, over another page, it read as «the track was not found» (owner 2026-12-25)
    const say = (text: string) => shown.current === track.id && useToast.getState().show({ text });
    try {
      const had = parsed.lines.length;
      const r = await api.lyricsRefetch(track.id);
      qc.setQueryData(["lyrics", track.id], r);
      qc.invalidateQueries({ queryKey: ["tracks"] });
      if (!r.text) say(`Текста песни «${track.title}» пока нигде нет`);
      else if (had && !parseLrc(r.text).synced) say(`Синхронизированного текста песни «${track.title}» пока нет`);
    } catch {
      say("Не получилось поискать текст песни. Попробуй ещё раз");
    } finally {
      setBusy(false);
    }
  };

  if (isLoading) return null;

  if (!parsed.lines.length)
    return (
      <div className={`flex h-full flex-col justify-center gap-4 ${centered ? "items-center text-center" : "items-start"}`}>
        <div className="font-display text-3xl font-semibold text-fg/90">{auto && busy ? "Ищу текст…" : "Текст не найден"}</div>
        {!(auto && busy) && (
          <div className="max-w-md text-sm text-fg/50">
            Искали в LRCLIB и дополнительных источниках. Повторный поиск будет сам через 30 дней.
          </div>
        )}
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
      <div
        className="h-full overflow-hidden"
        onWheel={onWheel}
        style={{ maskImage: "linear-gradient(transparent, #000 18%, #000 82%, transparent)" }}
      >
      <div
        ref={listRef}
        className="will-change-transform"
        style={{ transition: GLIDE(view !== null) }}
      >
        {parsed.lines.map((l, i) => {
          const isActive = i === active;
          const past = i < active;
          return (
            <p
              key={i}
              data-line={i}
              onClick={() => seek(l.t + offset + 1)}
              className={`font-display cursor-pointer py-2 pr-[5%] text-[28px] font-semibold leading-snug transition-[color,opacity,transform] duration-300 hover:opacity-100 @max-[900px]:text-xl ${
                isActive ? "origin-left scale-[1.04] text-fg" : past ? "text-fg/35" : "text-fg/45"
              }`}
            >
              {l.text ? (
                isActive && l.words?.length ? (
                  l.words.map((w, k) => (
                    <span key={k} className={`transition-colors duration-150 ${k < words ? "text-fg" : "text-fg/40"}`}>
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
      {view !== null && (
        <button
          onClick={back}
          className="absolute bottom-3 left-0 rounded-full bg-black/35 px-3 py-1.5 text-xs text-fg/80 hover:bg-black/50 hover:text-fg"
        >
          К текущей строке
        </button>
      )}
      <OffsetControl offset={offset} onChange={setOffset} />
    </div>
  );
}

function OffsetControl({ offset, onChange }: { offset: number; onChange: (v: number) => void }) {
  const fmt = (ms: number) => `${ms > 0 ? "+" : ""}${(ms / 1000).toFixed(1)} с`;
  // [ / ] = −/+0,1 с, \ = сброс (physical keys: work in any layout)
  const ref = useRef({ offset, onChange });
  ref.current = { offset, onChange };
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || e.ctrlKey || e.altKey || e.metaKey) return;
      const { offset: o, onChange: set } = ref.current;
      if (e.code === "BracketLeft") set(o - 100);
      else if (e.code === "BracketRight") set(o + 100);
      else if (e.code === "Backslash") set(0);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);
  const btn = "h-7 rounded-full px-2.5 text-xs text-fg/80 hover:bg-white/10 hover:text-fg";
  return (
    <div className="absolute bottom-3 right-0 flex items-center gap-1 rounded-full bg-black/35 px-1.5 py-1 text-fg">
      <button className={btn} onClick={() => onChange(offset - 100)} title="Текст раньше на 0,1 с ( [ )">
        −0,1
      </button>
      <span className="tnum min-w-14 text-center text-xs text-fg/80" title="Сдвиг текста для этого трека (сохраняется и синхронизируется)">
        {fmt(offset)}
      </span>
      <button className={btn} onClick={() => onChange(offset + 100)} title="Текст позже на 0,1 с ( ] )">
        +0,1
      </button>
      <button className={`${btn} disabled:opacity-30`} disabled={offset === 0} onClick={() => onChange(0)} title="Сбросить сдвиг ( \ )">
        сброс
      </button>
    </div>
  );
}
