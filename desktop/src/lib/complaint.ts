// «Не та версия» (owner 2026-12-07): say what is wrong with a track, Hearth looks for another version, say if it is right.
import { useQuery, type QueryClient } from "@tanstack/react-query";
import { create } from "zustand";

import { usePlayer } from "../player/store";
import { api, type Complaint, type Track } from "./api";

export const KINDS: { id: Complaint["kind"]; label: string; hint: string }[] = [
  { id: "censor", label: "Цензура", hint: "слова заглушены или заменены" },
  { id: "short", label: "Обрезан", hint: "не хватает начала, конца или куплета" },
  { id: "speed", label: "Ускорен или замедлен", hint: "" },
  { id: "wrong", label: "Не та песня", hint: "другой трек, концерт, кавер, ремикс" },
  { id: "other", label: "Другое", hint: "" },
];
export const CENSOR: { id: string; label: string }[] = [
  { id: "silence", label: "Тишина или писк" },
  { id: "stutter", label: "Заикание" },
  { id: "words", label: "Другие слова" },
];

/** The track asked about, and where in it the button was pressed (only while it plays). */
export const useComplain = create<{ track: Track | null; atMs?: number }>(() => ({ track: null }));

export function openComplaint(track: Track) {
  const p = usePlayer.getState();
  useComplain.setState({ track, atMs: p.current()?.id === track.id ? Math.round(p.positionMs) : undefined });
}

export const useComplaints = () =>
  useQuery({
    queryKey: ["complaints"],
    queryFn: api.complaints,
    refetchInterval: (q) => (q.state.data?.some((c) => c.status === "searching") ? 2000 : false),
  });

export function refreshComplaints(qc: QueryClient) {
  for (const k of ["complaints", "complaint-report", "tracks"]) void qc.invalidateQueries({ queryKey: [k] });
}

/** Where to start listening: a little before the place complained about. */
export const listenFrom = (atMs: number | null, durationMs: number) => (atMs && atMs < durationMs ? Math.max(0, atMs - 15_000) : 0);

/** Play the version found, from the place complained about; the queue goes on after it. */
export function playFound(c: Complaint) {
  if (!c.track) return;
  const p = usePlayer.getState();
  const from = listenFrom(c.at_ms, c.track.duration_ms);
  p.patchTrack(c.track.id, c.track);
  if (p.current()?.id === c.track.id) return p.playIndex(p.index, "skipped", from);
  if (!p.queue.length) return p.playContext([c.track], 0, { source: "library", id: null, name: "Другая версия" });
  p.addNext([c.track]);
  p.playIndex(usePlayer.getState().index + 1, "skipped", from);
}
