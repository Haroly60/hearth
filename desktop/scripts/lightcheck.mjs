// «Главная», lighter (owner 2026-12-21): the new options side by side, as screenshots, + the «Поток» card does not
// light up under its slider / buttons. HEARTH_DATA=<COPY of the data dir> node scripts/lightcheck.mjs <out>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2] ?? "light-shots");
fs.mkdirSync(out, { recursive: true });
if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
fs.rmSync(path.join(process.env.HEARTH_DATA, "ui-state.json"), { force: true });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-light-"));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
const ok = (name, good, more = "") => {
  console.log(good ? "ok  " : "FAIL", name, more);
  if (!good) process.exitCode = 1;
};
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(15_000);
  page.on("pageerror", (e) => ok("no page errors", false, e.message));
  await page.route("**/play_events", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  page.on("console", (m) => m.type() === "error" && console.log("console:", m.text().slice(0, 200)));
  await page.waitForSelector("text=Новые релизы", { timeout: 300_000 }).catch(async (e) => { await page.screenshot({ path: path.join(out, "stuck.png") }); throw e; });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1920, height: 1165, deviceScaleFactor: 1, mobile: false });
  const sidebar = await page.locator("nav, aside").first().innerText();
  ok("«Базовый»: no «Исполнители» in the sidebar", !/^Исполнители$/m.test(sidebar.split("ЛЮБИМОЕ")[0].split("Любимое")[0]));
  const bg = () => page.locator("[data-flow-card]").evaluate((e) => getComputedStyle(e).backgroundColor);
  const calm = await bg();
  await page.locator("[data-flow-card] .font-display").hover();
  await page.waitForTimeout(300);
  const lit = await bg();
  await page.locator("[data-home-novelty]").hover();
  await page.waitForTimeout(300);
  const under = await bg();
  await page.mouse.move(5, 600);
  await page.waitForTimeout(300);
  ok("the card lights up, but not under the slider", lit !== calm && under === (await bg()), `${calm} ${lit} ${under}`);
  const set = async (opts) => {
    await page.evaluate((opts) => {
      const l = JSON.parse(localStorage.getItem("hearth.layout.v1"));
      for (const i of l.zones.home) if (opts[i.id]) i.opts = { ...i.opts, ...opts[i.id] };
      localStorage.setItem("hearth.layout.v1", JSON.stringify(l));
      localStorage.setItem("hearth.look.active", "x"); // else the chosen interface puts its own layout back
    }, opts);
    await page.reload();
    await page.waitForSelector("text=Новые релизы");
    await page.mouse.move(5, 600);
    await page.waitForTimeout(1500);
  };
  const shot = async (n, scrollTo) => {
    await page.evaluate(() => document.querySelector("main").scrollTo(0, 0));
    await page.screenshot({ path: path.join(out, `${n}.png`) });
    if (scrollTo) {
      await page.locator(`text=${scrollTo}`).first().evaluate((e) => e.scrollIntoView({ block: "start" }));
      await page.waitForTimeout(500);
      await page.screenshot({ path: path.join(out, `${n}-2.png`) });
    }
  };
  await shot("0-base", "Топ исполнителей");
  for (const [n, opts] of [
    ["1-flow-dots", { flow: { bg: "dots", moods: true } }],
    ["2-flow-covers", { flow: { bg: "covers" } }],
    ["3-podium-steps", { "top-artists": { view: "podium" } }],
    ["4-podium-glow", { "top-artists": { steps: false, glow: true } }],
    ["5-podium-backdrop-steps", { "top-artists": { steps: true, glow: false, backdrop: true } }],
    ["6-podium-backdrop-rest", { "top-artists": { steps: false, glow: true, backdrop: true, rest: true } }],
    ["7-podium-dots-steps-rest", { "top-artists": { steps: true, glow: false, backdrop: false, dots: true, rest: true } }],
    ["8-light", { "new-releases": { size: "small", captions: false }, recent: { plate: false }, "top-artists": { steps: false, glow: true, dots: false, rest: true } }],
  ]) {
    await set(opts);
    await shot(n, n.startsWith("1-") || n.startsWith("2-") ? null : "Топ исполнителей");
  }
  ok("done", true);
} finally {
  await app.close();
}
