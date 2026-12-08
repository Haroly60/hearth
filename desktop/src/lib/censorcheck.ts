// «Не та версия» → «Цензура» → «Не уверен, проверь сам» on one track (owner 2026-12-08: it was not clear what happens and what came out): a card
// says how it goes, then the answer. The answer stays until it is closed.
import { create } from "zustand";

import { api, type CensorCheck, type Track } from "./api";
import { plural } from "./format";
import { useToast } from "./toast";

interface Started {
  id: string;
  title: string;
}
export const useChecks = create<{ checks: Started[]; close(id: string): void }>((set, get) => ({
  checks: [],
  close: (id) => set({ checks: get().checks.filter((c) => c.id !== id) }),
}));

export async function startCheck(track: Track) {
  try {
    const { id } = await api.censorCheck(track.id);
    const rest = useChecks.getState().checks.filter((c) => c.id !== id);
    useChecks.setState({ checks: [...rest, { id, title: track.title }] });
  } catch (e) {
    const noFile = String((e as Error).message).includes(": 409 ");
    useToast.getState().show({ text: noFile ? "Проверить нельзя: файла этого трека нет на этом устройстве" : "Не получилось начать проверку. Попробуй ещё раз" });
  }
}

export const going = (r?: CensorCheck["result"]) => !r || r === "waiting" || r === "checking";

/** The two lines of the card. */
export function checkText(title: string, c?: CensorCheck): [string, string] {
  const t = `«${title}»`;
  const words = (n: number) => `${n} ${plural(n, "слово", "слова", "слов")}`;
  switch (c?.result) {
    case undefined:
    case "checking":
      return [`Проверяю на цензуру: ${t}`, c?.stage ?? "сравниваю файл с версиями из интернета"];
    case "waiting":
      return [`Проверяю на цензуру: ${t}`, "в очереди: сначала закончится другой поиск"];
    case "clean":
      return [`${t}: цензуры нет`, `Сравнил с другими версиями (${c.compared}), слова на месте. Файл прежний`];
    case "replaced":
      return [`${t}: была цензура, заменил на оригинал`, `Было заглушено или изменено: ${words(c.lost)}. Лайки и плейлисты на месте`];
    case "lost":
      return [`${t}: похоже, есть цензура`, `Отличается от других версий: ${words(c.lost)}. Файл пока прежний`];
    case "unsure":
      return [`${t}: не уверен, есть ли цензура`, "Одно место звучит иначе, чем в других версиях. Послушай его. Файл прежний"];
    case "settled":
      return [`${t}: версию уже выбираешь ты`, "По треку есть ответ в «Не та версия», поэтому сам я файл не меняю"];
    case "unknown":
      return [`${t}: проверить не получилось`, c.reason ?? "Не нашлось другой копии этой записи, сравнить не с чем. Файл прежний"];
    case "failed":
      return [`${t}: проверка сломалась`, "Файл прежний. Попробуй ещё раз"];
  }
}
