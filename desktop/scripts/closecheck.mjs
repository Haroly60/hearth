// Round 142: the window closed while music plays. It plays on without Electron, the keys and the tray steer it, a new window finds it;
// closed on pause everything ends. Linux with a session bus.
// HEARTH_SILENT=1 HEARTH_AUDIO=<audio/hearth-audio> HEARTH_DATA=<COPY of the data dir> node scripts/closecheck.mjs <out dir> [packaged exe]     (~40 s)
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const [out, exe] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const ok = (n, g, m = "") => (console.log(g ? "ok  " : "FAIL", n, typeof m === "string" ? m : JSON.stringify(m)), g || (process.exitCode = 1));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(150)) if (await f()) return true;
  return false;
};
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-close-"));
const settings = path.join(process.env.HEARTH_DATA, "config.json");
fs.writeFileSync(settings, JSON.stringify({ ...JSON.parse(fs.readFileSync(settings, "utf8")), keep_playing: true, keep_told: false }));
const open = async () => {
  const app = await electron.launch({ ...(exe ? { executablePath: exe, args: [`--user-data-dir=${profile}`, "--mute-audio"] } : { executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "--mute-audio", "."] }), env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
  const page = await app.firstWindow();
  page.setDefaultTimeout(15_000);
  page.on("pageerror", (e) => ok("no page errors", false, e.message));
  await page.waitForSelector("nav button", { timeout: 60_000 });
  return { app, page, gone: new Promise((r) => app.process().once("exit", r)) };
};
const running = () => { try { return JSON.parse(fs.readFileSync(path.join(process.env.HEARTH_DATA, "running.json"), "utf8")); } catch { return null; } };
const alive = (pid) => { try { process.kill(pid, 0); return !/^State:\s+Z/m.test(fs.readFileSync(`/proc/${pid}/status`, "utf8")); } catch { return false; } };
const bus = (...a) => execFileSync("busctl", ["--user", "--json=short", ...a], { encoding: "utf8" });
const pidOf = (name) => +(/^PID=(\d+)/m.exec(execFileSync("busctl", ["--user", "status", name], { encoding: "utf8" }))?.[1] ?? 0);
const names = () => JSON.parse(bus("list")).map((x) => x.name);
const mprisOf = (pid) => names().filter((n) => n.startsWith("org.mpris.MediaPlayer2.hearth")).find((n) => { try { return pidOf(n) === pid; } catch { return false; } });
const get = (n, p) => JSON.parse(bus("get-property", n, "/org/mpris/MediaPlayer2", "org.mpris.MediaPlayer2.Player", p)).data;
const press = (n, m) => bus("call", n, "/org/mpris/MediaPlayer2", "org.mpris.MediaPlayer2.Player", m);
const trays = () => { try { return JSON.parse(bus("get-property", "org.kde.StatusNotifierWatcher", "/StatusNotifierWatcher", "org.kde.StatusNotifierWatcher", "RegisteredStatusNotifierItems")).data; } catch { return null; } };
const trayOf = (pid) => (trays() ?? []).map((t) => t.split("/")[0]).find((n) => { try { return pidOf(n) === pid; } catch { return false; } });

let core = 0;
try {
  let w = await open();
  core = running()?.pid;
  ok("the sound is Core's", await w.page.evaluate(() => !!globalThis.__hearthMirror?.sound));
  await w.page.evaluate(() => window.__hearthNav.go({ page: "library" }));
  await w.page.locator(".track-row").nth(2).hover();
  await w.page.locator('.track-row button[title="Играть"]').nth(2).click();
  await w.page.waitForFunction(() => window.__hearthPlayer().playing && window.__hearthPlayer().positionMs > 1000);
  await wait(700);
  const m = mprisOf(core);
  ok("the system sees the player", !!m && get(m, "PlaybackStatus") === "Playing", m ? get(m, "Metadata")["xesam:title"].data : "no MPRIS");
  ok("no icon in the tray with a window", !trayOf(core));
  await w.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await w.page.locator("[data-close-ask]").waitFor();
  await wait(300);
  await w.page.screenshot({ path: path.join(out, "close-ask.png") });
  await w.page.keyboard.press("Escape");
  await wait(300);
  ok("Esc: nothing is closed", (await w.page.locator("[data-close-ask]").count()) === 0 && alive(w.app.process().pid));
  await w.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await w.page.locator("[data-close-ask] button:has-text('Закрыть окно')").click();
  await Promise.race([w.gone, wait(8000)]);
  ok("Electron has ended", !alive(w.app.process().pid));
  const a = get(m, "Position");
  await wait(2500);
  const b = get(m, "Position");
  ok("the music plays on", alive(core) && get(m, "PlaybackStatus") === "Playing" && b - a > 2e6, [a / 1e6, b / 1e6]);
  ok("an icon in the tray", await until(() => !!trayOf(core)), trays() === null ? "no tray on this desktop" : "");
  const t = trayOf(core);
  if (t) {
    const menu = JSON.parse(bus("call", "--", t, "/MenuBar", "com.canonical.dbusmenu", "GetLayout", "iias", "0", "-1", "0"));
    const labels = JSON.stringify(menu.data[1][2]).match(/"label":\{"type":"s","data":"[^"]*"/g)?.map((x) => x.split('"data":"')[1].slice(0, -1));
    ok("its menu", labels?.includes("Пауза") && labels.includes("Выйти"), labels ?? "");
    bus("call", "--", t, "/MenuBar", "com.canonical.dbusmenu", "Event", "isvu", "3", "clicked", "i", "0", "0");
    ok("«Пауза» in it", await until(() => get(m, "PlaybackStatus") === "Paused"));
    press(m, "Play");
    ok("the ▶ key", await until(() => get(m, "PlaybackStatus") === "Playing"));
  }
  const was = get(m, "Metadata")["xesam:title"].data;
  press(m, "Next");
  ok("the ⏭ key", await until(() => get(m, "Metadata")["xesam:title"].data !== was), `${was} → ${get(m, "Metadata")["xesam:title"].data}`);
  const weigh = (p) => +/^Pss:\s+(\d+)/m.exec(fs.readFileSync(`/proc/${p}/smaps_rollup`, "utf8"))[1] / 1024;
  const kids = (p) => [p, ...fs.readFileSync(`/proc/${p}/task/${p}/children`, "utf8").trim().split(" ").filter(Boolean).flatMap((k) => kids(+k))];
  const all = fs.readdirSync("/proc").filter((p) => /^\d+$/.test(p)).filter((p) => { try { return +fs.readFileSync(`/proc/${p}/stat`, "utf8").split(") ")[1].split(" ")[1] === core; } catch { return false; } });
  await wait(9000);
  console.log("without the window:", [core, ...all.flatMap((p) => { try { return kids(+p); } catch { return []; } })].reduce((s, p) => { try { return s + weigh(p); } catch { return s; } }, 0).toFixed(0), "MB, all of Hearth");
  const title = get(m, "Metadata")["xesam:title"].data;
  w = await open();
  await w.page.waitForFunction(() => window.__hearthPlayer().queue > 0);
  const now = await w.page.evaluate(() => window.__hearthPlayer());
  ok("a new window: the same Core, the same song, it plays", running().pid === core && now.title === title && now.playing, [title, now.title, now.playing]);
  ok("the icon has gone", await until(() => !trayOf(core)));
  await w.page.evaluate(() => window.__hearthNav.go({ page: "settings" }));
  await w.page.waitForTimeout(1200);
  if (!(await w.page.locator("text=Музыка играет и без окна").count())) await w.page.locator("main h2", { hasText: "Программа" }).first().click();
  await w.page.locator("text=Музыка играет и без окна").scrollIntoViewIfNeeded();
  await w.page.screenshot({ path: path.join(out, "close-setting.png") });
  await w.page.keyboard.press("Escape");
  await w.page.keyboard.press("Space");
  await w.page.waitForFunction(() => !window.__hearthPlayer().playing);
  await wait(400);
  await w.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await Promise.race([w.gone, wait(8000)]);
  ok("closed on pause: everything has ended", (await until(() => !alive(core))) && !running());
  // «Открыть Hearth» and «Выйти» of the tray: nobody of ours starts that window
  w = await open();
  core = running().pid;
  const n = await w.page.evaluate(() => window.__hearthPlayer().queue);
  await w.page.keyboard.press("Space");
  await w.page.waitForFunction(() => window.__hearthPlayer().playing);
  await wait(700);
  await w.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await Promise.race([w.gone, wait(8000)]);
  ok("the second time nothing is asked", !alive(w.app.process().pid) && alive(core) && n > 0);
  const windows = () => fs.readdirSync("/proc").filter((p) => /^\d+$/.test(p) && (() => { try { const c = fs.readFileSync(`/proc/${p}/cmdline`, "utf8"); return c.includes(profile) && c.includes("type=renderer"); } catch { return false; } })());
  if (await until(() => !!trayOf(core))) {
    const click = (n) => bus("call", "--", trayOf(core), "/MenuBar", "com.canonical.dbusmenu", "Event", "isvu", String(n), "clicked", "i", "0", "0");
    click(2);
    ok("«Открыть Hearth»: a window, and the icon goes", (await until(() => windows().length > 0, 20_000)) && (await until(() => !trayOf(core), 10_000)) && running().pid === core);
    await wait(1500);
    bus("call", mprisOf(core), "/org/mpris/MediaPlayer2", "org.mpris.MediaPlayer2", "Quit");
    ok("«Выйти» with a window: everything", await until(() => !alive(core) && !windows().length, 10_000));
  }
} finally {
  if (core && alive(core)) process.kill(core, "SIGTERM");
}
