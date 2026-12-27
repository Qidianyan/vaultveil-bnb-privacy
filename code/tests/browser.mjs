import { walletFlow } from "./wallet.mjs";
import { app } from "../scripts/serve.mjs";
import { chromium } from "playwright";
import assert from "node:assert/strict";
await new Promise((resolve) => app.listen(0, "localhost", resolve));
const base = "http://localhost:" + app.address().port;
let browser;
try {
  browser = await chromium
    .launch({ headless: true })
    .catch(() => chromium.launch({ channel: "chrome", headless: true }));
  const p = await browser.newPage();
  const errors = [];
  // Record only the failing service and status, never request bodies or URLs.
  p.on("response", (r) => {
    if (r.status() >= 400)
      console.log("Browser HTTP", r.status(), new URL(r.url()).hostname);
  });
  p.on("requestfailed", (r) => {
    if (r.url().startsWith("https://"))
      console.log("Browser request failed", new URL(r.url()).hostname);
  });
  p.on("pageerror", (e) => errors.push(e.name));
  p.on("console", (msg) => {
    if (["warning", "error"].includes(msg.type()))
      errors.push(msg.type() + " · " + msg.text().split(":")[0].slice(0, 60));
  });
  p.setDefaultTimeout(20000);
  const status = p.locator("#notice");
  const idle = () =>
    p.waitForFunction(
      () => document.querySelector("#notice")?.dataset.state !== "wait",
    );
  const click = async (name) => {
    await p.getByRole("button", { name, exact: true }).click();
    await idle();
  };
  const match = async (re) => assert.match(await status.textContent(), re);
  const fill = async (...values) => {
    for (const [i, x] of values.entries())
      await p.locator("form input").nth(i).fill(x);
  };
  await p.goto(base);
  assert.equal((await p.request.get(base + "/api/quote")).status(), 400);
  assert.equal((await p.request.get(base + "/.env")).status(), 404);
  await idle();
  await match(/Local EVM/);
  await p.evaluate(() => document.fonts.ready);
  for (const width of [1440, 1280, 1024, 820, 768, 430, 390, 360]) {
    await p.setViewportSize({ width, height: 930 });
    assert.equal(
      await p.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    if (process.env.CAPTURES && (width === 1440 || width === 390))
      await p.screenshot({
        path: process.env.CAPTURES + "/vault-" + width + ".png",
        fullPage: true,
      });
  }
  console.log("8 viewport widths · archive initialized");
  await click("Decrypt");
  assert.equal(await p.locator("#plain").textContent(), "£50,700");
  await click("Hide");
  await fill("50");
  await click("Seal ceiling");
  await match(/confirmed/);
  for (const v of ["60", "49", "50"]) {
    await fill(v);
    await click("Seal offer");
    await match(/confirmed/);
  }
  await click("Close & select winner");
  await click("Read award");
  assert.match(await p.locator("#plain").textContent(), /Offer 02 · 49.0/);
  await click("Open treasury");
  await fill("49", "50");
  await click("Seal policy");
  await click("Evaluate award once");
  await match(/Approved/);
  await fill("1.000001");
  await click("Evaluate invoice");
  await match(/Blocked/);
  await fill("1");
  await click("Evaluate invoice");
  await match(/Approved/);
  await click("Audit");
  await click("Verify access");
  await match(/Access denied/);
  await click("Grant access");
  await match(/Grant confirmed/);
  await click("Verify access");
  assert.match(await p.locator("#plain").textContent(), /1.0 units/);
  await p.locator("#records").selectOption({ label: "Award" });
  await click("Verify access");
  await match(/Access denied/);
  console.log(
    "Mobile · procurement, award settlement, policy and disclosure passed",
  );
  await click("Intents");
  assert.match(await p.locator(".route").innerText(), /BSC mainnet/i);
  assert.ok(
    await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  );
  if (process.env.LIVE_NEAR) {
    p.setDefaultTimeout(65000);
    await click("Check connection");
    await match(/Private balance read verified/);
    console.log(
      "Live NEAR session, private balance read and route assets passed",
    );
  }
  await click("Prepare locally");
  assert.match(
    await p.locator("#route").textContent(),
    /1000000000000000000\b/,
  );
  const receipts = await p.locator("#records option").allTextContents();
  await p.locator("#records").selectOption({ label: receipts[1] });
  await click("Prepare locally");
  await match(/positive USDC/);
  await click("BSC");
  for (const [name, url] of [
    ["HackQuest Faucet", "https://www.hackquest.io/faucets/97"],
    ["BNB Chain Faucet", "https://www.bnbchain.org/en/testnet-faucet"],
  ]) {
    const link = p.getByRole("link", { name, exact: true });
    assert.equal(await link.getAttribute("href"), url);
    assert.equal(await link.getAttribute("target"), "_blank");
    assert.equal(await link.getAttribute("rel"), "noopener noreferrer");
    assert.equal(
      await link.evaluate((a) => getComputedStyle(a).textDecorationLine),
      "underline",
    );
  }
  assert.ok(
    await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  );
  if (process.env.CAPTURES)
    await p.screenshot({
      path: process.env.CAPTURES + "/bsc-360.png",
      fullPage: true,
    });
  await p.locator("#commands").selectOption("configure");
  assert.equal(await p.locator("input").count(), 3);
  await click("Connect wallet");
  await match(/No injected wallet/);
  await fill("abc", "5", "20");
  await click("Configure agent");
  await match(/Invalid EVM address/);
  await p.locator("#commands").selectOption("fund");
  assert.match(
    await p.locator("#asset-note").textContent(),
    /cUSDCMock · ERC-7984 · 6 decimals/,
  );
  assert.match(
    await p.locator("#desk").textContent(),
    /ERC-20 underlying, USDCMock/,
  );
  assert.ok(
    await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  );
  if (process.env.CAPTURES)
    await p.screenshot({
      path: process.env.CAPTURES + "/fund-360.png",
      fullPage: true,
    });
  console.log(
    "Mobile · test settlement wrapper, underlying and quote units labeled",
  );
  await fill("18446744073709.551616");
  await click("Fund treasury");
  await match(/uint64/);
  await fill("1");
  await click("Fund treasury");
  await match(/Connect wallet first/);
  await click("Check FHE runtime");
  await match(/FHE runtime ready/);
  console.log("Route amount, missing wallet, Zama SDK WASM startup passed");
  if (process.env.LIVE_ZAMA) {
    p.setDefaultTimeout(240000);
    await click("Verify test input");
    await match(/BSC 97 accepted a test input/);
    console.log(await status.textContent());
  }
  assert.deepEqual(errors, []);
  await p.reload();
  await p.waitForSelector('#engine[data-state="ready"]');
  await click("Run example");
  await match(/Example sealed/);
  await click("Read award");
  assert.match(await p.locator("#plain").textContent(), /Offer 02 · 4.0/);
  await click("Audit");
  await p.selectOption("#records", { label: "Receipt Award" });
  await click("Verify access");
  await match(/Access denied/);
  await click("Grant access");
  await click("Verify access");
  assert.equal(await p.locator("#plain").textContent(), "4.0 units");
  if (process.env.CAPTURES)
    await p.screenshot({
      path: process.env.CAPTURES + "/grant-360.png",
      fullPage: true,
    });
  await p.selectOption("#records", { label: "Receipt Example" });
  await click("Verify access");
  await match(/Access denied/);
  await click("Intents");
  await p.selectOption("#records", { label: "Receipt Award" });
  await click("Prepare locally");
  await match(/Prepared/);
  await click("BSC");
  await click("Switch wallet to 97");
  await match(/No injected wallet/);
  assert.deepEqual(errors, []);
  console.log(
    "One-click local example, scoped access, NEAR preparation and absent wallet passed",
  );
  await walletFlow(browser);
} finally {
  await browser?.close();
  app.close();
}
