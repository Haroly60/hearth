// The end of the queue, live: one track → a release that is not in the library → a wave by an artist; an update of an
// existing user keeps their interface. HEARTH_DATA=<COPY of the data dir> node scripts/upnextcheck.mjs <out>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const out = path.resolve(process.argv[2] ?? "upnext-shots");
fs.mkdirSync(out, { recursive: true });
if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy of the data dir");
// an existing user: the settings of 1.0.1, with one change in «Расположение»
const old = { "hearth.layout.v1": JSON.stringify({ zones: { home: [{ id: "recent" }, { id: "flow", opts: { view: "card" } }] }, known: { home: ["greeting", "search", "flow", "recent", "new-releases", "top-artists", "added-albums"] } }) };
fs.writeFileSync(path.join(process.env.HEARTH_DATA, "ui-state.json"), JSON.stringify({ savedAt: Date.now(), items: old }));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-upnext-"));
const app = await electron.launch({ executablePath: (await import("electron")).default, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "" } });
const ok = (name, good, more = "") => {
  console.log(good ? "ok  " : "FAIL", name, more);
  if (!good) process.exitCode = 1;
};
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (e) => ok("no page errors", false, e.message));
  await page.route("**/play_events", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  const menu = page.locator("div.fixed.z-50.min-w-56");
  const item = (t) => menu.locator("button", { hasText: t });
  const player = () => page.evaluate(() => window.__hearthPlayer());
  const until = async (fn, ms) => {
    for (const end = Date.now() + ms; Date.now() < end; await page.waitForTimeout(150)) if (await fn()) return true;
    return false;
  };
  await page.waitForSelector("nav button", { timeout: 60_000 });
  await page.waitForTimeout(2000);
  const ls = await page.evaluate(() => ({ ...localStorage }));
  const looks = JSON.parse(ls["hearth.looks.v1"] ?? "[]");
  ok("an existing user keeps their interface", looks.length === 1 && looks[0].name === "Мой интерфейс" && ls["hearth.look.active"] === looks[0].id);
  ok("their home is as it was", (await page.locator("nav button").count()) >= 6 && (await page.getByText("Недавно играло").count()) > 0 && (await page.getByText("Новые релизы").count()) === 0);
  await page.screenshot({ path: path.join(out, "1-existing.png") });
  const core = await page.evaluate(() => window.hearth.coreUrl);
  const get = (p) => page.evaluate((u) => fetch(u).then((r) => r.json()), core + p);
  const tracks = await get("/library/tracks");
  const per = Map.groupBy(tracks.filter((t) => t.album_id), (t) => t.album_id);
  const [albumId] = [...per].find(([, l]) => l.length === 1 && l[0].duration_ms > 90_000);
  const [artist] = [...Map.groupBy(tracks, (t) => t.artists[0])].sort((a, b) => b[1].length - a[1].length)[0];
  await page.evaluate((id) => window.__hearthNav.go({ page: "album", id }), albumId);
  await page.locator("h1").first().click({ button: "right" });
  await item("Играть сейчас").click();
  ok("one track plays", await until(async () => (await player()).playing && (await player()).queue === 1, 20_000));
  // nothing put after it: the wave that will start by itself says so
  if (!(await page.locator("aside", { hasText: "Очередь" }).count())) await page.locator("button[title='Очередь (Q)']").click();
  await page.waitForTimeout(600);
  ok("the wave that starts by itself is shown", (await page.locator("[data-auto-wave]").count()) === 1);
  await page.locator("aside", { hasText: "Очередь" }).first().screenshot({ path: path.join(out, "0-auto.png") });
  // a single of the new releases, then the wave
  const rel = (await get("/releases/new").catch(() => null)) ?? {};
  const list = Array.isArray(rel) ? rel : (rel.items ?? []);
  const single = list.find((a) => a.source !== "soundcloud" && (a.nb_tracks === 1 || a.record_type === "single"));
  console.log("release:", single?.title, "—", single?.artist);
  await page.evaluate((a) => window.__hearthNav.go({ page: "dzalbum", id: a.deezer_id, title: a.title }), single);
  await page.locator("h1").first().waitFor();
  await page.locator("button[title^='Ещё: играть следующим']").click();
  await item("В конец очереди").click();
  await page.evaluate((name) => window.__hearthNav.go({ page: "artist", name }), artist);
  await page.locator("h1", { hasText: artist }).click({ button: "right" });
  await item("Поток по исполнителю").hover();
  await item("В конец очереди").last().click();
  const left = async () => (await page.waitForTimeout(400), page.evaluate(() => JSON.parse(localStorage.getItem("hearth.upnext") ?? "[]").map((x) => x.kind).join()));
  ok("both stand after the queue", (await left()) === "release,wave", await left());
  const toEnd = () => page.evaluate(() => window.__hearthSeek(window.__hearthPlayer().durationMs - 6000));
  await toEnd();
  let t0 = Date.now();
  ok("the release follows", await until(async () => (await player()).ctx?.source === "listen", 90_000), `${JSON.stringify((await player()).ctx)} ${Math.round((Date.now() - t0) / 1000)} s`);
  ok("the wave still waits or has joined", (await left()) === "wave" || (await player()).ctx?.source === "wave", await left());
  ok("the wave joins it", await until(async () => (await player()).ctx?.source === "wave" && (await player()).queue > 1, 60_000), JSON.stringify(await player()));
  const before = (await player()).title;
  await page.waitForTimeout(1500);
  await toEnd();
  t0 = Date.now();
  ok("and plays on by itself", await until(async () => (await player()).index > 0 && (await player()).playing && (await player()).title !== before, 60_000), `${(await player()).title} ${Math.round((Date.now() - t0) / 1000)} s`);
  await page.screenshot({ path: path.join(out, "2-end.png") });
  // «Играть следующим»: the release comes right after this track, then the album goes on
  const [longId] = [...per].find(([id, l]) => id !== albumId && l.length >= 3 && l.every((x) => x.duration_ms > 60_000));
  await page.evaluate((id) => window.__hearthNav.go({ page: "album", id }), longId);
  await page.waitForTimeout(600);
  await page.locator("h1").first().click({ button: "right" });
  await item("Играть сейчас").click();
  ok("an album plays", await until(async () => (await player()).playing && (await player()).ctx?.id === longId && (await player()).durationMs > 0, 20_000));
  const size = (await player()).queue;
  await page.evaluate((a) => window.__hearthNav.go({ page: "dzalbum", id: a.deezer_id, title: a.title }), single);
  await page.locator("button[title^='Ещё: играть следующим']").click();
  await item("Играть следующим").click();
  ok("the rest of the album waits after it", (await left()) === "release,list", await left());
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(out, "3-next.png") });
  await toEnd();
  t0 = Date.now();
  ok("the release is next", await until(async () => (await player()).ctx?.source === "listen" && (await player()).playing && (await player()).durationMs > 0, 60_000), `${Math.round((Date.now() - t0) / 1000)} s`);
  await page.waitForTimeout(1500);
  await toEnd();
  ok("then the album goes on", await until(async () => (await player()).ctx?.id === longId && (await player()).playing, 30_000), JSON.stringify([size, (await player()).queue, await left()]));
  // «Играть следующим» in a wave (owner 2026-12-21): an artist plays as the artist, an album put next after it plays
  // before it, then the wave goes on as a wave
  const byArtist = [...Map.groupBy(tracks.filter((x) => x.duration_ms > 60_000), (x) => x.artists[0])].find(([, l]) => l.length === 2)?.[0];
  const [twoId] = [...per].find(([, l]) => l.length === 2 && l.every((x) => x.duration_ms > 60_000) && !l.some((x) => x.artists.includes(byArtist)));
  console.log("artist:", byArtist, "album:", twoId);
  await page.evaluate(() => window.__hearthNav.go({ page: "home" }));
  // the library only: its files are here, a seek to the end is the end at once
  await page.locator("[data-home-novelty] input").focus();
  await page.keyboard.press("Home");
  await page.waitForTimeout(300);
  await page.locator("[data-flow-card] .font-display").click();
  ok("the wave plays", await until(async () => (await player()).ctx?.source === "wave" && (await player()).playing && (await player()).queue > 2 && (await player()).positionMs > 1500, 60_000));
  const wave = (await player()).ctx;
  await page.evaluate((name) => window.__hearthNav.go({ page: "artist", name }), byArtist);
  await page.locator("h1", { hasText: byArtist }).click({ button: "right" });
  await item("Играть следующим").first().click();
  const kinds = async () => (await page.waitForTimeout(300), page.evaluate(() => JSON.parse(localStorage.getItem("hearth.upnext") ?? "[]").map((x) => (x.kind === "list" ? x.ctx.source : x.kind)).join()));
  ok("the artist waits as itself, the wave after it", (await kinds()) === "artist,wave", await kinds());
  await page.evaluate((id) => window.__hearthNav.go({ page: "album", id }), twoId);
  await page.waitForTimeout(600);
  await page.locator("h1").first().click({ button: "right" });
  await page.waitForTimeout(600);
  // only part of it may be here: this step is about the library album
  if (await page.locator("[data-album-part]").count()) await page.locator("[data-album-part] button", { hasText: "Скачанное" }).click();
  await item("Играть следующим").first().click();
  ok("an album put next stands before it, one wave", (await kinds()) === "album,artist,wave", await kinds());
  await page.screenshot({ path: path.join(out, "4-wave-next.png") });
  // to the end of each track until `src` plays (how many tracks each has does not matter)
  const reach = async (src, name) => {
    t0 = Date.now();
    for (let n = 0; n < 6 && (await player()).ctx?.source !== src; n++) {
      const was = (await player()).title;
      await toEnd();
      await until(async () => (await player()).title !== was && (await player()).durationMs > 0, 30_000);
      await page.waitForTimeout(1500);
    }
    const p = await player();
    ok(name, p.ctx?.source === src && p.playing, `${JSON.stringify(p.ctx)} ${await kinds()} ${Math.round((Date.now() - t0) / 1000)} s`);
  };
  await reach("album", "the album plays as the album");
  await reach("artist", "then the artist, as the artist");
  await page.screenshot({ path: path.join(out, "5-artist.png") });
  await reach("wave", "then the wave goes on");
  ok("the same wave", (await player()).ctx?.id === wave?.id, JSON.stringify([wave, (await player()).ctx]));
  // and it is still endless: three more tracks, the wave brings its portions again
  for (let n = 0; n < 3; n++) {
    const was = (await player()).title;
    await toEnd();
    await until(async () => (await player()).title !== was && (await player()).playing, 60_000);
    await page.waitForTimeout(1500);
  }
  ok("the wave goes on by itself", (await player()).ctx?.source === "wave" && (await player()).playing && (await player()).queue - (await player()).index > 1, JSON.stringify(await player()));
  // the queue (owner 2026-12-21): no «далее», no «После очереди»; a wave at its end: four covers, «без конца»
  await page.evaluate((name) => window.__hearthNav.go({ page: "artist", name }), byArtist);
  await page.locator("h1", { hasText: byArtist }).click({ button: "right" });
  await item("Играть следующим").first().click();
  if (!(await page.locator("aside", { hasText: "Очередь" }).count())) await page.locator("button[title='Очередь (Q)']").click();
  await page.waitForTimeout(800);
  const panel = await page.locator("aside", { hasText: "Очередь" }).first().innerText();
  ok("no «далее», no «После очереди»", !/далее|После очереди/.test(panel), panel.split("\n").slice(0, 3).join(" | "));
  ok("the wave in the queue: four covers, endless", (await page.locator("[data-upnext] .grid-cols-2 img").count()) === 4 && panel.includes("без конца"));
  await page.screenshot({ path: path.join(out, "6-queue.png") });
  // an album that is only partly in the library: the whole one by default, the downloaded part by the switch
  const albums = await get("/library/albums");
  let part = null;
  for (const a of albums.slice(0, 80)) {
    const have = per.get(a.id)?.length ?? 0;
    const r = have ? await get(`/library/albums/${a.id}/deezer`).catch(() => null) : null;
    if (r && r.nb_tracks > have + 2) {
      part = { ...a, have, total: r.nb_tracks };
      break;
    }
  }
  console.log("part:", part?.title, part?.have, "of", part?.total);
  await page.evaluate((id) => window.__hearthNav.go({ page: "album", id }), part.id);
  await page.waitForTimeout(800);
  await page.locator("h1").first().click({ button: "right" });
  await page.locator("[data-album-part]").waitFor();
  await page.screenshot({ path: path.join(out, "7-album-menu.png") });
  ok("the switch: whole is on", (await page.locator("[data-album-part] [aria-checked=true]").innerText()).startsWith("Весь альбом"));
  await item("В конец очереди").click();
  ok("the whole album goes after the queue", (await kinds()).endsWith("release,wave") || (await kinds()).includes("release"), await kinds());
  ok("and says so in the queue", (await page.locator("[data-upnext]").innerText()).includes("Альбом целиком"));
  const q0 = (await player()).queue;
  await page.locator("h1").first().click({ button: "right" });
  await page.locator("[data-album-part] button", { hasText: "Скачанное" }).click();
  await item("В конец очереди").click();
  await page.waitForTimeout(500);
  const q1 = (await player()).queue;
  ok("or only the downloaded tracks, before the wave", (await kinds()) === "artist,release,album,wave" && q1 === q0, `${q0} → ${q1}, ${await kinds()}`);
  await page.locator("aside", { hasText: "Очередь" }).first().screenshot({ path: path.join(out, "8-queue-end.png") });
  // the whole of it, now: the downloaded tracks play at once, the rest is fetched meanwhile (owner 2026-12-21)
  await page.locator("h1").first().click({ button: "right" });
  await item("Играть сейчас").click();
  t0 = Date.now();
  const mine = new Set(per.get(part.id).map((x) => x.title));
  ok("a downloaded track plays at once", await until(async () => (await player()).ctx?.source === "listen" && (await player()).playing && (await player()).positionMs > 300, 20_000), `${(await player()).title} ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  ok("it is one of the album's own", mine.has((await player()).title), `${(await player()).title} / ${[...mine].join(", ")}`);
  for (let n = 0; n < 2 && mine.has((await player()).title); n++) {
    const was = (await player()).title;
    await toEnd();
    await until(async () => (await player()).title !== was && (await player()).positionMs > 300, 60_000);
  }
  ok("then the others come", await until(async () => (await player()).ctx?.source === "listen" && (await player()).playing && !mine.has((await player()).title), 90_000), `${(await player()).title} ${Math.round((Date.now() - t0) / 1000)} s`);
  await page.screenshot({ path: path.join(out, "9-rest.png") });
} finally {
  await app.close();
}
