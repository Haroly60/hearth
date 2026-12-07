// Настройки → «Расположение»: one panel per part of the app (PANELS), a list per zone, like noctalia's «Bar → Widget list». Each item: drag handle,
// name, ⚙ options (inline), 👁 hide, ✕ remove (back through «+ Добавить»). «Сбросить» = the panel's default.
// Dragging: between two blocks = a row there, on the middle of one = beside it, on a block of a pair = change places.
import { DndContext, DragOverlay, PointerSensor, useDraggable, useSensor, useSensors } from "@dnd-kit/core";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { type Drop, dropAt, type Item, liveOpts, moveItem, type Opt, PANELS, removeItem, rowsOf, useLayout, type Zone, zoneDef, ZONES } from "../lib/layout";
import { WaveSettings } from "./flow/FlowSettings";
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

const listOf = (zone: Zone, item: Item) => zoneDef(zone).widgets.find((w) => w.id === item.id)?.list;
const hasOptions = (zone: Zone, item: Item) => liveOpts(zone, item).length > 0 || !!listOf(zone, item);
/** shown inside an item of another list */
const NESTED = ZONES.flatMap((d) => d.widgets.map((w) => w.list));

function Options({ zone, item }: { zone: Zone; item: Item }) {
  const { setOpt, zones } = useLayout();
  const list = listOf(zone, item);
  /** a choice that names an item of another zone counts only while that item is visible there */
  const visibleIn = (z: Zone, v: string) => {
    if (!zoneDef(z).widgets.some((x) => x.id === v)) return true;
    return zones[z].some((i) => i.id === v && !i.hidden);
  };
  return (
    <div className="mt-1 space-y-1.5 rounded-md bg-surface-2 px-3 py-2 text-xs">
      <OptList
        opts={liveOpts(zone, item)}
        field={(o) => {
          const shown = o.kind === "select" && o.onlyVisibleIn ? { ...o, choices: o.choices.filter(([v]) => visibleIn(o.onlyVisibleIn!, v)) } : o;
          let value = item.opts?.[o.key] ?? o.def;
          // a choice that went away (its button hidden): the page falls back to the default, so does the field
          if (shown.kind === "select" && !shown.choices.some(([v]) => v === value)) value = o.def;
          return <OptField key={o.key} o={shown} value={value} onChange={(v) => setOpt(zone, item.id, o.key, v)} />;
        }}
      />
      {zone === "flow" && item.id === "hero" && <WaveSettings />}
      {list && (
        <div className="border-t border-surface-3 pt-2">
          <ZoneList zone={list} titled />
        </div>
      )}
    </div>
  );
}

/** what will happen if the block is let go here */
const tip = "pointer-events-none absolute z-10 flex items-center justify-center rounded-md border border-accent bg-accent/25 text-[11px] font-medium text-fg backdrop-blur-[2px]";

function Cell({ zone, item, canHide, half, open, onOpen, drop }: { zone: Zone; item: Item; canHide: boolean; half: boolean; open: boolean; onOpen: () => void; drop: Drop | null }) {
  const w = zoneDef(zone).widgets.find((x) => x.id === item.id)!;
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: item.id });
  const { patch, set, zones } = useLayout();
  const still = zoneDef(zone).still;
  const here = drop && drop.to !== "row" && drop.id === item.id ? drop : null;
  return (
    // in a pair the buttons go under the name: half of the column is too narrow for both
    <div ref={setNodeRef} data-cell={item.id} className={`relative min-w-0 flex-1 rounded-md bg-surface-2 px-1.5 py-1.5 ${half ? "" : "flex items-center gap-1"} ${isDragging ? "opacity-40" : ""}`}>
      <div className="flex min-w-0 flex-1 items-center gap-1">
        {still ? (
          <span className="w-1" />
        ) : (
          <button {...attributes} {...listeners} className={`${iconBtn} cursor-grab touch-none`} title="Перетащить">
            <IGrip size={14} />
          </button>
        )}
        <div className={`min-w-0 flex-1 ${item.hidden ? "text-faint line-through" : ""}`} title={w.label}>
          <div className="truncate text-sm">{w.label}</div>
          {w.hint && !half && <div className="truncate text-[11px] text-faint">{w.hint}</div>}
        </div>
      </div>
      <div className="flex shrink-0 items-center justify-end gap-1">
        {hasOptions(zone, item) && !zoneDef(zone).openOpts && (
          <button onClick={onOpen} aria-expanded={open} className={`${iconBtn} ${open ? "bg-surface-3 text-fg" : ""}`} title="Настроить">
            <ISettings size={14} />
          </button>
        )}
        {!still && (
          <>
            <button
              onClick={() => patch(zone, item.id, { hidden: !item.hidden })}
              disabled={(!item.hidden && !canHide) || (w.fixed && !item.hidden)}
              className={iconBtn}
              title={w.fixed ? "Этот элемент нужен странице" : item.hidden ? "Показать" : "Скрыть"}
            >
              {item.hidden ? <IEyeOff size={14} /> : <IEye size={14} />}
            </button>
            <button
              onClick={() => set(zone, removeItem(zone, zones[zone], item.id))}
              disabled={w.keep || w.fixed || (!item.hidden && !canHide)}
              className={iconBtn}
              title={w.fixed ? "Этот элемент нужен странице" : w.keep ? "Этот элемент можно только скрыть" : "Убрать"}
            >
              <IX size={14} />
            </button>
          </>
        )}
      </div>
      {here?.to === "beside" && <div className={`${tip} inset-y-0 w-1/2 ${here.side ? "right-0" : "left-0"}`}>Рядом</div>}
      {here?.to === "swap" && <div className={`${tip} inset-0`}>Поменять местами</div>}
    </div>
  );
}

function ZoneList({ zone, titled }: { zone: Zone; /** one of several in its panel */ titled: boolean }) {
  const def = zoneDef(zone);
  const items = useLayout((s) => s.zones[zone]);
  const set = useLayout((s) => s.set);
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string[]>([]);
  const [drag, setDrag] = useState<{ id: string; drop: Drop | null } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const pointer = useRef({ x: 0, y: 0 });
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const visible = items.filter((i) => !i.hidden).length;
  const canHide = visible > (def.minVisible ?? 0);
  const missing = def.widgets.filter((w) => !items.some((i) => i.id === w.id));
  const rows = rowsOf(zone, items);
  const dragging = drag !== null;

  // the pointer itself, not the dragged block's box: the block is taken by its left edge, its middle is elsewhere
  useEffect(() => {
    const move = (e: PointerEvent) => void (pointer.current = { x: e.clientX, y: e.clientY });
    window.addEventListener("pointermove", move, true);
    return () => window.removeEventListener("pointermove", move, true);
  }, []);
  const find = (id: string): Drop | null => {
    const el = list.current;
    if (!el) return null;
    const { x, y } = pointer.current;
    const area = el.getBoundingClientRect();
    if (x < area.left - 60 || x > area.right + 60 || y < area.top - 60 || y > area.bottom + 60) return null; // let go elsewhere: nothing
    const box = (i: Item) => el.querySelector(`[data-cell="${i.id}"]`)!.getBoundingClientRect();
    return dropAt(zone, rows.map((r) => r.map((i) => ({ id: i.id, box: box(i) }))), id, x, y);
  };
  const line = (at: number) =>
    drag?.drop?.to === "row" && drag.drop.at === at ? <div data-line className={`pointer-events-none absolute inset-x-0 z-10 h-0.5 rounded-full bg-accent ${at === rows.length ? "-bottom-1" : "-top-1"}`} /> : null;

  return (
    <div data-zone={zone} className="min-w-0">
      {(titled || def.hint) && (
        <div className="mb-2 px-1">
          {titled && <div className="text-xs font-medium text-muted">{def.title}</div>}
          {def.hint && <div className="text-[11px] text-faint">{def.hint}</div>}
        </div>
      )}
      <DndContext
        sensors={sensors}
        onDragStart={(e) => setDrag({ id: String(e.active.id), drop: null })}
        onDragMove={(e) => {
          const id = String(e.active.id);
          const drop = find(id);
          setDrag((d) => (d && JSON.stringify(d.drop) === JSON.stringify(drop) ? d : { id, drop }));
        }}
        onDragCancel={() => setDrag(null)}
        onDragEnd={(e) => {
          const id = String(e.active.id);
          const drop = find(id);
          setDrag(null);
          if (drop) set(zone, moveItem(zone, items, id, drop));
        }}
      >
        <div ref={list} className="space-y-1.5">
          {rows.map((r, k) => (
            <div key={r[0].id} className="relative">
              {line(k)}
              {k === rows.length - 1 && line(rows.length)}
              <div className="flex gap-1.5">
                {r.map((i) => (
                  <Cell
                    key={i.id}
                    zone={zone}
                    item={i}
                    canHide={canHide}
                    half={r.length > 1}
                    open={open.includes(i.id)}
                    onOpen={() => setOpen(open.includes(i.id) ? open.filter((x) => x !== i.id) : [...open.filter((x) => !r.some((y) => y.id === x)), i.id])}
                    drop={drag?.drop ?? null}
                  />
                ))}
              </div>
              {/* under the whole row; folded while something is dragged */}
              {!dragging && r.filter((i) => (def.openOpts || open.includes(i.id)) && hasOptions(zone, i)).map((i) => <Options key={i.id} zone={zone} item={i} />)}
            </div>
          ))}
        </div>
        {createPortal(
          <DragOverlay dropAnimation={null}>
            {drag && <div className="ml-4 mt-7 w-max max-w-60 truncate rounded-md bg-surface-3 px-3 py-1.5 text-sm text-fg shadow-lg">{def.widgets.find((w) => w.id === drag.id)?.label}</div>}
          </DragOverlay>,
          document.body,
        )}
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

export function LayoutEditor() {
  const reset = useLayout((s) => s.reset);
  return (
    <div className="grid grid-cols-1 gap-3 @min-[700px]:grid-cols-2">
      {PANELS.map((p) => (
        <div key={p.title} data-panel={p.title} className="flex min-w-0 flex-col rounded-lg border border-surface-2 p-2.5">
          <div className="mb-2 flex items-start justify-between gap-2 px-1">
            <div className="min-w-0">
              <div className="text-sm font-medium">{p.title}</div>
              {p.hint && <div className="text-[11px] text-faint">{p.hint}</div>}
            </div>
            <button onClick={() => p.zones.forEach(reset)} className="shrink-0 rounded-sm px-1.5 py-0.5 text-xs text-muted hover:bg-surface-2 hover:text-fg">
              Сбросить
            </button>
          </div>
          <div className="space-y-4">
            {p.zones
              .filter((z) => !NESTED.includes(z))
              .map((z, _, shown) => (
                <ZoneList key={z} zone={z} titled={shown.length > 1} />
              ))}
          </div>
        </div>
      ))}
    </div>
  );
}
