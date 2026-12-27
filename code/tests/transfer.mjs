// Reproducible local transport experiment, independent of public hosting.
// A fair queue of 8 KiB chunks shares one application-level bandwidth cap.
import { chromium } from "playwright";
import { createServer } from "node:https";
import { gzipSync } from "node:zlib";
import { extname } from "node:path";
import assert from "node:assert/strict";
import { certificate, staticFiles } from "./https-fixture.mjs";

const prefix = "/vaultveil-bnb-privacy/";
const { pin, tls } = certificate();
const bytesPerSecond = 500000,
  delayMs = 80,
  chunk = 8192;
const runs = [];
for (const [release, root] of [
  ["R4", process.env.BASELINE],
  ["R5", process.env.STATIC_ROOT || "dist-static"],
]) {
  if (!root) continue;
  const { types, files } = staticFiles(root);
  const bodies = new Map(Array.from(files, ([k, v]) => [k, gzipSync(v)]));
  const queue = [];
  let active = false;
  function pump() {
    if (!queue.length) {
      active = false;
      return;
    }
    active = true;
    const item = queue.shift();
    const data = item.bytes.subarray(0, chunk);
    setTimeout(
      () => {
        if (!item.res.destroyed) {
          item.res.write(data);
          item.bytes = item.bytes.subarray(data.length);
          if (item.bytes.length) queue.push(item);
          else item.res.end();
        }
        pump();
      },
      Math.ceil((data.length * 1000) / bytesPerSecond),
    );
  }
  const errors = [];
  let hits = [];
  const server = createServer(tls, (req, res) => {
    const file =
      new URL(req.url, "https://localhost").pathname.slice(prefix.length) ||
      "index.html";
    if (!req.url.startsWith(prefix) || !bodies.has(file)) {
      errors.push("unmatched");
      res.writeHead(404).end();
      return;
    }
    const bytes = bodies.get(file);
    hits.push({ file, bytes: bytes.length });
    setTimeout(() => {
      res.writeHead(200, {
        "Content-Type": types[extname(file)],
        "Content-Encoding": "gzip",
        "Content-Length": bytes.length,
        "Cache-Control":
          file === "index.html" ? "no-store" : "public,max-age=600",
      });
      queue.push({ bytes, res });
      if (!active) pump();
    }, delayMs);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = "https://127.0.0.1:" + server.address().port + prefix;
  const opt = { args: ["--ignore-certificate-errors-spki-list=" + pin] };
  let browser;
  try {
    browser = await chromium
      .launch(opt)
      .catch(() => chromium.launch({ ...opt, channel: "chrome" }));
    const context = await browser.newContext({
      viewport: { width: 360, height: 860 },
    });
    for (const visit of ["cold", "repeat"]) {
      hits = [];
      const p = await context.newPage();
      p.on("pageerror", (e) => errors.push(e.name));
      p.on("console", (m) => {
        if (["warning", "error"].includes(m.type())) errors.push(m.type());
      });
      p.on("requestfailed", () => errors.push("failed request"));
      await p.addInitScript(() => {
        const observer = new MutationObserver(() => {
          if (
            document
              .querySelector("#notice")
              ?.textContent?.includes("Local EVM") &&
            document.querySelector('[data-op="reveal"]')
          ) {
            performance.mark("reference");
            observer.disconnect();
          }
        });
        observer.observe(document, { subtree: true, childList: true });
      });
      await p.goto(url, { waitUntil: "domcontentloaded" });
      await p.waitForSelector("nav button:enabled");
      await p.getByRole("button", { name: "Treasury", exact: true }).click();
      await p.fill("#Daily-limit", "10");
      const inputMs = await p.evaluate(() => Math.round(performance.now()));
      await p.getByRole("button", { name: "Auction", exact: true }).click();
      await p.waitForSelector('[data-op="reveal"]');
      const readyMs = await p.evaluate(() =>
        Math.round(
          (
            performance.getEntriesByName("vault-ready")[0] ||
            performance.getEntriesByName("reference")[0]
          ).startTime,
        ),
      );
      await p.getByRole("button", { name: "Decrypt", exact: true }).click();
      assert.equal(await p.locator("#plain").innerText(), "£50,700");
      await p.evaluate(() => document.fonts.ready);
      assert.deepEqual(errors, []);
      runs.push({
        release,
        version: browser.version(),
        visit,
        inputMs,
        readyMs,
        requests: hits.length,
        gzipBytes: hits.reduce((n, v) => n + v.bytes, 0),
        wasmRequests: hits.filter((h) => h.file.endsWith(".wasm")).length,
      });
      await p.close();
    }
  } finally {
    await browser?.close();
    server.close();
  }
}
console.log(
  JSON.stringify(
    { delayMs, bytesPerSecond, chunk, maxAgeSeconds: 600, runs },
    null,
    2,
  ),
);
if (runs.some((r) => r.release === "R5" && r.inputMs >= 2000))
  process.exitCode = 1;
