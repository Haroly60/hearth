// ffmpeg, ffprobe and fpcalc for the installed app (desktop/vendor/bin → resources/bin; Core finds them through
// HEARTH_BIN). LGPL builds of ffmpeg (BtbN; on a Mac nobody
// publishes one, so it is built from the official source, ≈ 5 min: build-ffmpeg-mac.sh) and Chromaprint's fpcalc. Already there: skipped.
// Usage: node scripts/fetch-tools.mjs   (on the platform the installer is built for)
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(desktop, "vendor", "bin");
const win = process.platform === "win32";
const mac = process.platform === "darwin";
const exe = win ? ".exe" : "";
// one build, with its checksum (2026-12-25: «latest» was taken away in the middle of a release). A month's last build is kept there for
// about two years. A newer one: https://github.com/BtbN/FFmpeg-Builds/releases, then audio/test.py says whether the joins are still exact
const BTBN = "https://github.com/BtbN/FFmpeg-Builds/releases/download/autobuild-2026-10-31-12-59/ffmpeg-n8.1.3-27-g8dca1586f4";
const FFMPEG = win ? `${BTBN}-win64-lgpl-8.1.zip` : `${BTBN}-linux64-lgpl-8.1.tar.xz`;
const FFMPEG_SHA = win ? "d4c2a42673917b4a97104a3e9f082729a9730796b98664e37c0b7eba6c6c613d" : "a64f3171e6ad1f7d358d28890a907ee478c331d1177ec696a93418f79ac3f1f3";
const FPCALC = win
  ? "https://github.com/acoustid/chromaprint/releases/download/v1.6.2/chromaprint-fpcalc-1.6.2-windows-x86_64.zip"
  : `https://github.com/acoustid/chromaprint/releases/download/v1.6.2/chromaprint-fpcalc-1.6.2-${mac ? "macos-universal" : "linux-x86_64"}.tar.gz`;

fs.mkdirSync(out, { recursive: true });
const want = ["ffmpeg", "ffprobe", "fpcalc"].filter((n) => !fs.existsSync(path.join(out, n + exe)));
if (!want.length) {
  console.log("tools: already there");
  process.exit(0);
}

async function fetchTo(url, file, sha) {
  const r = await fetch(url, { redirect: "follow" });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  const data = Buffer.from(await r.arrayBuffer());
  const got = createHash("sha256").update(data).digest("hex");
  if (sha && got !== sha) throw new Error(`${url}: sha256 ${got}, expected ${sha}`);
  fs.writeFileSync(file, data);
}

/** every file named `names` anywhere in the archive → out/ */
function pick(dir, names) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) pick(p, names);
    else if (names.includes(e.name)) {
      fs.copyFileSync(p, path.join(out, e.name));
      if (!win) fs.chmodSync(path.join(out, e.name), 0o755);
      console.log("tools:", e.name);
    }
  }
}

if (mac && want.some((n) => n !== "fpcalc")) execFileSync("bash", [path.join(desktop, "scripts", "build-ffmpeg-mac.sh"), out], { stdio: "inherit" });

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-tools-"));
try {
  for (const [url, names] of [
    ...(mac ? [] : [[FFMPEG, ["ffmpeg" + exe, "ffprobe" + exe]]]),
    [FPCALC, ["fpcalc" + exe]],
  ]) {
    if (!names.some((n) => want.includes(n.replace(/\.exe$/, "")))) continue;
    const arc = path.join(tmp, path.basename(url));
    const dir = fs.mkdtempSync(path.join(tmp, "x-"));
    await fetchTo(url, arc, url === FFMPEG ? FFMPEG_SHA : undefined);
    // Windows' own bsdtar reads .zip (Git Bash's GNU tar, first in PATH on CI, does not)
    const tar = win ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
    execFileSync(tar, ["-xf", arc, "-C", dir]);
    pick(dir, names);
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
for (const n of ["ffmpeg", "ffprobe", "fpcalc"]) if (!fs.existsSync(path.join(out, n + exe))) throw new Error(`tools: ${n} missing`);
