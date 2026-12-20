// Round 33: hiding a release — the «Вернуть» toast, «Проверить» → «Скрытые релизы». Usage like layoutcheck.mjs.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const out = path.resolve(process.argv[2] ?? "layoutcheck");
fs.mkdirSync(out, { recursive: true });
const electronBin = (await import("electron")).default;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-layout-"));
const app = await electron.launch({ executablePath: electronBin, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
await page.waitForSelector("text=Недавно играло", { timeout: 90_000 });
try {
  const { execFileSync } = await import("node:child_process");
  const pid = app.process().pid;
  const w = JSON.parse(execFileSync("niri", ["msg", "--json", "windows"]).toString()).find((x) => x.pid === pid);
  if (w) {
    if (!w.is_floating) execFileSync("niri", ["msg", "action", "toggle-window-floating", "--id", String(w.id)]);
    execFileSync("niri", ["msg", "action", "set-window-width", "--id", String(w.id), "1600"]);
    execFileSync("niri", ["msg", "action", "set-window-height", "--id", String(w.id), "1000"]);
  }
} catch {
  /* not niri */
}
await page.waitForTimeout(800);
const nav = (label) => page.locator(`nav button:has-text("${label}"), nav button[title="${label}"]`).first().click();
const shot = async (n, wait = 1000) => {
  await page.waitForTimeout(wait);
  await page.screenshot({ path: path.join(out, `${n}.png`) });
  console.log("shot", n);
};
// drowsyy's page: «Любимое» → artists chip, or the Home artist row
await page.evaluate(() => {
  localStorage.setItem("hearth.layout.v1", JSON.stringify({ zones: { home: [{ id: "fav-artists", opts: { view: "list" } }] }, known: {} }));
});
await page.reload();
await page.waitForTimeout(4000);
await page.locator("main >> text=drowsyy").first().click();
await page.waitForTimeout(5000);
await shot("artist", 500);
const eye = page.locator("main button[title^='Скрыть']").first();
console.log("eye buttons:", await page.locator("main button[title^='Скрыть']").count());
await eye.scrollIntoViewIfNeeded();
await eye.hover();
await eye.click();
await shot("toast", 800);
console.log("toast:", await page.locator("text=скрыт: не будет").count());
await page.locator("button:text-is('Вернуть')").first().click();
await shot("undone", 1200);
await eye.hover();
await eye.click();
await page.waitForTimeout(800);
await nav("Проверить");
await page.waitForSelector("text=Скрытые релизы", { timeout: 20_000 });
await page.locator("text=Скрытые релизы").scrollIntoViewIfNeeded();
await shot("review", 800);
await app.close();
