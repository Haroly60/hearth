// Round 152 (owner 2026-12-25): an album's lost tracks: «⋯» stands still when the words about them come, «искать снова» is there and asks again.
// HEARTH_SILENT=1 HEARTH_DATA=<a throwaway folder> node scripts/r152check.mjs <out dir>     (Deezer; ~15 s)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = process.argv[2];
fs.mkdirSync(out, { recursive: true });
const ok = (n, g, m = "") => (console.log(g ? "ok  " : "FAIL", n, typeof m === "string" ? m : JSON.stringify(m)), g || (process.exitCode = 1));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), "hearth-r152-"))}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "", HEARTH_LOOK: "base" } });
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (e) => ok("no page errors", false, e.message));
  await page.waitForSelector("nav button", { timeout: 60_000 });
  const ID = 385051307; // 0x3 «день бабочек»
  const album = await page.evaluate((id) => fetch(`${window.hearth.coreUrl}/deezer/album/${id}`).then((r) => r.json()), ID);
  const open = async () => {
    await page.evaluate((id) => window.__hearthNav.go({ page: "dzalbum", id }), ID);
    await page.locator("h1", { hasText: album.title }).waitFor();
    await page.waitForTimeout(500);
  };
  const more = page.locator("button[title^='Ещё: играть следующим']");
  await open();
  const a = await more.boundingBox();
  // two of them were asked for and not found
  const two = album.tracks.slice(0, 2);
  const posted = [];
  await page.route("**/ingest", (r) => {
    if (r.request().method() === "POST") {
      posted.push(r.request().postDataJSON());
      return r.fulfill({ json: { id: `again${posted.length}` } });
    }
    return r.fulfill({ json: two.map((t, i) => ({ id: `i${i}`, query: t.title, origin: "search", status: "not_found", reasons_json: [i ? "нет подходящих кандидатов" : "YouTube временно не отдаёт музыку этому адресу — попробуй позже"], created_at: 1, updated_at: 1 })) });
  });
  await page.evaluate(([id, t]) => {
    localStorage.setItem("hearth.albumAdds", JSON.stringify({ [`dz:${id}`]: ["i0", "i1"], [String(id)]: ["i0", "i1"] }));
    const by = { [t[0].deezer_id]: "i0", [t[1].deezer_id]: "i1" };
    localStorage.setItem("hearth.albumAddsByTrack", JSON.stringify({ [`dz:${id}`]: by, [String(id)]: by }));
  }, [ID, two]);
  await page.reload();
  await page.waitForSelector("nav button");
  await open();
  await page.locator("[data-again-all]").waitFor();
  const b = await more.boundingBox();
  ok("«⋯» has not moved", Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1, [a, b].map((r) => [r.x, r.y]));
  ok("«искать снова» on each lost track, without hovering", (await page.locator("button", { hasText: /^искать снова$/ }).count()) === 2);
  await page.screenshot({ path: path.join(out, "album.png") });
  await page.locator("[data-again-all]").click();
  await page.waitForTimeout(600);
  ok("«Искать снова» asks for the two lost ones only", posted.length === 2 && posted.every((p) => two.some((t) => String(t.deezer_id) === p.deezer_id)), posted.map((p) => p.query));
} finally {
  await app.close();
}
