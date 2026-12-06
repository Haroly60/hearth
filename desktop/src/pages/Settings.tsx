import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { api, type CoreSettings } from "../lib/api";
import { fmtAgo, fmtBytes, plural } from "../lib/format";
import { useFlow } from "../lib/flow";
import { useAutoUpdate } from "../lib/autoupdate";
import { IChevron } from "../components/icons";
import { PAGE_MEMORY_MAX, useUI } from "../lib/nav";
import { useSyncStatus } from "../lib/queries";
import { EQ_FREQS, EQ_LIMIT_DB } from "../player/engine";
import { activeSource, type ThemePref } from "../lib/scheme";
import { useTheme } from "../lib/theme";
import { LayoutEditor } from "../components/LayoutEditor";
import { Slider } from "../components/Slider";
import { EQ_PRESETS, type ShuffleMode, UI_SCALES, usePlayer } from "../player/store";

function Swatch({ c }: { c?: string }) {
  return c ? <span className="inline-block h-3.5 w-3.5 rounded-[3px] border border-surface-3 align-middle" style={{ background: c }} /> : null;
}

function ThemeSection() {
  const t = useTheme();
  const active = activeSource(t.sources, t.pref);
  const prefs: [ThemePref, string][] = [
    ["auto", "Авто: самый свежий источник"],
    ["niri", "niri (focus-ring)"],
    ["palette", "Палитра: pywal / wallust / matugen"],
    ...(window.hearth?.platform === "win32" ? ([["windows", "Акцент Windows"]] as [ThemePref, string][]) : []),
    ["manual", "Вручную"],
  ];
  return (
    <>
      <div className="flex items-center justify-between gap-6">
        <div>
          <div className="text-sm">Источник цветов</div>
          <div className="text-xs text-muted">Схема пересчитывается на лету при смене темы или обоев.</div>
        </div>
        <select value={t.pref} onChange={(e) => t.setPref(e.target.value as ThemePref)} className="rounded-sm bg-surface-2 px-3 py-1.5 text-sm outline-none">
          {prefs.map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </div>
      <div className="space-y-1 text-sm">
        {t.sources.length === 0 && <div className="text-xs text-muted">Системные источники не найдены.</div>}
        {t.sources.map((s) => (
          <div key={s.id + s.label} className={`flex items-center gap-3 ${active === s ? "text-fg" : "text-muted"}`}>
            <span className="w-4 text-accent">{active === s ? "●" : ""}</span>
            <span className="w-56 truncate">{s.label}</span>
            <Swatch c={s.accent} />
            <Swatch c={s.accent2} />
            <Swatch c={s.neutral} />
            <span className="text-xs text-faint">{new Date(s.mtimeMs).toLocaleString("ru")}</span>
          </div>
        ))}
      </div>
      {t.pref === "manual" && (
        <div className="flex items-center justify-between">
          <div className="text-sm">Акцент</div>
          <input type="color" value={t.manualAccent} onChange={(e) => t.setManualAccent(e.target.value)} className="h-8 w-14 cursor-pointer bg-transparent" />
        </div>
      )}
      <div className="flex items-center justify-between">
        <div>
          <div className="text-sm">Акцент из обложки</div>
          <div className="text-xs text-muted">Поверх системной схемы: акцент берётся из палитры играющего трека.</div>
        </div>
        <Toggle on={t.coverAccent} onChange={t.setCoverAccent} />
      </div>
    </>
  );
}

// Every section folds by its title (owner 2026-12-06); open by default except «Расположение». What the user
// folded / opened is remembered on this device.
const FOLD_KEY = "hearth.settings.folded";
const loadFolds = (): Record<string, boolean> => {
  try {
    return JSON.parse(localStorage.getItem(FOLD_KEY) ?? "{}");
  } catch {
    return {};
  }
};

function Section({ title, children, folded, hint }: { title: string; children: React.ReactNode; folded?: boolean; hint?: string }) {
  const [open, setOpenState] = useState(() => !(loadFolds()[title] ?? !!folded));
  const setOpen = (v: boolean) => {
    setOpenState(v);
    try {
      localStorage.setItem(FOLD_KEY, JSON.stringify({ ...loadFolds(), [title]: !v }));
    } catch {
      /* ignore */
    }
  };
  return (
    <section className="border-t border-surface-2 pt-6">
      <button onClick={() => setOpen(!open)} className="group mb-4 flex w-full items-center gap-2 text-left" title={open ? "Свернуть" : "Развернуть"}>
        <h2 className="font-display text-lg font-semibold">{title}</h2>
        <IChevron dir={open ? "down" : "right"} size={18} className="text-muted group-hover:text-fg" />
        {!open && hint && <span className="ml-auto text-xs text-faint">{hint}</span>}
      </button>
      {open && <div className="space-y-4">{children}</div>}
    </section>
  );
}

function Toggle({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button onClick={() => onChange(!on)} className={`relative h-6 w-11 shrink-0 rounded-full transition ${on ? "bg-accent" : "bg-surface-3"}`}>
      <span className={`absolute top-1 h-4 w-4 rounded-full bg-fg transition-all ${on ? "left-6" : "left-1"}`} />
    </button>
  );
}

function Step({ n, children }: { n: number; children: React.ReactNode }) {
  return (
    <div className="flex gap-3">
      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-surface-3 text-[11px] font-semibold">{n}</span>
      <span>{children}</span>
    </div>
  );
}

/** Hearth's Core is a python.exe: nobody finds «Hearth» in the firewall's list (owner 2026-12-06). */
function FirewallSteps() {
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

function FriendsHowTo() {
  return (
    <details className="group rounded-md bg-surface-2 p-4 text-sm">
      <summary className="cursor-pointer select-none list-none font-medium marker:hidden">
        <span className="mr-2 inline-block transition group-open:rotate-90">›</span>
        Как подключить друга
      </summary>
      <div className="mt-3 space-y-4 text-xs text-muted">
        <div className="space-y-2">
          <div className="text-sm text-fg">Через интернет: сначала Tailscale</div>
          <p>Если вы в одной сети (Wi-Fi или кабель), этот шаг не нужен.</p>
          <Step n={1}>
            Оба ставят{" "}
            <a className="underline hover:text-fg" href="https://tailscale.com/download" target="_blank" rel="noreferrer">
              Tailscale
            </a>{" "}
            и входят каждый в свой аккаунт.
          </Step>
          <Step n={2}>
            Открой{" "}
            <a className="underline hover:text-fg" href="https://login.tailscale.com/admin/machines" target="_blank" rel="noreferrer">
              список своих компьютеров
            </a>
            , у компьютера с Hearth нажми «…» → Share и отправь ссылку другу. Друг открывает её и принимает.
          </Step>
          <Step n={3}>Друг так же делится своим компьютером с тобой. Без этого треки пойдут только в одну сторону.</Step>
        </div>
        <div className="space-y-2">
          <div className="text-sm text-fg">Подключение</div>
          <Step n={1}>Обмен включён у обоих. Один из вас нажимает «Показать код…» и отправляет другому код и адрес.</Step>
          <Step n={2}>
            Через интернет нужен адрес на <span className="font-mono">.ts.net</span> или на <span className="font-mono">100.</span>, в одной сети — на{" "}
            <span className="font-mono">192.168.</span>
          </Step>
          <Step n={3}>Второй вводит их у себя и нажимает «Подключить», а первый соглашается в появившемся окне. Код живёт 10 минут; не успели — покажи новый.</Step>
          <p>
            Если включён VPN (Throne, v2ray и похожие), он может мешать Tailscale. Имя не находится — введи адрес на <span className="font-mono">100.</span>; не
            помогло — выключи VPN на обоих компьютерах и попробуй ещё раз.
          </p>
        </div>
        <div className="space-y-2">
          <div className="text-sm text-fg">Отправить трек</div>
          <p>
            Правый клик по треку или по нескольким выбранным (Ctrl + клик) → «Отправить другу». Друг должен быть в сети; у него появится вопрос, добавить
            ли. Так доходят и треки, которых нет в интернете.
          </p>
        </div>
        <FirewallSteps />
      </div>
    </details>
  );
}

/** Sync is optional (owner 2026-12-05): nothing to register at the start; when wanted — plain steps here. */
function SyncHowTo() {
  const step = "flex gap-3";
  const n = "flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-surface-3 text-[11px] font-semibold";
  return (
    <details className="group rounded-md bg-surface-2 p-4 text-sm">
      <summary className="cursor-pointer select-none list-none font-medium marker:hidden">
        <span className="mr-2 inline-block transition group-open:rotate-90">›</span>
        Как связать устройства (необязательно)
      </summary>
      <div className="mt-3 space-y-4 text-xs text-muted">
        <p>
          Hearth полностью работает и без этого. Синхронизация нужна, если хочешь одну библиотеку, лайки и плейлисты на ПК и ноутбуке. Регистрация
          нигде не нужна.
        </p>
        <div className="space-y-2">
          <div className="text-sm text-fg">Дома, в одной сети (Wi-Fi или кабель)</div>
          <div className={step}>
            <span className={n}>1</span>
            <span>
              На компьютере, где лежит музыка, включи ниже «Этот компьютер — главный» и нажми «Подключить устройство…». Появятся код и адрес вида{" "}
              <span className="font-mono">192.168.x.x:47801</span>. Если Windows спросит про доступ к сети для python.exe — разреши для частных сетей.
            </span>
          </div>
          <div className={step}>
            <span className={n}>2</span>
            <span>На втором устройстве открой здесь же Настройки → Синхронизация, введи адрес и код и нажми «Подключить». На главном компьютере согласись в появившемся окне.</span>
          </div>
          <div className={step}>
            <span className={n}>3</span>
            <span>
              Готово: устройства запомнили друг друга и сами находят друг друга в этой сети, даже если адрес сменится. Связь зашифрована; чужие устройства в
              том же Wi-Fi без кода и твоего согласия не подключатся.
            </span>
          </div>
        </div>
        <div className="space-y-2">
          <div className="text-sm text-fg">Из любого места (по желанию)</div>
          <p>
            Чтобы ноутбук синхронизировался и вне дома, нужна бесплатная программа{" "}
            <a className="underline hover:text-fg" href="https://tailscale.com/download" target="_blank" rel="noreferrer">
              Tailscale
            </a>{" "}
            — она соединяет твои устройства напрямую. Вот тут уже нужен вход (через Google, Microsoft или GitHub).
          </p>
          <div className={step}>
            <span className={n}>1</span>
            <span>
              Поставь Tailscale на оба устройства (на Windows можно командой <span className="select-all font-mono">winget install Tailscale.Tailscale</span>) и
              войди в один и тот же аккаунт.
            </span>
          </div>
          <div className={step}>
            <span className={n}>2</span>
            <span>
              Перезапусти Hearth на главном компьютере. В «Подключить устройство…» первым появится адрес вида{" "}
              <span className="font-mono">имя.tailnet-xxxx.ts.net:47801</span> — его и вводи на втором устройстве.
            </span>
          </div>
          <p>Уже подключённое по домашнему адресу устройство можно отключить и подключить заново по адресу Tailscale.</p>
        </div>
        <FirewallSteps />
      </div>
    </details>
  );
}

const errText = (e: unknown) =>
  String((e as Error).message)
    .replace(/^[A-Z]+ \S+: \d+ /, "")
    .replace(/^\{"detail":"(.*)"\}$/, "$1");

interface ShownCode {
  code: string;
  addresses: string[];
  until: number;
}

function CodeCard({ code, who }: { code: ShownCode; who: string }) {
  return (
    <div className="rounded-md bg-surface-2 p-4">
      <div className="text-xs text-muted">Код (действует 10 минут, один раз)</div>
      <div className="font-display mt-1 select-all text-4xl font-semibold tracking-[0.15em]">{code.code}</div>
      <div className="mt-3 text-xs text-muted">Адрес этого компьютера — {who}:</div>
      {code.addresses.length ? (
        code.addresses.map((a) => (
          <div key={a} className="mt-1 select-all font-mono text-sm">
            {a}
          </div>
        ))
      ) : (
        <div className="mt-1 text-sm text-danger">Адрес не найден: компьютер не подключён к сети. Подключись к Wi-Fi или кабелю (или включи Tailscale).</div>
      )}
      <div className="mt-3 text-xs text-muted">Когда код введут, здесь появится вопрос, подключать ли.</div>
    </div>
  );
}

/** Address + code from the other computer; waits until the person there says yes. */
function JoinForm({ busy, onJoin }: { busy: boolean; onJoin: (url: string, code: string) => Promise<void> }) {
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

function SyncSection() {
  const qc = useQueryClient();
  const { data: st } = useSyncStatus();
  const [code, setCode] = useState<ShownCode | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const connected = st?.devices.length;
  useEffect(() => setCode(null), [connected]); // the code was used
  if (!st) return null;
  const refresh = () => qc.invalidateQueries({ queryKey: ["sync"] });
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setErr(null);
    try {
      await fn();
      refresh();
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const hub = st.hubs[0];
  const btn = "rounded-full bg-surface-3 px-4 py-1.5 text-xs hover:bg-surface-2 disabled:opacity-50";
  return (
    <>
      <SyncHowTo />
      <div className="flex items-center justify-between gap-6">
        <div>
          <div className="text-sm">Этот компьютер — главный (hub)</div>
          <div className="text-xs text-muted">
            Хранит всю библиотеку; ноутбук и телефон подключаются к нему и синхронизируются, когда он включён.
          </div>
        </div>
        <Toggle on={st.role === "hub"} onChange={(v) => run(() => api.setRole(v ? "hub" : "node"))} />
      </div>

      {st.role === "hub" && (
        <>
          <div className="text-sm">
            {st.listening ? (
              <span className="text-muted">Принимает подключения на порту {st.sync_port}.</span>
            ) : (
              <span className="text-danger">Не слушает сеть: {st.listen_error ?? "перезапусти приложение"}.</span>
            )}
          </div>
          <div className="flex items-center gap-3">
            <button
              disabled={busy}
              className={btn}
              onClick={() =>
                run(async () => {
                  const c = await api.pairCode();
                  setCode({ code: c.code, addresses: c.addresses, until: Date.now() + c.ttl_s * 1000 });
                })
              }
            >
              Подключить устройство…
            </button>
          </div>
          {code && code.until > Date.now() && <CodeCard code={code} who="введи на другом устройстве" />}
          {st.devices.length > 0 && (
            <div className="space-y-1">
              <div className="text-xs text-muted">Подключённые устройства</div>
              {st.devices.map((d) => (
                <div key={d.device_id} className="flex items-center justify-between text-sm">
                  <span>
                    {d.name || "устройство"} <span className="text-xs text-faint">· был на связи {fmtAgo(d.last_seen_at)}</span>
                  </span>
                  <button disabled={busy} className="text-xs text-muted hover:text-danger" onClick={() => run(() => api.revokeDevice(d.device_id))}>
                    Отключить
                  </button>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {st.role === "node" && hub && (
        <div className="rounded-md bg-surface-2 p-4 text-sm">
          <div className="flex items-center justify-between gap-4">
            <div>
              <div className="font-medium">{hub.name}</div>
              <div className="font-mono text-xs text-faint">{hub.url}</div>
            </div>
            <div className="text-right text-xs text-muted">
              <div>{st.running ? "синхронизация…" : hub.online ? "онлайн" : hub.online === false ? "не в сети" : "проверяю…"}</div>
              <div>последний синк: {fmtAgo(hub.last_sync_at)}</div>
            </div>
          </div>
          {hub.last_error && <div className="mt-2 text-xs text-danger">{hub.last_error}</div>}
          {st.last_report && (
            <div className="mt-2 text-xs text-faint">
              Последний раз: отправлено {st.last_report.pushed}, получено {st.last_report.pulled} изменений; файлов скачано{" "}
              {st.last_report.downloaded}, отправлено {st.last_report.uploaded}
            </div>
          )}
          <div className="mt-3 flex gap-2">
            <button disabled={busy || st.running} className={btn} onClick={() => run(api.syncNow)}>
              Синхронизировать сейчас
            </button>
            <button disabled={busy} className={`${btn} hover:text-danger`} onClick={() => run(() => api.unpairHub(hub.device_id))}>
              Отключиться
            </button>
          </div>
        </div>
      )}

      {st.role === "node" && !hub && (
        <div className="space-y-3">
          <div className="text-sm">Подключиться к главному компьютеру</div>
          <div className="text-xs text-muted">
            На главном компьютере: Настройки → Синхронизация → «Подключить устройство…». Введи адрес и код оттуда. После
            подключения библиотека этого устройства станет частью общей библиотеки.
          </div>
          <JoinForm busy={busy} onJoin={(url, pin) => run(() => api.pairHub(url, pin))} />
        </div>
      )}
      {err && <div className="text-xs text-danger">{err}</div>}
    </>
  );
}

/** Exchange of tracks with friends (Core: hearth/friends.py, owner 2026-12-06). On = take and give, off = neither. */
function FriendsSection() {
  const qc = useQueryClient();
  const { data: st } = useQuery({ queryKey: ["friends"], queryFn: api.friends, refetchInterval: 15_000 });
  const [code, setCode] = useState<ShownCode | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [limit, setLimit] = useState<number | null>(null); // while the slider moves
  const [pct, setPct] = useState<number | null>(null);
  // a moved slider is sent once it rests
  useEffect(() => {
    if (limit === null && pct === null) return;
    const t = setTimeout(() => {
      api
        .patchFriends({ ...(limit !== null && { limit_kb: limit * 1024 }), ...(pct !== null && { cpu_pct: pct }) })
        .then((r) => qc.setQueryData(["friends"], r))
        .catch((e) => setErr(errText(e)))
        .finally(() => {
          setLimit(null);
          setPct(null);
        });
    }, 400);
    return () => clearTimeout(t);
  }, [limit, pct, qc]);
  const connected = st?.friends.length;
  useEffect(() => setCode(null), [connected]); // the code was used
  if (!st) return null;
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setErr(null);
    try {
      await fn();
      await Promise.all([qc.invalidateQueries({ queryKey: ["friends"] }), qc.invalidateQueries({ queryKey: ["sync"] })]);
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const mb = limit ?? Math.round(st.limit_kb / 1024);
  const cpu = pct ?? st.cpu_pct;
  const btn = "rounded-full bg-surface-3 px-4 py-1.5 text-xs hover:bg-surface-2 disabled:opacity-50";
  return (
    <>
      <div className="flex items-center justify-between gap-6">
        <div>
          <div className="text-sm">Обмениваться треками с друзьями</div>
          <div className="text-xs text-muted">
            Нужный трек сначала спрашивается у друзей, потом в интернете. Включено — ты получаешь и раздаёшь, выключено — ни то ни другое. Друг может
            спросить конкретный трек или прислать свой, но не видит список библиотеки, плейлисты и лайки.
          </div>
        </div>
        <Toggle
          on={st.enabled}
          onChange={(v) => {
            setCode(null);
            void run(() => api.patchFriends({ enabled: v }));
          }}
        />
      </div>
      {st.enabled && (
        <>
          {st.paused && (
            <div className="text-sm text-accent">
              {st.paused === "battery" ? "На паузе: компьютер работает от батареи." : "На паузе: компьютер сильно загружен."}
            </div>
          )}
          {st.friends.length > 0 && (
            <div className="space-y-1">
              {st.friends.map((f) => (
                <div key={f.device_id} className="flex items-center justify-between gap-4 text-sm">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className={`h-2 w-2 shrink-0 rounded-full ${f.online && !st.paused ? "bg-accent" : "bg-surface-3"}`} />
                    <span className="truncate">{f.name || "друг"}</span>
                    <span className="shrink-0 text-xs text-faint">
                      {f.denied ? "больше не в друзьях у него" : st.paused ? "пауза" : f.online ? "в сети" : "не в сети"} · взято {f.got} · отдано {f.given}
                    </span>
                  </span>
                  <button disabled={busy} className="text-xs text-muted hover:text-danger" onClick={() => void run(() => api.dropFriend(f.device_id))}>
                    Удалить
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="space-y-3">
            <div className="text-sm">Добавить друга</div>
            <div className="text-xs text-muted">
              Один показывает код, другой вводит адрес и код у себя. У друга обмен тоже должен быть включён.
            </div>
            <FriendsHowTo />
            <button
              disabled={busy}
              className={btn}
              onClick={() =>
                void run(async () => {
                  const c = await api.pairCode("friend");
                  setCode({ code: c.code, addresses: c.addresses, until: Date.now() + c.ttl_s * 1000 });
                })
              }
            >
              Показать код…
            </button>
            {code && code.until > Date.now() && <CodeCard code={code} who="друг вводит его у себя" />}
            <JoinForm busy={busy} onJoin={(url, pin) => run(() => api.pairFriend(url, pin))} />
          </div>
          <div className="flex items-center justify-between gap-6">
            <div>
              <div className="text-sm">Скорость раздачи: {mb ? `до ${mb} МБ/с` : "без ограничения"}</div>
              <div className="text-xs text-muted">Через интернет. В домашней сети не ограничивается.</div>
            </div>
            <Slider className="w-48" min={0} max={20} step={1} value={mb} onChange={setLimit} />
          </div>
          <div className="flex items-center justify-between gap-6">
            <div>
              <div className="text-sm">Пауза при работе от батареи</div>
              <div className="text-xs text-muted">Пока ноутбук не на зарядке, обмен отключён.</div>
            </div>
            <Toggle on={st.battery_pause} onChange={(v) => void run(() => api.patchFriends({ battery_pause: v }))} />
          </div>
          <div className="flex items-center justify-between gap-6">
            <div>
              <div className="text-sm">Пауза при нагрузке{st.cpu_pause ? `: процессор от ${cpu}%` : ""}</div>
              <div className="text-xs text-muted">Если нагрузка держится 30 секунд, обмен отключается, а когда спадёт — включается сам.</div>
            </div>
            <div className="flex items-center gap-4">
              {st.cpu_pause && <Slider className="w-32" min={20} max={100} step={5} value={cpu} onChange={setPct} />}
              <Toggle on={st.cpu_pause} onChange={(v) => void run(() => api.patchFriends({ cpu_pause: v }))} />
            </div>
          </div>
        </>
      )}
      {err && <div className="text-xs text-danger">{err}</div>}
    </>
  );
}

const fmtHz = (f: number) => (f >= 1000 ? `${f / 1000}к` : String(f));

/** Karaoke scrolled with the wheel: snap back to the line being sung after 4 s, or stay where it was scrolled. */
function LyricsSnap() {
  const on = useUI((u) => u.lyricsSnap);
  const set = useUI((u) => u.setLyricsSnap);
  return (
    <div className="flex items-center justify-between gap-6">
      <div>
        <div className="text-sm">Возвращать текст к текущей строке</div>
        <div className="text-xs text-muted">
          Караоке можно листать колёсиком. Включено — через 4 секунды текст сам вернётся к строке, которая звучит. Выключено — останется, где
          пролистали, пока не нажмёшь «К текущей строке».
        </div>
      </div>
      <Toggle on={on} onChange={set} />
    </div>
  );
}

const fmtKeep = (sec: number) => (sec < 60 ? `${sec} с` : sec % 60 ? `${Math.floor(sec / 60)} мин ${sec % 60} с` : `${sec / 60} мин`);

/** Page position + search query kept for a while after leaving (owner 2026-12-06). */
function PageMemory() {
  const on = useUI((u) => u.pageMemory);
  const setOn = useUI((u) => u.setPageMemory);
  const sec = useUI((u) => u.pageMemorySec);
  const setSec = useUI((u) => u.setPageMemorySec);
  return (
    <>
      <div className="flex items-center justify-between gap-6">
        <div>
          <div className="text-sm">Память страниц</div>
          <div className="text-xs text-muted">
            Вернулся назад — страница открывается там, где ты её пролистал (исполнитель, альбом, библиотека). Строка поиска тоже хранит запрос.
            Выключено — страницы всегда открываются сверху, поиск пустой.
          </div>
        </div>
        <Toggle on={on} onChange={setOn} />
      </div>
      <div className={`flex items-center justify-between gap-6 ${on ? "" : "pointer-events-none opacity-50"}`}>
        <div>
          <div className="text-sm">Помнить: {fmtKeep(sec)}</div>
          <div className="text-xs text-muted">Сколько после ухода со страницы помнить её положение и через сколько очищать строку поиска.</div>
        </div>
        <Slider className="w-48" min={30} max={PAGE_MEMORY_MAX} step={30} value={sec} onChange={setSec} />
      </div>
    </>
  );
}

/** «Автообновление» (lib/autoupdate.ts) */
function AutoUpdate() {
  const { on, setOn, pending, checkedAt, error } = useAutoUpdate();
  return (
    <div className="flex items-center justify-between gap-6">
      <div>
        <div className="text-sm">Автообновление</div>
        <div className="text-xs text-muted">
          Проверять обновления при запуске и каждые 3 часа и ставить их самому. Найдено при запуске — программа сразу перезапустится; найдено
          позже — применится при следующем запуске, музыку не прервёт.
        </div>
        {pending > 0 && (
          <div className="mt-1 flex items-center gap-3 text-xs text-accent">
            Обновление скачано ({pending} {plural(pending, "изменение", "изменения", "изменений")}) — применится при следующем запуске.
            <button className="rounded-full bg-accent px-3 py-0.5 font-semibold text-accent-fg" onClick={() => void window.hearth?.restart?.()}>
              Перезапустить
            </button>
          </div>
        )}
        {on && !pending && checkedAt && (
          <div className={`mt-1 text-xs ${error ? "text-danger" : "text-faint"}`}>
            {error ? `Не удалось проверить: ${error}` : `Проверено ${fmtAgo(checkedAt)}`}
          </div>
        )}
      </div>
      <Toggle on={on} onChange={setOn} />
    </div>
  );
}

/** «Запускать вместе с системой» (Electron main: Startup folder shortcut / XDG autostart). */
function Autostart() {
  const [st, setSt] = useState<{ supported: boolean; on: boolean } | null>(null);
  useEffect(() => {
    void window.hearth?.autostart?.get().then(setSt);
  }, []);
  if (!st?.supported) return null;
  return (
    <div className="flex items-center justify-between gap-6">
      <div>
        <div className="text-sm">Запускать вместе с системой</div>
        <div className="text-xs text-muted">
          {window.hearth?.platform === "win32"
            ? "Hearth откроется сам после входа в Windows (ярлык в папке «Автозагрузка»; его видно и в Диспетчере задач → Автозагрузка)."
            : "Hearth откроется сам после входа в систему (~/.config/autostart/hearth.desktop)."}
        </div>
      </div>
      <Toggle on={st.on} onChange={(v) => void window.hearth?.autostart?.set(v).then(setSt)} />
    </div>
  );
}

/** Options that live in Core (config.json): they change what Core asks the network for. */
function CoreOptions() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["core-settings"], queryFn: api.coreSettings });
  if (!data) return null;
  const set = async (v: Partial<CoreSettings>) => qc.setQueryData(["core-settings"], await api.patchCoreSettings(v));
  return (
    <>
      <div className="flex items-center justify-between gap-6">
        <div>
          <div className="text-sm">Дополнительные источники текстов</div>
          <div className="text-xs text-muted">
            Если в LRCLIB нет синхронизированного текста, спросить NetEase (там много азиатской музыки). Один раз на трек, результат запоминается.
          </div>
        </div>
        <Toggle on={data.lyrics_extra_sources} onChange={(v) => void set({ lyrics_extra_sources: v })} />
      </div>
      <div className="flex items-center justify-between gap-6">
        <div>
          <div className="text-sm">Старые сайты-зеркала MP3</div>
          <div className="text-xs text-muted">
            hitparad.fm: старые загрузки часто без поздней цензуры (заглушённые «шишки», мат). Спрашивается, только если в тексте песни есть такие слова
            или YouTube/SoundCloud ничего не нашли; тогда скачиваются 2–3 версии и сравниваются по голосу.
          </div>
        </div>
        <Toggle on={data.mirrors_enabled} onChange={(v) => void set({ mirrors_enabled: v })} />
      </div>
      <CensorCheck />
      <div className="flex items-center justify-between gap-6">
        <div>
          <div className="text-sm">Настоящие фото исполнителей</div>
          <div className="text-xs text-muted">
            Фото из Deezer, запрашивается при первом показе исполнителя и хранится на диске (~10 КБ). Выключено: аватар из обложек, без запросов в сеть.
            Своё фото можно поставить на странице исполнителя.
          </div>
        </div>
        <Toggle
          on={data.artist_photos}
          onChange={async (v) => {
            await set({ artist_photos: v });
            void qc.invalidateQueries({ queryKey: ["artist-photos"] });
          }}
        />
      </div>
    </>
  );
}

/** Re-check the library's tracks whose lyrics swear / name drugs: each file against versions from the sources. */
function CensorCheck() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["censor-check"], queryFn: api.censorCheckStatus, refetchInterval: 5000 });
  const [busy, setBusy] = useState(false);
  const running = !!data && data.left > 0;
  return (
    <div className="flex items-center justify-between gap-6">
      <div>
        <div className="text-sm">Проверить библиотеку на цензуру</div>
        <div className="text-xs text-muted">
          Треки, в тексте которых есть мат или запретные слова: файл сравнивается с версиями из источников по звуку в этих строках. Если в нём слово
          заглушено или подменено, а нашёлся оригинал, файл заменяется (лайки, история и плейлисты остаются). Идёт в фоне после остальных загрузок.
          {data && data.total > 0 && (
            <span className="block mt-1">
              {running ? `Осталось ${data.left} из ${data.total}` : `Проверено ${data.total}`}
              {data.replaced > 0 && ` · заменено ${data.replaced}`}
            </span>
          )}
        </div>
      </div>
      <button
        className="shrink-0 rounded-full bg-surface-3 px-4 py-1.5 text-xs hover:bg-surface-2 disabled:opacity-50"
        disabled={busy || running}
        onClick={async () => {
          setBusy(true);
          try {
            await api.censorCheckLibrary();
            await qc.invalidateQueries({ queryKey: ["censor-check"] });
          } finally {
            setBusy(false);
          }
        }}
      >
        {running ? "Проверяется…" : "Проверить"}
      </button>
    </div>
  );
}

export function Settings() {
  const s = usePlayer((st) => st.settings);
  const autoWave = useFlow((f) => f.autoWave);
  const setAutoWave = useFlow((f) => f.setAutoWave);
  const update = usePlayer((st) => st.updateSettings);
  const qc = useQueryClient();
  const { data: info } = useQuery({ queryKey: ["info"], queryFn: api.info });
  const { data: jobs } = useQuery({ queryKey: ["jobs"], queryFn: api.jobs, refetchInterval: 2000 });
  const running = jobs?.find((j) => j.status === "running" || j.status === "queued");

  const setBand = (i: number, v: number) => {
    const g = s.eqGains.slice();
    g[i] = v;
    update({ eqGains: g, eqPreset: "Свой", eqEnabled: true });
  };

  const importFolder = async () => {
    const path = await window.hearth?.pickFolder();
    if (!path) return;
    await api.importFolder(path);
    qc.invalidateQueries({ queryKey: ["jobs"] });
  };

  return (
    <div className="mx-auto max-w-3xl space-y-8 px-6 pb-12 pt-3">
      <h1 className="font-display text-3xl font-semibold">Настройки</h1>

      <Section title="Синхронизация">
        <SyncSection />
      </Section>
      <Section title="Обмен с друзьями">
        <FriendsSection />
      </Section>

      <Section title="Оформление">
        <div className="flex items-center justify-between gap-6">
          <div>
            <div className="text-sm">Масштаб интерфейса: {Math.round(s.uiScale * 100)}%</div>
            <div className="text-xs text-muted">Ctrl+= / Ctrl+− / Ctrl+0 (сброс до 100%).</div>
          </div>
          <div className="flex items-center gap-1">
            {UI_SCALES.map((v) => (
              <button
                key={v}
                onClick={() => update({ uiScale: v })}
                className={`rounded-full px-2.5 py-1 text-xs tabular-nums ${Math.abs(s.uiScale - v) < 0.01 ? "bg-fg text-bg" : "bg-surface-2 hover:bg-surface-3"}`}
              >
                {Math.round(v * 100)}
              </button>
            ))}
          </div>
        </div>
        <ThemeSection />
      </Section>

      <Section title="Расположение" folded hint="порядок и вид боковой панели, Главной, Потока…">
        <p className="-mt-2 text-xs text-muted">
          Что где показывать на этом устройстве: перетаскивай за ручку, 👁 — скрыть, шестерёнка — настройки элемента, ✕ — убрать (вернуть можно
          через «Добавить»). На другом устройстве своё расположение.
        </p>
        <LayoutEditor />
      </Section>

      <Section title="Программа">
        <Autostart />
        <AutoUpdate />
        <PageMemory />
      </Section>

      <Section title="Воспроизведение">
        <div className="flex items-center justify-between gap-6">
          <div>
            <div className="text-sm">Crossfade: {s.crossfadeSec === 0 ? "выкл." : `${s.crossfadeSec.toFixed(1)} с`}</div>
            <div className="text-xs text-muted">Равномощная кривая. Внутри альбома при последовательном прослушивании отключается (gapless).</div>
          </div>
          <Slider className="w-48" min={0} max={6} step={0.5} value={s.crossfadeSec} onChange={(v) => update({ crossfadeSec: v })} />
        </div>
        <div className="flex items-center justify-between">
          <div>
            <div className="text-sm">Нормализация громкости</div>
            <div className="text-xs text-muted">ReplayGain по трекам (EBU R128, −18 LUFS).</div>
          </div>
          <Toggle on={s.normalize} onChange={(v) => update({ normalize: v })} />
        </div>
        <div className="flex items-center justify-between gap-6">
          <div>
            <div className="text-sm">Волна после окончания</div>
            <div className="text-xs text-muted">Трек или альбом закончился, а повтор выключен — продолжить «Потоком» от него.</div>
          </div>
          <Toggle on={autoWave} onChange={setAutoWave} />
        </div>
        <div className="flex items-center justify-between">
          <div className="text-sm">Режим перемешивания</div>
          <select
            value={s.shuffleMode}
            onChange={(e) => update({ shuffleMode: e.target.value as ShuffleMode })}
            className="rounded-md bg-surface-2 px-3 py-1.5 text-sm outline-none"
          >
            <option value="smart">Умное (разносит исполнителей)</option>
            <option value="random">Обычное</option>
            <option value="favorites">Чаще любимые</option>
          </select>
        </div>
      </Section>

      <Section title="Тексты и фото">
        <LyricsSnap />
        <CoreOptions />
      </Section>

      <Section title="Эквалайзер">
        <div className="flex flex-wrap items-center gap-3">
          <Toggle on={s.eqEnabled} onChange={(v) => update({ eqEnabled: v })} />
          <span className="text-sm text-muted">{s.eqEnabled ? "Включён" : "Выключен (bypass, сигнал не меняется)"}</span>
          <div className="flex-1" />
          {Object.keys(EQ_PRESETS).map((name) => (
            <button
              key={name}
              onClick={() => update({ eqGains: [...EQ_PRESETS[name]], eqPreset: name, eqEnabled: name !== "Плоский" })}
              className={`rounded-full px-3 py-1 text-xs ${s.eqPreset === name ? "bg-fg text-bg" : "bg-surface-2 hover:bg-surface-3"}`}
            >
              {name}
            </button>
          ))}
        </div>
        <div className={`flex justify-between gap-2 pt-2 ${s.eqEnabled ? "" : "opacity-50"}`}>
          {EQ_FREQS.map((f, i) => (
            <div key={f} className="flex flex-col items-center gap-2">
              <span className="text-xs tabular-nums text-muted">{s.eqGains[i] > 0 ? "+" : ""}{s.eqGains[i].toFixed(1)}</span>
              <input
                type="range"
                min={-EQ_LIMIT_DB}
                max={EQ_LIMIT_DB}
                step={0.5}
                value={s.eqGains[i]}
                onChange={(e) => setBand(i, Number(e.target.value))}
                onDoubleClick={() => setBand(i, 0)}
                className="h-32 accent-[var(--h-accent)]"
                style={{ writingMode: "vertical-lr", direction: "rtl" }}
                title="Двойной клик: сбросить"
              />
              <span className="text-xs text-faint">{fmtHz(f)}</span>
            </div>
          ))}
        </div>
        <p className="text-xs text-faint">±{EQ_LIMIT_DB} дБ, Q≈1. Предусилитель автоматически снижается на величину максимального подъёма.</p>
      </Section>

      <Section title="Библиотека">
        {info && (
          <div className="grid grid-cols-2 gap-2 text-sm">
            <span className="text-muted">Размер библиотеки</span>
            <span>{fmtBytes(info.library_bytes)}</span>
            <span className="text-muted">Свободно на диске</span>
            <span className={info.low_space ? "text-danger" : ""}>
              {fmtBytes(info.disk_free)} из {fmtBytes(info.disk_total)} {info.low_space && "· меньше 10%!"}
            </span>
            <span className="text-muted">Путь</span>
            <span className="truncate" title={info.library_root}>
              {info.library_root}
            </span>
            <span className="text-muted">Сопоставление</span>
            <span>
              {Object.entries(info.match)
                .map(([k, v]) => `${{ auto: "авто", manual: "вручную", review: "проверить", unmatched: "нет", none: "в очереди" }[k] ?? k}: ${v}`)
                .join(" · ")}
            </span>
          </div>
        )}
        <div className="flex items-center gap-4">
          <button
            onClick={importFolder}
            disabled={!!running}
            className="rounded-full bg-accent px-5 py-2 text-sm font-semibold text-accent-fg disabled:opacity-50"
          >
            Импортировать папку…
          </button>
          <label className="cursor-pointer rounded-full bg-surface-3 px-5 py-2 text-sm hover:bg-surface-2">
            Плейлист Spotify (CSV из Exportify)…
            <input
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                const r = await api.ingestCsv(await f.text());
                alert(`В очередь поиска добавлено ${r.queued} треков. Статусы — в «Поиск», сомнительное — в «Проверить».`);
                e.target.value = "";
              }}
            />
          </label>
          {running && (
            <span className="text-sm text-muted">
              {running.kind}: {running.done}/{running.total}
            </span>
          )}
        </div>
      </Section>

      <Section title="Горячие клавиши">
        <div className="grid grid-cols-2 gap-y-1 text-sm">
          {[
            ["Пробел", "Играть / пауза"],
            ["← / →", "−5 / +5 секунд"],
            ["Ctrl+← / Ctrl+→", "Предыдущий / следующий"],
            ["Q", "Панель очереди"],
            ["V", "Сейчас играет"],
            ["L", "Лайк"],
            ["/ или Ctrl+K", "Поиск"],
            ["S", "Перемешивание"],
            ["[ / ]", "Сдвиг текста песни −/+0,1 с (\\ — сброс)"],
          ].map(([k, v]) => (
            <div key={k} className="contents">
              <kbd className="font-mono text-muted">{k}</kbd>
              <span>{v}</span>
            </div>
          ))}
        </div>
      </Section>
    </div>
  );
}
