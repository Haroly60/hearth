// Round 143 (owner, Windows): a wave plays, Hearth is closed and opened again, twice. The same queue without repeats, the same second.
// HEARTH_SILENT=1 HEARTH_AUDIO=<audio/hearth-audio, or empty: the window's sound> HEARTH_DATA=<COPY> node scripts/reopencheck.mjs <wave by> [stay]     (~45 s)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const artist = process.argv[2] ?? "Lxner";
const stay = process.argv[3] === "stay"; // the music plays on without the window
const D = process.env.HEARTH_DATA;
if (!D) throw new Error("set HEARTH_DATA to a copy of the data dir");
fs.rmSync(path.join(D, "player.json"), { force: true });
const cfg = path.join(D, "config.json");
fs.writeFileSync(cfg, JSON.stringify({ ...JSON.parse(fs.readFileSync(cfg, "utf8")), keep_told: true, keep_playing: stay }));
const ok = (n, g, m = "") => (console.log(g ? "ok  " : "FAIL", n, typeof m === "string" ? m : JSON.stringify(m)), g || (process.exitCode = 1));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-reopen-"));
const open = async () => {
  const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
  const page = await app.firstWindow();
  await page.waitForSelector("nav button", { timeout: 60_000 });
  return { app, page, gone: new Promise((r) => app.process().once("exit", r)) };
};
const see = (page) => page.evaluate(() => {
  const m = globalThis.__hearthMirror, s = m?.stores.get("player").store.getState();
  const p = window.__hearthPlayer();
  return { ids: s ? s.queue.map((t) => t.id) : JSON.parse(localStorage.getItem("hearth.player.v1")).queue, index: p.index, title: p.title, pos: Math.round(p.positionMs), dur: p.durationMs, playing: p.playing, real: m?.sound?.st };
});
const close = async (w) => {
  await w.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close()).catch(() => {});
  await Promise.race([w.gone, wait(10_000)]);
};
let w = await open();
try {
  await w.page.evaluate((name) => window.__hearthFlow({ kind: "artist", name }), artist);
  await w.page.waitForFunction(() => window.__hearthPlayer().ctx?.source === "wave" && window.__hearthPlayer().playing && window.__hearthPlayer().positionMs > 300, null, { timeout: 40_000 });
  await w.page.keyboard.press("Control+ArrowRight");
  await wait(1500);
  await w.page.evaluate(() => window.__hearthSeek(30_000));
  await wait(4000);
  for (const n of [1, 2]) {
    const a = await see(w.page);
    const t0 = Date.now();
    await close(w);
    await wait(stay ? 6000 : 3000);
    w = await open();
    for (const ms of [0, 700, 6000]) {
      await wait(ms);
      const b = await see(w.page);
      const want = a.pos + (stay && a.playing ? Date.now() - t0 : 0);
      ok(`${n}: opened again, +${ms} ms`, b.title === a.title && Math.abs(b.pos - want) < (stay ? 4000 : 2500) && b.dur > 0 && b.playing === (stay && a.playing), [a.title, a.pos, "→", b.title, b.pos, b.dur, b.playing, b.real?.pos]);
      ok("   no repeats, nothing lost", new Set(b.ids).size === b.ids.length && a.ids.every((i) => b.ids.includes(i)), [a.ids.length, b.ids.length, new Set(b.ids).size]);
    }
  }
} finally {
  await close(w);
  await wait(500);
  try {
    process.kill(JSON.parse(fs.readFileSync(path.join(D, "running.json"), "utf8")).pid);
  } catch {
    /* gone */
  }
}
