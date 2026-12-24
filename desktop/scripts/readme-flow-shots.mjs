// README shots of «Поток» (owner 2026-12-08): flow = «Шар» with mist, without covers, green cover; flow-cover = «Обложка»,
// a cover of two contrasting colours (Twilight Duo). Window 1440×900 like the rest. NOGL=1: without WebGL2 (plain.ts), also «Волна».
// The wave's answer is replaced by the chosen track: everything else is the app as it is.
// Usage: npm run build && HEARTH_DATA=<COPY of the data dir> node scripts/readme-flow-shots.mjs <outDir> ["green track"] ["duo track"]
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2]);
// owner 2026-12-21: «Шар» in nicer colours — suziksss «++GVG», cyan and pink
const [green, duo] = [process.argv[3] ?? "++GVG", process.argv[4] ?? "two sides"];
fs.mkdirSync(out, { recursive: true });
if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-readme-flow-"));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(40_000);
  page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
  if (process.env.NOGL)
    await page.addInitScript(() => {
      const get = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (t, ...a) {
        return t === "webgl2" ? null : get.call(this, t, ...a);
      };
    });
  await page.route("**/play_events", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.addInitScript(() => localStorage.removeItem("hearth.player.v1")); // saved again on leaving: every shot starts a new wave
  let title = green;
  await page.waitForSelector("nav button");
  try {
    const w = JSON.parse(execFileSync("niri", ["msg", "--json", "windows"]).toString()).find((x) => x.pid === app.process().pid);
    if (!w.is_floating) execFileSync("niri", ["msg", "action", "toggle-window-floating", "--id", String(w.id)]);
    execFileSync("niri", ["msg", "action", "set-window-width", "--id", String(w.id), "1440"]);
    execFileSync("niri", ["msg", "action", "set-window-height", "--id", String(w.id), "900"]);
  } catch {
    /* not niri */
  }
  const core = await page.evaluate(() => window.hearth.coreUrl);
  const tracks = await page.evaluate((u) => fetch(u).then((r) => r.json()), `${core}/library/tracks`);
  await page.route("**/flow/next*", async (r) => {
    if (r.request().method() === "OPTIONS") return r.continue();
    // Core answers only the window itself: nothing is asked from here
    const t = tracks.find((x) => x.title === title);
    await r.fulfill({ status: 200, headers: { "access-control-allow-origin": "*" }, json: { novelty: null, tracks: [t, ...tracks.filter((x) => x.album_id === t.album_id && x.id !== t.id).slice(0, 8)] } });
  });
  const shot = async (name, view, track) => {
    title = track;
    await page.evaluate((view) => {
      localStorage.setItem("hearth.theme.v1", JSON.stringify({ pref: "auto", manualAccent: "#c8a26b", coverAccent: true }));
      localStorage.setItem("hearth.ui.v1", JSON.stringify({ queueOpen: false, sidebarCompact: true }));
      localStorage.setItem("hearth.layout.v1", JSON.stringify({ zones: { flow: [{ id: "hero", opts: { view, covers: "none", fog: true } }, { id: "history" }, { id: "discoveries" }] }, known: {} }));
    }, view);
    await page.reload();
    await page.waitForSelector("nav button");
    await page.waitForTimeout(1500);
    await page.locator('nav button:has-text("Поток"), nav button[title="Поток"]').first().click();
    const b = await page.locator("[data-scene]").boundingBox();
    await page.mouse.click(b.x + b.width / 2, b.y + b.height * (view === "wave" ? 0.2 : 0.5));
    await page.waitForSelector("[data-scene][aria-pressed=true]");
    await page.mouse.move(5, 450);
    await page.waitForTimeout(2500);
    for (let i = 0; i < 9; i++) await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(9000); // the notes are gone
    await page.screenshot({ path: path.join(out, `${name}.png`) });
    console.log(name, JSON.stringify(await page.evaluate(() => [window.__hearthPlayer(), window.__hearthStage.ms.toFixed(1)])));
  };
  await shot("flow", "sphere", green);
  await shot("flow-cover", "cover", duo);
  if (process.env.NOGL) await shot("flow-wave", "wave", duo);
  else {
    // «Поиск»: the songs a text may mean, in the colour of the shot before
    await page.locator('nav button:has-text("Поиск"), nav button[title="Поиск"]').first().click();
    await page.fill("#search-input", "Pharaoh Идол");
    await page.waitForTimeout(6000);
    await page.screenshot({ path: path.join(out, "search-picker.png") });
  }
} finally {
  await app.close();
}
