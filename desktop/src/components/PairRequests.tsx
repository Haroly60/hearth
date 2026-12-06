// «Подключить?»: a device typed the right code — the person at this computer still decides (owner 2026-12-06).
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "../lib/api";

const OS: Record<string, string> = { windows: "Windows", linux: "Linux", darwin: "macOS" };

export function PairRequests() {
  const qc = useQueryClient();
  // the event brings it at once; polled only while one is open (it expires in 3 minutes)
  const { data } = useQuery({ queryKey: ["pairRequests"], queryFn: api.pairRequests, refetchInterval: (q) => (q.state.data?.length ? 2000 : false) });
  const r = data?.[0];
  if (!r) return null;
  const answer = async (ok: boolean) => {
    await api.answerPair(r.id, ok).catch(() => {});
    void qc.invalidateQueries({ queryKey: ["pairRequests"] });
    // the other device picks the answer up within a second
    setTimeout(() => {
      void qc.invalidateQueries({ queryKey: ["sync"] });
      void qc.invalidateQueries({ queryKey: ["friends"] });
    }, 2000);
  };
  const friend = r.kind === "friend";
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true">
      <div className="w-full max-w-md rounded-lg bg-surface-2 p-6 shadow-xl">
        <div className="font-display text-xl font-semibold">{friend ? "Добавить друга?" : "Подключить своё устройство?"}</div>
        <div className="mt-3 break-words text-sm">
          <span className="font-medium">{r.name || "Без имени"}</span>
          <span className="text-muted">
            {" "}
            · {[OS[r.platform], r.address].filter(Boolean).join(" · ")}
          </span>
        </div>
        <p className="mt-3 text-sm text-muted">
          {friend
            ? "Сможет спрашивать у этого компьютера отдельные треки и скачивать их, а ты — у него. Список библиотеки, плейлисты и лайки не видны."
            : "Получит всю библиотеку, плейлисты и лайки и сможет их менять. Соглашайся, только если это твоё устройство."}
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button autoFocus className="rounded-full bg-surface-3 px-5 py-2 text-sm" onClick={() => void answer(false)}>
            Нет
          </button>
          <button className="rounded-full bg-accent px-5 py-2 text-sm font-medium text-accent-fg" onClick={() => void answer(true)}>
            {friend ? "Добавить" : "Подключить"}
          </button>
        </div>
      </div>
    </div>
  );
}
