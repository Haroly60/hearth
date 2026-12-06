// Настройки → «Обмен с друзьями»: the guide, opened, and a failed connection's text. HEARTH_DATA=<copy> node scripts/friendhowto.mjs <out>
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";

if (!process.env.HEARTH_DATA) throw new Error("set HEARTH_DATA to a copy");
const out = path.resolve(process.argv[2] ?? "friendhowto");
fs.mkdirSync(out, { recursive: true });
const electronBin = (await import("electron")).default;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hearth-fhowto-"));
const app = await electron.launch({ executablePath: electronBin, args: [`--user-data-dir=${profile}`, "--mute-audio", "."], env: { ...process.env, HEARTH_RENDERER_URL: "" } });
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("PAGE ERROR:", e.message));
// a Windows computer's path (a routed request has no window key, so the answer is made up whole)
const program = "C:\\Users\\user\\AppData\\Roaming\\uv\\python\\cpython-3.12-windows-x86_64-none\\python.exe";
await page.route("**/peers/status", (r) =>
  r.fulfill({
    headers: { "Access-Control-Allow-Origin": "*" },
    json: { role: "node", device_name: "pc", running: false, listening: false, listen_error: null, sync_port: 47801, addresses: [], program, hubs: [], devices: [], last_report: null },
  }),
);
await page.waitForFunction(() => !!window.__hearthNav, null, { timeout: 90_000 });
await page.waitForTimeout(2000);
await page.evaluate(() => window.__hearthNav.go({ page: "settings" }));
const h = page.locator("section", { has: page.locator("h2:text-is('Обмен с друзьями')") });
await h.scrollIntoViewIfNeeded();
if (!(await h.locator("button.relative").count())) await h.locator("button").first().click();
await h.locator("button.relative").first().click();
await h.locator("summary").click();
await page.waitForTimeout(800);
await h.locator("details").screenshot({ path: path.join(out, "howto.png") });
await h.locator("input[placeholder*='192.168']").fill("nobody.tail000000.ts.net:47801");
await h.locator("input[placeholder='код']").fill("ABCD-2345");
await h.locator("button:text-is('Подключить')").click();
await h.locator("text=не виден в твоём Tailscale").waitFor({ timeout: 20_000 });
console.log(await h.locator(".text-danger").last().innerText());
await app.close();
