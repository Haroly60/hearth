// Round 154 (owner 2026-12-25): a find added while it plays is really in the library and plays on; one skipped comes back by ⏮; «X - prod. Y» is pale.
// HEARTH_SILENT=1 HEARTH_DATA=<a COPY with the music files and finds of ROKERVEKA★ in cache/flow> node scripts/r154check.mjs <out dir>     (~30 s)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = process.argv[2];
fs.mkdirSync(out, { recursive: true });
const ok = (n, g, m = "") => (console.log(g ? "ok  " : "FAIL", n, typeof m === "string" ? m : JSON.stringify(m)), g || (process.exitCode = 1));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), "hearth-r154-"))}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(15_000);
  page.on("pageerror", (e) => ok("no page errors", false, e.message));
  await page.waitForSelector("nav button", { timeout: 60_000 });
  const core = (u) => page.evaluate((p) => fetch(window.hearth.coreUrl + p).then((r) => r.json()), u);
  const bar = page.locator("div.h-\\[84px\\]");
  const now = async () => (await page.evaluate(() => window.__hearthPlayer()));
  const add = bar.locator("button[title^='Добавить в библиотеку']");
  const toasts = () => page.evaluate(() => document.body.innerText.match(/.*(не включается|Не получилось|удалён из кэша).*/g) ?? []);
  await page.evaluate(() => window.__hearthFlow({ kind: "artist", name: "ROKERVEKA★" }));
  await page.waitForTimeout(4000);
  const next = bar.locator("button[title^='Следующ']").first();
  const back = bar.locator("button[title^='Предыдущ']").first();
  const title = () => bar.locator(".credit-title").first().innerText();
  const to = async () => { for (let i = 0; i < 12 && !(await add.count()); i++) { await next.click(); await page.waitForTimeout(900); } };
  await to();
  const steps = [];
  const step = async (n) => steps.push([n, await title(), (await now()).index, (await now()).queue, ...(await toasts())]);
  await step("find");
  const a = await title();
  await page.waitForTimeout(1500);
  await next.click();
  await page.waitForTimeout(1500);
  const b = await title();
  await step("next");
  await back.click();
  await page.waitForTimeout(1500);
  if ((await title()) !== a) await back.click(), await page.waitForTimeout(1500);
  await step("back");
  ok("skipped, then ⏮: it plays again", (await title()) === a && a !== b && !(await toasts()).length, steps);
  const before = (await core("/library/tracks")).length;
  await add.click();
  await page.waitForTimeout(1500);
  const lib = await core("/library/tracks");
  ok("added while it plays: in the library", lib.length === before + 1 && !(await add.count()), [before, lib.length]);
  await page.evaluate(() => window.__hearthSeek(40_000));
  await page.waitForTimeout(2000);
  ok("a jump in it still plays", (await title()) === a && !(await toasts()).length, await now());
  await page.screenshot({ path: path.join(out, "added.png") });
  // the same track under the name Dmtboy's has in the store
  const id = lib.find((t) => t.preview === false && t.title.startsWith(a) && t.added_at > Date.now() - 60_000).id;
  const r = await page.evaluate((i) => fetch(`${window.hearth.coreUrl}/tracks/${i}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "FUCK YEAH - prod. diklor" }) }).then((x) => x.status), id);
  await page.reload();
  await page.waitForSelector("nav button");
  await page.evaluate(() => window.__hearthNav.go({ page: "library", tab: "tracks" }));
  await page.locator("main .credit-title", { hasText: /^FUCK YEAH$/ }).first().waitFor();
  ok("«FUCK YEAH - prod. diklor»: the producer is pale", (await page.locator("main span.text-faint", { hasText: /prod\. diklor$/ }).count()) > 0, r);
  await page.screenshot({ path: path.join(out, "prod.png") });
} finally {
  await app.close();
}
