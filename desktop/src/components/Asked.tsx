import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { create } from "zustand";

import { api, type IngestItem } from "../lib/api";
import { useIngest } from "../lib/queries";
import { silentSources } from "../lib/sources";
import { ICheck } from "./icons";
import { adding, IngestActions, STATUS } from "./IngestList";

/** search result / typed text → its request: the row shows how it goes, also after leaving the page */
const useAsked = create<{ ids: Record<string, string> }>(() => ({ ids: {} }));
export function useAsk(key: string, query: string, deezerId?: string, send?: () => Promise<{ id: string }>) {
  const qc = useQueryClient();
  const id = useAsked((s) => s.ids[key]);
  const { data: items } = useIngest();
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const ask = async () => {
    setSending(true);
    setFailed(false);
    try {
      const r = send ? await send() : await api.ingest(query, deezerId);
      useAsked.setState((s) => ({ ids: { ...s.ids, [key]: r.id } }));
      await qc.invalidateQueries({ queryKey: ["ingest"] });
    } catch {
      setFailed(true);
    } finally {
      setSending(false);
    }
  };
  return { it: id ? items?.find((i) => i.id === id) : undefined, ask, sending, failed };
}

export const addBtn =
  "flex shrink-0 items-center gap-1.5 rounded-full border border-surface-3 px-3 py-1 text-xs text-fg hover:border-accent disabled:opacity-50";

export function Asked({ it }: { it: IngestItem }) {
  const down = adding(it.status) || it.status === "done" ? null : silentSources(it.reasons_json?.join("; "));
  return (
    <span className="flex shrink-0 items-center gap-2 text-xs text-muted">
      {adding(it.status) && <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-surface-3 border-t-accent" />}
      {it.status === "done" && <ICheck size={14} />}
      <span title={(it.reasons_json ?? []).join("; ") || it.error || undefined}>{it.status === "done" && it.candidate_json?.already ? "уже была в библиотеке" : STATUS[it.status]}{down && `: ${down}`}</span>
      <IngestActions it={it} />
    </span>
  );
}

