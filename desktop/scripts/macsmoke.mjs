// The macOS installer as a user gets it, on GitHub's Mac (nobody here has one): the .dmg opens, the signature is whole, Core and
// ffmpeg start, a track is imported and really plays, the window draws.
// node scripts/macsmoke.mjs <file.dmg> <out dir>     (a throwaway data dir; ~1 min)
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

const [dmg, out] = process.argv.slice(2).map((p) => path.resolve(p));
fs.mkdirSync(out, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-mac-"));
const run = (cmd, args, env = {}) => execFileSync(cmd, args, { encoding: "utf8", env: { ...process.env, ...env } });
const ok = (name, good, more = "") => {
  console.log(good ? "ok  " : "FAIL", name, more);
  if (!good) process.exitCode = 1;
};

const mnt = path.join(tmp, "mnt");
run("hdiutil", ["attach", dmg, "-mountpoint", mnt, "-nobrowse", "-readonly"]);
const bundle = path.join(tmp, "Hearth.app");
run("ditto", [path.join(mnt, "Hearth.app"), bundle]);
ok("«Программы» is next to the app in the .dmg", fs.existsSync(path.join(mnt, "Applications")));
run("hdiutil", ["detach", mnt]);
run("codesign", ["--verify", "--deep", "--strict", bundle]);
ok("the signature is whole", true);

const res = path.join(bundle, "Contents", "Resources");
const bin = path.join(res, "bin");
for (const t of ["ffmpeg", "ffprobe", "fpcalc"]) {
  const foreign = run("otool", ["-L", path.join(bin, t)]).split("\n").slice(1).filter((l) => l.trim() && !/^\s+(\/usr\/lib|\/System)\//.test(l) && !l.trim().endsWith(":"));
  ok(`${t} needs nothing but the system`, !foreign.length, foreign.join(" "));
}
const music = path.join(tmp, "music");
fs.mkdirSync(music);
run(path.join(bin, "ffmpeg"), ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=330:duration=60", "-metadata", "title=Проверка", "-metadata", "artist=Hearth", "-metadata", "album=Mac", path.join(music, "a.flac")]);
ok("fpcalc reads it", /FINGERPRINT=/.test(run(path.join(bin, "fpcalc"), [path.join(music, "a.flac")])));
const env = { HEARTH_DATA: path.join(tmp, "data"), HEARTH_BIN: bin, PATH: "/usr/bin:/bin" };
run(path.join(res, "core", "hearth-core"), ["library", "import", music, "--no-match"], env);

const app = await electron.launch({ executablePath: path.join(bundle, "Contents", "MacOS", "Hearth"), args: [`--user-data-dir=${path.join(tmp, "profile")}`, "--mute-audio"], env: { ...process.env, ...env }, timeout: 90_000 });
try {
  const page = await app.firstWindow({ timeout: 90_000 });
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (e) => ok("no page errors", false, e.message));
  await page.waitForSelector("nav button", { timeout: 90_000 });
  await page.evaluate(() => window.__hearthNav.go({ page: "library" }));
  const row = page.locator(".track-row").first();
  await row.waitFor();
  // the row is there before its text is (2026-12-23: a good arm64 build failed on this)
  await row.filter({ hasText: "Проверка" }).waitFor().then(() => ok("the track is in the library", true), async () => ok("the track is in the library", false, await row.innerText()));
  await row.hover();
  await row.locator('button[title="Играть"]').first().click();
  await page.waitForFunction(() => window.__hearthPlayer().positionMs > 2000, null, { timeout: 30_000 }).then(() => ok("it plays", true), async () => ok("it plays", false, JSON.stringify(await page.evaluate(() => window.__hearthPlayer()))));
  await page.screenshot({ path: path.join(out, "library.png") });
  await page.evaluate(() => window.__hearthNav.go({ page: "home" }));
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(out, "home.png") });
  await page.evaluate(() => window.__hearthNav.go({ page: "settings" }));
  await page.waitForTimeout(1000);
  await page.screenshot({ path: path.join(out, "settings.png") });
  const up = await page.evaluate(() => window.hearth.updates.check());
  ok("updates are looked for, by hand on a Mac", up.manual && ["none", "available"].includes(up.status), JSON.stringify(up));
} finally {
  await app.close();
}
