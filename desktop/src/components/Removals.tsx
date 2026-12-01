// «Проверить» → files that vanished from disk, and tracks deleted on another device (confirm before applying).
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { api } from "../lib/api";
import { fmtAgo } from "../lib/format";

const btnMain = "rounded-full bg-accent px-4 py-1.5 text-xs font-semibold text-accent-fg disabled:opacity-50";
const btnSoft = "rounded-full bg-surface-3 px-4 py-1.5 text-xs hover:bg-surface-2 disabled:opacity-50";

function useAct() {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  return [
    busy,
    (fn: () => Promise<unknown>) => async () => {
      setBusy(true);
      try {
        await fn();
        for (const k of ["missing", "pending", "tracks", "albums", "review", "favorites", "playlists"]) qc.invalidateQueries({ queryKey: [k] });
      } finally {
        setBusy(false);
      }
    },
  ] as const;
}

export function MissingFiles() {
  const { data } = useQuery({ queryKey: ["missing"], queryFn: api.missingFiles, staleTime: 60_000 });
  const [busy, act] = useAct();
  if (!data?.length) return null;
  return (
    <section>
      <div className="flex items-center gap-3">
        <h2 className="font-display flex-1 text-lg font-semibold">Файлы пропали с диска · {data.length}</h2>
        <button disabled={busy} className={btnMain} onClick={act(() => api.removeTracks(data.map((m) => m.id)))}>
          Удалить все из библиотеки
        </button>
      </div>
      <p className="mt-1 text-sm text-muted">Файл удалён, а трек ещё числится в библиотеке и альбомах.</p>
      {data.map((m) => (
        <div key={m.id} className="flex items-center gap-3 border-b border-surface-2 py-2 text-sm">
          <div className="min-w-0 flex-1">
            <div className="truncate font-medium">{m.title}</div>
            <div className="truncate text-xs text-muted" title={m.path}>
              {m.artists.join(", ")} · {m.reason}
            </div>
          </div>
          <button disabled={busy} className={btnSoft} onClick={act(() => api.removeTracks([m.id]))}>
            Удалить
          </button>
        </div>
      ))}
    </section>
  );
}

export function PendingDeletes() {
  const { data } = useQuery({ queryKey: ["pending"], queryFn: api.pendingDeletes, refetchInterval: 60_000 });
  const [busy, act] = useAct();
  if (!data?.length) return null;
  const ids = data.map((p) => p.track_id);
  return (
    <section>
      <div className="flex items-center gap-3">
        <h2 className="font-display flex-1 text-lg font-semibold">Удалено на другом устройстве · {data.length}</h2>
        <button disabled={busy} className={btnMain} onClick={act(() => api.resolvePending(ids, "delete"))}>
          Удалить и здесь
        </button>
        <button disabled={busy} className={btnSoft} onClick={act(() => api.resolvePending(ids, "keep"))}>
          Оставить все
        </button>
      </div>
      <p className="mt-1 text-sm text-muted">Здесь треки ещё есть. «Оставить» вернёт их и на том устройстве.</p>
      {data.map((p) => (
        <div key={p.track_id} className="flex items-center gap-3 border-b border-surface-2 py-2 text-sm">
          <div className="min-w-0 flex-1">
            <div className="truncate font-medium">{p.title}</div>
            <div className="truncate text-xs text-muted">
              {p.artists.join(", ")} · удалён на «{p.device}» {fmtAgo(p.at)}
            </div>
          </div>
          <button disabled={busy} className={btnSoft} onClick={act(() => api.resolvePending([p.track_id], "delete"))}>
            Удалить
          </button>
          <button disabled={busy} className={btnSoft} onClick={act(() => api.resolvePending([p.track_id], "keep"))}>
            Оставить
          </button>
        </div>
      ))}
    </section>
  );
}
