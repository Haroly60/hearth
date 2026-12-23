// What the window asks Core for by itself, nobody touching it (round 134): 25 s of silence, 25 s of music, 15 s minimised.
// HEARTH_DATA=<COPY of the data dir> node scripts/idlecheck.mjs     (after npm run build; ~80 s)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-idle-"));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
try {
  const page = await app.firstWindow();
  await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
  let n = new Map();
  page.on("request", (r) => {
    const u = new URL(r.url());
    const k = `${r.method()} ${u.pathname.replace(/[0-9a-f-]{32,}/g, "…")}`;
    n.set(k, (n.get(k) ?? 0) + 1);
  });
  // writes to the disk by the window: localStorage
  await page.evaluate(() => {
    const set = Storage.prototype.setItem;
    window.__writes = new Map();
    Storage.prototype.setItem = function (k, v) {
      const w = window.__writes.get(k) ?? [0, 0];
      window.__writes.set(k, [w[0] + 1, w[1] + v.length]);
      return set.call(this, k, v);
    };
  });
  const part = async (label, sec) => {
    n = new Map();
    await page.evaluate(() => window.__writes.clear());
    await page.waitForTimeout(sec * 1000);
    const w = await page.evaluate(() => [...window.__writes].map(([k, [c, b]]) => `${k} ×${c} ${(b / 1024).toFixed(0)} КБ`));
    console.log(`${label}, ${sec} с: запросы`, Object.fromEntries([...n].sort((a, b) => b[1] - a[1])), "| localStorage:", w.join(", ") || "—");
  };
  await page.waitForTimeout(12_000);
  await part("тишина", 25);
  await page.evaluate(() => window.__hearthNav.go({ page: "library" }));
  await page.locator(".track-row").nth(2).hover();
  await page.locator('.track-row button[title="Играть"]').nth(2).click();
  await page.waitForFunction(() => window.__hearthPlayer().playing && window.__hearthPlayer().positionMs > 500, null, { timeout: 20_000 });
  await page.waitForTimeout(3000);
  await part("играет", 25);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize());
  await page.waitForTimeout(1000);
  await part("свёрнуто, играет", 15);
} finally {
  await app.close();
}
