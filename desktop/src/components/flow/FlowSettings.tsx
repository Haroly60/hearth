// The wave's own settings, used twice: in the panel on «Поток» and in Настройки → «Расположение» → «Поток»
// (owner 2026-12-07: the panel can be hidden, everything in it must stay reachable in the settings).
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { api } from "../../lib/api";
import { slideBack, useFlow, useNovelty } from "../../lib/flow";
import { useToast } from "../../lib/toast";
import { IUndo } from "../icons";
import { Slider } from "../Slider";

const mb = (b?: number) => (b == null ? "—" : `${Math.round(b / 1_048_576)} МБ`);

export function useFlowFill() {
  const qc = useQueryClient();
  const { data: st } = useQuery({ queryKey: ["flow"], queryFn: api.flowStatus, refetchInterval: 15_000 });
  const fill = async () => {
    try {
      await api.flowFill();
      useToast.getState().show({ text: "Ищу новые треки для «Потока»" }, 4000);
    } catch {
      useToast.getState().show({ text: "Не получилось пополнить «Поток»: Hearth не отвечает", action: { label: "Повторить", run: () => void fill() } });
    }
    setTimeout(() => qc.invalidateQueries({ queryKey: ["flow"] }), 1500);
  };
  const err = st?.error ? `${st.error}${st.retry_in ? ` через ${Math.max(1, Math.round(st.retry_in / 60))} мин.` : "."}` : null;
  return { st, err, fill };
}

export const noveltyText = (v: number) => (Math.round(v * 100) === 0 ? "только библиотека" : `новое ≈ ${Math.round(v * 100)}%`);

/** ↺: the app has moved the slider, and this is where it was */
export function SlideBack({ className = "" }: { className?: string }) {
  const moved = useFlow((s) => s.moved);
  const at = useNovelty();
  const own = useFlow((s) => s.novelty);
  if (moved == null || moved !== at) return null;
  return (
    <button
      data-slide-back
      onClick={slideBack}
      title={`В библиотеке мало похожего, поэтому Hearth сдвинул ползунок к новому. Вернуть на ${Math.round(own * 100)}%`}
      className={`rounded-full p-1 text-muted hover:bg-fg/10 hover:text-fg ${className}`}
    >
      <IUndo size={14} />
    </button>
  );
}

/** While the slider moves the word «Новое» turns into the share, in its own place (owner 2026-12-22: the bubble over
 * the thumb was annoying). `share={false}`: the share is written next to it anyway. */
/** `back`: ↺ beside it while it stands where the app has put it (on «Поток» that is by the share) */
export function Novelty({ share = true, back }: { share?: boolean; back?: boolean }) {
  const setNovelty = useFlow((s) => s.setNovelty);
  const novelty = useNovelty();
  const byHand = useRef(novelty);
  const [glide, setGlide] = useState(false);
  useLayoutEffect(() => {
    if (byHand.current === novelty) return;
    byHand.current = novelty;
    setGlide(true);
    const t = setTimeout(() => setGlide(false), 1600);
    return () => clearTimeout(t);
  }, [novelty]);
  const [moving, setMoving] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  const move = (v: number) => {
    byHand.current = v;
    setGlide(false);
    setNovelty(v);
    setMoving(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setMoving(false), 900);
  };
  return (
    <>
      <span className="text-muted">Знакомое</span>
      <Slider className="min-w-0 flex-1" min={0} max={1} step={0.05} value={novelty} onChange={move} label="Доля нового" glide={glide} />
      <span data-novelty-share className="relative text-muted" title={noveltyText(novelty)}>
        {/* the word keeps its room: the slider's length does not change under the pointer */}
        <span className={share && (moving || glide) ? "invisible" : ""}>Новое</span>
        {share && (moving || glide) && <span className="absolute inset-y-0 left-0 tabular-nums text-fg">{Math.round(novelty * 100)}%</span>}
        {back && <SlideBack className="absolute left-full top-1/2 ml-1.5 -translate-y-1/2" />}
      </span>
    </>
  );
}

export function FlowDetails() {
  const { st, err, fill } = useFlowFill();
  return (
    <div className="space-y-1 text-muted">
      {err && <div className="text-fg">{err}</div>}
      <div>
        Новых треков в запасе: <span className="tabular-nums text-fg">{st?.buffer ?? "—"}</span> из {st?.target ?? 20}
        {st?.loading ? `, скачивается ещё ${st.loading}` : ""}
      </div>
      <div>
        Кэш {mb(st?.bytes)} из {mb(st?.limit_bytes)}, лишнее удаляется само.
      </div>
      <div>Новое подбирается вокруг того, что сейчас звучит в «Потоке»; пока подходящего нет — играет знакомое.</div>
      <div>В библиотеку — только по ♥ или «+ в библиотеку».</div>
      {st?.error_detail && <div className="break-all font-mono text-xs text-danger">{st.error_detail}</div>}
      <button onClick={() => void fill()} className="mt-1 rounded-full bg-surface-3 px-3 py-1 hover:bg-accent hover:text-accent-fg">
        Пополнить сейчас
      </button>
    </div>
  );
}

/** under the picture's options in «Расположение» */
export function WaveSettings() {
  return (
    <div className="space-y-1.5 border-t border-surface-3 pt-2">
      <div className="flex items-center gap-2">
        <Novelty />
      </div>
      <details>
        <summary className="cursor-pointer text-muted hover:text-fg">Запас новых треков</summary>
        <div className="mt-1.5 pl-3">
          <FlowDetails />
        </div>
      </details>
    </div>
  );
}
