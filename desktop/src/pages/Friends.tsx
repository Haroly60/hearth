// «Друзья» (owner 2026-12-07: adding a friend was hidden in the settings and took a code and an address apart).
// One invitation: made here, sent in any messenger, pasted on the friend's page. Nothing else is needed at home;
// over the internet — Tailscale first, the page says so where it matters.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { errText, FirewallSteps, JoinForm, Step, Toggle } from "../components/connect";
import { pickShareFile } from "../components/Share";
import { Slider } from "../components/Slider";
import { SharedLists } from "./Shared";
import { api, type FriendsStatus } from "../lib/api";
import { fromAnywhere, makeInvite, parseInvite } from "../lib/invite";

const btn = "rounded-full bg-surface-3 px-4 py-1.5 text-sm hover:bg-surface-2 disabled:opacity-50";
const main = "rounded-full bg-accent px-5 py-2 text-sm font-medium text-accent-fg disabled:opacity-40";

type Run = (fn: () => Promise<unknown>) => Promise<string | null>;

export function Friends() {
  const qc = useQueryClient();
  const { data: st } = useQuery({ queryKey: ["friends"], queryFn: api.friends, refetchInterval: 5000 });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!st) return null;
  /** the error's text, or null */
  const run: Run = async (fn) => {
    setBusy(true);
    try {
      await fn();
      return null;
    } catch (e) {
      return errText(e);
    } finally {
      await Promise.all([qc.invalidateQueries({ queryKey: ["friends"] }), qc.invalidateQueries({ queryKey: ["sync"] })]);
      setBusy(false);
    }
  };
  const act = (fn: () => Promise<unknown>) => void run(fn).then(setErr);
  return (
    <div className="mx-auto max-w-3xl space-y-8 px-6 pb-12 pt-3">
      <div>
        <h1 className="font-display text-3xl font-semibold">Друзья</h1>
        <p className="mt-1 text-sm text-muted">Отправляйте друг другу треки. И когда Hearth ищет трек, он сначала спросит у друзей, а потом в интернете.</p>
      </div>
      <section className="rounded-lg bg-surface-2 p-5">
        <div className="text-sm font-medium">Через мессенджер</div>
        <p className="mt-1 text-xs text-muted">
          Работает сразу, без подключения и с любым VPN. Правый клик по треку, альбому или плейлисту → «Поделиться»: ссылку друг вставит в поиск, файл перетащит
          в окно Hearth. Присланное откроется страницей: можно сразу слушать и добавить к себе.
        </p>
        <button className={`mt-3 ${btn}`} onClick={() => void pickShareFile()}>
          Открыть файл от друга…
        </button>
      </section>
      <SharedLists />
      {st.enabled ? (
        <>
          <List st={st} busy={busy} drop={(id) => act(() => api.dropFriend(id))} />
          <Add key={st.friends.length} first={!st.friends.length} run={run} busy={busy} />
          <Options st={st} act={act} onError={setErr} />
        </>
      ) : (
        <div className="rounded-lg bg-surface-2 p-6">
          <div className="text-sm">Друг сможет прислать тебе трек или получить от тебя тот, который ищет. Твою библиотеку, плейлисты и лайки он не увидит.</div>
          <button disabled={busy} className={`mt-4 ${main}`} onClick={() => act(() => api.patchFriends({ enabled: true }))}>
            Включить обмен
          </button>
        </div>
      )}
      {err && <div className="text-sm text-danger">{err}</div>}
    </div>
  );
}

function List({ st, busy, drop }: { st: FriendsStatus; busy: boolean; drop: (id: string) => void }) {
  if (!st.friends.length) return null;
  return (
    <section>
      {st.paused && (
        <div className="mb-3 text-sm text-accent">
          {st.paused === "battery" ? "Обмен на паузе: компьютер работает от батареи." : "Обмен на паузе: компьютер сильно загружен."}
        </div>
      )}
      <div className="divide-y divide-surface-2 border-y border-surface-2">
        {st.friends.map((f) => (
          <div key={f.device_id} className="group flex items-center gap-3 py-3">
            <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${f.online && !st.paused ? "bg-accent" : "bg-surface-3"}`} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">{f.name || "друг"}</div>
              <div className="text-xs text-muted">
                {f.denied ? "удалил тебя из друзей" : st.paused ? "пауза" : f.online ? "в сети" : "не в сети"} · получено {f.got} · отдано {f.given}
              </div>
            </div>
            <button
              disabled={busy}
              className="text-xs text-muted hover:text-danger"
              onClick={() => confirm(`Удалить из друзей: ${f.name || "друг"}? Уже полученные треки останутся.`) && drop(f.device_id)}
            >
              Удалить
            </button>
          </div>
        ))}
      </div>
      <p className="mt-3 text-xs text-muted">Отправить трек: правый клик по нему → «Поделиться» → имя друга. Несколько сразу — выбери их через Ctrl + клик. Друг должен быть в сети.</p>
    </section>
  );
}

function Add({ first, run, busy }: { first: boolean; run: Run; busy: boolean }) {
  const [inv, setInv] = useState<{ text: string; far: boolean; none: boolean; until: number } | null>(null);
  const [copied, setCopied] = useState(false);
  const [pasted, setPasted] = useState("");
  const [waiting, setWaiting] = useState(false);
  const [errMake, setErrMake] = useState<string | null>(null);
  const [errJoin, setErrJoin] = useState<string | null>(null);
  const [byHand, setByHand] = useState(false);
  useEffect(() => {
    if (!inv) return;
    const t = setTimeout(() => setInv(null), inv.until - Date.now());
    return () => clearTimeout(t);
  }, [inv]);
  const make = () =>
    void run(async () => {
      const c = await api.pairCode("friend");
      setCopied(false);
      setInv({
        text: makeInvite(c.code, c.addresses),
        far: c.addresses.some(fromAnywhere),
        none: !c.addresses.length,
        until: Date.now() + c.ttl_s * 1000,
      });
    }).then(setErrMake);
  const copy = () =>
    navigator.clipboard.writeText(inv!.text).then(
      () => setCopied(true),
      () => setErrMake("не скопировалось: выдели текст и нажми Ctrl+C"),
    );
  const parsed = parseInvite(pasted);
  const join = async (url: string, code: string) => {
    setErrJoin(null);
    setWaiting(true);
    const e = await run(() => api.pairFriend(url, code));
    setWaiting(false);
    setErrJoin(e);
  };
  const box = "flex flex-col gap-3 rounded-lg bg-surface-2 p-5";
  return (
    <section className="space-y-4">
      <div>
        <h2 className="font-display text-lg font-semibold">{first ? "Добавь первого друга" : "Добавить друга"}</h2>
        <p className="text-sm text-muted">Приглашение отправляет один из вас, любой. У друга тоже должен стоять Hearth с включённым обменом.</p>
      </div>
      <div className="grid gap-4 @min-[640px]:grid-cols-2">
        <div className={box}>
          <div className="text-sm font-medium">Пригласить друга</div>
          {!inv ? (
            <>
              <p className="flex-1 text-xs text-muted">Создай приглашение и отправь его другу в любом мессенджере.</p>
              <button disabled={busy} className={`self-start ${main}`} onClick={make}>
                Создать приглашение
              </button>
            </>
          ) : inv.none ? (
            <div className="text-sm text-danger">Компьютер не подключён к сети. Подключись к Wi-Fi или кабелю и создай приглашение ещё раз.</div>
          ) : (
            <>
              <div data-invite className="select-all break-words rounded-sm bg-surface px-3 py-2 font-mono text-xs">
                {inv.text}
              </div>
              <button className={`self-start ${main}`} onClick={() => void copy()}>
                {copied ? "Скопировано" : "Скопировать"}
              </button>
              <p className="text-xs text-muted">Действует 10 минут. Не закрывай Hearth: когда друг вставит приглашение, здесь появится вопрос, добавить ли его.</p>
              {!inv.far && <p className="text-xs text-accent">Сработает, только если вы в одной сети. Для друга в другом месте сначала нужен Tailscale, шаги ниже.</p>}
            </>
          )}
          {errMake && <div className="break-words text-xs text-danger">{errMake}</div>}
        </div>
        <div className={box}>
          <div className="text-sm font-medium">Меня пригласили</div>
          {byHand ? (
            <JoinForm busy={busy} onJoin={join} />
          ) : (
            <>
              <textarea
                rows={3}
                value={pasted}
                onChange={(e) => setPasted(e.target.value)}
                placeholder="Вставь сюда приглашение от друга"
                className="resize-none rounded-sm bg-surface px-3 py-2 text-xs outline-none placeholder:text-faint focus:ring-1 focus:ring-accent"
              />
              {pasted.trim() && !parsed && <div className="text-xs text-danger">Это не похоже на приглашение. Скопируй сообщение друга целиком.</div>}
              <button disabled={busy || waiting || !parsed} className={`self-start ${main}`} onClick={() => parsed && void join(parsed.url, parsed.code)}>
                {waiting ? "Подключаюсь…" : "Подключиться"}
              </button>
              {waiting && <div className="text-xs text-accent">Друг должен согласиться у себя в Hearth.</div>}
            </>
          )}
          {errJoin && <div className="break-words text-xs text-danger">{errJoin}</div>}
          <button className="self-start text-xs text-muted underline hover:text-fg" onClick={() => setByHand(!byHand)}>
            {byHand ? "Вставить приглашение" : "Ввести код и адрес вручную"}
          </button>
        </div>
      </div>
      <Fold title="Друг в другом месте: настроить Tailscale (один раз)">
        <p>Tailscale — бесплатная программа, которая соединяет ваши компьютеры через интернет. Если вы в одной сети (Wi-Fi или кабель), она не нужна.</p>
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
        <Step n={4}>Создай здесь новое приглашение и отправь его другу.</Step>
      </Fold>
      <Fold title="Не подключается">
        <div className="space-y-2">
          <div className="text-sm text-fg">Если включён VPN (Throne, v2ray и похожие)</div>
          <p>Он может мешать Tailscale. Выключи его на обоих компьютерах и попробуй ещё раз.</p>
        </div>
        <FirewallSteps />
      </Fold>
    </section>
  );
}

function Fold({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <details className="group rounded-md border border-surface-2 px-4 py-3 text-sm">
      <summary className="cursor-pointer select-none list-none marker:hidden">
        <span className="mr-2 inline-block transition group-open:rotate-90">›</span>
        {title}
      </summary>
      <div className="mt-3 space-y-3 text-xs text-muted">{children}</div>
    </details>
  );
}

function Options({ st, act, onError }: { st: FriendsStatus; act: (fn: () => Promise<unknown>) => void; onError: (e: string) => void }) {
  const qc = useQueryClient();
  const [limit, setLimit] = useState<number | null>(null); // while the slider moves
  const [pct, setPct] = useState<number | null>(null);
  // a moved slider is sent once it rests
  useEffect(() => {
    if (limit === null && pct === null) return;
    const t = setTimeout(() => {
      api
        .patchFriends({ ...(limit !== null && { limit_kb: limit * 1024 }), ...(pct !== null && { cpu_pct: pct }) })
        .then((r) => qc.setQueryData(["friends"], r))
        .catch((e) => onError(errText(e)))
        .finally(() => {
          setLimit(null);
          setPct(null);
        });
    }, 400);
    return () => clearTimeout(t);
  }, [limit, pct, qc]); // eslint-disable-line react-hooks/exhaustive-deps
  const mb = limit ?? Math.round(st.limit_kb / 1024);
  const cpu = pct ?? st.cpu_pct;
  const row = "flex items-center justify-between gap-6";
  return (
    <section className="space-y-4 border-t border-surface-2 pt-6">
      <h2 className="font-display text-lg font-semibold">Настройки обмена</h2>
      <div className={row}>
        <div>
          <div className="text-sm">Скорость раздачи: {mb ? `до ${mb} МБ/с` : "без ограничения"}</div>
          <div className="text-xs text-muted">Через интернет. В домашней сети не ограничивается.</div>
        </div>
        <Slider className="w-48" min={0} max={20} step={1} value={mb} onChange={setLimit} />
      </div>
      <div className={row}>
        <div>
          <div className="text-sm">Пауза при работе от батареи</div>
          <div className="text-xs text-muted">Пока ноутбук не на зарядке, обмен отключён.</div>
        </div>
        <Toggle on={st.battery_pause} onChange={(v) => act(() => api.patchFriends({ battery_pause: v }))} />
      </div>
      <div className={row}>
        <div>
          <div className="text-sm">Пауза при нагрузке{st.cpu_pause ? `: процессор от ${cpu}%` : ""}</div>
          <div className="text-xs text-muted">Если нагрузка держится 30 секунд, обмен отключается, а когда спадёт — включается сам.</div>
        </div>
        <div className="flex items-center gap-4">
          {st.cpu_pause && <Slider className="w-32" min={20} max={100} step={5} value={cpu} onChange={setPct} />}
          <Toggle on={st.cpu_pause} onChange={(v) => act(() => api.patchFriends({ cpu_pause: v }))} />
        </div>
      </div>
      <button className={btn} onClick={() => act(() => api.patchFriends({ enabled: false }))} title="Друзья останутся в списке, но треки ходить не будут ни в одну сторону">
        Выключить обмен
      </button>
    </section>
  );
}
