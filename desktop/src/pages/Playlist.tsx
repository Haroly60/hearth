import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { TrackList } from "../components/TrackList";
import { api, type PlaylistFull, type PlaylistItem } from "../lib/api";
import { fmtTotal, plural } from "../lib/format";
import { useNav } from "../lib/nav";
import { moved } from "../lib/rows";
import { usePlaylist } from "../lib/queries";
import { usePlayer } from "../player/store";
import { FilterButton, useTrackFilter } from "../components/TrackFilter";
import { useMenu } from "../components/ContextMenu";
import { PageHeader, PlayControls, ShareButton } from "./common";

const NO_ITEMS: PlaylistItem[] = [];

export function PlaylistPage({ id }: { id: string }) {
  const { data, isLoading } = usePlaylist(id);
  const qc = useQueryClient();
  const go = useNav((s) => s.go);
  const playContext = usePlayer((s) => s.playContext);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  const [desc, setDesc] = useState("");

  useEffect(() => {
    if (data) {
      setName(data.name);
      setDesc(data.description);
    }
  }, [data]);

  const flt = useTrackFilter(data?.items ?? NO_ITEMS);
  if (isLoading) return null;
  if (!data) return <div className="p-6 text-muted">Плейлист не найден</div>;
  const items = data.items;
  const ctx = { source: "playlist" as const, id, name: data.name };
  const total = items.reduce((s, t) => s + t.duration_ms, 0);
  const covers = [...new Set(items.map((t) => t.cover).filter(Boolean))];

  const saveMeta = async () => {
    await api.updatePlaylist(id, { name: name.trim() || data.name, description: desc });
    setEditing(false);
    qc.invalidateQueries({ queryKey: ["playlists"] });
    qc.invalidateQueries({ queryKey: ["playlist", id] });
  };

  const move = async (itemIds: string[], after: string | null) => {
    qc.setQueryData<PlaylistFull>(["playlist", id], (old) => old && { ...old, items: moved(old.items, (t) => t.item_id, itemIds, after) });
    try {
      await api.movePlaylistItems(id, itemIds, after);
    } finally {
      void qc.invalidateQueries({ queryKey: ["playlist", id] });
    }
  };

  return (
    <div>
      <PageHeader
        onMenu={(e) => items.length && useMenu.getState().showShare(e, data.name, items.map((t) => t.id), "playlist")}
        cover={data.cover ?? undefined}
        covers={covers}
        glow={items[0]?.palette?.[0]}
        kind="Плейлист"
        title={data.name}
        meta={
          <>
            {data.description && <div className="mb-1 text-muted">{data.description}</div>}
            {items.length} {plural(items.length, "трек", "трека", "треков")}, {fmtTotal(total)}
            <span className="text-faint"> · порядок твой: перетаскивай, новые добавляются в конец</span>
          </>
        }
      >
        <div className="mt-3 flex gap-3 text-xs">
          <button className="text-muted hover:text-fg" onClick={() => setEditing(true)}>
            Изменить
          </button>
          <label className="cursor-pointer text-muted hover:text-fg" title="Своя картинка (обрежется до квадрата)">
            Обложка
            <input
              type="file"
              accept="image/*"
              className="hidden"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (!f) return;
                try {
                  await api.setPlaylistCover(id, f);
                } catch (err) {
                  alert(`Не получилось: ${(err as Error).message}`);
                }
                qc.invalidateQueries({ queryKey: ["playlist", id] });
                qc.invalidateQueries({ queryKey: ["playlists"] });
              }}
            />
          </label>
          {data.cover && (
            <button
              className="text-muted hover:text-fg"
              onClick={async () => {
                await api.clearPlaylistCover(id);
                qc.invalidateQueries({ queryKey: ["playlist", id] });
                qc.invalidateQueries({ queryKey: ["playlists"] });
              }}
            >
              Убрать обложку
            </button>
          )}
          <button
            className="text-muted hover:text-danger"
            onClick={async () => {
              if (!confirm(`Удалить плейлист «${data.name}»?`)) return;
              await api.deletePlaylist(id);
              qc.invalidateQueries({ queryKey: ["playlists"] });
              go({ page: "home" });
            }}
          >
            Удалить
          </button>
        </div>
      </PageHeader>
      {editing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onMouseDown={() => setEditing(false)}>
          <div className="w-[480px] space-y-3 rounded-[6px] border border-surface-3 bg-surface p-6" onMouseDown={(e) => e.stopPropagation()}>
            <div className="text-lg font-bold">Сведения о плейлисте</div>
            <input
              autoFocus
              className="w-full rounded-md bg-surface-2 px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-accent"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && saveMeta()}
            />
            <textarea
              className="h-24 w-full resize-none rounded-md bg-surface-2 px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-accent"
              placeholder="Описание"
              value={desc}
              onChange={(e) => setDesc(e.target.value)}
            />
            <div className="flex justify-end">
              <button className="rounded-full bg-accent px-5 py-2 text-sm font-semibold text-accent-fg" onClick={saveMeta}>
                Сохранить
              </button>
            </div>
          </div>
        </div>
      )}
      <PlayControls contextId={id} disabled={!items.length} onPlay={() => playContext(items, null, ctx)}>
        <ShareButton kind="playlist" name={data.name} ids={items.map((t) => t.id)} />
      </PlayControls>
      {items.length > 0 && (
        <div className="-mt-2 flex justify-end px-6 pb-1">
          <FilterButton state={flt.state} setState={flt.setState} defaultLabel="Порядок плейлиста (перетаскивание)" searchLabel="Найти в плейлисте" />
        </div>
      )}
      {items.length === 0 ? (
        <p className="px-6 text-sm text-muted">Пусто. Добавляйте треки через контекстное меню (правый клик) → «Добавить в плейлист».</p>
      ) : (
        <TrackList
          key={id}
          tracks={flt.list}
          playlistId={id}
          onPlay={(i) => playContext(flt.list, i, ctx)}
          onMove={flt.active ? undefined : (ids, after) => void move(ids, after)}
        />
      )}
    </div>
  );
}
