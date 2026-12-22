// «Проверить» → «Найденное» (owner 2026-12-22): what each button says and does. HEARTH_DATA=<COPY of the data dir> with review
// items r125-new / r125-swap / r125-near (staged files). node scripts/offeractionscheck.mjs <out>     (≤ 1.5 min, one REAL search)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2] ?? "offer-shots");
fs.mkdirSync(out, { recursive: true });
if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-offers-"));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
const ok = (name, good, more = "") => {
  console.log(good ? "ok  " : "FAIL", name, more);
  if (!good) process.exitCode = 1;
};
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(15_000);
  page.on("pageerror", (e) => ok("no page errors", false, e.message));
  const shot = (n) => page.screenshot({ path: path.join(out, `${n}.png`) });
  const items = () => page.evaluate(() => fetch(`${window.hearth.coreUrl}/ingest`).then((r) => r.json()));
  const item = async (id) => (await items()).find((i) => i.id === id);
  await page.waitForSelector("nav button", { timeout: 60_000 });
  await page.evaluate(() => window.__hearthNav.go({ page: "review" }));
  const row = (t) => page.locator("[data-offer]").filter({ hasText: t });
  await row("fan upload").waitFor();
  await page.waitForTimeout(1500);
  await shot("o1-offers");
  ok("new: says it is not in the library", await row("fan upload").getByText("в библиотеке пока нет").count() === 1);
  ok("swap: says the file changes", await page.getByRole("button", { name: "Заменить на эту" }).count() === 1);
  ok("near: the other version stays", await row("(Live)").getByText("встанет рядом").count() === 1);

  await row("(Live)").getByRole("button", { name: "Отклонить" }).click();
  await row("(Live)").waitFor({ state: "detached" });
  ok("refused", (await item("r125-near")).status === "rejected");
  await shot("o2-refused");
  await page.locator("[data-toast] button:has-text('Вернуть')").click();
  await row("(Live)").waitFor();
  ok("taken back", (await item("r125-near")).status === "review");

  const before = (await page.evaluate(() => fetch(`${window.hearth.coreUrl}/library/tracks`).then((r) => r.json()))).length;
  await page.getByRole("button", { name: "Заменить на эту" }).click();
  await page.waitForFunction(async () => (await fetch(`${window.hearth.coreUrl}/ingest`).then((r) => r.json())).find((i) => i.id === "r125-swap").status === "done", null, { timeout: 30_000 });
  const after = (await page.evaluate(() => fetch(`${window.hearth.coreUrl}/library/tracks`).then((r) => r.json()))).length;
  ok("replaced, not added", before === after, `${before} → ${after}`);

  await row("fan upload").getByRole("button", { name: "Искать ещё" }).click();
  await row("fan upload").getByText("Ищу ещё…").waitFor();
  ok("the offer stays while it searches", (await item("r125-new")).status === "review");
  await shot("o3-searching");
  const t0 = Date.now();
  let mine;
  do {
    await page.waitForTimeout(1000);
    mine = (await items()).filter((i) => i.canon_json?.title === "4x4");
  } while (mine.some((i) => ["queued", "resolving", "searching", "downloading"].includes(i.status)) && Date.now() - t0 < 70_000);
  await page.waitForTimeout(1800);
  ok("one row for the song after the search", mine.length === 1, `${((Date.now() - t0) / 1000).toFixed(0)} s: ${mine.map((i) => `${i.status} ${i.candidate_json?.source} ${i.score}`)}`);
  await shot("o4-after");
} finally {
  await app.close();
}
