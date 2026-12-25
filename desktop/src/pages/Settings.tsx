import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { CreditsMode } from "../lib/credits";
import { useEffect, useState } from "react";

import { AppUpdates } from "../components/AppUpdates";
import { UpdateCheck } from "../components/UpdateCheck";
import { packaged } from "../lib/updates";
import { api, type CoreSettings } from "../lib/api";
import { fmtAgo, fmtBytes, plural } from "../lib/format";
import { useToast } from "../lib/toast";
import { useFlow } from "../lib/flow";
import { useAutoUpdate } from "../lib/autoupdate";
import { IChevron } from "../components/icons";
import { PAGE_MEMORY_MAX, useNav, useUI } from "../lib/nav";
import { useSyncStatus } from "../lib/queries";
import { EQ_FREQS, EQ_LIMIT_DB } from "../player/engine";
import { activeSource, type ThemePref } from "../lib/scheme";
import { useTheme } from "../lib/theme";
import { errText, FirewallSteps, JoinForm, type ShownCode, Toggle } from "../components/connect";
import { Looks } from "../components/Looks";
import { ProgramCheck } from "../components/ProgramCheck";
import { type MotionPref, useMotion } from "../lib/motion";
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
          <div className="text-xs text-muted">Откуда Hearth берёт цвета интерфейса. Меняешь тему или обои — цвета меняются сразу.</div>
        </div>
        <select value={t.pref} onChange={(e) => t.setPref(e.target.value as ThemePref)} className="min-w-0 max-w-[55%] rounded-sm bg-surface-2 px-3 py-1.5 text-sm outline-none">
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
          <div className="text-sm">Этот компьютер — главный</div>
          <div className="text-xs text-muted">
            На нём хранится вся библиотека. Другие устройства (ноутбук, телефон) подключаются к нему и обмениваются треками, лайками и плейлистами, когда он включён.
          </div>
        </div>
        <Toggle on={st.role === "hub"} onChange={(v) => run(() => api.setRole(v ? "hub" : "node"))} />
      </div>

      {st.role === "hub" && (
        <>
          <div className="text-sm">
            {st.listening ? (
              <span className="text-muted">Ждёт другие устройства (порт {st.sync_port} — пригодится, если спросит брандмауэр).</span>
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
              <div>обменивались: {fmtAgo(hub.last_sync_at)}</div>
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

/** lib/motion.ts */
/** «feat.» / «prod.» in titles (owner 2026-12-21): only how they look; search and lyrics read the title as stored */
function CreditsPref() {
  const mode = useUI((u) => u.credits);
  const set = useUI((u) => u.setCredits);
  return (
    <div className="flex items-center justify-between gap-6">
      <div>
        <div className="text-sm">Фиты и продюсеры в названиях</div>
        <div className="text-xs text-muted">
          «Трек (feat. X) [prod. Y]» → «Трек», X — к исполнителям. Меняется только вид: поиск и тексты видят полное название.
        </div>
      </div>
      <select value={mode} onChange={(e) => set(e.target.value as CreditsMode)} className="shrink-0 rounded-md bg-surface-2 px-3 py-1.5 text-sm outline-none">
        <option value="dim">prod. — бледно после названия</option>
        <option value="hide">prod. — не показывать</option>
        <option value="asis">Как в релизе</option>
      </select>
    </div>
  );
}

function Motion() {
  const { pref, still, setPref } = useMotion();
  return (
    <div className="flex items-center justify-between gap-6">
      <div>
        <div className="text-sm">Анимации</div>
        <div className="text-xs text-muted">
          Шар и точки «Потока», визуализатор, диск. {pref === "system" && (still ? "Сейчас выключены: так настроена система." : "Сейчас включены.")}
        </div>
      </div>
      <select value={pref} onChange={(e) => setPref(e.target.value as MotionPref)} className="shrink-0 rounded-md bg-surface-2 px-3 py-1.5 text-sm outline-none">
        <option value="system">Как в системе</option>
        <option value="on">Всегда включены</option>
        <option value="off">Выключены</option>
      </select>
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
          <div className="text-sm">Сколько помнить: {fmtKeep(sec)}</div>
          <div className="text-xs text-muted">Если вернуться на страницу позже, она откроется сверху, а поиск — пустым.</div>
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

/** The window closed while music plays (core/hearth/player/desk.py); only where Core can be steered without a window */
function KeepPlaying() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["core-settings"], queryFn: api.coreSettings });
  const { data: st } = useQuery({ queryKey: ["player-state"], queryFn: api.playerState });
  if (!data || !st?.desk) return null;
  return (
    <div className="flex items-center justify-between gap-6">
      <div>
        <div className="text-sm">Музыка играет и без окна</div>
        <div className="text-xs text-muted">
          Если закрыть окно, пока играет музыка, закроется только оно. {st.tray ? "Вернуть окно или выйти совсем можно значком в трее." : "Чтобы вернуть окно, запусти Hearth снова."} На паузе
          закрывается всё.
        </div>
      </div>
      <Toggle on={data.keep_playing} onChange={async (v) => qc.setQueryData(["core-settings"], await api.patchCoreSettings({ keep_playing: v }))} />
    </div>
  );
}

/** For Bluetooth headphones (audio/hearth-audio.c, `keep`); only where the sound is Core's */
function KeepSound() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["core-settings"], queryFn: api.coreSettings });
  const { data: st } = useQuery({ queryKey: ["player-state"], queryFn: api.playerState });
  if (!data || !st?.heard) return null;
  return (
    <div data-keep-sound className="flex items-center justify-between gap-6">
      <div>
        <div className="text-sm">Не давать наушникам заснуть на паузе</div>
        <div className="text-xs text-muted">
          Для Bluetooth-наушников, которые после паузы съедают начало. Звук остаётся открытым ещё минуту после паузы; наушники тратят на это немного заряда.
        </div>
      </div>
      <Toggle on={data.keep_sound} onChange={async (v) => qc.setQueryData(["core-settings"], await api.patchCoreSettings({ keep_sound: v }))} />
    </div>
  );
}

/** Next / previous / pause from any program, the window minimised or closed (core/hearth/player/desk_windows.py) */
function GlobalKeys() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["core-settings"], queryFn: api.coreSettings });
  const { data: st } = useQuery({ queryKey: ["player-state"], queryFn: api.playerState });
  if (!data || !st?.taken) return null;
  const set = async (v: boolean) => {
    qc.setQueryData(["core-settings"], await api.patchCoreSettings({ global_keys: v }));
    await qc.invalidateQueries({ queryKey: ["player-state"] });
  };
  return (
    <div data-global-keys className="mb-4 flex items-center justify-between gap-6">
      <div>
        <div className="text-sm">Управлять из любой программы</div>
        <div className="text-xs text-muted">
          Работает, даже если окно Hearth свёрнуто или закрыто: Ctrl+Alt+← и Ctrl+Alt+→ — предыдущий и следующий трек, Ctrl+Alt+Пробел — пауза. В других программах эти сочетания
          перестанут работать.
        </div>
        {data.global_keys && st.taken.length > 0 && <div className="mt-1 text-xs text-danger">Уже заняты другой программой: {st.taken.join(", ")}</div>}
      </div>
      <Toggle on={data.global_keys} onChange={(v) => void set(v)} />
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
            : "Hearth откроется сам после входа в систему."}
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
            Если в основном каталоге текстов (LRCLIB) нет текста по строкам, поискать ещё в NetEase — там много азиатской музыки. Один раз на трек.
          </div>
        </div>
        <Toggle on={data.lyrics_extra_sources} onChange={(v) => void set({ lyrics_extra_sources: v })} />
      </div>
      <div className="flex items-center justify-between gap-6">
        <div>
          <div className="text-sm">Старые сайты-зеркала MP3</div>
          <div className="text-xs text-muted">
            Сайты со старыми MP3 (hitparad.fm): там часто лежат версии до того, как в песне заглушили мат. Ищет там, только если в песне есть такие
            слова или на YouTube и SoundCloud ничего нет; тогда сравнивает 2–3 версии и берёт ту, где слова на месте.
          </div>
        </div>
        <Toggle on={data.mirrors_enabled} onChange={(v) => void set({ mirrors_enabled: v })} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <div className="min-w-0 flex-1 basis-72">
          <div className="text-sm">Если оригинал не нашёлся</div>
          <div className="text-xs text-muted">
            Есть только версия с цензурой или в худшем качестве. Если неясно, та ли это песня, Hearth спросит, даже если выбрано «Сразу включать». В библиотеку такие
            версии сами не попадают: они ждут в «Проверить».
          </div>
        </div>
        <select
          value={data.listen_fallback}
          onChange={(e) => void set({ listen_fallback: e.target.value as CoreSettings["listen_fallback"] })}
          className="shrink-0 rounded-md bg-surface-2 px-3 py-1.5 text-sm outline-none"
        >
          <option value="ask">Предлагать другую версию</option>
          <option value="play">Сразу включать её</option>
          <option value="skip">Пропускать трек</option>
        </select>
      </div>
      <CensorCheck />
      <div className="flex items-center justify-between gap-6">
        <div>
          <div className="text-sm">Настоящие фото исполнителей</div>
          <div className="text-xs text-muted">
            Запрашивается при первом показе исполнителя и хранится на диске (~20 КБ). Если в выбранном месте фото нет, берётся из другого. Выключено:
            аватар из обложек, без запросов в сеть. Своё фото можно поставить на странице исполнителя (правый клик по фото).
          </div>
          {data.artist_photos && <PhotoStatus />}
        </div>
        <div className="flex shrink-0 items-center gap-3">
          {data.artist_photos && (
            <select
              value={data.artist_photo_source}
              onChange={async (e) => {
                await set({ artist_photo_source: e.target.value as CoreSettings["artist_photo_source"] });
                void qc.invalidateQueries({ queryKey: ["artist-photos"] });
              }}
              className="rounded-md bg-surface-2 px-3 py-1.5 text-sm outline-none"
            >
              <option value="genius">С Genius</option>
              <option value="deezer">С Deezer</option>
            </select>
          )}
          <Toggle
            on={data.artist_photos}
            onChange={async (v) => {
              await set({ artist_photos: v });
              void qc.invalidateQueries({ queryKey: ["artist-photos"] });
            }}
          />
        </div>
      </div>
      <GeniusKey />
    </>
  );
}

/** The user's own Genius key (owner 2026-12-21): offered only when Genius refused or a key is already there — the site
 * without a key works for most, and a field nobody needs is noise. Kept on this device only. */
function GeniusKey() {
  const qc = useQueryClient();
  const { data: photos } = useQuery({ queryKey: ["artist-photos"], queryFn: api.artistPhotos, staleTime: 0 });
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [help, setHelp] = useState(false);
  if (!photos || !(photos.genius_failed || photos.genius_key)) return null;
  const run = async (f: () => Promise<{ ok: boolean; why: string; key: boolean }>, done: string) => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await f();
      setMsg(r.ok ? { ok: true, text: done } : { ok: false, text: `Genius ${r.why}` });
      setToken("");
    } catch (e) {
      setMsg({ ok: false, text: `Genius ${errText(e)}` });
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: ["artist-photos"] });
      void qc.invalidateQueries({ queryKey: ["artist-about"] });
    }
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-6">
        <div>
          <div className="text-sm">Свой ключ Genius</div>
          <div className="text-xs text-muted">
            {photos.genius_key
              ? "Описания, фото и тексты с Genius идут через ваш ключ. Он хранится только на этом компьютере."
              : "Genius не пускает этот компьютер без ключа. Со своим бесплатным ключом описания, фото и тексты снова будут. "}
            {!photos.genius_key && (
              <button className="text-fg/80 underline hover:text-fg" onClick={() => setHelp(!help)}>
                Как получить ключ?
              </button>
            )}
          </div>
          {msg && <div className={`mt-1 text-xs ${msg.ok ? "text-muted" : "text-danger"}`}>{msg.text}</div>}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {photos.genius_key ? (
            <>
              <button className="rounded-full px-3 py-1.5 text-sm hover:bg-surface-2 disabled:opacity-50" disabled={busy} onClick={() => run(api.geniusCheck, "Genius отвечает")}>
                {busy ? "Проверяю…" : "Проверить"}
              </button>
              <button className="rounded-full px-3 py-1.5 text-sm text-muted hover:bg-surface-2 hover:text-fg disabled:opacity-50" disabled={busy} onClick={() => run(() => api.geniusKey(""), "Ключ убран")}>
                Убрать
              </button>
            </>
          ) : (
            <>
              <input
                type="password"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="Client Access Token"
                className="w-56 rounded-md bg-surface-2 px-3 py-1.5 text-sm outline-none"
              />
              <button
                className="rounded-full bg-accent px-3 py-1.5 text-sm font-semibold text-accent-fg disabled:opacity-50"
                disabled={busy || !token.trim()}
                onClick={() => run(() => api.geniusKey(token), "Ключ подошёл, Genius отвечает")}
              >
                {busy ? "Проверяю…" : "Сохранить"}
              </button>
            </>
          )}
        </div>
      </div>
      {help && !photos.genius_key && (
        <ol className="ml-4 list-decimal space-y-1 text-xs text-muted">
          <li>
            Откройте{" "}
            <a className="underline hover:text-fg" href="https://genius.com/api-clients" target="_blank" rel="noreferrer">
              genius.com/api-clients
            </a>{" "}
            и войдите (аккаунт Genius бесплатный).
          </li>
          <li>Нажмите «New API Client»: в App Name — любое название (например, Hearth), в App Website URL — любой адрес сайта; остальное можно не заполнять.</li>
          <li>
            Нажмите «Generate Access Token» и скопируйте появившийся ключ. Нужен именно <b>Client Access Token</b> — не Client ID и не Client Secret.
          </li>
          <li>Вставьте его сюда и нажмите «Сохранить»: Hearth сразу проверит, подходит ли он.</li>
        </ol>
      )}
    </div>
  );
}

/** what the photo search is doing right now (owner 2026-12-21, Windows: «12 minutes and nothing seen»): one quiet line */
function PhotoStatus() {
  // fresh on opening «Настройки» (the avatars' copy may be minutes old), then every few seconds while it matters
  const { data: photos } = useQuery({
    queryKey: ["artist-photos"],
    queryFn: api.artistPhotos,
    staleTime: 0,
    refetchInterval: (q) => (q.state.data?.pending || q.state.data?.genius ? 4000 : false),
  });
  if (!photos) return null;
  const parts: string[] = [];
  if (photos.pending) parts.push(`ищу фото: ${photos.pending} в очереди`);
  if (photos.genius)
    parts.push(`Genius ${photos.genius.down} — пока беру с Deezer, спрошу снова через ${Math.max(1, Math.round(photos.genius.retry_in / 60))} мин`);
  if (!parts.length) return null;
  return <div className="mt-1 text-xs text-muted">{parts.join(" · ")}</div>;
}

/** The report of «Не та версия»: one file for the one who develops the search. */
function BetaTester() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["core-settings"], queryFn: api.coreSettings });
  const { data: report } = useQuery({ queryKey: ["complaint-report"], queryFn: api.complaintReport, enabled: !!data });
  if (!data) return null;
  const n = (report?.complaints.length ?? 0) + (report?.not_added.length ?? 0);
  const save = async () => {
    const r = await api.complaintReport();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(r, null, 1)], { type: "application/json" }));
    a.download = `hearth-отчёт-${new Date().toLocaleDateString("sv")}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
    // saved: the next report carries only what happens from now on
    await api.complaintReportSaved(r.made_at);
    void qc.invalidateQueries({ queryKey: ["complaint-report"] });
  };
  return (
    <div data-beta className="flex items-center justify-between gap-6">
      <div>
        <div className="text-sm">Режим бета-тестера</div>
        <div className="text-xs text-muted">
          Когда нажимаешь «не та версия», Hearth записывает, что было не так, какие версии он пробовал и какая подошла. Ещё в отчёт попадают треки, которые не удалось найти или добавить, и что ответил каждый источник. Отчёт никуда не отправляется сам:
          сохрани файл и пришли его разработчику. В нём названия треков и ссылки на версии, без музыки, паролей и путей к папкам. В следующий отчёт
          попадёт только новое. В «Обновлениях» после проверки появятся и экспериментальные версии, если они есть.
        </div>
        {(data.beta_tester || n > 0) && (
          <button disabled={!n} onClick={() => void save()} className="mt-2 rounded-full bg-surface-3 px-4 py-1.5 text-xs hover:bg-surface-2 disabled:opacity-50">
            {n ? `Сохранить отчёт · ${n}` : "Новых записей нет"}
          </button>
        )}
      </div>
      <Toggle on={data.beta_tester} onChange={async (v) => qc.setQueryData(["core-settings"], await api.patchCoreSettings({ beta_tester: v }))} />
    </div>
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
          Проверит треки, в тексте которых есть мат или запретные слова: сравнит файлы с версиями из интернета. Где слова заглушены и нашёлся оригинал,
          заменит файл (лайки, история и плейлисты останутся). Идёт в фоне, когда больше нечего скачивать. Один трек быстрее проверить через его меню.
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
            const { queued } = await api.censorCheckLibrary();
            await qc.invalidateQueries({ queryKey: ["censor-check"] });
            useToast.getState().show({
              text: queued ? `Проверяю ${queued} ${plural(queued, "трек", "трека", "треков")}. Сколько осталось, видно здесь` : "Проверять нечего: все такие треки уже проверены",
            });
          } catch {
            useToast.getState().show({ text: "Не получилось начать проверку. Попробуй ещё раз" });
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
  const plain = useUI((u) => u.plain);
  const [all, setAll] = useState(false);
  const full = !plain || all;
  const s = usePlayer((st) => st.settings);
  const autoWave = useFlow((f) => f.autoWave);
  const setAutoWave = useFlow((f) => f.setAutoWave);
  const update = usePlayer((st) => st.updateSettings);
  const qc = useQueryClient();
  const { data: info } = useQuery({ queryKey: ["info"], queryFn: api.info });
  const { data: jobs } = useQuery({ queryKey: ["jobs"], queryFn: api.jobs, refetchInterval: 30_000 }); // /ws tells each change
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

      <Section title="Программа">
        {packaged() ? (
          <AppUpdates />
        ) : (
          <>
            <UpdateCheck />
            <AutoUpdate />
          </>
        )}
        <Autostart />
          <KeepPlaying />
        {full && (
          <>
            <PageMemory />
            <ProgramCheck />
            <BetaTester />
          </>
        )}
      </Section>

      <Section title="Интерфейс">
        <Looks />
      </Section>

      <Section title="Воспроизведение">
        <div className="flex items-center justify-between gap-6">
          <div>
            <div className="text-sm">Плавный переход между треками: {s.crossfadeSec === 0 ? "выкл." : `${s.crossfadeSec.toFixed(1)} с`}</div>
            <div className="text-xs text-muted">Конец трека затихает, следующий в это время нарастает. Альбом, который слушаешь по порядку, играет без перехода и пауз, как задумано.</div>
          </div>
          <Slider className="w-48" min={0} max={6} step={0.5} value={s.crossfadeSec} onChange={(v) => update({ crossfadeSec: v })} />
        </div>
        <div className="flex items-center justify-between">
          <div>
            <div className="text-sm">Нормализация громкости</div>
            <div className="text-xs text-muted">Тихие и громкие треки звучат одинаково громко, не надо крутить громкость.</div>
          </div>
          <Toggle on={s.normalize} onChange={(v) => update({ normalize: v })} />
        </div>
        <KeepSound />
        <div className="flex items-center justify-between gap-6">
          <div>
            <div className="text-sm">Поток после окончания</div>
            <div className="text-xs text-muted">Трек или альбом закончился, а повтор выключен — продолжить «Потоком» от него.</div>
          </div>
          <Toggle on={autoWave} onChange={setAutoWave} />
        </div>
        {full && (
        <>
        <div className="flex items-center justify-between">
          <div className="text-sm">Режим перемешивания</div>
          <select
            value={s.shuffleMode}
            onChange={(e) => update({ shuffleMode: e.target.value as ShuffleMode })}
            className="min-w-0 max-w-[55%] rounded-md bg-surface-2 px-3 py-1.5 text-sm outline-none"
          >
            <option value="smart">Умное (разносит исполнителей)</option>
            <option value="random">Обычное</option>
            <option value="favorites">Чаще любимые</option>
          </select>
        </div>
        <div className="flex items-center justify-between gap-6">
          <div>
            <div className="text-sm">Без скитов и интро</div>
            <div className="text-xs text-muted">
              При перемешивании Библиотеки и исполнителя и в «Потоке» пропускаются треки короче 1,5 мин со словами «скит», «интро», «outro», «интерлюдия», «вступление» в названии. Длинные outro остаются. Альбом и плейлист играют целиком.
            </div>
          </div>
          <Toggle on={s.skipSkits} onChange={(v) => update({ skipSkits: v })} />
        </div>
        </>
        )}
      </Section>

      {full && (
        <Section title="Поиск, тексты и фото">
          <LyricsSnap />
          <CoreOptions />
        </Section>
      )}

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
        {full && <Motion />}
        <CreditsPref />
        <ThemeSection />
      </Section>

      {full && (
      <>
      <Section title="Расположение" folded hint="Главная, плеер, боковая панель, Поток…">
        <p className="-mt-2 text-xs text-muted">
          Что где показывать на этом устройстве: перетаскивай за ручку, 👁 — скрыть, шестерёнка — настройки элемента, ✕ — убрать (вернуть можно
          через «Добавить»). На другом устройстве своё расположение.
        </p>
        <LayoutEditor />
      </Section>

      <Section title="Эквалайзер">
        <div className="flex flex-wrap items-center gap-3">
          <Toggle on={s.eqEnabled} onChange={(v) => update({ eqEnabled: v })} />
          <span className="text-sm text-muted">{s.eqEnabled ? "Включён" : "Выключен: звук как в файле"}</span>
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
        <p className="text-xs text-faint">Каждая полоса ±{EQ_LIMIT_DB} дБ. Если поднять полосы, общая громкость сама чуть снизится, чтобы звук не хрипел.</p>
      </Section>

      <Section title="Синхронизация">
        <SyncSection />
      </Section>

      <Section title="Друзья">
        <div className="flex items-center justify-between gap-6">
          <div>
            <div className="text-sm">Обмен треками с друзьями</div>
            <div className="text-xs text-muted">Добавить друга, скорость раздачи, паузы — на странице «Друзья».</div>
          </div>
          <button className="shrink-0 rounded-full bg-surface-3 px-4 py-1.5 text-xs hover:bg-surface-2" onClick={() => useNav.getState().go({ page: "friends" })}>
            Открыть «Друзья»
          </button>
        </div>
      </Section>
      </>
      )}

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
            <span className="text-muted" title="Сколько треков Hearth узнал в каталогах (название, обложка)">Узнано в каталогах</span>
            <span>
              {Object.entries(info.match)
                .map(([k, v]) => `${{ auto: "само", manual: "тобой", review: "ждут «Проверить»", unmatched: "не узнаны", none: "ещё узнаю" }[k] ?? k}: ${v}`)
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
            Плейлист Spotify (файл CSV)…
            <input
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                const r = await api.ingestCsv(await f.text()).catch(() => null);
                if (!r) alert("Не получилось прочитать плейлист. Это точно CSV из Exportify?");
                else alert(`В очередь поиска добавлено ${r.queued} треков. Статусы — в «Поиск», сомнительное — в «Проверить».`);
                e.target.value = "";
              }}
            />
          </label>
          {running && (
            <span className="text-sm text-muted">
              {{ import: "Импорт", match: "Узнаю треки", albums: "Проверяю альбомы" }[running.kind] ?? running.kind}: {running.done}/{running.total}
            </span>
          )}
        </div>
      </Section>

      <Section title="Горячие клавиши">
        <GlobalKeys />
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

      {plain && (
        <button data-all-settings className="w-full rounded-full bg-surface-2 py-2 text-sm text-muted hover:bg-surface-3 hover:text-fg" onClick={() => setAll(!all)}>
          {all ? "Только главное" : "Все настройки: расположение, эквалайзер, синхронизация, друзья, источники…"}
        </button>
      )}
    </div>
  );
}
