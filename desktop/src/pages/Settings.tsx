import { useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "../lib/api";
import { fmtBytes } from "../lib/format";
import { EQ_FREQS, EQ_LIMIT_DB } from "../player/engine";
import { activeSource, type ThemePref } from "../lib/scheme";
import { useTheme } from "../lib/theme";
import { EQ_PRESETS, type ShuffleMode, usePlayer } from "../player/store";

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

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="border-t border-surface-2 pt-6">
      <h2 className="font-display mb-4 text-lg font-semibold">{title}</h2>
      <div className="space-y-4">{children}</div>
    </section>
  );
}

function Toggle({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button onClick={() => onChange(!on)} className={`relative h-6 w-11 rounded-full transition ${on ? "bg-accent" : "bg-surface-3"}`}>
      <span className={`absolute top-1 h-4 w-4 rounded-full bg-fg transition-all ${on ? "left-6" : "left-1"}`} />
    </button>
  );
}

const fmtHz = (f: number) => (f >= 1000 ? `${f / 1000}к` : String(f));

export function Settings() {
  const s = usePlayer((st) => st.settings);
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

      <Section title="Оформление">
        <ThemeSection />
      </Section>

      <Section title="Воспроизведение">
        <div className="flex items-center justify-between gap-6">
          <div>
            <div className="text-sm">Crossfade: {s.crossfadeSec === 0 ? "выкл." : `${s.crossfadeSec.toFixed(1)} с`}</div>
            <div className="text-xs text-muted">Равномощная кривая. Внутри альбома при последовательном прослушивании отключается (gapless).</div>
          </div>
          <input
            type="range"
            className="slider w-48"
            min={0}
            max={6}
            step={0.5}
            value={s.crossfadeSec}
            style={{ "--pct": `${(s.crossfadeSec / 6) * 100}%` } as React.CSSProperties}
            onChange={(e) => update({ crossfadeSec: Number(e.target.value) })}
          />
        </div>
        <div className="flex items-center justify-between">
          <div>
            <div className="text-sm">Нормализация громкости</div>
            <div className="text-xs text-muted">ReplayGain по трекам (EBU R128, −18 LUFS).</div>
          </div>
          <Toggle on={s.normalize} onChange={(v) => update({ normalize: v })} />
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
              <span className="text-[11px] tabular-nums text-muted">{s.eqGains[i] > 0 ? "+" : ""}{s.eqGains[i].toFixed(1)}</span>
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
              <span className="text-[11px] text-faint">{fmtHz(f)}</span>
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
