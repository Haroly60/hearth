// Настройки → «Интерфейс» (lib/looks.ts)
import { useEffect, useState } from "react";

import { addLook, applyLook, BUILT_IN, currentLook, lookCode, readLook, type SavedLook, useLooks } from "../lib/looks";
import { useUI } from "../lib/nav";
import { useToast } from "../lib/toast";
import { Toggle } from "./connect";
import { IShare, IX } from "./icons";

const say = (text: string) => useToast.getState().show({ text }, 6000);
const btn = "shrink-0 rounded-full bg-surface-3 px-4 py-1.5 text-xs hover:bg-surface-2 disabled:opacity-50";
const field = "min-w-0 max-w-72 flex-1 rounded-md bg-surface-2 px-3 py-1.5 text-sm outline-none focus:ring-1 focus:ring-accent";

async function share(l: SavedLook, on: boolean) {
  try {
    await navigator.clipboard.writeText(await lookCode({ name: l.name, look: on ? currentLook() : l.look }));
    say(`Код «${l.name}» скопирован. Друг вставит его в Настройки → Интерфейс → «Интерфейс от друга»`);
  } catch {
    say("Не получилось скопировать код");
  }
}

export function Looks() {
  const { looks, active, save, rename, remove } = useLooks();
  const plain = useUI((u) => u.plain);
  const setPlain = useUI((u) => u.setPlain);
  const [form, setForm] = useState<"save" | "add" | "rename" | null>(null);
  const [text, setText] = useState("");
  const [bad, setBad] = useState(false);
  const [naming, setNaming] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; l: SavedLook } | null>(null);
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const key = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", key);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", key);
      window.removeEventListener("blur", close);
    };
  }, [menu]);
  const askName = (l: SavedLook) => {
    setNaming(l.id);
    setForm("rename");
    setText(l.name);
    setBad(false);
  };
  const open = (f: typeof form, v = "") => {
    setForm(form === f ? null : f);
    setText(v);
    setBad(false);
  };
  const submit = async () => {
    if (form === "save") save(text);
    else if (form === "rename") naming && rename(naming, text);
    else {
      const l = await readLook(text);
      if (!l) return setBad(true);
      addLook(l);
    }
    open(null);
  };
  return (
    <div data-looks className="space-y-4">
      <div className="grid grid-cols-2 gap-3 @max-[520px]:grid-cols-1" role="radiogroup" aria-label="Интерфейс">
        {BUILT_IN.map((l) => (
          <button
            key={l.id}
            role="radio"
            aria-checked={active === l.id}
            onClick={() => active !== l.id && applyLook(l)}
            className={`rounded-lg border p-4 text-left transition-colors ${active === l.id ? "border-accent bg-surface-2" : "border-surface-3 hover:bg-surface-2"}`}
          >
            <span className="block text-sm font-semibold">{l.name}</span>
            <span className="mt-1 block text-xs text-muted">{l.hint}</span>
          </button>
        ))}
      </div>
      {looks.length > 0 && (
        <div>
          <div className="mb-2 text-xs text-muted">Твои</div>
          <div className="flex flex-wrap gap-2">
            {looks.map((l) => (
              <span key={l.id} data-look={l.name} onContextMenu={(e) => (e.preventDefault(), setMenu({ x: e.clientX, y: e.clientY, l }))} className={`flex min-w-0 items-center rounded-full text-sm ${active === l.id ? "bg-fg text-bg" : "bg-surface-2 hover:bg-surface-3"}`}>
                <button className="min-w-0 max-w-56 truncate py-1.5 pl-3.5 pr-1" aria-pressed={active === l.id} onClick={() => active !== l.id && applyLook(l)} title={`${active === l.id ? "Включён" : `Включить «${l.name}»`} · правый клик: переименовать`}>
                  {l.name}
                </button>
                <button className="shrink-0 px-1.5 py-1.5 opacity-60 hover:opacity-100" onClick={() => void share(l, active === l.id)} title="Поделиться: скопировать код для друга">
                  <IShare size={13} />
                </button>
                <button className="shrink-0 py-1.5 pl-1 pr-3 opacity-60 hover:opacity-100" onClick={() => remove(l.id)} title={`Удалить «${l.name}»`}>
                  <IX size={12} />
                </button>
              </span>
            ))}
          </div>
        </div>
      )}
      <p className="text-xs text-muted">
        Меняй визуализатор и «Расположение» как хочешь: изменения сами сохранятся отдельным интерфейсом, а эти два останутся как есть. Цвета общие для всех.
      </p>
      <div className="flex flex-wrap gap-2">
        <button className={btn} aria-expanded={form === "add"} onClick={() => open("add")} title="Друг копирует код своего интерфейса, ты вставляешь его сюда. Твой останется">
          Интерфейс от друга…
        </button>
        <button className={btn} aria-expanded={form === "save"} onClick={() => open("save")} title="Копия того, что на экране: дальше меняется она, а прежний останется">
          Сохранить копию…
        </button>
      </div>
      {menu && (
        <div
          data-look-menu
          style={{ left: Math.min(menu.x, window.innerWidth - 230), top: Math.min(menu.y, window.innerHeight - 120) }}
          className="fixed z-50 min-w-52 rounded-[6px] border border-surface-3 bg-surface-2 p-1"
          onMouseDown={(e) => e.stopPropagation()}
        >
          {(
            [
              ["Переименовать…", () => askName(menu.l)],
              ["Скопировать код для друга", () => void share(menu.l, active === menu.l.id)],
              ["Удалить", () => remove(menu.l.id)],
            ] as const
          ).map(([label, act]) => (
            <button key={label} className="block w-full rounded-[4px] px-3 py-1.5 text-left text-sm hover:bg-surface-3" onClick={() => (setMenu(null), act())}>
              {label}
            </button>
          ))}
        </div>
      )}
      {form && (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <input
            autoFocus
            value={text}
            maxLength={form === "add" ? undefined : 40}
            onChange={(e) => (setText(e.target.value), setBad(false))}
            placeholder={form === "add" ? "Вставь код, который прислал друг" : "Название"}
            className={field}
          />
          <button disabled={!text.trim()} className={btn}>
            {form === "add" ? "Добавить" : form === "save" ? "Сохранить" : "Переименовать"}
          </button>
          {bad && <span className="text-xs text-danger">Это не код интерфейса Hearth. Скопируй сообщение друга целиком</span>}
        </form>
      )}
      <div className="flex items-center justify-between gap-6">
        <div>
          <div className="text-sm">Простые страницы</div>
          <div className="text-xs text-muted">Редкие кнопки убраны в «⋯», в настройках сначала только главное.</div>
        </div>
        <Toggle on={plain} onChange={setPlain} />
      </div>
    </div>
  );
}
