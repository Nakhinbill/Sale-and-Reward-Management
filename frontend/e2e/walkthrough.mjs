// Three-session browser walkthrough against the LOCAL stack (isolated DB + MOCK Supabase Auth).
// Organizer (desktop, admin page) + employee A (360px, sales page) + employee B (360px, leaderboard,
// reduced motion). Saves screenshots to docs/screenshots/. Usage: node e2e/walkthrough.mjs
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const BASE = process.env.WEB_URL ?? "http://127.0.0.1:5173";
const SHOTS = resolve(root, "docs/screenshots");
mkdirSync(SHOTS, { recursive: true });
const { users, password } = JSON.parse(readFileSync(resolve(root, "dev/fictional_users.json"), "utf8"));
const U = Object.fromEntries(users.map((u) => [u.key, u]));

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = (page, name) => page.screenshot({ path: resolve(SHOTS, `${name}.png`), fullPage: false });

const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? "msedge", headless: process.env.HEADED ? false : true });
const phone = { viewport: { width: 360, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: "th-TH" };
const desktop = { viewport: { width: 1280, height: 860 }, locale: "th-TH" };

async function open(key, opts, hash = "") {
  const ctx = await browser.newContext(opts);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.log(`[${key}] pageerror`, e.message));
  await page.goto(`${BASE}/${hash}`);
  await page.fill("#email", U[key].email);
  await page.fill("#password", password);
  await page.click("button:has-text('เข้าสู่ระบบ')");
  await page.waitForSelector(".topbar");
  await sleep(1500);
  // A new browser has not dismissed earlier saved draws, so they pop up once (missed-draw behaviour).
  while (await page.isVisible(".overlay")) await page.click(".overlay-close");
  return { ctx, page };
}

async function saleVia(page, amount) {
  await page.fill("#amount", amount);
  await page.click("button:has-text('บันทึกยอดขาย')");
  await page.waitForSelector(`.receipt-title`);
}

try {
  // ------------------------------------------------------------------ organizer sets up the campaign
  const org = await open("organizer", desktop, "#/admin");
  await org.page.waitForSelector("#ctitle");
  await org.page.fill("#ctitle", "เดินระบบ 3 เครื่อง (ข้อมูลสมมติ)");
  await org.page.click("button:has-text('สร้าง')");
  await org.page.waitForSelector("#uid");
  for (const key of ["emp_a", "emp_b", "emp_c"]) {
    await org.page.fill("#uid", U[key].id);
    await org.page.fill("#dname", U[key].name);
    await org.page.fill("#team", U[key].team);
    await org.page.click("button:has-text('เพิ่ม / แก้ไขรายชื่อ')");
    await org.page.waitForSelector(`.field-ok:has-text('${U[key].name}')`);
  }
  await org.page.fill("#uid", "11111111-2222-4333-8444-555555555555");
  await org.page.fill("#dname", "ไม่มีบัญชี");
  await org.page.fill("#team", "X");
  await org.page.click("button:has-text('เพิ่ม / แก้ไขรายชื่อ')");
  const unknownMsg = await org.page.textContent(".field-error");
  check("roster rejects an Auth UUID that does not exist", /ไม่พบบัญชี/.test(unknownMsg ?? ""), unknownMsg);
  await org.page.fill("#uid", "");
  check("draw panel: no one qualifies yet, spin disabled", await org.page.isDisabled(".spin-btn"));

  // ------------------------------------------------------------------ employee A: sales, exact tickets, retries
  const a = await open("emp_a", phone);
  await a.page.waitForSelector("#amount");
  check("employee A: the single open campaign is selected automatically", await a.page.isVisible("#amount"));
  await saleVia(a.page, "20000");
  await a.page.waitForSelector(".stub-count");
  await sleep(600);
  check("20,000 -> 0 tickets", (await a.page.textContent(".stub-count")) === "0");

  // ambiguous response: request reaches the server, the browser sees a dropped connection
  let dropped = 0;
  await a.page.route("**/api/campaigns/*/sales", async (route) => {
    if (route.request().method() === "POST" && dropped === 0) {
      dropped++;
      await route.fetch();
      return route.abort("connectionreset");
    }
    return route.continue();
  });
  await a.page.fill("#amount", "23000");
  await a.page.click("button:has-text('บันทึกยอดขาย')");
  await a.page.waitForSelector("text=ยังไม่ทราบว่าบันทึกสำเร็จหรือไม่");
  await shot(a.page, "phone-sales-ambiguous");
  await a.page.click("button:has-text('ส่งรายการเดิมอีกครั้ง')");
  await a.page.waitForSelector(".receipt-title:has-text('23,000')");
  await a.page.waitForSelector(".celebrate");
  check("ticket increase celebrated (+2)", (await a.page.textContent(".celebrate-toast")).includes("+2"));
  await shot(a.page, "phone-sales-celebrate");
  await a.page.waitForSelector(".celebrate", { state: "detached", timeout: 6000 });
  await a.page.waitForFunction(() => document.querySelector(".stub-count")?.textContent === "2");
  check("20,000 + 23,000 = ฿43,000 and 2 tickets after a retried ambiguous save",
    (await a.page.textContent(".hero-number")) === "฿43,000", await a.page.textContent(".ticket-next"));
  await a.page.unroute("**/api/campaigns/*/sales");

  // ambiguous again, then reload: the stored request id is checked, not duplicated
  dropped = 0;
  await a.page.route("**/api/campaigns/*/sales", async (route) => {
    if (route.request().method() === "POST" && dropped === 0) {
      dropped++;
      await route.fetch();
      return route.abort("connectionreset");
    }
    return route.continue();
  });
  await a.page.fill("#amount", "1000");
  await a.page.click("button:has-text('บันทึกยอดขาย')");
  await a.page.waitForSelector("text=ยังไม่ทราบว่าบันทึกสำเร็จหรือไม่");
  await a.page.unroute("**/api/campaigns/*/sales");
  await a.page.reload();
  await a.page.waitForSelector(".receipt-title:has-text('1,000')");
  await a.page.waitForFunction(() => document.querySelector(".hero-number")?.textContent === "฿44,000");
  check("reload after ambiguous save resolves to the saved receipt (no duplicate)", true, "total ฿44,000");
  check("amount field is empty once the pending sale resolved", (await a.page.inputValue("#amount")) === "");
  await a.page.goto(`${BASE}/#/receipts`);
  await a.page.waitForSelector(".receipt-list li");
  const receiptCount = await a.page.locator(".receipt-list li").count();
  check("employee A has exactly 3 receipts", receiptCount === 3, `${receiptCount}`);
  await shot(a.page, "phone-receipts");
  await a.page.goto(`${BASE}/#/sales`);
  await a.page.waitForSelector("#amount");
  await shot(a.page, "phone-sales");

  // ------------------------------------------------------------------ employee B (reduced motion) + C
  const b = await open("emp_b", { ...phone, reducedMotion: "reduce" });
  await saleVia(b.page, "24999.99");
  await sleep(700);
  check("24,999.99 -> 0 tickets", (await b.page.textContent(".stub-count")) === "0");
  await saleVia(b.page, "18000.01");
  await b.page.waitForFunction(() => document.querySelector(".stub-count")?.textContent === "2");
  check("24,999.99 + 18,000.01 = ฿43,000 -> 2 tickets", (await b.page.textContent(".hero-number")) === "฿43,000");
  const c = await open("emp_c", phone);
  await saleVia(c.page, "25000");
  await c.ctx.close();

  await b.page.goto(`${BASE}/#/board`);
  await b.page.waitForSelector("tr.is-me");
  const ranks = await b.page.locator(".board tbody tr .rank").allTextContents();
  check("leaderboard ranks", ranks.join(",") === "1,2,3", ranks.join(","));
  check("top two highlighted and own row marked",
    (await b.page.locator("tr.top").count()) === 2 && (await b.page.locator("tr.is-me .me-tag").count()) === 1);
  await shot(b.page, "phone-leaderboard");

  // A leaves an unsent amount in the field
  await a.page.fill("#amount", "5000");

  // ------------------------------------------------------------------ organizer: first spin
  await org.page.reload();
  await org.page.waitForSelector(".spin-btn:not([disabled])");
  const eligibleRows = await org.page.locator(".draw-panel .board tbody tr").count();
  check("organizer sees 3 eligible people before the first spin", eligibleRows === 3);
  check("organizer sees the sales-close warning", await org.page.isVisible("text=ปิดรับยอดขายทันที"));
  await shot(org.page, "desktop-admin-before-spin");
  await org.page.click(".spin-btn");
  await org.page.waitForSelector(".confirm");
  await shot(org.page, "desktop-admin-confirm");
  const spinStart = Date.now();
  await org.page.click(".confirm button:has-text('หมุนวงล้อ')");
  await org.page.waitForSelector(".overlay");
  const drawId = await org.page.getAttribute(".overlay", "data-draw-id");

  await a.page.waitForSelector(`.overlay[data-draw-id="${drawId}"]`, { timeout: 6000 });
  await b.page.waitForSelector(`.overlay[data-draw-id="${drawId}"]`, { timeout: 6000 });
  check("both employees received the same saved draw while spinning", true, `${Date.now() - spinStart} ms after click`);
  await shot(a.page, "phone-overlay-spinning");
  await shot(b.page, "phone-overlay-reduced-motion-spinning");
  // refresh during the animation: the wheel resumes from server time
  await a.page.reload();
  await a.page.waitForSelector(`.overlay[data-draw-id="${drawId}"]`);
  const midSpin = await a.page.isVisible(".spinning-text");
  check("refresh during animation resumes the same spin", midSpin, `${Date.now() - spinStart} ms after click`);

  const winners = [];
  for (const p of [org.page, a.page, b.page]) {
    await p.waitForSelector(".overlay[data-winner-id]", { timeout: 9000 });
    winners.push(await p.getAttribute(".overlay", "data-winner-id"));
  }
  const winnerName = await org.page.textContent(".winner-name");
  check("organizer and both employees show the same winner", new Set(winners).size === 1, winnerName);
  await shot(a.page, "phone-overlay-winner");
  await shot(org.page, "desktop-overlay-winner");
  await org.page.click(".overlay-close");

  // A: input preserved, sales closed explained, overlay dismissal remembered
  await a.page.click(".overlay-close");
  check("employee A's unsent amount is preserved", (await a.page.inputValue("#amount")) === "5000");
  check("sales-closed explanation shown", await a.page.isVisible(".banner-closed"));
  check("save disabled after freeze", await a.page.isDisabled("button:has-text('บันทึกยอดขาย')"));
  await shot(a.page, "phone-sales-closed");
  await a.page.reload();
  await a.page.waitForSelector("#amount");
  await sleep(3000);
  check("dismissed draw does not pop up again after reload", !(await a.page.isVisible(".overlay")));
  await b.page.click(".overlay-close");

  // ------------------------------------------------------------------ prize 2 while A is offline
  await a.ctx.setOffline(true);
  await org.page.waitForSelector(".spin-btn:not([disabled])", { timeout: 10000 });
  await org.page.click(".spin-btn");
  await org.page.waitForSelector(".overlay[data-winner-id]", { timeout: 10000 });
  const winner2 = await org.page.getAttribute(".overlay", "data-winner-id");
  const draw2 = await org.page.getAttribute(".overlay", "data-draw-id");
  check("prize 2 winner differs from prize 1 winner", winner2 !== winners[0]);
  await sleep(1500);
  await a.ctx.setOffline(false);
  await a.page.evaluate(() => window.dispatchEvent(new Event("online")));
  await a.page.waitForSelector(`.overlay[data-draw-id="${draw2}"][data-winner-id="${winner2}"]`, { timeout: 6000 });
  check("reconnect after reveal shows the saved winner immediately", !(await a.page.isVisible(".spinning-text")));
  await shot(a.page, "phone-overlay-after-reconnect");
  await org.page.click(".overlay-close");
  const finalState = await org.page.textContent(".draw-panel .notice");
  check("organizer sees why no third prize is drawn", /ไม่ปลดล็อก|ทุกคนได้รับรางวัล/.test(finalState ?? ""), finalState);
  check("spin disabled after the last possible prize", await org.page.isDisabled(".spin-btn"));
  await shot(org.page, "desktop-admin-after-draws");

  await a.page.click(".overlay-close");
  await a.page.goto(`${BASE}/#/results`);
  await a.page.waitForSelector(".results li");
  check("result history lists both prizes", (await a.page.locator(".results li").count()) === 2);
  await shot(a.page, "phone-results");

  // ------------------------------------------------------------------ outsider and desktop employee view
  const out = await open("outsider", phone);
  await out.page.waitForSelector(".uid-box");
  check("outsider sees no campaign and their own user id", (await out.page.textContent(".uid-box")) === U.outsider.id);
  await shot(out.page, "phone-outsider");
  const bd = await open("emp_b", desktop, "#/board");
  await bd.page.waitForSelector("tr.is-me");
  await sleep(500);
  await bd.page.keyboard.press("Escape");
  if (await bd.page.isVisible(".overlay")) await bd.page.click(".overlay-close");
  await shot(bd.page, "desktop-leaderboard");
} catch (e) {
  check("walkthrough completed without exceptions", false, String(e?.message ?? e).split("\n")[0]);
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
