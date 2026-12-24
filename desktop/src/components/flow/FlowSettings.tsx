// The wave's own settings, used twice: in the panel on «Поток» and in Настройки → «Расположение» → «Поток»
// (owner 2026-12-07: the panel can be hidden, everything in it must stay reachable in the settings).
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { api } from "../../lib/api";
import { useFlow } from "../../lib/flow";
import { useToast } from "../../lib/toast";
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

/** What the slider says, or what the wave has settled on by itself (Core: recs/circle.py): the library has little like that artist */
export function useNoveltyText(): { text: string; hint?: string } {
  const novelty = useFlow((s) => s.novelty);
  const by = useFlow((s) => (s.seed && s.seed.kind !== "new" && s.seed.kind !== "mood" ? s.seed.name : null));
  const { data } = useQuery({ queryKey: ["flow"], queryFn: api.flowStatus, refetchInterval: 15_000 });
  const share = by ? data?.share : null;
  if (!share || share <= novelty) return { text: noveltyText(novelty) };
  return { text: `авто: новое ≈ ${Math.round(share * 100)}%`, hint: `В библиотеке мало похожего на «${by}», поэтому нового больше, чем на ползунке. В обычном «Потоке» доля остаётся как на ползунке.` };
}

/** While the slider moves the word «Новое» turns into the share, in its own place (owner 2026-12-22: the bubble over
 * the thumb was annoying). `share={false}`: the share is written next to it anyway. */
export function Novelty({ share = true }: { share?: boolean }) {
  const { novelty, setNovelty } = useFlow();
  const [moving, setMoving] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  const move = (v: number) => {
    setNovelty(v);
    setMoving(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setMoving(false), 900);
  };
  return (
    <>
      <span className="text-muted">Знакомое</span>
      <Slider className="min-w-0 flex-1" min={0} max={1} step={0.05} value={novelty} onChange={move} label="Доля нового" />
      <span data-novelty-share className="relative text-muted" title={noveltyText(novelty)}>
        {/* the word keeps its room: the slider's length does not change under the pointer */}
        <span className={share && moving ? "invisible" : ""}>Новое</span>
        {share && moving && <span className="absolute inset-y-0 left-0 tabular-nums text-fg">{Math.round(novelty * 100)}%</span>}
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
