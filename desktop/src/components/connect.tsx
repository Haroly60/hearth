// What «Настройки → Синхронизация» and «Друзья» share: connecting another computer.
import { useState } from "react";

import { useSyncStatus } from "../lib/queries";

export function Toggle({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button onClick={() => onChange(!on)} className={`relative h-6 w-11 shrink-0 rounded-full transition ${on ? "bg-accent" : "bg-surface-3"}`}>
      <span className={`absolute top-1 h-4 w-4 rounded-full bg-fg transition-all ${on ? "left-6" : "left-1"}`} />
    </button>
  );
}

export function Step({ n, children }: { n: number; children: React.ReactNode }) {
  return (
    <div className="flex gap-3">
      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-surface-3 text-[11px] font-semibold">{n}</span>
      <span>{children}</span>
    </div>
  );
}

/** Hearth's Core is a python.exe: nobody finds «Hearth» in the firewall's list (owner 2026-12-06). */
export function FirewallSteps() {
  const { data: st } = useSyncStatus();
  const win = /\.exe$/i.test(st?.program ?? "");
  return (
    <div className="space-y-2">
      <div className="text-sm text-fg">Если компьютер с Windows не отвечает: брандмауэр</div>
      <p>Делается на том компьютере, к которому подключаются. В списке Windows программа называется не Hearth, а python.</p>
      <Step n={1}>Открой «Пуск», набери «Разрешение взаимодействия с приложением через брандмауэр Windows» и открой найденное.</Step>
      <Step n={2}>
        Нажми «Изменить параметры», найди <span className="font-mono">python</span> или <span className="font-mono">python.exe</span>, поставь галочку слева и
        галочку «Частная». Если таких строк несколько, выдели строку и нажми «Сведения»: там виден путь к файлу.
      </Step>
      <Step n={3}>
        Если его нет в списке: «Разрешить другое приложение…» → «Обзор…» и выбери файл
        {win ? (
          <>
            {" "}
            <span className="select-all break-all font-mono text-fg">{st!.program}</span>
          </>
        ) : (
          ", путь к которому показан в этой же инструкции на том компьютере"
        )}
        . Потом поставь галочку «Частная».
      </Step>
      <Step n={4}>
        Дома проверь и саму сеть: Параметры → Сеть и Интернет → свойства твоего подключения → «Частная сеть». В общедоступной сети Windows закрывает
        подключения.
      </Step>
    </div>
  );
}

export const errText = (e: unknown) =>
  String((e as Error).message)
    .replace(/^[A-Z]+ \S+: \d+ /, "")
    .replace(/^\{"detail":"(.*)"\}$/, "$1");

export interface ShownCode {
  code: string;
  addresses: string[];
  until: number;
}

/** Address + code from the other computer; waits until the person there says yes. */
export function JoinForm({ busy, onJoin }: { busy: boolean; onJoin: (url: string, code: string) => Promise<void> }) {
  const [url, setUrl] = useState("");
  const [pin, setPin] = useState("");
  const [waiting, setWaiting] = useState(false);
  return (
    <>
      <div className="flex gap-2">
        <input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="192.168.1.10:47801"
          className="min-w-0 flex-1 rounded-sm bg-surface-2 px-3 py-1.5 font-mono text-sm outline-none"
        />
        <input
          value={pin}
          onChange={(e) => {
            const v = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
            setPin(v.length > 4 ? `${v.slice(0, 4)}-${v.slice(4)}` : v);
          }}
          placeholder="код"
          className="w-32 rounded-sm bg-surface-2 px-3 py-1.5 text-center font-mono text-sm tracking-widest outline-none"
        />
        <button
          disabled={busy || waiting || !url.trim() || pin.length !== 9}
          className="rounded-full bg-surface-3 px-4 py-1.5 text-xs hover:bg-surface-2 disabled:opacity-50"
          onClick={() => {
            setWaiting(true);
            void onJoin(url, pin).finally(() => setWaiting(false));
          }}
        >
          Подключить
        </button>
      </div>
      {waiting && <div className="text-xs text-accent">Подтверди подключение на том компьютере…</div>}
    </>
  );
}
