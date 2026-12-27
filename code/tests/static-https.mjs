// Isolated HTTPS. No external RPC or quote requests.
import assert from "node:assert/strict";
import { createServer } from "node:https";
import { readFileSync } from "node:fs";
import { join, extname } from "node:path";
import { chromium } from "playwright";
import { certificate, staticFiles } from "./https-fixture.mjs";
const root = "dist-static";
const { types, files } = staticFiles(root);
const [pattern, ...lines] = readFileSync(join(root, "_headers"), "utf8")
  .trim()
  .split(/\r?\n/);
assert.equal(pattern, "/*");
const headers = Object.fromEntries(
  lines.map((line) => {
    const [, k, v] = line.match(/^\s+([\w-]+): (.+)$/);
    return [k, v];
  }),
);
assert.equal(headers["Cross-Origin-Opener-Policy"], "same-origin");
assert.equal(headers["Cross-Origin-Embedder-Policy"], "require-corp");
assert.equal(headers["X-Content-Type-Options"], "nosniff");

const { pin, tls } = certificate();
let browser;
try {
  const launch = {
    headless: true,
    args: ["--ignore-certificate-errors-spki-list=" + pin],
  };
  browser = await chromium
    .launch(launch)
    .catch(() => chromium.launch({ ...launch, channel: "chrome" }));
  for (const prefix of ["/", "/vaultveil-bnb-privacy/"]) {
    const hits = new Set(),
      errors = [];
    const server = createServer(tls, (req, res) => {
      const path = req.url.split("?")[0];
      const file = path.slice(prefix.length) || "index.html";
      if (
        !path.startsWith(prefix) ||
        !files.has(file) ||
        req.method !== "GET"
      ) {
        errors.push("unexpected HTTP request");
        res.writeHead(404).end();
        return;
      }
      hits.add(file);
      res.writeHead(200, { ...headers, "Content-Type": types[extname(file)] });
      res.end(files.get(file));
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const origin = "https://127.0.0.1:" + server.address().port;
    const context = await browser.newContext({ serviceWorkers: "block" });
    try {
      await context.route("**/*", (route) => {
        const url = new URL(route.request().url());
        if (url.origin === origin && url.pathname.startsWith(prefix))
          return route.continue();
        errors.push("attempt to leave mount");
        return route.abort();
      });
      const p = await context.newPage();
      p.setDefaultTimeout(90000);
      p.on("pageerror", (e) => errors.push(e.name));
      p.on("console", (m) => {
        if (["error", "warning"].includes(m.type()))
          errors.push(m.type() + ": " + m.text().slice(0, 70));
      });
      p.on("response", (r) => {
        if (!r.ok()) errors.push("HTTP " + r.status());
      });
      p.on("requestfailed", () => errors.push("failed request"));
      const status = p.locator("#notice");
      const idle = async (re) => {
        await p.waitForFunction(
          () => document.querySelector("#notice")?.dataset.state !== "wait",
        );
        assert.match(await status.innerText(), re);
      };
      const click = async (name, re = /.+/) => {
        await p.getByRole("button", { name, exact: true }).click();
        await idle(re);
      };
      const fill = async (...values) => {
        for (const [i, v] of values.entries())
          await p.locator("form input").nth(i).fill(v);
      };
      await p.goto(origin + prefix);
      await idle(/Local EVM/);
      assert.ok(
        await p.evaluate(
          () =>
            isSecureContext &&
            crossOriginIsolated &&
            typeof SharedArrayBuffer === "function",
        ),
      );
      await click("Decrypt");
      assert.equal(await p.locator("#plain").innerText(), "£50,700");
      await fill("5");
      await click("Seal ceiling", /confirmed/);
      for (const v of ["4.5", "4"]) {
        await fill(v);
        await click("Seal offer", /confirmed/);
      }
      await click("Close & select winner", /confirmed/);
      await click("Read award");
      assert.match(
        await p.locator("#plain").innerText(),
        /Offer 02 · 4.0 units/,
      );
      await click("Open treasury");
      await fill("5", "10");
      await click("Seal policy", /confirmed/);
      await click("Evaluate award once", /Approved/);
      await fill("6");
      await click("Evaluate invoice", /Blocked/);
      await click("Audit");
      await p.selectOption("#records", { label: "Receipt Award" });
      await click("Verify access", /Access denied/);
      assert.match(
        await p.locator(".permissions").innerText(),
        /Auditor\s+Denied/i,
      );
      await click("Grant access", /Grant confirmed/);
      assert.match(
        await p.locator(".permissions").innerText(),
        /Auditor\s+Granted/i,
      );
      await click("Verify access", /verified/);
      assert.equal(await p.locator("#plain").innerText(), "4.0 units");
      await p.selectOption("#records", { index: 2 });
      await click("Verify access", /Access denied/);
      assert.match(
        await p.locator(".permissions").innerText(),
        /Auditor\s+Denied/i,
      );
      assert.equal(await p.locator("#plain").count(), 0);
      await click("Intents");
      await p.selectOption("#records", { label: "Receipt Award" });
      await click("Prepare locally", /Prepared/);
      assert.match(
        await p.locator("#route").innerText(),
        /4000000000000000000/,
      );
      assert.equal(await p.locator('[data-op="quote"]').count(), 0);
      await click("BSC");
      await click("Check FHE runtime", /FHE runtime ready/);
      await p.evaluate(() => document.fonts.ready);
      assert.ok(hits.has("tfhe/tfhe.js") && hits.has("tfhe/tfhe_bg.wasm"));
      assert.deepEqual(errors, []);
      console.log(
        prefix,
        hits.size,
        "files · isolated HTTPS · auction, limits, deny/grant/read/deny, local route, SDK runtime · no external requests or browser warnings/errors",
      );
    } finally {
      await context.close();
      server.close();
    }
  }
} finally {
  await browser?.close();
}
