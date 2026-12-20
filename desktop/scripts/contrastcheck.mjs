// Small-text contrast audit (2026-12-03 §5): every visible text element ≤ 14 px on a few pages; its colour
// vs the effective background (first opaque ancestor, translucent layers composited). Prints < 4.5:1 or < 12 px.
// Usage: npm run build && node scripts/contrastcheck.mjs [shotDir]   (real library, nothing is played)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const electronBin = (await import("electron")).default;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-contrast-"));
const app = await electron.launch({ executablePath: electronBin, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
const page = await app.firstWindow();
await page.waitForSelector("text=Недавно играло", { timeout: 60_000 });
const nav = (label) => page.locator(`nav button:has-text("${label}"), nav button[title="${label}"]`).first().click();

const audit = () =>
  page.evaluate(() => {
    const parse = (c) => {
      const m = c.match(/rgba?\(([^)]+)\)/);
      if (!m) {
        const n = c.match(/color\(srgb ([^)]+)\)/);
        if (!n) return null;
        const p = n[1].split(/[ /]+/).map(Number);
        return [p[0] * 255, p[1] * 255, p[2] * 255, p[3] ?? 1];
      }
      const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
      return [p[0], p[1], p[2], p[3] ?? 1];
    };
    const lum = ([r, g, b]) => {
      const f = (v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const over = (top, bot) => [0, 1, 2].map((i) => top[i] * top[3] + bot[i] * (1 - top[3])).concat(1);
    const bgOf = (el) => {
      const layers = [];
      for (let e = el; e; e = e.parentElement) {
        const c = parse(getComputedStyle(e).backgroundColor);
        if (c && c[3] > 0) {
          layers.push(c);
          if (c[3] >= 1) break;
        }
      }
      let bg = [0, 0, 0, 1];
      for (let i = layers.length - 1; i >= 0; i--) bg = over(layers[i], bg);
      return bg;
    };
    const out = new Map();
    for (const el of document.querySelectorAll("body *")) {
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
      if (!own) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || r.bottom < 0 || r.top > innerHeight) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || +cs.opacity === 0) continue;
      const px = parseFloat(cs.fontSize);
      if (px > 14) continue;
      const fg0 = parse(cs.color);
      if (!fg0) continue;
      const bg = bgOf(el);
      const fg = over(fg0, bg);
      const L1 = lum(fg), L2 = lum(bg);
      const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
      const cls = [...el.classList].filter((c) => /^text-/.test(c)).join(" ");
      const text = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join(" ").slice(0, 40);
      const key = `${cls}|${px}|${ratio.toFixed(2)}`;
      if (!out.has(key)) out.set(key, { cls, px, ratio: +ratio.toFixed(2), text, n: 0 });
      out.get(key).n++;
    }
    return [...out.values()].sort((a, b) => a.ratio - b.ratio);
  });

const pages = [["Главная", "home"], ["Поток", "flow"], ["Библиотека", "library"], ["Статистика", "stats"]];
const bad = new Map();
for (const [label, name] of pages) {
  await nav(label);
  await page.waitForTimeout(2000);
  if (process.argv[2]) await page.screenshot({ path: path.join(process.argv[2], `${name}.png`) });
  for (const r of await audit()) {
    if (r.ratio >= 4.5 && r.px >= 12) continue;
    const k = `${r.cls}|${r.px}|${r.ratio}`;
    if (!bad.has(k)) bad.set(k, { ...r, pages: new Set() });
    bad.get(k).pages.add(name);
  }
}
for (const r of [...bad.values()].sort((a, b) => a.ratio - b.ratio))
  console.log(`${r.ratio.toFixed(2)}:1  ${r.px}px  ${r.cls || "(inherited)"}  «${r.text}» ×${r.n}  [${[...r.pages].join(", ")}]`);
await app.close();
