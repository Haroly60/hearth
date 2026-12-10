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

/** Complaints of this session that get a card; `hidden`: its search goes on without one, the answer still shows. */
export const useAsked = create<{ asked: string[]; hidden: string[] }>(() => ({ asked: [], hidden: [] }));
export const follow = (id: string) =>
  useAsked.setState((s) => ({ asked: s.asked.includes(id) ? s.asked : [...s.asked, id], hidden: s.hidden.filter((x) => x !== id) }));

export function openComplaint(track: Track) {
  const p = usePlayer.getState();
  useComplain.setState({ track, atMs: p.current()?.id === track.id ? Math.round(p.positionMs) : undefined });
}

export const useComplaints = () =>
  useQuery({
    queryKey: ["complaints"],
    queryFn: api.complaints,
    refetchInterval: (q) => (q.state.data?.some((c) => c.status === "searching") ? 2000 : false),
    refetchIntervalInBackground: true, // the window may be minimised while it searches
  });

export function refreshComplaints(qc: QueryClient) {
  for (const k of ["complaints", "complaint-report", "tracks"]) void qc.invalidateQueries({ queryKey: [k] });
}

/** A track got another file: the player takes it at once, every list that shows it reads it again. */
export function replaced(qc: QueryClient, track: Track) {
  usePlayer.getState().patchTrack(track.id, track);
  for (const k of ["tracks", "albums", "playlist", "favorites", "track-stats"]) void qc.invalidateQueries({ queryKey: [k] });
}

/** Where to start listening: a little before the place complained about. */
export const listenFrom = (atMs: number | null, durationMs: number) => (atMs && atMs < durationMs ? Math.max(0, atMs - 15_000) : 0);

/** Play the version found, from the place complained about; the queue goes on after it. */
export const playFound = (c: Complaint) => playAt(c.track, c.at_ms);

export function playAt(track: Track | null, atMs: number | null) {
  if (!track) return;
  const p = usePlayer.getState();
  const from = listenFrom(atMs, track.duration_ms);
  p.patchTrack(track.id, track);
  if (p.current()?.id === track.id) return p.playIndex(p.index, "skipped", from);
  if (!p.queue.length) {
    p.playContext([track], 0, { source: "library", id: null, name: "Другая версия" });
    if (from) usePlayer.getState().playIndex(0, "skipped", from);
    return;
  }
  p.addNext([track]);
  p.playIndex(usePlayer.getState().index + 1, "skipped", from);
}
