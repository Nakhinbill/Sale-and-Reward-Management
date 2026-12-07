// Screenshots of the seeded rehearsal campaign (read-only: signs in and looks, never spins or sells).
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const BASE = process.env.WEB_URL ?? "http://127.0.0.1:5173";
const { users, password } = JSON.parse(readFileSync(resolve(root, "dev/fictional_users.json"), "utf8"));
const U = Object.fromEntries(users.map((u) => [u.key, u]));
const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? "msedge" });
async function look(key, opts, hash, name, sel) {
  const page = await (await browser.newContext({ locale: "th-TH", ...opts })).newPage();
  await page.goto(`${BASE}/${hash}`);
  await page.fill("#email", U[key].email); await page.fill("#password", password);
  await page.click("button:has-text('เข้าสู่ระบบ')");
  await page.waitForSelector(sel);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: resolve(root, `docs/screenshots/${name}.png`) });
  console.log(name, "->", await page.textContent(".topbar"));
}
await look("organizer", { viewport: { width: 1280, height: 860 } }, "#/admin", "desktop-rehearsal-admin", ".spin-btn:not([disabled])");
await look("emp_b", { viewport: { width: 360, height: 780 }, deviceScaleFactor: 2, isMobile: true }, "", "phone-rehearsal-sales", ".stub-count");
await browser.close();
