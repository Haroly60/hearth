// ▶ on a library track whose file is gone from the disk: from the library results and from «в интернете» of the search.
// Usage: HEARTH_DATA=<copy of the data dir WITHOUT library files, sync and friends> node scripts/refetchcheck.mjs <outDir> "<query>" "<title>"
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const [, , dir = "refetch-shots", query = "платина на грязном", title = "На грязном (Диана)"] = process.argv;
const data = process.env.HEARTH_DATA && fs.realpathSync(process.env.HEARTH_DATA);
if (!data || data === fs.realpathSync(path.join(os.homedir(), ".local/share/hearth"))) throw new Error("set HEARTH_DATA to a copy of the data dir");
const out = path.resolve(dir);
fs.mkdirSync(out, { recursive: true });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-refetch-"));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
try {
  const page = await app.firstWindow();
  page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
  const search = async () => {
    await page.locator('nav button:has-text("Поиск"), nav button[title="Поиск"]').first().click({ timeout: 60_000 });
    await page.fill("#search-input", query);
  };
  await search();
  // from the window itself: Core answers nobody else
  const track = () => page.evaluate(async (x) => (await (await fetch(`${window.hearth.coreUrl}/library/tracks`)).json()).find((t) => t.title === x), title);
  const has = (id) => page.evaluate(async (x) => (await fetch(`${window.hearth.coreUrl}/stream/${x}`, { cache: "no-store" })).ok, id);
  const t = await track();
  for (const [name, row] of [
    ["library", page.locator("main").getByText(title, { exact: true }).first().locator("xpath=ancestor::*[.//button][1]/ancestor-or-self::*[count(.//button)>1][1]")],
    ["internet", page.locator("[data-song]", { hasText: title }).first()],
  ]) {
    // the file goes away under the running app, as when deleted in the file manager
    const lib = path.join(data, "library");
    if (fs.existsSync(lib)) fs.rmSync(lib, { recursive: true });
    fs.mkdirSync(lib);
    // …and Hearth is started again: the sound must not come from the browser's cache
    await app.evaluate(({ session }) => session.defaultSession.clearCache());
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await search();
    await row.waitFor({ timeout: 30_000 });
    console.log(name, "file before:", await has(t.id));
    const t0 = Date.now();
    await row.hover();
    await row.locator("button").first().click();
    const bar = page.locator("div.border-t.bg-bg.grid").last();
    let last = "";
    for (;;) {
      const text = (await bar.innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 160);
      const toast = await page.evaluate(() => [...document.querySelectorAll("body *")].find((e) => !e.children.length && /на этом компьютере|не включается/.test(e.textContent))?.textContent ?? "");
      if (text + toast !== last) console.log(`  ${((Date.now() - t0) / 1000).toFixed(1)}s | ${text} | ${toast}`);
      if (!last) await page.screenshot({ path: path.join(out, `${name}-1.png`) });
      last = text + toast;
      const sounds = /\b0:0[2-9]\b/.test(text) && !/загружается|ищу|скачиваю/i.test(text) && (await has(t.id)); // a restored position is not sound
      if (sounds || /не удалось|не включается/.test(toast) || Date.now() - t0 > 240_000) break;
      await page.waitForTimeout(400);
    }
    await page.screenshot({ path: path.join(out, `${name}-2.png`) });
    const now = await track();
    console.log(name, "file after:", await has(t.id), "same track:", now?.id === t.id, "file id:", t.file, "→", now?.file);
  }
} finally {
  await app.close();
  fs.rmSync(profile, { recursive: true, force: true });
}
