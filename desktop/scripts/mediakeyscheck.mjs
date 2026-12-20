// The system media panel and keys (player/mediasession.ts), checked on Linux: Chromium hands the same media session to MPRIS
// as «chromium.instance…» that it hands to Windows' panel. Usage: npm run build && HEARTH_DATA=<COPY> node scripts/mediakeyscheck.mjs
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-keys-"));
const sh = (...a) => execFileSync("playerctl", a).toString().trim();
const before = new Set(sh("-l").split("\n"));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
let bad = 0;
const ok = (name, v, info = "") => (console.log(v ? "ok  " : "FAIL", name, info), v || bad++);
try {
  const page = await app.firstWindow();
  page.on("pageerror", (e) => ok("page error", false, e.message));
  await page.route("**/play_events", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.waitForSelector("nav button");
  await page.evaluate(() => localStorage.setItem("hearth.mediasession", "1"));
  await page.reload();
  await page.waitForSelector("nav button");
  await page.waitForTimeout(1500);
  const now = () => page.evaluate(() => window.__hearthPlayer());
  await page.locator('nav button:has-text("Поиск"), nav button[title="Поиск"]').first().click();
  await page.fill("#search-input", process.argv[2] ?? "Twilight Duo");
  await page.waitForTimeout(1500);
  await page.getByText(process.argv[2] ?? "Twilight Duo", { exact: true }).first().click();
  await page.waitForTimeout(1000);
  await page.locator('button[title="Слушать"], button[title="Играть"], button[aria-label="Слушать"]').first().click().catch(() => {});
  await page.waitForTimeout(3000);
  const me = sh("-l").split("\n").find((x) => x.startsWith("chromium") && !before.has(x));
  ok("the system sees the player", !!me, me);
  const t0 = await now();
  ok("title", sh("-p", me, "metadata", "title") === t0.title, t0.title);
  console.log(sh("-p", me, "metadata"));
  ok("playing", sh("-p", me, "status") === "Playing");
  sh("-p", me, "pause");
  await page.waitForTimeout(1200);
  ok("pause key", !(await now()).playing && sh("-p", me, "status") === "Paused");
  sh("-p", me, "play");
  await page.waitForTimeout(1200);
  ok("play key", (await now()).playing);
  sh("-p", me, "next");
  await page.waitForTimeout(2500);
  const t1 = await now();
  ok("next key", t1.index === t0.index + 1 && sh("-p", me, "metadata", "title") === t1.title, t1.title);
} finally {
  await app.close();
}
process.exit(bad ? 1 : 0);
