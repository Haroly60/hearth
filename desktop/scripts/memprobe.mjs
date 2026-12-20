// Memory probe: honest PSS per process + JS heap + decoded AudioBuffers. Usage: node scripts/memprobe.mjs [--no-build]
// Launches the built app via Playwright against the real Core/library (own Electron profile, play events are
// swallowed so stats stay clean), opens the 926-track library, plays a track, seeks to its end so the next one
// joins (crossfade or gapless), and prints a snapshot after each step. Linux only (/proc/<pid>/smaps_rollup).
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

if (!process.argv.includes("--no-build"))
  execSync("npx vite build --logLevel warn && node scripts/build-main.mjs", { stdio: "inherit" });

const pss = (pid) => {
  try {
    const m = fs.readFileSync(`/proc/${pid}/smaps_rollup`, "utf8").match(/^Pss:\s+(\d+) kB/m);
    return m ? +m[1] / 1024 : 0;
  } catch {
    return 0;
  }
};
const ppidOf = (pid) => {
  try {
    const s = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    return +s.slice(s.lastIndexOf(")") + 2).split(" ")[1];
  } catch {
    return -1;
  }
};
const cmd = (pid) => {
  try {
    return fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").slice(0, 4).join(" ");
  } catch {
    return "";
  }
};
const descendants = (root) => {
  const all = fs.readdirSync("/proc").filter((d) => /^\d+$/.test(d)).map(Number);
  const out = new Set([root]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of all) if (!out.has(p) && out.has(ppidOf(p))) (out.add(p), (grew = true));
  }
  return [...out];
};

const electronBin = (await import("electron")).default;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-mem-"));
const app = await electron.launch({ executablePath: electronBin, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
await page.route("**/play_events", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });

async function snapshot(label) {
  const metrics = await app.evaluate(({ app }) => app.getAppMetrics().map((m) => ({ pid: m.pid, type: m.type, name: m.name })));
  const main = metrics.find((m) => m.type === "Browser").pid;
  const known = new Set(metrics.map((m) => m.pid));
  const rows = metrics.map((m) => ({ group: m.type === "Utility" ? `Utility(${m.name ?? ""})` : m.type, pid: m.pid, mb: pss(m.pid) }));
  for (const p of descendants(main)) {
    if (known.has(p)) continue;
    const c = cmd(p);
    rows.push({ group: /hearth/.test(c) && /python|hearth serve/.test(c) ? "Core" : /^.*uv /.test(c) ? "Core(uv)" : `other:${c.slice(0, 40)}`, pid: p, mb: pss(p) });
  }
  const r = await page.evaluate(async () => {
    const e = globalThis.__hearthEngine;
    const bufs = new Set();
    for (const s of [e.cur, e.next, ...(e.fading ?? [])]) if (s) bufs.add(s.buffer);
    for (const m of [e.cache, e.loads]) // old LRU of decode promises / new in-flight loads
      for (const p of m?.values() ?? []) {
        const b = await Promise.race([p.catch?.(() => null) ?? p, new Promise((r) => setTimeout(() => r(null), 30))]);
        if (b) bufs.add(b);
      }
    const list = [...bufs].map((b) => ({ sec: +b.duration.toFixed(1), mb: (b.length * b.numberOfChannels * 4) / 2 ** 20, rate: b.sampleRate }));
    const mem = performance.memory;
    return { list, rate: e.ctx.sampleRate, heap: mem.usedJSHeapSize / 2 ** 20, heapTotal: mem.totalJSHeapSize / 2 ** 20, rows: document.querySelectorAll(".track-row").length, imgs: document.querySelectorAll("img").length };
  });
  const by = {};
  for (const x of rows) by[x.group] = (by[x.group] ?? 0) + x.mb;
  const electronTotal = rows.filter((x) => !x.group.startsWith("Core")).reduce((s, x) => s + x.mb, 0);
  const coreTotal = rows.filter((x) => x.group.startsWith("Core")).reduce((s, x) => s + x.mb, 0);
  console.log(`\n== ${label}`);
  for (const [k, v] of Object.entries(by).sort((a, b) => b[1] - a[1])) console.log(`  ${k.padEnd(28)} ${v.toFixed(1).padStart(7)} MB PSS`);
  console.log(`  Electron total ${electronTotal.toFixed(1)} MB · Core total ${coreTotal.toFixed(1)} MB · ALL ${(electronTotal + coreTotal).toFixed(1)} MB`);
  console.log(`  JS heap used ${r.heap.toFixed(1)} / total ${r.heapTotal.toFixed(1)} MB · DOM .track-row ${r.rows} · <img> ${r.imgs}`);
  const bmb = r.list.reduce((s, b) => s + b.mb, 0);
  console.log(`  AudioContext ${r.rate} Hz · decoded buffers ${r.list.length} = ${bmb.toFixed(1)} MB  ${JSON.stringify(r.list.map((b) => `${b.sec}s/${b.rate}Hz/${b.mb.toFixed(1)}MB`))}`);
}

const wait = (ms) => page.waitForTimeout(ms);
await wait(3000);
await snapshot("home, idle");

await page.locator(`nav button:has-text("Библиотека"), nav button[title="Библиотека"]`).first().click();
await wait(1500);
// scroll the whole library once so lazy covers load, then back up
await page.evaluate(async () => {
  const m = document.querySelector("main");
  for (let y = 0; y < m.scrollHeight; y += 800) (m.scrollTo(0, y), await new Promise((r) => setTimeout(r, 30)));
  m.scrollTo(0, 0);
});
await wait(2000);
await snapshot("library (all tracks), scrolled through");

await page.locator(".track-row").nth(2).click({ position: { x: 12, y: 18 } });
await wait(8000);
await snapshot("playing 8 s");

// Jump close to the end: the next track joins on its own. Reports the planned join on the AudioContext clock:
// gap = next start − current end (0 = gapless, −crossfade = overlap).
async function joinAtEnd(lead = 12) {
  return page.evaluate(async (lead) => {
    const e = globalThis.__hearthEngine;
    const first = e.currentId();
    e.seek(e.duration() - lead);
    const t0 = performance.now();
    let plan = null;
    while (e.currentId() === first && performance.now() - t0 < (lead + 8) * 1000) {
      if (e.next && !plan) {
        const end = e.cur.t0 + e.cur.buffer.duration;
        plan = { gaplessFlag: e.pendingNext?.gapless, ids: [e.cur.track.id, e.next.track.id], gapMs: +((e.next.startAt - end) * 1000).toFixed(3), decodedSecBeforeEnd: +(end - e.ctx.currentTime).toFixed(1) };
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    return { advanced: e.currentId() !== first, inSec: +((performance.now() - t0) / 1000).toFixed(1), crossfadeSec: e.crossfadeSec, ...plan };
  }, lead);
}
console.log(`\nauto-advance (library, crossfade): ${JSON.stringify(await joinAtEnd(35))}`); // natural path: decode ~25 s before the end
await wait(4000);
await snapshot("after auto-advance (+4 s)");

// gapless: two consecutive tracks of one album (same disc, track_no n → n+1), joined by the engine the way the
// store does for in-order album listening (setNext(…, gapless=true)).
const pair = await page.evaluate(async () => {
  const e = globalThis.__hearthEngine;
  const base = e.cur.track.url.replace(/\/stream\/.*/, "");
  const all = await (await fetch(`${base}/library/tracks`)).json();
  const key = (t) => `${t.album_id}|${t.disc_no ?? 1}|${t.track_no}`;
  const byKey = new Map(all.map((t) => [key(t), t]));
  for (const a of all) {
    if (!a.album_id || a.track_no == null || a.duration_ms < 60_000) continue;
    const b = byKey.get(`${a.album_id}|${a.disc_no ?? 1}|${a.track_no + 1}`);
    if (!b) continue;
    const et = (t) => ({ id: t.id, url: `${base}/stream/${t.id}`, replaygain: null });
    await e.play(et(a));
    await e.setNext(et(b), true);
    return `${a.album} #${a.track_no} → #${b.track_no}`;
  }
  return null;
});
await wait(2000);
console.log(`\nauto-advance (album ${pair}, gapless): ${JSON.stringify(await joinAtEnd())}`);
await wait(3000);
await snapshot("album playing after gapless join");

await app.close();
fs.rmSync(profile, { recursive: true, force: true });
