// «Не та версия»: the question what is wrong, «теперь нормально?» when another version is found, the rows in «Проверить».
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { api, type Complaint, type Version } from "../lib/api";
import { CENSOR, KINDS, playFound, refreshComplaints, useComplain, useComplaints } from "../lib/complaint";
import { fmtTime } from "../lib/format";
import { useListenOffer } from "../lib/listen";
import { useNav } from "../lib/nav";
import { useToast } from "../lib/toast";
import { usePlayer } from "../player/store";
import { IX } from "./icons";
import { Preview } from "./IngestList";

const SOURCE: Record<string, string> = { youtube: "YouTube", soundcloud: "SoundCloud", hitparad: "hitparad.fm", friend: "у друга", soulseek: "Soulseek" };
const describe = (v: Version) =>
  [v.title, v.by, SOURCE[v.source] ?? v.source, v.duration_ms ? fmtTime(v.duration_ms) : null].filter(Boolean).join(" · ");
const main = "rounded-full bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-fg disabled:opacity-50";
const plain = "rounded-full border border-fg/20 px-3.5 py-1.5 text-xs hover:border-fg/50 disabled:opacity-50";

export function ComplaintDialog() {
  const { track, atMs } = useComplain();
  const qc = useQueryClient();
  const [step, setStep] = useState<"kind" | "censor" | "other">("kind");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const id = track?.id;
  const close = () => useComplain.setState({ track: null });
  useEffect(() => {
    setStep("kind");
    setNote("");
    if (!id) return;
    const h = (e: KeyboardEvent) => e.key === "Escape" && useComplain.setState({ track: null });
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [id]);
  if (!track) return null;
  const send = async (kind: Complaint["kind"], detail?: string) => {
    setBusy(true);
    try {
      await api.complain(track.id, { kind, detail, note: note.trim() || undefined, at_ms: atMs });
      close();
      useToast.getState().show({ text: `Ищу другую версию «${track.title}». Музыка не прервётся` });
    } catch {
      useToast.getState().show({ text: "Не получилось начать поиск. Попробуй ещё раз" });
    } finally {
      setBusy(false);
      refreshComplaints(qc);
    }
  };
  const row = "block w-full rounded-md px-3 py-2 text-left text-sm hover:bg-surface-2 disabled:opacity-50";
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div data-complaint role="dialog" aria-label="Что не так?" className="w-full max-w-sm rounded-lg bg-surface p-4 shadow-lg ring-1 ring-black/20">
        <div className="mb-2 flex items-start gap-3 px-3">
          <div className="min-w-0 flex-1">
            <div className="font-display text-lg font-semibold">{step === "censor" ? "Как звучит цензура?" : "Что не так?"}</div>
            <div className="truncate text-xs text-muted">
              {track.artists.join(", ")} — {track.title}
            </div>
          </div>
          <button className="rounded-full p-1 text-muted hover:text-fg" onClick={close} title="Закрыть">
            <IX size={16} />
          </button>
        </div>
        {step === "kind" &&
          KINDS.map((k) => (
            <button
              key={k.id}
              disabled={busy}
              className={row}
              onClick={() => (k.id === "censor" || k.id === "other" ? setStep(k.id) : void send(k.id))}
            >
              {k.label}
              {k.hint && <span className="block text-xs text-muted">{k.hint}</span>}
            </button>
          ))}
        {step === "censor" && (
          <>
            {CENSOR.map((d) => (
              <button key={d.id} disabled={busy} className={row} onClick={() => void send("censor", d.id)}>
                {d.label}
              </button>
            ))}
            <button disabled={busy} className={`${row} text-muted`} onClick={() => void send("censor")}>
              Не важно, просто найди без цензуры
            </button>
          </>
        )}
        {step === "other" && (
          <form
            className="space-y-3 px-3 pt-1"
            onSubmit={(e) => {
              e.preventDefault();
              void send("other");
            }}
          >
            <input
              autoFocus
              value={note}
              maxLength={500}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Например: хрипит, тихий звук"
              className="w-full rounded-md bg-surface-2 px-3 py-2 text-sm outline-none"
            />
            <button disabled={busy} className={main}>
              Искать другую
            </button>
          </form>
        )}
      </div>
    </div>
  );
}

function useAct() {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const act = (fn: () => Promise<unknown>) => () => {
    setBusy(true);
    fn()
      .catch(() => useToast.getState().show({ text: "Не получилось. Попробуй ещё раз" }))
      .finally(() => {
        setBusy(false);
        refreshComplaints(qc);
      });
  };
  return [busy, act] as const;
}

/** The answer to a search started in this session: a card for a version found, a note when there is none.
 * Older unanswered ones wait in «Проверить». */
export function ComplaintAsk() {
  const { data } = useComplaints();
  const listen = useListenOffer();
  const onReview = useNav((s) => s.route.page === "review");
  const [busy, act] = useAct();
  const [asked, setAsked] = useState<Complaint["id"][]>([]);
  const searching = useRef(new Set<string>());
  useEffect(() => {
    for (const c of data ?? []) {
      if (c.status === "searching") {
        searching.current.add(c.id);
        setAsked((a) => (a.includes(c.id) ? a.filter((x) => x !== c.id) : a));
        continue;
      }
      if (!searching.current.delete(c.id)) continue;
      if (c.status === "not_found")
        useToast.getState().show(
          { text: `«${c.title}»: ${c.message ?? "другой версии не нашлось"}`, action: { label: "Проверить", run: () => useNav.getState().go({ page: "review" }) } },
          12_000,
        );
      else {
        // the new file is in place: the queue takes it, what sounds now plays to its end
        if (c.status === "found" && c.track) usePlayer.getState().patchTrack(c.track.id, c.track);
        setAsked((a) => [...a, c.id]);
      }
    }
  }, [data]);
  const c = data?.find((x) => asked.includes(x.id) && (x.status === "found" || x.status === "review"));
  if (!c || listen || onReview) return null; // the same question is a row there
  const later = () => setAsked((a) => a.filter((x) => x !== c.id));
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-36 z-40 flex justify-center px-4">
      <div
        data-complaint-ask
        role="dialog"
        aria-label="Другая версия"
        className="pointer-events-auto flex max-w-2xl flex-wrap items-center gap-x-4 gap-y-2 rounded-lg bg-surface-3 px-4 py-3 text-sm shadow-lg ring-1 ring-black/20"
      >
        <div className="min-w-0 flex-1 basis-64">
          <div className="truncate">
            {c.status === "found" ? "Нашёл другую версию. Теперь нормально?" : "Есть другая версия, но я не уверен, что это она"}
          </div>
          {c.found && (
            <div className="truncate text-xs text-muted" title={[describe(c.found), c.message].filter(Boolean).join("\n")}>
              «{c.title}»: {describe(c.found)}
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Answer c={c} busy={busy} act={act} />
          <button className="rounded-full p-1 text-muted hover:text-fg" onClick={later} title="Ответить потом: останется в «Проверить»">
            <IX size={14} />
          </button>
        </div>
      </div>
    </div>
  );
}

function Answer({ c, busy, act }: { c: Complaint; busy: boolean; act: ReturnType<typeof useAct>[1] }) {
  return (
    <>
      {c.status === "review" && c.item_id ? (
        <Preview id={c.item_id} />
      ) : (
        <button className={plain} onClick={() => playFound(c)} title="Включить с того места, где была проблема">
          Послушать
        </button>
      )}
      <button disabled={busy} className={main} onClick={act(() => api.complaintAnswer(c.id, true))}>
        {c.status === "review" ? "Взять её" : "Да"}
      </button>
      <button disabled={busy} className={plain} onClick={act(() => api.complaintAnswer(c.id, false))} title="Эту больше не брать, искать другую">
        {c.status === "review" ? "Искать дальше" : "Нет, ищи дальше"}
      </button>
    </>
  );
}

/** «Проверить»: complaints without a good version yet. */
export function ComplaintReview() {
  const { data } = useComplaints();
  if (!data?.length) return null;
  return (
    <section>
      <h2 className="font-display mb-2 text-lg font-semibold">Не та версия · {data.length}</h2>
      {data.map((c) => (
        <Row key={c.id} c={c} />
      ))}
    </section>
  );
}

function Row({ c }: { c: Complaint }) {
  const [busy, act] = useAct();
  const [open, setOpen] = useState(false);
  const what = [KINDS.find((k) => k.id === c.kind)?.label, CENSOR.find((d) => d.id === c.detail)?.label.toLowerCase()].filter(Boolean).join(": ");
  const state = {
    searching: `ищу другую${c.stage ? `: ${c.stage}` : "…"}`,
    found: c.found ? `заменил на: ${describe(c.found)}. Теперь нормально?` : "заменил. Теперь нормально?",
    review: `не уверен: ${[c.found && describe(c.found), c.message].filter(Boolean).join("; ")}`,
    not_found: c.message ?? "другой версии не нашлось",
  }[c.status];
  return (
    <div data-complaint-row className="border-b border-surface-2 py-3 text-sm">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-64">
          <div className="truncate font-medium">
            {c.artists.join(", ")} — {c.title}
          </div>
          <div className="truncate text-xs text-muted" title={state}>
            {what} · {state}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {(c.status === "found" || c.status === "review") && <Answer c={c} busy={busy} act={act} />}
          {c.status === "not_found" && (
            <button disabled={busy} className={plain} onClick={act(() => api.complaintRetry(c.id))}>
              Искать ещё раз
            </button>
          )}
          {c.status !== "searching" && c.versions.length > 0 && (
            <button className={plain} onClick={() => setOpen(!open)}>
              {open ? "Свернуть" : "Выбрать самому"}
            </button>
          )}
          <button disabled={busy} className="text-xs text-muted hover:text-fg hover:underline" onClick={act(() => api.complaintClose(c.id))}>
            Оставить как есть
          </button>
        </div>
      </div>
      {open && c.status !== "searching" && (
        <div className="mt-2 max-h-72 overflow-y-auto rounded-md bg-surface-2 p-1">
          {c.versions.map((v) => (
            <div key={v.key} className="flex items-center gap-3 px-2 py-1.5">
              <div className={`min-w-0 flex-1 truncate ${v.refused ? "text-muted" : ""}`} title={[describe(v), ...v.why].join("\n")}>
                {describe(v)}
                {v.refused && <span className="text-faint"> · уже не подошла</span>}
              </div>
              {v.url && (
                <button className="shrink-0 text-xs text-muted hover:text-fg hover:underline" onClick={() => window.open(v.url!)} title="Послушать в браузере">
                  Открыть
                </button>
              )}
              <button disabled={busy} className={plain} onClick={act(() => api.complaintPick(c.id, v.key))}>
                Взять
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
