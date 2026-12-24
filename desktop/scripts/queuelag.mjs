// How long a press waits for the queue in Core: idle, with a thousand tracks, while a wave is being picked.
// HEARTH_DATA=<COPY of the data dir> node scripts/queuelag.mjs     (~35 s)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), "hearth-lag-"))}`, "--mute-audio", "."], env: { ...process.env, HEARTH_QUEUE: "core", HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
try {
  const page = await app.firstWindow();
  await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
  const lag = (name, ms, during = "") => page.evaluate(async ([ms, during]) => {
    const L = globalThis.__hearthMirror, r = [];
    if (during) void eval(during);
    for (const end = Date.now() + ms; Date.now() < end; ) {
      const t = performance.now();
      await L.call("player.setVolume", [0.5]);
      r.push(performance.now() - t);
      await new Promise((ok) => setTimeout(ok, 30));
    }
    r.sort((a, b) => a - b);
    return [r.length, r[r.length >> 1], r[Math.floor(r.length * 0.95)], r.at(-1)].map((x) => Math.round(x * 10) / 10);
  }, [ms, during]).then((r) => console.log(name.padEnd(34), `n ${r[0]}, median ${r[1]} ms, 95 % ${r[2]}, worst ${r[3]}`));
  await page.waitForTimeout(3000);
  await lag("nothing plays", 3000);
  await page.evaluate(() => window.__hearthNav.go({ page: "library" }));
  await page.locator(".track-row").nth(2).hover();
  await page.locator('.track-row button[title="Играть"]').nth(2).click();
  await page.waitForTimeout(1500);
  await lag("the library plays", 4000);
  await lag("shuffle on and off", 3000, `(async()=>{for(let i=0;i<8;i++){await L.call("player.setShuffle",[i%2==0]);}})()`);
  await lag("«next» in a thousand tracks", 3000, `(async()=>{for(let i=0;i<6;i++){await L.call("player.next",[]);await new Promise(o=>setTimeout(o,350))}})()`);
  await lag("a wave is picked, finds looked for", 12000, `window.__hearthFlow({ kind: "artist", name: "dekma" })`);
} finally {
  await app.close();
}
