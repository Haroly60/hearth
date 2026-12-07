// Настройки → «Оформление» → «Наборы» (lib/looks.ts)
import { useState } from "react";

import { applyLook, STANDARD, useLooks } from "../lib/looks";
import { IX } from "./icons";

export function Looks() {
  const { looks, save, remove } = useLooks();
  const [name, setName] = useState("");
  const replaces = looks.some((l) => l.name.toLowerCase() === name.trim().toLowerCase());
  const chip = "rounded-full bg-surface-2 text-sm hover:bg-surface-3";
  return (
    <div data-looks>
      <div className="text-sm">Наборы</div>
      <div className="text-xs text-muted">Цвета, визуализатор и «Расположение» под одним именем. Нажми на набор, чтобы включить его.</div>
      <div className="mt-3 flex flex-wrap gap-2">
        <button className={`${chip} px-3.5 py-1.5`} onClick={() => applyLook("Стандартный", STANDARD)} title="Как сразу после установки">
          Стандартный
        </button>
        {looks.map((l) => (
          <span key={l.id} className={`${chip} flex min-w-0 items-center`}>
            <button className="min-w-0 max-w-56 truncate py-1.5 pl-3.5" onClick={() => applyLook(l.name, l.look)} title={`Включить «${l.name}»`}>
              {l.name}
            </button>
            <button className="shrink-0 px-2 py-1.5 text-muted hover:text-danger" onClick={() => remove(l.id)} title={`Удалить набор «${l.name}»`}>
              <IX size={12} />
            </button>
          </span>
        ))}
      </div>
      <form
        className="mt-3 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          save(name);
          setName("");
        }}
      >
        <input
          value={name}
          maxLength={40}
          onChange={(e) => setName(e.target.value)}
          placeholder="Название для текущего вида"
          className="min-w-0 max-w-64 flex-1 rounded-md bg-surface-2 px-3 py-1.5 text-sm outline-none"
        />
        <button disabled={!name.trim()} className="shrink-0 rounded-full bg-surface-3 px-4 py-1.5 text-xs hover:bg-surface-2 disabled:opacity-50">
          {replaces ? "Перезаписать" : "Сохранить"}
        </button>
      </form>
    </div>
  );
}
