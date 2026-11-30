import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { api } from "../lib/api";
import { fmtTime, qualityLabel } from "../lib/format";
import { useUI } from "../lib/nav";
import { useTrackMap } from "../lib/queries";
import { usePlayer } from "../player/store";
import { Cover } from "./Cover";

export function TagEditor() {
  const id = useUI((s) => s.editing);
  const close = () => useUI.getState().setEditing(null);
  const t = useTrackMap().get(id ?? "");
  const qc = useQueryClient();
  const patchQueue = usePlayer((s) => s.patchTrack);
  const [title, setTitle] = useState("");
  const [artists, setArtists] = useState("");
  const [genre, setGenre] = useState("");
  const [trackNo, setTrackNo] = useState("");
  const [explicit, setExplicit] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!t) return;
    setTitle(t.title);
    setArtists(t.artists.join("; "));
    setGenre(t.genre ?? "");
    setTrackNo(t.track_no ? String(t.track_no) : "");
    setExplicit(!!t.explicit);
  }, [t]);

  if (!id || !t) return null;
  const save = async () => {
    setSaving(true);
    const body = {
      title: title.trim() || t.title,
      artists: artists.split(";").map((a) => a.trim()).filter(Boolean),
      genre: genre.trim() || undefined,
      track_no: trackNo ? Number(trackNo) : undefined,
      explicit,
    };
    try {
      await api.patchTrack(t.id, body);
      patchQueue(t.id, { ...body, genre: body.genre ?? null, track_no: body.track_no ?? null });
      await qc.invalidateQueries();
      close();
    } finally {
      setSaving(false);
    }
  };
  const field = "w-full rounded-md border border-surface-3 bg-surface-2 px-3 py-2 text-sm outline-none focus:border-accent";
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onMouseDown={close}>
      <div className="w-[520px] rounded-[6px] border border-surface-3 bg-surface p-6" onMouseDown={(e) => e.stopPropagation()}>
        <div className="mb-5 flex gap-4">
          <Cover hash={t.cover} size={256} px={96} />
          <div className="min-w-0 text-sm text-muted">
            <div className="text-lg font-bold text-fg">Редактировать теги</div>
            <div>{t.album}</div>
            <div>
              {fmtTime(t.duration_ms)} · {qualityLabel(t)}
            </div>
            <div className="text-xs text-faint">Теги хранятся в базе; файл не меняется</div>
          </div>
        </div>
        <div className="space-y-3">
          <label className="block text-xs text-muted">
            Название
            <input className={field} value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
          </label>
          <label className="block text-xs text-muted">
            Исполнители (через «;»)
            <input className={field} value={artists} onChange={(e) => setArtists(e.target.value)} />
          </label>
          <div className="flex gap-3">
            <label className="block flex-1 text-xs text-muted">
              Жанр
              <input className={field} value={genre} onChange={(e) => setGenre(e.target.value)} />
            </label>
            <label className="block w-24 text-xs text-muted">
              №
              <input className={field} value={trackNo} inputMode="numeric" onChange={(e) => setTrackNo(e.target.value.replace(/\D/g, ""))} />
            </label>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={explicit} onChange={(e) => setExplicit(e.target.checked)} /> Explicit
          </label>
        </div>
        <div className="mt-6 flex justify-end gap-2">
          <button className="rounded-full px-4 py-2 text-sm text-muted hover:text-fg" onClick={close}>
            Отмена
          </button>
          <button
            className="rounded-full bg-accent px-5 py-2 text-sm font-semibold text-accent-fg disabled:opacity-50"
            disabled={saving}
            onClick={save}
          >
            Сохранить
          </button>
        </div>
      </div>
    </div>
  );
}
