// Network audit (owner 2026-12-22: «the background was downloaded again on every visit»): walks every page twice
// and logs each request the window makes — to Core and to the internet — with its time, size and whether the
// window's cache answered. A repeat visit should cost (almost) nothing.
// HEARTH_DATA=<COPY of the data dir> node scripts/netaudit.mjs <out.json>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const outFile = path.resolve(process.argv[2] ?? "netaudit.json");
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-net-"));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
const log = [];
let phase = "start";
let step = "";
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (e) => console.log("PAGE ERROR", e.message));
  // no page.route: Playwright turns the HTTP cache off while it intercepts (this runs on a copy of the data anyway)
  // Chromium's own word on each request: from the memory cache, the disk cache or the network
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  const reqs = new Map();
  cdp.on("Network.requestWillBeSent", (e) => reqs.set(e.requestId, { url: e.request.url, t0: e.timestamp, phase, step, from: "net" }));
  cdp.on("Network.requestServedFromCache", (e) => reqs.get(e.requestId) && (reqs.get(e.requestId).from = "memory"));
  cdp.on("Network.responseReceived", (e) => {
    const r = reqs.get(e.requestId);
    if (!r) return;
    if (e.response.fromDiskCache) r.from = "disk";
    r.status = e.response.status;
    r.type = e.type;
  });
  cdp.on("Network.loadingFinished", (e) => {
    const r = reqs.get(e.requestId);
    if (!r) return;
    reqs.delete(e.requestId);
    log.push({ phase: r.phase, step: r.step, url: r.url, ms: Math.round((e.timestamp - r.t0) * 1000), size: e.encodedDataLength, from: r.from, type: r.type, status: r.status });
  });
  const go = async (name, r, wait = 2500) => {
    step = name;
    await page.evaluate((r) => window.__hearthNav.go(r), r);
    await page.waitForTimeout(wait);
  };
  await page.waitForSelector("nav button", { timeout: 60_000 });
  await page.waitForTimeout(4000);
  const tour = async () => {
    await go("home", { page: "home" }, 3000);
    await go("library", { page: "library" });
    await go("artists", { page: "artists" });
    await go("artist", { page: "artist", name: "Пошлая Молли" }, 4000);
    await go("artist2", { page: "artist", name: "drowsyy" }, 4000);
    const album = await page.evaluate(async () => {
      const core = window.hearth?.coreUrl ?? "http://127.0.0.1:47800";
      const a = await fetch(`${core}/library/albums`).then((x) => x.json());
      return a[0]?.id;
    });
    await go("album", { page: "album", id: album });
    await go("flow", { page: "flow" }, 3000);
    await go("stats", { page: "stats" });
    await go("settings", { page: "settings" });
    step = "search";
    await page.evaluate(() => window.__hearthNav.go({ page: "search" }));
    await page.locator("input").first().fill("Пошлая Молли Спать с тобой");
    await page.waitForTimeout(9000);
    await page.locator("input").first().fill("drowsyy");
    await page.waitForTimeout(9000);
  };
  phase = "first";
  await tour();
  phase = "again";
  await tour();
  phase = "idle";
  step = "home-idle-60s";
  await page.evaluate(() => window.__hearthNav.go({ page: "home" }));
  await page.waitForTimeout(60_000);
} finally {
  fs.writeFileSync(outFile, JSON.stringify(log, null, 1));
  await app.close();
}
