// The wave's own settings, used twice: in the panel on «Поток» and in Настройки → «Расположение» → «Поток»
// (owner 2026-12-07: the panel can be hidden, everything in it must stay reachable in the settings).
import { useQuery, useQueryClient } from "@tanstack/react-query";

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

export function Novelty() {
  const { novelty, setNovelty } = useFlow();
  return (
    <>
      <span className="text-muted">Знакомое</span>
      <Slider className="min-w-0 flex-1" min={0} max={1} step={0.05} value={novelty} onChange={setNovelty} title={noveltyText(novelty)} bubble={noveltyText} />
      <span className="text-muted">Новое</span>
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
