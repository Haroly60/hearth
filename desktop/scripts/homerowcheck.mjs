// Round 147 (owner 2026-12-24): a new song in «Недавно играло» stood off the screen: the browser kept the card that was first where it was.
// The row at its start shows the new card, pushed aside by hand it stays where it was put; the note «пока не включить» is small.
// HEARTH_SILENT=1 HEARTH_DATA=<a throwaway or a COPY> node scripts/homerowcheck.mjs <out dir>     (~20 s)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = process.argv[2];
fs.mkdirSync(out, { recursive: true });
const ok = (n, g, m = "") => (console.log(g ? "ok  " : "FAIL", n, typeof m === "string" ? m : JSON.stringify(m)), g || (process.exitCode = 1));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), "hearth-row-"))}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  await page.waitForSelector("nav button", { timeout: 60_000 });
  let n = 20;
  await page.route("**/stats/home*", (r) =>
    r.fulfill({ json: { recent: Array.from({ length: 20 }, (_, i) => ({ kind: "track", id: `x${n - i}`, title: `Песня ${n - i}`, subtitle: "Кто-то", cover: null, artists: ["Кто-то"] })), top_artists: [], top_period: "" } }));
  await page.clock.install();
  for (const view of ["row", "pages"]) {
    await page.evaluate((view) => {
      localStorage.setItem("hearth.layout.v1", JSON.stringify({ zones: { home: [{ id: "recent", opts: { view, count: 20 } }] }, known: { home: ["greeting", "search", "flow", "new-releases", "top-artists", "liked-tracks", "recent", "added-albums", "playlists", "fav-albums", "fav-artists", "#pairs"] } }));
      localStorage.setItem("hearth.look.active", "x");
    }, view);
    await page.reload();
    const section = page.locator("section", { hasText: "Недавно играло" });
    await section.waitFor();
    const row = section.locator(".snap-x");
    const at = () => row.evaluate((el) => ({ left: Math.round(el.scrollLeft), first: [...el.querySelectorAll("*")].find((x) => !x.children.length && /^Песня/.test(x.textContent) && x.getBoundingClientRect().left >= el.getBoundingClientRect().left)?.textContent }));
    const next = async () => {
      n++;
      await page.clock.fastForward(61_000);
      await page.locator(`text="Песня ${n}"`).first().waitFor({ state: "attached" });
      await page.clock.runFor(400);
      await page.waitForTimeout(400);
    };
    for (let i = 0; i < 3; i++) await next();
    const a = await at();
    ok(`${view}: three new songs, the newest is seen`, a.left === 0 && a.first === `Песня ${n}`, a);
    await page.screenshot({ path: path.join(out, `row-${view}.png`) });
    await row.evaluate((el) => el.scrollBy({ left: 500, behavior: "instant" }));
    await page.waitForTimeout(400);
    const b = await at();
    await next();
    const c = await at();
    ok(`${view}: moved by hand it is not pulled back`, c.left > 0 && (view === "pages" || c.first === b.first), [b, c]);
  }
  // the note about a song that cannot be played, in its plain and its longest form, over a narrow and a wide window
  for (const [name, why] of [["short", { asked: [], silent: [], drm_url: null, later_s: null, broke: false }], ["long", { asked: [], silent: ["YouTube", "SoundCloud"], drm_url: "https://soundcloud.com", later_s: 600, broke: false }]])
    for (const width of [900, 1500]) {
      await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 700), width);
      await page.evaluate(([name, why]) => {
        const track = { deezer_id: 1, position: 1, title: "бесишь", artists: ["Кто-то"], duration_ms: 1000, explicit: false, preview: name === "long" ? "x" : null, in_library: false };
        globalThis.__hearthMirror.stores.get("listen").raw({ album: null, failed: { title: "бесишь", artists: ["Кто-то"], cover: null, page: null, reason: null, why, track, album: { deezer_id: 1, tracks: [track] }, retryAt: null } });
      }, [name, why]);
      const note = page.locator("[data-listen-failed]");
      await note.waitFor();
      await page.waitForTimeout(300);
      const b = await note.boundingBox();
      ok(`the note, ${name}, window ${width}: small`, b.height <= (name === "short" ? 50 : 80) && b.width <= (name === "short" ? 480 : 780), [Math.round(b.width), Math.round(b.height)]);
      await page.screenshot({ path: path.join(out, `note-${name}-${width}.png`) });
    }
} finally {
  await app.close();
}
