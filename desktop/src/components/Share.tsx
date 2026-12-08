// «Поделиться» (owner 2026-12-08): songs for a friend through any messenger, as a message (a long list: several) or as a file (Core: share.py).
// The friend pastes the text into «Поиск» or drops the file on the window, and it opens as a page: listens, adds.
import { useEffect } from "react";

import { api, type SharedCard } from "../lib/api";
import { fmtBytes, plural } from "../lib/format";
import { useNav } from "../lib/nav";
import { queryClient } from "../lib/queryClient";
import { isShareFile, isShareLink } from "../lib/sharelink";
import { useToast } from "../lib/toast";

const tracksN = (n: number) => `${n} ${plural(n, "трек", "трека", "треков")}`;
const why = (e: unknown) => /"detail":"([^"]+)"/.exec(String(e))?.[1] ?? "Hearth не ответил. Попробуй ещё раз";
const say = (text: string, action?: { label: string; run: () => void }, ms?: number) => useToast.getState().show({ text, action }, ms);

export type ShareKind = SharedCard["kind"];
/** track ids, or how to get them (a playlist that is not open) */
export type ShareIds = string[] | (() => Promise<string[]>);
const idsOf = async (ids: ShareIds) => (typeof ids === "function" ? await ids() : ids);

export async function shareLink(ids: ShareIds, name = "", kind: ShareKind = "") {
  try {
    const { parts } = await api.shareLink(await idsOf(ids), name, kind);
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

export async function shareFile(ids: ShareIds, name = "", kind: ShareKind = "", title = name) {
  try {
    const path = await window.hearth?.saveShare((title || "Треки").replace(/[\\/:*?"<>|\n]+/g, " ").trim().slice(0, 80) || "Треки");
    if (!path) return;
    say("Собираю файл…", undefined, 600_000);
    const r = await api.shareFile(await idsOf(ids), name, kind, path);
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

/** opens as a page, like an album (pages/Shared.tsx) */
export async function openShared(from: { text: string } | { path: string }) {
  try {
    const { id } = await api.sharedOpen(from);
    for (const k of ["shared", "shared-lists"]) void queryClient.invalidateQueries({ queryKey: [k] });
    useNav.getState().go({ page: "shared", id });
  } catch (e) {
    say(why(e), undefined, 12_000);
  }
}

/** true: it was a link from «Поделиться», its page opens */
export function tookShareLink(text: string): boolean {
  if (!isShareLink(text)) return false;
  void openShared({ text });
  return true;
}

export async function pickShareFile() {
  const path = await window.hearth?.openShare();
  if (path) void openShared({ path });
}

/** a .hearth file dropped anywhere on the window */
export function ShareDrop() {
  useEffect(() => {
    // without this a file dropped on the window replaces the whole app with itself
    const over = (e: DragEvent) => e.dataTransfer?.types.includes("Files") && e.preventDefault();
    const drop = (e: DragEvent) => {
      const f = e.dataTransfer?.files[0];
      if (!f) return;
      e.preventDefault();
      if (isShareFile(f.name)) void openShared({ path: window.hearth!.pathOf(f) });
      else say("Сюда можно перетащить файл .hearth, который прислал друг");
    };
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, []);
  return null;
}
