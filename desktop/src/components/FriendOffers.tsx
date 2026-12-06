// «Отправить другу» (owner 2026-12-06). The sender: a short note that it went. The friend: «Тебе прислали…» → the
// files are fetched after «Добавить», a card in the corner shows how far it is.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { create } from "zustand";

import { api, type FriendOffer } from "../lib/api";
import { plural } from "../lib/format";
import { IX } from "./icons";

const tracksN = (n: number) => `${n} ${plural(n, "трек", "трека", "треков")}`;

interface Note {
  text: string;
  bad?: boolean;
}
const useNote = create<{ note: Note | null }>(() => ({ note: null }));

export async function sendToFriend(friend: { device_id: string; name: string }, trackIds: string[]) {
  const who = friend.name || "друг";
  useNote.setState({ note: { text: `Отправляю: ${who}…` } });
  try {
    const { sent } = await api.sendToFriend(friend.device_id, trackIds);
    const left = trackIds.length - sent;
    useNote.setState({ note: { text: `${who}: отправлено ${tracksN(sent)}, ждём согласия.${left > 0 ? ` Без файла здесь: ${left}.` : ""}` } });
  } catch (e) {
    const why = /"detail":"(.*)"/.exec(String((e as Error).message))?.[1] ?? "Hearth не ответил";
    useNote.setState({ note: { text: `Не отправлено (${who}): ${why}`, bad: true } });
  }
}

export function FriendOffers() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["offers"], queryFn: api.offers });
  const note = useNote((s) => s.note);
  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => useNote.setState({ note: null }), 8000);
    return () => clearTimeout(t);
  }, [note]);
  const answer = async (o: FriendOffer, ok: boolean) => {
    await api.answerOffer(o.id, ok).catch(() => {});
    void qc.invalidateQueries({ queryKey: ["offers"] });
  };
  const ask = data?.find((o) => o.status === "waiting");
  const cards = (data ?? []).filter((o) => o.status !== "waiting");
  return (
    <>
      {(note || cards.length > 0) && (
        <div className="fixed bottom-28 right-4 z-50 w-80 max-w-[calc(100vw-2rem)] space-y-2 text-sm">
          {cards.map((o) => (
            <OfferCard key={o.id} o={o} answer={answer} />
          ))}
          {note && (
            <div role="status" className={`break-words rounded-md border border-surface-3 bg-surface-2 p-3 shadow-lg ${note.bad ? "text-danger" : ""}`}>
              {note.text}
            </div>
          )}
        </div>
      )}
      {ask && (
        <div className="fixed inset-0 z-[55] flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-md rounded-lg bg-surface-2 p-6 shadow-xl">
            <div className="font-display break-words text-xl font-semibold">
              {ask.from}: {ask.total === 1 ? "тебе прислали трек" : `тебе прислали ${tracksN(ask.total)}`}
            </div>
            <div className="mt-3 max-h-64 space-y-1.5 overflow-y-auto text-sm">
              {ask.tracks.map((t, i) => (
                <div key={i} className="truncate" title={t.album ?? undefined}>
                  {t.title} <span className="text-muted">· {t.artists.join(", ")}</span>
                </div>
              ))}
            </div>
            <p className="mt-3 text-sm text-muted">
              Добавить в библиотеку? Скачается {Math.max(1, Math.round(ask.size / 1048576))} МБ прямо с компьютера друга. Что уже есть, второй раз не появится.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button className="rounded-full bg-surface-3 px-5 py-2 text-sm" onClick={() => void answer(ask, false)}>
                Не нужно
              </button>
              <button className="rounded-full bg-accent px-5 py-2 text-sm font-medium text-accent-fg" onClick={() => void answer(ask, true)}>
                Добавить
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function OfferCard({ o, answer }: { o: FriendOffer; answer: (o: FriendOffer, ok: boolean) => Promise<void> }) {
  const finished = o.status === "done";
  useEffect(() => {
    if (!finished) return;
    const t = setTimeout(() => void answer(o, false), 8000);
    return () => clearTimeout(t);
  }, [finished]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="rounded-md border border-surface-3 bg-surface-2 p-3 shadow-lg">
      <div className="flex items-start justify-between gap-3">
        <span className="min-w-0 break-words">
          {o.status === "loading" ? `Получаю от друга (${o.from}): ${o.done} из ${o.total}` : finished ? `От друга (${o.from}) в библиотеке: ${tracksN(o.total)}` : `От друга (${o.from}) пришло ${o.done} из ${o.total}`}
        </span>
        {o.status !== "loading" && (
          <button className="shrink-0 text-muted hover:text-fg" title="Закрыть" onClick={() => void answer(o, false)}>
            <IX size={14} />
          </button>
        )}
      </div>
      {o.status === "loading" && (
        <div className="mt-2 h-1 overflow-hidden rounded-full bg-surface-3">
          <div className="h-full bg-accent transition-[width]" style={{ width: `${(100 * o.done) / o.total}%` }} />
        </div>
      )}
      {o.status === "failed" && (
        <div className="mt-2 flex items-center justify-between gap-3 text-xs">
          <span className="min-w-0 break-words text-danger">{o.error}</span>
          <button className="shrink-0 rounded-full bg-surface-3 px-3 py-1" onClick={() => void answer(o, true)}>
            Повторить
          </button>
        </div>
      )}
    </div>
  );
}
