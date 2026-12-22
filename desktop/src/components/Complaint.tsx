// «Не та версия»: the question what is wrong, «теперь нормально?» when another version is found, the rows in «Проверить».
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { api, type Complaint, type Version } from "../lib/api";
import { checkText, going, startCheck, useChecks } from "../lib/censorcheck";
import { CENSOR, follow, KINDS, listenFrom, openComplaint, playAt, playFound, refreshComplaints, replaced, useAsked, useComplain, useComplaints } from "../lib/complaint";
import { fmtTime } from "../lib/format";
import { useListenOffer } from "../lib/listen";
import { useNav } from "../lib/nav";
import { useToast } from "../lib/toast";
import { IX } from "./icons";
import { Preview } from "./IngestList";

const SOURCE: Record<string, string> = { youtube: "YouTube", soundcloud: "SoundCloud", hitparad: "hitparad.fm", friend: "у друга", soulseek: "Soulseek" };
const describe = (v: Version) =>
  [v.title, v.by, SOURCE[v.source] ?? v.source, v.duration_ms ? fmtTime(v.duration_ms) : null].filter(Boolean).join(" · ");
/** a question over the player leaves by itself: it waits in «Проверить» (owner 2026-12-22: too pushy) */
const ASK_S = 20;
const BUSY_S = 90; // something in it was pressed («Послушать»): time to hear it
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
      const { result } = await api.complain(track.id, { kind, detail, note: note.trim() || undefined, at_ms: atMs });
      follow(result); // the card (TrackCards), however fast the search is
      close();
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
            <div className="mx-3 my-1 h-px bg-surface-3" />
            <button
              className={row}
              onClick={() => {
                close();
                void startCheck(track);
              }}
            >
              Не уверен, проверь сам
              <span className="block text-xs text-muted">сравню с другими версиями; файл заменю, только если слова заглушены и есть оригинал</span>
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

function Card({ title, text, hint, children, onClose, closeHint, leaves, ...rest }: {
  title: string;
  text?: string | null;
  hint?: string;
  children?: React.ReactNode;
  onClose: () => void;
  closeHint: string;
  /** closes by itself after ASK_S in front of the user; not from under the pointer */
  leaves?: boolean;
}) {
  const over = useRef(false);
  const left = useRef(ASK_S);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!leaves) return;
    const t = setInterval(() => document.hasFocus() && !over.current && --left.current <= 0 && close.current(), 1000);
    return () => clearInterval(t);
  }, [leaves]);
  return (
    <div
      {...rest}
      role="status"
      onMouseEnter={() => (over.current = true)}
      onMouseLeave={() => (over.current = false)}
      onClickCapture={() => (left.current = BUSY_S)}
      className="note-in pointer-events-auto flex max-w-2xl items-center gap-2 rounded-2xl bg-surface-2/95 py-1.5 pl-3.5 pr-1.5 text-[13px] text-fg/90 shadow-md ring-1 ring-fg/10"
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1.5">
        <div className="min-w-0 flex-1 basis-auto">
          <div className="line-clamp-2" title={text ? undefined : hint}>
            {title}
          </div>
          {text && (
            <div className="line-clamp-2 text-xs text-muted" title={hint ?? text}>
              {text}
            </div>
          )}
        </div>
        {children && <div className="flex shrink-0 items-center gap-1.5 empty:hidden">{children}</div>}
      </div>
      <button className="shrink-0 rounded-full p-1 text-muted hover:text-fg" onClick={onClose} title={closeHint}>
        <IX size={14} />
      </button>
    </div>
  );
}

/** One quiet line right above the player bar (owner 2026-12-08: the card was too pushy): work going on, «цензуры нет». */
function Line({ title, text, busy, onClose, closeHint, ...rest }: { title: string; text?: string | null; busy?: boolean; onClose: () => void; closeHint: string }) {
  return (
    <div {...rest} role="status" className="pointer-events-auto flex max-w-lg items-center gap-2 rounded-full bg-surface-2/95 py-1 pl-3 pr-1.5 text-xs text-muted ring-1 ring-fg/10">
      {busy && <span className="h-3 w-3 shrink-0 animate-spin rounded-full border-2 border-fg/20 border-t-accent" />}
      <span className="min-w-0 truncate" title={[title, text].filter(Boolean).join("\n")}>
        <span className="text-fg/90">{title}</span>
        {text && ` · ${text}`}
      </span>
      <button className="shrink-0 rounded-full p-1 hover:text-fg" onClick={onClose} title={closeHint}>
        <IX size={12} />
      </button>
    </div>
  );
}

/** What was started on a track and its answer, above the player bar on every page: «Не та версия» and its «Не уверен, проверь сам». */
export function TrackCards() {
  const checks = useChecks((s) => s.checks);
  const listen = useListenOffer(); // the same place, and the player waits for that answer
  const toast = useToast((s) => !!s.toast); // it lies right above the bar too
  return (
    <div className={`pointer-events-none fixed inset-x-0 ${toast ? "bottom-36" : "bottom-[92px]"} z-40 flex flex-col items-center gap-1.5 px-4 ${listen ? "hidden" : ""}`}>
      {checks.slice(-3).map((c) => (
        <CheckCard key={c.id} id={c.id} title={c.title} />
      ))}
      <ComplaintCards />
    </div>
  );
}

function CheckCard({ id, title }: { id: string; title: string }) {
  const qc = useQueryClient();
  const { data: c } = useQuery({
    queryKey: ["censor-result", id],
    queryFn: () => api.censorCheckResult(id),
    refetchInterval: (q) => (going(q.state.data?.result) ? 1500 : false),
    refetchIntervalInBackground: true,
  });
  const result = c?.result;
  useEffect(() => {
    if (result !== "replaced" || !c?.track) return;
    replaced(qc, c.track);
  }, [result]); // eslint-disable-line react-hooks/exhaustive-deps
  const close = () => useChecks.getState().close(id);
  const [head, text] = checkText(title, c);
  const track = c?.track;
  const clean = result === "clean";
  useEffect(() => {
    if (!clean) return;
    let seen = 0; // seconds in front of the user: «всё хорошо» needs no click
    const t = setInterval(() => document.hasFocus() && ++seen >= 10 && useChecks.getState().close(id), 1000);
    return () => clearInterval(t);
  }, [clean, id]);
  if (clean || going(result))
    return <Line data-check-card title={head} text={text} busy={!clean} onClose={close} closeHint={clean ? "Закрыть" : "Скрыть: проверка закончится без ответа здесь"} />;
  return (
    <Card data-check-card title={head} text={text} onClose={close} closeHint="Закрыть">
      {track && (result === "replaced" || ((result === "lost" || result === "unsure") && c.at_ms != null)) && (
        <button className={plain} onClick={() => playAt(track, c.at_ms)} title="Включить чуть раньше места, которое отличается">
          Послушать
        </button>
      )}
      {track && (result === "lost" || result === "unsure") && (
        <button
          className={main}
          onClick={() => {
            close();
            openComplaint(track);
          }}
        >
          Найти другую
        </button>
      )}
      {track && (result === "failed" || result === "unknown") && (
        <button
          className={plain}
          onClick={() => {
            close();
            void startCheck(track);
          }}
        >
          Проверить ещё раз
        </button>
      )}
    </Card>
  );
}

/** A search started in this session: how it goes, then the question or «не нашлось». Older ones wait in «Проверить». */
function ComplaintCards() {
  const { data } = useComplaints();
  // shown on «Проверить» too, where the version was picked (owner 2026-12-10)
  const qc = useQueryClient();
  const { asked, hidden } = useAsked();
  const [busy, act] = useAct();
  const was = useRef(new Map<string, Complaint["status"]>());
  useEffect(() => {
    for (const c of data ?? []) {
      const before = was.current.get(c.id);
      was.current.set(c.id, c.status);
      if (c.status === before) continue;
      if (c.status === "searching") follow(c.id); // also «ищи дальше» and what was started in «Проверить»
      else if (useAsked.getState().asked.includes(c.id)) {
        follow(c.id); // hidden while it searched: the answer shows
        // the new file is in place: the queue takes it (what sounds now goes on in it), the lists show it
        if (c.status === "found" && c.track) replaced(qc, c.track);
      }
    }
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps
  const show = (data ?? []).filter((c) => asked.includes(c.id) && !hidden.includes(c.id)).slice(0, 3);
  return show.map((c) => {
    const hide = () => useAsked.setState({ hidden: [...hidden, c.id] });
    if (c.status === "searching")
      return (
        <Line
          key={c.id}
          data-complaint-search
          busy
          title={`Ищу другую версию: «${c.title}»`}
          text={c.stage ?? "начинаю поиск"}
          onClose={hide}
          closeHint="Скрыть: поиск продолжится, ответ появится здесь же"
        />
      );
    if (c.status === "not_found")
      return (
        <Card key={c.id} leaves data-complaint-none title={`«${c.title}»: другая версия не нашлась`} text={c.message} onClose={hide} closeHint="Закрыть: останется в «Проверить»">
          <button disabled={busy} className={plain} onClick={act(() => api.complaintRetry(c.id))}>
            Искать ещё раз
          </button>
          {c.versions.length > 0 && (
            <button className={main} onClick={() => useNav.getState().go({ page: "review" })}>
              Выбрать самому
            </button>
          )}
        </Card>
      );
    return (
      <Card
        key={c.id}
        leaves
        data-complaint-ask
        title={c.status === "found" ? `«${c.title}»: взял другую версию. Теперь нормально?` : `«${c.title}»: не уверен, что это та версия`}
        text={c.status === "review" && c.found ? describe(c.found) : null} // what was put in place is heard, not read
        hint={c.found ? [describe(c.found), c.message].filter(Boolean).join("\n") : undefined}
        onClose={hide}
        closeHint="Ответить потом: останется в «Проверить»"
      >
        <Answer c={c} busy={busy} act={act} short />
      </Card>
    );
  });
}

function Answer({ c, busy, act, short }: { c: Complaint; busy: boolean; act: ReturnType<typeof useAct>[1]; /** the card over the player */ short?: boolean }) {
  return (
    <>
      {c.status === "review" && c.item_id ? (
        <Preview id={c.item_id} label="Послушать" from={listenFrom(c.at_ms, c.found?.duration_ms ?? 0)} />
      ) : (
        <button className={plain} onClick={() => playFound(c)} title="Включить с того места, где была проблема">
          Послушать
        </button>
      )}
      <button disabled={busy} className={main} onClick={act(() => api.complaintAnswer(c.id, true))}>
        {c.status === "review" ? "Взять её" : "Да"}
      </button>
      <button disabled={busy} className={plain} onClick={act(() => api.complaintAnswer(c.id, false))} title="Эту больше не брать, искать другую">
        {c.status === "review" ? "Искать дальше" : short ? "Нет" : "Нет, ищи дальше"}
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
