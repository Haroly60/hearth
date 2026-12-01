import { closestCenter, DndContext, type DragEndEvent, PointerSensor, useSensor, useSensors } from "@dnd-kit/core";
import { SortableContext, arrayMove, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { TrackList } from "../components/TrackList";
import { api, type PlaylistFull, type PlaylistItem } from "../lib/api";
import { fmtTotal, plural } from "../lib/format";
import { useNav } from "../lib/nav";
import { usePlaylist } from "../lib/queries";
import { usePlayer } from "../player/store";
import { FilterButton, useTrackFilter } from "../components/TrackFilter";
import { PageHeader, PlayControls } from "./common";

const NO_ITEMS: PlaylistItem[] = [];

function Sortable({ id, children }: { id: string; children: React.ReactNode }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition, position: "relative", zIndex: isDragging ? 5 : undefined }}
      className={isDragging ? "rounded-sm bg-surface-3 outline outline-1 outline-accent/60" : ""}
      {...attributes}
      {...listeners}
    >
      {children}
    </div>
  );
}

export function PlaylistPage({ id }: { id: string }) {
  const { data, isLoading } = usePlaylist(id);
  const qc = useQueryClient();
  const go = useNav((s) => s.go);
  const playContext = usePlayer((s) => s.playContext);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  const [desc, setDesc] = useState("");
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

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

  const onDragEnd = async (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return;
    const from = items.findIndex((t) => t.item_id === e.active.id);
    const to = items.findIndex((t) => t.item_id === e.over!.id);
    qc.setQueryData<PlaylistFull>(["playlist", id], (old) => (old ? { ...old, items: arrayMove(old.items, from, to) } : old));
    await api.movePlaylistItem(id, String(e.active.id), to);
    qc.invalidateQueries({ queryKey: ["playlist", id] });
  };

  return (
    <div>
      <PageHeader
        cover={data.cover ?? undefined}
        covers={covers}
        glow={items[0]?.palette?.[0]}
        kind="Плейлист"
        title={data.name}
        meta={
          <>
            {data.description && <div className="mb-1 text-muted">{data.description}</div>}
            {items.length} {plural(items.length, "трек", "трека", "треков")}, {fmtTotal(total)}
          </>
        }
      >
        <div className="mt-3 flex gap-3 text-xs">
          <button className="text-muted hover:text-fg" onClick={() => setEditing(true)}>
            Изменить
          </button>
          <label className="cursor-pointer text-muted hover:text-fg" title="Своя картинка (обрежется до квадрата)">
            Обложка…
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
      <PlayControls contextId={id} disabled={!items.length} onPlay={() => playContext(items, null, ctx)} />
      {items.length > 0 && (
        <div className="-mt-2 flex justify-end px-6 pb-1">
          <FilterButton state={flt.state} setState={flt.setState} defaultLabel="Порядок плейлиста (перетаскивание)" />
        </div>
      )}
      {items.length === 0 ? (
        <p className="px-6 text-sm text-muted">Пусто. Добавляйте треки через контекстное меню (правый клик) → «Добавить в плейлист».</p>
      ) : flt.active ? (
        <TrackList tracks={flt.list} playlistId={id} onPlay={(i) => playContext(flt.list, i, ctx)} />
      ) : (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <SortableContext items={items.map((t) => t.item_id)} strategy={verticalListSortingStrategy}>
            <TrackList
              tracks={items}
              playlistId={id}
              onPlay={(i) => playContext(items, i, ctx)}
              renderRow={(_t, i, row) => (
                <Sortable key={items[i].item_id} id={items[i].item_id}>
                  {row}
                </Sortable>
              )}
            />
          </SortableContext>
        </DndContext>
      )}
    </div>
  );
}
