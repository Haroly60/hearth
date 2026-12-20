// Every option of «Расположение» by hand, through the editor: it is there, it changes, it is saved and survives a
// reload; then what the player's own options do to the window. A copy of the data dir, as always.
// Usage: npm run build && HEARTH_DATA=<COPY> node scripts/optionscheck.mjs <outDir> [w h]
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2]);
fs.mkdirSync(out, { recursive: true });
if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
const [W, H] = [process.argv[3] ?? "1700", process.argv[4] ?? "1000"];
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-options-"));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
let bad = 0;
const check = (name, ok, more = "") => {
  if (!ok) bad++;
  console.log(ok ? "  ok " : "FAIL ", name, more);
};
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(8_000);
  page.on("pageerror", (e) => check("page error", false, e.message));
  await page.route("**/play_events", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.waitForSelector("nav button");
  try {
    const w = JSON.parse(execFileSync("niri", ["msg", "--json", "windows"]).toString()).find((x) => x.pid === app.process().pid);
    if (!w.is_floating) execFileSync("niri", ["msg", "action", "toggle-window-floating", "--id", String(w.id)]);
    execFileSync("niri", ["msg", "action", "set-window-width", "--id", String(w.id), W]);
    execFileSync("niri", ["msg", "action", "set-window-height", "--id", String(w.id), H]);
  } catch {
    /* not niri */
  }
  const saved = () => page.evaluate(() => localStorage.getItem("hearth.layout.v1") ?? "");
  const nav = (t) => page.locator(`nav button:has-text("${t}"), nav button[title="${t}"]`).first().click();
  const editor = async () => {
    await page.locator("button:has-text('Настройки'), button[title='Настройки']").first().click();
    await page.waitForTimeout(400);
    if (!(await page.locator("[data-panel]").count())) await page.locator("main button:has-text('Расположение')").first().click();
    await page.waitForSelector("[data-panel]");
  };
  await nav("Поток");
  await page.locator("[data-waves] button:has-text('Под меня')").click();
  await page.waitForSelector("button[title=Текст]:not([disabled])");
  await editor();
  await page.locator("[data-zone=window]").evaluate((e) => e.closest("[data-panel]").scrollIntoView({ block: "center" }));
  await page.screenshot({ path: path.join(out, "player-panel.png") });

  // every field of every zone
  for (const zone of await page.locator("[data-zone]").evaluateAll((a) => a.map((x) => x.dataset.zone))) {
    const z = page.locator(`[data-zone=${zone}]`);
    // the blocks that are not there by default too
    const plus = z.locator("button", { hasText: /^\s*Добавить$/ });
    if (await plus.count()) {
      await plus.click();
      const more = z.locator("button.w-full.text-left");
      while (await more.count()) await more.first().click();
    }
    for (const id of await z.locator("[data-cell]").evaluateAll((a) => a.map((x) => x.dataset.cell))) {
      const gear = z.locator(`[data-cell="${id}"] button[title=Настроить]`);
      const own = (await gear.count()) > 0;
      if (own) await gear.click();
      else continue;
      const row = z.locator(`div.relative:has(> div > [data-cell="${id}"])`).first();
      const unfold = () => row.evaluate((e) => e.querySelectorAll("details").forEach((d) => (d.open = true))); // a group that went and came back is folded
      await unfold();
      const n = { select: 0, checkbox: 0, number: 0, range: 0 };
      for (const s of await row.locator("select").all()) {
        await unfold();
        const was = await s.inputValue();
        const all = await s.locator("option").evaluateAll((a) => a.map((o) => o.value));
        for (const v of [...all.filter((x) => x !== was), was]) {
          // a choice may hide the fields after it, never itself
          await s.selectOption(v);
          if (!(await saved()).includes(`"${v}"`)) check(`${zone}/${id} = ${v}`, false, "not saved");
        }
        n.select++;
      }
      for (const kind of ["checkbox", "number", "range"])
        for (const f of await row.locator(`input[type=${kind}]`).all()) {
          if (!(await f.count())) continue;
          await unfold();
          const a = await saved();
          if (kind === "checkbox") await f.click();
          else if (kind === "number") await f.fill(String(Number(await f.inputValue()) + 1));
          else await f.press("ArrowLeft");
          const novelty = kind === "range" && (await f.evaluate((e) => !!e.closest(".border-surface-3")));
          if (!novelty && (await saved()) === a) check(`${zone}/${id} ${kind}`, false, "does not change");
          if (kind === "checkbox") await f.click();
          n[kind]++;
        }
      check(`${zone}/${id}`, n.select + n.checkbox + n.number + n.range > 0, JSON.stringify(n));
      if (zone === "sidebar" && id === "favorites") {
        // its filters are a list inside it: hide one, drag another
        const inner = row.locator("[data-zone=favorites]");
        const ids = () => inner.locator("[data-cell]").evaluateAll((a) => a.map((x) => x.dataset.cell).join());
        const was = await ids();
        await inner.evaluate((e) => e.scrollIntoView({ block: "center" }));
        await page.screenshot({ path: path.join(out, "favorites.png") });
        await inner.locator("[data-cell=album] button[title=Скрыть]").click();
        check("filter hidden", /"id":"album","hidden":true/.test(await saved()));
        await inner.locator("[data-cell=album] button[title=Показать]").click();
        const from = await inner.locator("[data-cell=playlist] button[title=Перетащить]").boundingBox();
        const to = await inner.locator("[data-cell=artist]").boundingBox();
        await page.mouse.move(from.x + 8, from.y + 8);
        await page.mouse.down();
        await page.mouse.move(to.x + 40, to.y + 12, { steps: 8 });
        await page.mouse.move(to.x + 40, to.y + 3, { steps: 4 });
        await page.mouse.up();
        check("filter dragged", (await ids()) === "playlist,artist,album", `${was} → ${await ids()}`);
      }
      if (own) await gear.click();
    }
  }
  const before = await saved();
  await page.reload();
  await page.waitForSelector("nav button");
  check("saved after a restart", (await saved()) === before);

  // what they do
  await editor();
  const win = page.locator("[data-panel='Плеер']");
  for (const b of await win.locator("button[title=Настроить]").all()) await b.click();
  const pick = (label, v) => win.locator(`label:has-text('${label}') select`).selectOption(v);
  const queueX = () => page.evaluate(() => {
    const t = [...document.querySelectorAll("*")].find((e) => !e.closest("main") && e.children.length === 0 && e.textContent === "Очередь");
    return t ? Math.round(t.getBoundingClientRect().left) : null;
  });
  if ((await queueX()) === null) await page.locator("button[title^='Очередь']").click();
  await pick("Открывается", "left");
  await page.waitForTimeout(400);
  const l = await queueX();
  await pick("Открывается", "right");
  await page.waitForTimeout(400);
  const r = await queueX();
  check("queue: left / right", l !== null && r !== null && l < 300 && r > 900, `${l} / ${r}`);
  await page.screenshot({ path: path.join(out, "queue-right.png") });
  await pick("Открывается", "left");
  const cols = () => page.evaluate(() => getComputedStyle(document.querySelector(".h-\\[84px\\]")).gridTemplateColumns);
  const c1 = await cols();
  for (let i = 0; i < 4; i++) await win.locator("input[type=range]").press("ArrowLeft");
  check("seek bar's width", (await cols()) !== c1, `${c1} → ${await cols()}`);
  for (const [v, mark] of [["lyrics", "[data-lyrics-page]"], ["viz", "[data-np-bar] button:has-text('Вид')"]]) {
    await pick("Клик по обложке", v);
    await page.locator("button[title^='Сейчас играет']").click();
    await page.waitForTimeout(600);
    check(`cover click: ${v}`, (await page.locator(mark).count()) > 0);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
  }
  console.log(bad ? `${bad} FAILED` : "all ok");
} finally {
  await app.close();
}
