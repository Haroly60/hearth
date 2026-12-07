// Настройки → «Расположение»: one column per zone, like noctalia's «Bar → Widget list». Each item: drag handle,
// name, ⚙ options (inline), 👁 hide, ✕ remove (back through «+ Добавить»). «Сбросить» = the zone's default.
import { closestCenter, DndContext, type DragEndEvent, PointerSensor, useSensor, useSensors } from "@dnd-kit/core";
import { arrayMove, SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useState } from "react";

import { type Item, liveOpts, type Opt, useLayout, type Zone, zoneDef } from "../lib/layout";
import { Slider } from "./Slider";
import { IEye, IEyeOff, IGrip, IPlus, ISettings, IX } from "./icons";

const iconBtn = "rounded-sm p-1 text-muted hover:bg-surface-3 hover:text-fg disabled:opacity-30 disabled:hover:bg-transparent";

export function OptField({ o, value, onChange }: { o: Opt; value: string | number | boolean; onChange: (v: string | number | boolean) => void }) {
  if (o.kind === "toggle")
    return (
      <label className="flex cursor-pointer items-center gap-2" title={o.hint}>
        <input type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked)} className="accent-[var(--h-accent)]" />
        <span>{o.label}</span>
      </label>
    );
  if (o.kind === "select")
    return (
      <label className="flex items-center justify-between gap-2">
        <span className="text-muted">{o.label}</span>
        <select value={String(value)} onChange={(e) => onChange(e.target.value)} className="min-w-0 rounded-sm bg-surface-3 px-2 py-0.5 outline-none">
          {o.choices.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
      </label>
    );
  if (o.slider)
    return (
      <div className="flex items-center gap-2">
        <span className="w-32 shrink-0 text-muted">{o.label}</span>
        <Slider className="min-w-0 flex-1" min={o.min} max={o.max} step={o.step} value={Number(value)} onChange={onChange} onDoubleClick={() => onChange(o.def)} title="Двойной клик — как было" />
        <span className="w-10 shrink-0 text-right tabular-nums">
          {Number(value)}
          {o.unit}
        </span>
      </div>
    );
  return (
    <label className="flex items-center justify-between gap-2">
      <span className="text-muted">{o.label}</span>
      <input
        type="number"
        min={o.min}
        max={o.max}
        step={o.step}
        value={Number(value)}
        onChange={(e) => {
          const v = Number(e.target.value);
          if (Number.isFinite(v)) onChange(Math.max(o.min, Math.min(o.max, v)));
        }}
        className="w-16 rounded-sm bg-surface-3 px-2 py-0.5 text-right tabular-nums outline-none"
      />
    </label>
  );
}

/** options in their order, the rare ones folded under their group's name */
export function OptList({ opts, field }: { opts: Opt[]; field: (o: Opt) => React.ReactNode }) {
  const groups = [...new Set(opts.map((o) => o.group).filter((g): g is string => !!g))];
  return (
    <>
      {opts.filter((o) => !o.group).map(field)}
      {groups.map((g) => (
        <details key={g}>
          <summary className="cursor-pointer text-muted hover:text-fg">{g}</summary>
          <div className="mt-1.5 space-y-1.5 pl-3">{opts.filter((o) => o.group === g).map(field)}</div>
        </details>
      ))}
    </>
  );
}

function Row({ zone, item, canHide }: { zone: Zone; item: Item; canHide: boolean }) {
  const w = zoneDef(zone).widgets.find((x) => x.id === item.id)!;
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: item.id });
  const { patch, setOpt, set, zones } = useLayout();
  const [open, setOpen] = useState(false);
  // only the options that mean something with the current ones (no «строк» for a sideways row)
  const opts = liveOpts(zone, item);
  /** a choice that names an item of another zone counts only while that item is visible there */
  const visibleIn = (z: Zone, v: string) => {
    if (!zoneDef(z).widgets.some((x) => x.id === v)) return true;
    return zones[z].some((i) => i.id === v && !i.hidden);
  };
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`rounded-md bg-surface-2 ${isDragging ? "relative z-10 shadow-lg" : ""}`}
    >
      <div className="flex items-center gap-1 px-1.5 py-1.5">
        <button {...attributes} {...listeners} className={`${iconBtn} cursor-grab touch-none`} title="Перетащить">
          <IGrip size={14} />
        </button>
        <div className={`min-w-0 flex-1 ${item.hidden ? "text-faint line-through" : ""}`}>
          <div className="truncate text-sm">{w.label}</div>
          {w.hint && <div className="truncate text-[11px] text-faint">{w.hint}</div>}
        </div>
        {opts.length > 0 && (
          <button onClick={() => setOpen(!open)} className={`${iconBtn} ${open ? "bg-surface-3 text-fg" : ""}`} title="Настроить">
            <ISettings size={14} />
          </button>
        )}
        <button
          onClick={() => patch(zone, item.id, { hidden: !item.hidden })}
          disabled={(!item.hidden && !canHide) || (w.fixed && !item.hidden)}
          className={iconBtn}
          title={w.fixed ? "Этот элемент нужен странице" : item.hidden ? "Показать" : "Скрыть"}
        >
          {item.hidden ? <IEyeOff size={14} /> : <IEye size={14} />}
        </button>
        <button
          onClick={() =>
            set(
              zone,
              zones[zone].filter((i) => i.id !== item.id),
            )
          }
          disabled={w.keep || w.fixed || (!item.hidden && !canHide)}
          className={iconBtn}
          title={w.fixed ? "Этот элемент нужен странице" : w.keep ? "Этот элемент можно только скрыть" : "Убрать"}
        >
          <IX size={14} />
        </button>
      </div>
      {open && opts.length > 0 && (
        <div className="space-y-1.5 border-t border-surface-3 px-3 py-2 text-xs">
          <OptList opts={opts} field={(o) => {
            const shown =
              o.kind === "select" && o.onlyVisibleIn
                ? {
                    ...o,
                    choices: o.choices.filter(([v]) => visibleIn(o.onlyVisibleIn!, v)),
                  }
                : o;
            let value = item.opts?.[o.key] ?? o.def;
            // a choice that went away (its button hidden): the page falls back to the default, so does the field
            if (shown.kind === "select" && !shown.choices.some(([v]) => v === value)) value = o.def;
            return <OptField key={o.key} o={shown} value={value} onChange={(v) => setOpt(zone, item.id, o.key, v)} />;
          }} />
        </div>
      )}
    </div>
  );
}

function Column({ zone }: { zone: Zone }) {
  const def = zoneDef(zone);
  const items = useLayout((s) => s.zones[zone]);
  const { set, reset } = useLayout();
  const [adding, setAdding] = useState(false);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const visible = items.filter((i) => !i.hidden).length;
  const canHide = visible > (def.minVisible ?? 0);
  const missing = def.widgets.filter((w) => !items.some((i) => i.id === w.id));
  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return;
    const from = items.findIndex((i) => i.id === e.active.id);
    const to = items.findIndex((i) => i.id === e.over!.id);
    set(zone, arrayMove(items, from, to));
  };
  return (
    <div className="flex min-w-0 flex-col rounded-lg border border-surface-2 p-2.5">
      <div className="mb-2 flex items-start justify-between gap-2 px-1">
        <div className="min-w-0">
          <div className="text-sm font-medium">{def.title}</div>
          {def.hint && <div className="text-[11px] text-faint">{def.hint}</div>}
        </div>
        <button onClick={() => reset(zone)} className="shrink-0 rounded-sm px-1.5 py-0.5 text-xs text-muted hover:bg-surface-2 hover:text-fg">
          Сбросить
        </button>
      </div>
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext items={items.map((i) => i.id)} strategy={verticalListSortingStrategy}>
          <div className="space-y-1.5">
            {items.map((i) => (
              <Row key={i.id} zone={zone} item={i} canHide={canHide} />
            ))}
          </div>
        </SortableContext>
      </DndContext>
      {missing.length > 0 && (
        <div className="mt-2">
          {adding ? (
            <div className="space-y-1 rounded-md bg-surface-2 p-1.5">
              {missing.map((w) => (
                <button
                  key={w.id}
                  onClick={() => {
                    set(zone, [...items, { id: w.id }]);
                    if (missing.length === 1) setAdding(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-sm px-2 py-1 text-left text-sm hover:bg-surface-3"
                >
                  <IPlus size={12} className="text-muted" />
                  <span className="min-w-0 flex-1 truncate">{w.label}</span>
                  {w.hint && <span className="truncate text-[11px] text-faint">{w.hint}</span>}
                </button>
              ))}
              <button onClick={() => setAdding(false)} className="w-full rounded-sm py-0.5 text-xs text-muted hover:text-fg">
                Закрыть
              </button>
            </div>
          ) : (
            <button
              onClick={() => setAdding(true)}
              className="flex w-full items-center justify-center gap-1.5 rounded-md py-1.5 text-sm text-muted hover:bg-surface-2 hover:text-fg"
            >
              <IPlus size={14} /> Добавить
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** the zones wired into the pages so far */
export const LAYOUT_ZONES: Zone[] = ["sidebar", "favorites", "library", "home", "flow", "player", "artist", "stats"];

export function LayoutEditor() {
  return (
    <div className="grid grid-cols-1 gap-3 @min-[700px]:grid-cols-2">
      {LAYOUT_ZONES.map((z) => (
        <Column key={z} zone={z} />
      ))}
    </div>
  );
}
