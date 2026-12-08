// «Поделиться» (owner 2026-12-08): songs for a friend through any messenger, as a message (a long list: several) or as a file (Core: share.py).
// The friend pastes the text into «Поиск» or drops the file on the window, sees the list and presses «Добавить».
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { create } from "zustand";

import { api, type SharedList } from "../lib/api";
import { fmtBytes, plural } from "../lib/format";
import { useNav } from "../lib/nav";
import { isShareFile, isShareLink } from "../lib/sharelink";
import { useToast } from "../lib/toast";

const tracksN = (n: number) => `${n} ${plural(n, "трек", "трека", "треков")}`;
const why = (e: unknown) => /"detail":"([^"]+)"/.exec(String(e))?.[1] ?? "Hearth не ответил. Попробуй ещё раз";
const say = (text: string, action?: { label: string; run: () => void }, ms?: number) => useToast.getState().show({ text, action }, ms);

/** track ids, or how to get them (a playlist that is not open) */
export type ShareIds = string[] | (() => Promise<string[]>);
const idsOf = async (ids: ShareIds) => (typeof ids === "function" ? await ids() : ids);

export async function shareLink(ids: ShareIds, name = "") {
  try {
    const { parts } = await api.shareLink(await idsOf(ids), name);
    if (parts.length > 1) return await copyPart(parts, 0);
    await navigator.clipboard.writeText(parts[0]);
    say("Ссылка скопирована. Отправь её другу: он вставит сообщение в поиск Hearth");
  } catch (e) {
    say(`Ссылка не получилась: ${why(e)}`);
  }
}

/** a very long list: a few messages, one after another */
async function copyPart(parts: string[], i: number) {
  try {
    await navigator.clipboard.writeText(parts[i]);
  } catch {
    return say(`Часть ${i + 1} не скопировалась`, { label: "Ещё раз", run: () => void copyPart(parts, i) }, 600_000);
  }
  if (i + 1 < parts.length)
    say(`Скопирована часть ${i + 1} из ${parts.length}. Отправь её другу, потом возьми следующую`, { label: `Скопировать часть ${i + 2}`, run: () => void copyPart(parts, i + 1) }, 600_000);
  else say(`Скопирована последняя часть, ${i + 1} из ${parts.length}. Друг может вставить их в поиск Hearth по одной или все сразу`, undefined, 15_000);
}

export async function shareFile(ids: ShareIds, name = "", title = name) {
  try {
    const path = await window.hearth?.saveShare((title || "Треки").replace(/[\\/:*?"<>|\n]+/g, " ").trim().slice(0, 80) || "Треки");
    if (!path) return;
    say("Собираю файл…", undefined, 600_000);
    const r = await api.shareFile(await idsOf(ids), name, path);
    say(
      `Файл готов: ${tracksN(r.tracks)}, ${fmtBytes(r.size)}.${r.missing ? ` Без файла на этом компьютере: ${r.missing}.` : ""} Отправь его другу: он перетащит файл в окно Hearth`,
      { label: "Показать файл", run: () => void window.hearth?.showInFolder(r.path) },
      15_000,
    );
  } catch (e) {
    say(`Файл не получился: ${why(e)}`);
  }
}

// ---------------------------------------------------------------- what a friend sent

type From = { text: string } | { path: string };
const useShared = create<{ from: From | null }>(() => ({ from: null }));
export const openShared = (from: From) => useShared.setState({ from });

/** true: it was a link from «Поделиться», its list is on the screen */
export function tookShareLink(text: string): boolean {
  if (!isShareLink(text)) return false;
  openShared({ text });
  return true;
}

export async function pickShareFile() {
  const path = await window.hearth?.openShare();
  if (path) openShared({ path });
}

export function SharedDialog() {
  const from = useShared((s) => s.from);
  useEffect(() => {
    // without this a file dropped on the window replaces the whole app with itself
    const over = (e: DragEvent) => e.dataTransfer?.types.includes("Files") && e.preventDefault();
    const drop = (e: DragEvent) => {
      const f = e.dataTransfer?.files[0];
      if (!f) return;
      e.preventDefault();
      if (isShareFile(f.name)) openShared({ path: window.hearth!.pathOf(f) });
      else say("Сюда можно перетащить файл .hearth, который прислал друг");
    };
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, []);
  return from ? <Dialog key={JSON.stringify(from)} from={from} close={() => useShared.setState({ from: null })} /> : null;
}

function Dialog({ from, close }: { from: From; close: () => void }) {
  const qc = useQueryClient();
  const [list, setList] = useState<SharedList | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<number | null>(null); // files being added: how many are through
  const [bad, setBad] = useState<string[]>([]);
  const [seen, setSeen] = useState(0); // names asked so far
  const [gone, setGone] = useState<Set<number>>(new Set()); // no such number in the catalogue any more
  const [again, setAgain] = useState(0);
  const [noNames, setNoNames] = useState<string | null>(null);
  const busy = done !== null && !!list && done < list.tracks.length;
  useEffect(() => {
    let on = true;
    api.shareOpen(from).then(
      (l) => on && setList(l),
      (e) => on && setErr(why(e)),
    );
    return () => void (on = false);
  }, [from]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && !busy && close();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [busy, close]);
  const total = list?.tracks.length ?? 0;
  const naming = !!list && "text" in from && seen < total;
  useEffect(() => {
    if (!total || !("text" in from)) return;
    let on = true;
    void (async () => {
      setNoNames(null);
      const tracks = [...list!.tracks];
      for (let i = seen; on && i < total; i += 10) {
        if (tracks.slice(i, i + 10).some((t) => !t.title)) {
          try {
            const rows = await api.shareNames(from.text, i);
            if (!on) return;
            rows.forEach((r, k) => r && (tracks[i + k] = r));
            const lost = rows.flatMap((r, k) => (r ? [] : [i + k]));
            setList((l) => l && { ...l, tracks: [...tracks] });
            if (lost.length) setGone((g) => new Set([...g, ...lost]));
          } catch (e) {
            if (on) setNoNames(why(e));
            return;
          }
        }
        setSeen(Math.min(i + 10, total));
      }
    })();
    return () => void (on = false);
    // `seen` and `list` grow inside; only a new list or «Повторить» starts it
  }, [total, again, from]);
  const fresh = list?.tracks.filter((t, i) => !t.have && !gone.has(i)).length ?? 0;
  const add = async () => {
    if (!list) return;
    if ("text" in from) {
      setDone(0);
      try {
        const { queued } = await api.shareTake(from.text);
        void qc.invalidateQueries({ queryKey: ["ingest"] });
        close();
        useNav.getState().go({ page: "search", view: "adds" });
        say(`Ищу и добавляю: ${tracksN(queued)}`);
      } catch (e) {
        setDone(null);
        setErr(why(e));
      }
      return;
    }
    const failed: string[] = [];
    for (let i = 0; i < list.tracks.length; i++) {
      setDone(i);
      if (list.tracks[i].have) continue;
      try {
        await api.shareTakeFile(from.path, i);
      } catch {
        failed.push(list.tracks[i].title);
      }
    }
    setDone(list.tracks.length);
    for (const k of ["tracks", "albums", "home"]) void qc.invalidateQueries({ queryKey: [k] });
    if (failed.length) return setBad(failed);
    close();
    say(`В библиотеке: ${tracksN(fresh)} от друга`);
  };
  const title = list && (list.name || (list.tracks.length === 1 ? "Трек от друга" : `${tracksN(list.tracks.length)} от друга`));
  return (
    <div className="fixed inset-0 z-[55] flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" data-shared>
      <div className="w-full max-w-md rounded-lg bg-surface-2 p-6 shadow-xl">
        <div className="font-display break-words text-xl font-semibold">{title || (err ? "Не открылось" : "Открываю…")}</div>
        {list && (
          <div className="mt-3 max-h-64 space-y-1.5 overflow-y-auto text-sm">
            {list.tracks.map((t, i) => (
              <div key={i} className={`flex gap-3 ${t.have ? "text-faint" : ""}`} title={t.album ?? undefined}>
                <span className="min-w-0 flex-1 truncate">
                  {t.title || <span className="text-faint">{gone.has(i) ? "Трека больше нет в каталоге" : "…"}</span>} <span className={t.have ? "" : "text-muted"}>{t.title && `· ${t.artists.join(", ")}`}</span>
                </span>
                {t.have && <span className="shrink-0 text-xs leading-5">уже есть</span>}
              </div>
            ))}
          </div>
        )}
        {list && !err && !bad.length && (
          <p className="mt-3 text-sm text-muted">
            {naming
              ? noNames ?? `Список длинный, узнаю названия: ${seen} из ${total}`
              : !fresh
              ? gone.size ? "Добавлять нечего." : "Всё это уже есть в твоей библиотеке."
              : "path" in from
                ? busy
                  ? `Добавляю: ${done! + 1} из ${list.tracks.length}`
                  : "Треки лежат в самом файле, скачивать ничего не нужно."
                : `Hearth найдёт ${list.tracks.length === 1 ? "этот трек" : "эти треки"} в интернете. Если известно, какая версия у друга, сначала попробует её.`}
          </p>
        )}
        {bad.length > 0 && <p className="mt-3 break-words text-sm text-danger">Не добавились, файл повреждён: {bad.join(", ")}. Попроси друга прислать их ещё раз.</p>}
        {err && <p className="mt-3 break-words text-sm text-danger">{err}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button disabled={busy} className="rounded-full bg-surface-3 px-5 py-2 text-sm disabled:opacity-40" onClick={close}>
            {fresh && !bad.length && !err ? "Не нужно" : "Закрыть"}
          </button>
          {noNames && (
            <button className="rounded-full bg-accent px-5 py-2 text-sm font-medium text-accent-fg" onClick={() => setAgain(again + 1)}>
              Повторить
            </button>
          )}
          {fresh > 0 && !bad.length && !err && !noNames && (
            <button disabled={done !== null || naming} className="rounded-full bg-accent px-5 py-2 text-sm font-medium text-accent-fg disabled:opacity-40" onClick={() => void add()}>
              {fresh < (list?.tracks.length ?? 0) ? `Добавить ${fresh}` : "Добавить"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
