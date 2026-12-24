// What the wave is doing while someone waits for it (CLAUDE.md, «Обратная связь»): nothing for the first 0.4 s (a fast
// answer must not blink), then what, after 5 s why it takes long. Shown on the stage and in the player bar.
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { api } from "./api";
import { useFlow } from "./flow";

const SHOW_MS = 400;
const LONG_MS = 5000;
const MOVED_MS = 7000;

/** The app has just moved the slider for this wave */
function useMovedNote(brief: boolean): string | null {
  const at = useFlow((s) => s.movedAt);
  const moved = useFlow((s) => s.moved);
  const [on, setOn] = useState(false);
  useEffect(() => {
    const left = at + MOVED_MS - Date.now();
    if (left <= 0) return;
    setOn(true);
    const t = setTimeout(() => setOn(false), left);
    return () => {
      clearTimeout(t);
      setOn(false);
    };
  }, [at]);
  return on && moved != null ? `${brief ? "Нового" : "Похожего мало, нового"} теперь ${Math.round(moved * 100)}%` : null;
}

/** 0: not waiting or just started, 1: worth a word, 2: long */
export function useWaited(on: boolean, since: number): 0 | 1 | 2 {
  const [step, setStep] = useState<0 | 1 | 2>(0);
  useEffect(() => {
    if (!on) return;
    const past = Date.now() - since; // a page opened meanwhile does not start counting anew
    const a = setTimeout(() => setStep(1), SHOW_MS - past);
    const b = setTimeout(() => setStep(2), LONG_MS - past);
    return () => {
      clearTimeout(a);
      clearTimeout(b);
      setStep(0);
    };
  }, [on, since]);
  return on ? step : 0;
}

export function noteText(step: 0 | 1 | 2, next: boolean, listening?: [number, number] | null): string | null {
  if (!step) return null;
  if (listening) return `Слушаю библиотеку в первый раз: ${listening[0]} из ${listening[1]}`;
  if (step === 2) return "Дольше обычного, ещё подбираю…";
  return next ? "Подбираю, что дальше…" : "Подбираю треки…";
}

/** `brief`: the player bar has room for two words */
export function useFlowNote(brief = false): string | null {
  const loading = useFlow((s) => s.loading);
  const next = useFlow((s) => s.waitingNext);
  const mood = useFlow((s) => s.seed?.kind === "mood");
  const step = useWaited(loading || next, useFlow((s) => s.since));
  // only a mood wave can wait for the measuring
  const { data } = useQuery({ queryKey: ["flow", "listening"], queryFn: api.flowStatus, enabled: step > 0 && mood, refetchInterval: 700, gcTime: 0, staleTime: 0 });
  const moved = useMovedNote(brief);
  return noteText(step, next && !loading, mood ? data?.listening : null) ?? moved;
}
