// «Не та версия»: the button of a new «Поток» track, «Что не так?», a REAL search, «Теперь нормально?», «Проверить», the report.
// Usage: npm run build && HEARTH_DATA=<COPY of the data dir, absolute paths in files.path_rel rewritten> node scripts/complaintcheck.mjs <outDir> [w h] [track title]
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2]);
fs.mkdirSync(out, { recursive: true });
if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const [W, H] = [process.argv[3] ?? "1300", process.argv[4] ?? "800"];
const want = process.argv[5];
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-complaint-"));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
  await page.route("**/play_events", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.waitForSelector("nav button", { timeout: 60_000 });
  try {
    const w = JSON.parse(execFileSync("niri", ["msg", "--json", "windows"]).toString()).find((x) => x.pid === app.process().pid);
    if (!w.is_floating) execFileSync("niri", ["msg", "action", "toggle-window-floating", "--id", String(w.id)]);
    execFileSync("niri", ["msg", "action", "set-window-width", "--id", String(w.id), W]);
    execFileSync("niri", ["msg", "action", "set-window-height", "--id", String(w.id), H]);
  } catch {
    /* not niri */
  }
  const shot = (n) => page.screenshot({ path: path.join(out, `${n}.png`) });
  const nav = (t) => page.locator(`nav button:has-text("${t}"), nav button[title="${t}"]`).first().click();
  const core = await page.evaluate(() => window.hearth.coreUrl);
  // from the window itself: Core answers no one else
  const get = (p, init) => page.evaluate(([u, i]) => fetch(u, i).then((r) => r.json()), [core + p, init]);
  await get("/settings", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: '{"beta_tester":true}' });

  for (const c of await get("/complaints")) await get(`/complaints/${c.id}/close`, { method: "POST" }); // of an earlier run

  await nav("Поток");
  await page.locator("[data-waves] button:has-text('Под меня')").click();
  await page.waitForSelector("button[title=Текст]:not([disabled])");
  for (let i = 0; i < 80; i++) {
    const bar = await page.evaluate(() => document.body.innerText.slice(-400));
    if ((await page.locator("button[title^='Не та версия']").count()) && (!want || bar.includes(want))) break;
    await page.locator("button[title^='Вперёд (']").click();
    await page.waitForTimeout(700);
  }
  await page.waitForTimeout(6000);
  await shot("1-bar");
  await page.locator("button[title^='Не та версия']").click();
  await shot("2-what");
  await page.locator("[data-complaint] button:has-text('Цензура')").click();
  await shot("3-censor");
  await page.locator("[data-complaint] button:has-text('Не важно')").click();
  await page.waitForTimeout(2500);
  await shot("4-searching");
  const t0 = Date.now();
  let c;
  let stage = "";
  do {
    await page.waitForTimeout(1000);
    c = (await get("/complaints"))[0];
    if (c.stage && c.stage !== stage) console.log("  ", Math.round((Date.now() - t0) / 1000), (stage = c.stage));
  } while (c.status === "searching" && Date.now() - t0 < 400_000);
  console.log(Math.round((Date.now() - t0) / 1000), "s:", c.title, c.status, c.message, c.found, "versions:", c.versions.length);
  await page.waitForTimeout(2500);
  await shot("5-answer");
  if (c.status === "found") {
    await page.locator("[data-complaint-ask] button:has-text('Послушать')").click();
    await page.waitForTimeout(2500);
    await shot("6-listen");
  }
  await nav("Проверить");
  await page.waitForSelector("[data-complaint-row]");
  await page.locator("[data-complaint-row] button:has-text('Выбрать самому')").first().click();
  await page.waitForTimeout(500);
  await shot("7-review");
  if (c.status === "found" || c.status === "review") {
    await page.locator("[data-complaint-row] button:text-is('Да'), [data-complaint-row] button:has-text('Взять её')").first().click();
    await page.waitForSelector("[data-complaint-row]", { state: "detached" });
    console.log("after yes:", (await get("/complaints")).length);
  }
  await page.locator("button:has-text('Настройки'), button[title='Настройки']").first().click();
  await page.locator("[data-beta]").scrollIntoViewIfNeeded();
  await page.waitForTimeout(800);
  await shot("8-beta");
  const report = await get("/complaints/report");
  fs.writeFileSync(path.join(out, "report.json"), JSON.stringify(report, null, 1));
} finally {
  await app.close();
}
