// The wave's own settings, used twice: in the panel on «Поток» and in Настройки → «Расположение» → «Поток»
// (owner 2026-12-07: the panel can be hidden, everything in it must stay reachable in the settings).
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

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
      <Slider className="min-w-0 flex-1" min={0} max={1} step={0.05} value={novelty} onChange={setNovelty} title={noveltyText(novelty)} />
      <span className="text-muted">Новое</span>
    </>
  );
}

/** Songs «people also listen to», an extra for whoever wants it (owner 2026-12-08: not pushed on anyone): one quiet line
 * next to where the new tracks come from, the rest opens from it. `row`: as a line of Настройки → «Поиск, тексты и фото». */
export function LastFm({ row }: { row?: boolean }) {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["lastfm"], queryFn: api.lastfm, staleTime: Infinity });
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!data) return null;
  const run = async (what: () => Promise<{ on: boolean }>) => {
    setBusy(true);
    setErr(null);
    try {
      qc.setQueryData(["lastfm"], await what());
      setOpen(false);
      setKey("");
    } catch (e) {
      const said = /"detail":"([^"]+)"/.exec(String(e))?.[1]; // Core says what to do
      setErr(said ?? "Hearth не ответил. Попробуй ещё раз.");
    } finally {
      setBusy(false);
    }
  };
  const link = "text-fg underline decoration-surface-3 underline-offset-2 hover:decoration-current disabled:opacity-50";
  return (
    <div data-lastfm>
      {row ? (
        <div className="flex items-center justify-between gap-6">
          <div>
            <div className="text-sm">Похожие песни с Last.fm</div>
            <div className="text-xs text-muted">
              {data.on
                ? "Подключено. «Поток» ищет новое ещё и по тому, что слушают люди, которым нравится та же песня."
                : "Необязательное дополнение для «Потока»: больше новых песен, похожих на те, что ты дослушал. Нужен бесплатный ключ."}
            </div>
          </div>
          <button
            disabled={busy}
            aria-expanded={data.on ? undefined : open}
            className="shrink-0 rounded-full bg-surface-2 px-4 py-1.5 text-xs hover:bg-surface-3 disabled:opacity-50"
            onClick={() => (data.on ? void run(api.lastfmOff) : setOpen(!open))}
          >
            {data.on ? "Отключить" : open ? "Не надо" : "Подключить"}
          </button>
        </div>
      ) : data.on ? (
        <div>
          Похожие песни ещё и с Last.fm.{" "}
          <button disabled={busy} className={link} onClick={() => void run(api.lastfmOff)}>
            Отключить
          </button>
        </div>
      ) : (
        <div>
          Исполнителей подсказывает Deezer. Похожие песни может добавить Last.fm.{" "}
          <button className={link} aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "Не надо" : "Подключить"}
          </button>
        </div>
      )}
      {!data.on && open && (
        <form
          className={`mt-2 space-y-2 border-l-2 border-surface-3 pl-3 ${row ? "max-w-xl text-xs text-muted" : ""}`}
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => api.lastfmConnect(key));
          }}
        >
          <div>
            «Поток» будет узнавать, что ещё слушают люди, которым нравится та же песня. Нужен бесплатный ключ:{" "}
            <a className={link} href="https://www.last.fm/api/account/create" target="_blank" rel="noreferrer">
              получить на Last.fm
            </a>
            . Впиши в форму любое название и описание, а потом скопируй оттуда «API key».
          </div>
          <div className="flex gap-2">
            <input
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder="API key"
              spellCheck={false}
              autoFocus
              className="min-w-0 flex-1 rounded-md bg-surface-3 px-2 py-1 font-mono text-fg outline-none placeholder:font-sans placeholder:text-faint"
            />
            <button disabled={busy || !key.trim()} className="rounded-full bg-surface-3 px-3 py-1 text-fg hover:bg-accent hover:text-accent-fg disabled:opacity-50">
              {busy ? "Проверяю…" : "Готово"}
            </button>
          </div>
          <div className="text-faint">Last.fm увидит названия нескольких песен из «Потока». История прослушиваний туда не отправляется.</div>
        </form>
      )}
      {err && <div className={`mt-1 text-danger ${row ? "text-xs" : ""}`}>{err}</div>}
    </div>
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
      <LastFm />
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
