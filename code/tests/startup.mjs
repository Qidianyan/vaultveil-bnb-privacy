// Fresh processes, local HTTPS, Pages-style project path, no COOP or COEP.
// The fixed hold is only for responsiveness testing, never a WAN estimate.
import { chromium, webkit } from "playwright";
import { createServer } from "node:https";
import { extname, join } from "node:path";
import { writeFileSync, mkdirSync } from "node:fs";
import assert from "node:assert/strict";
import { certificate, staticFiles } from "./https-fixture.mjs";
const isolated = process.env.ISOLATED === "1";
const prefix = "/vaultveil-bnb-privacy/";
const out = process.env.CAPTURES || "../materials/evidence/round5";
mkdirSync(out, { recursive: true });
const { pin, tls } = certificate();
const report = [];
const engines = process.env.ENGINE
  ? [process.env.ENGINE]
  : ["chromium", "webkit"];
for (const engine of engines)
  for (const width of [360, 1440])
    for (const [release, root] of [
      ["R4", process.env.BASELINE],
      ["R5", process.env.STATIC_ROOT || "dist-static"],
    ]) {
      if (!root) continue;
      const { types, files } = staticFiles(root);
      const errors = [];
      const hold = Number(process.env.HOLD_MS ?? 2500);
      const result = {
        engine,
        width,
        release,
        hold,
        errors,
        requests: 0,
        documents: 0,
      };
      report.push(result);
      let fail = false;
      const server = createServer(tls, async (req, res) => {
        const url = new URL(req.url, "https://localhost");
        const file = url.pathname.slice(prefix.length) || "index.html";
        if (
          !url.pathname.startsWith(prefix) ||
          !files.has(file) ||
          req.method !== "GET"
        ) {
          errors.push("unexpected request");
          res.writeHead(404).end();
          return;
        }
        result.requests++;
        if (file === "index.html") result.documents++;
        if (file.endsWith(".wasm")) {
          if (fail) {
            res.writeHead(503).end();
            return;
          }
          await new Promise((r) => setTimeout(r, hold));
        }
        res.writeHead(200, {
          "Content-Type": types[extname(file)],
          "Cache-Control": "no-store",
          ...(isolated
            ? {
                "Cross-Origin-Opener-Policy": "same-origin",
                "Cross-Origin-Embedder-Policy": "require-corp",
              }
            : {}),
        });
        res.end(files.get(file));
      });
      await new Promise((r) => server.listen(0, "127.0.0.1", r));
      const url = "https://127.0.0.1:" + server.address().port + prefix;
      let browser;
      try {
        browser =
          engine === "webkit"
            ? await webkit.launch()
            : await chromium
                .launch({
                  args: ["--ignore-certificate-errors-spki-list=" + pin],
                })
                .catch(() =>
                  chromium.launch({
                    channel: "chrome",
                    args: ["--ignore-certificate-errors-spki-list=" + pin],
                  }),
                );
        result.version = browser.version();
        const p = await browser.newPage({
          viewport: { width, height: 900 },
          ignoreHTTPSErrors: engine === "webkit",
        });
        p.setDefaultTimeout(20000);
        p.on("pageerror", (e) => errors.push(e.name));
        p.on("console", (m) => {
          if (["warning", "error"].includes(m.type()))
            errors.push(m.type() + " " + m.text().slice(0, 80));
        });
        p.on("response", (r) => {
          if (!r.ok()) errors.push("HTTP " + r.status());
        });
        p.on("requestfailed", () => errors.push("failed request"));
        const click = async (name) =>
          p.getByRole("button", { name, exact: true }).click();
        await p.addInitScript(() => {
          const observer = new MutationObserver(() => {
            if (
              document
                .querySelector("#notice")
                ?.textContent?.includes("Local EVM") &&
              document.querySelector('[data-op="reveal"]')
            ) {
              performance.mark("baseline-ready");
              observer.disconnect();
            }
          });
          observer.observe(document, { childList: true, subtree: true });
        });
        await p.goto(url, { waitUntil: "domcontentloaded" });
        await p.waitForSelector("nav button:enabled");
        result.enabledMs = await p.evaluate(() =>
          Math.round(performance.now()),
        );
        result.isolated = await p.evaluate(() => crossOriginIsolated);
        assert.equal(result.isolated, isolated);
        await click("Treasury");
        await p.fill("#Single-payment-limit", "5");
        result.inputMs = await p.evaluate(() => Math.round(performance.now()));
        result.tabs = [];
        for (const label of ["Audit", "Intents", "BSC", "Auction"]) {
          await click(label);
          assert.equal(
            await p.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
            true,
          );
          result.tabs.push(label);
        }
        await p.fill("#Private-ceiling", "5");
        result.fourTabsMs = await p.evaluate(() =>
          Math.round(performance.now()),
        );
        if (release === "R5" && hold >= 2400) {
          assert.ok(result.inputMs < 2000);
          assert.equal(await p.locator("form button").isDisabled(), true);
        }
        await p.waitForFunction(
          () => document.querySelector("#notice").dataset.state !== "wait",
        );
        assert.match(await p.locator("#notice").innerText(), /Local EVM/);
        assert.equal(await p.locator("#Private-ceiling").inputValue(), "5");
        result.readyMs = await p.evaluate(() =>
          Math.round(
            performance.getEntriesByName("vault-ready")[0]?.startTime ??
              performance.getEntriesByName("baseline-ready")[0]?.startTime ??
              performance.now(),
          ),
        );
        result.initialScripts = await p.evaluate(() =>
          [
            ...document.querySelectorAll("script[src],link[rel=modulepreload]"),
          ].map((e) => new URL(e.src || e.href).pathname.split("/").pop()),
        );
        result.jsBytes = result.initialScripts.reduce(
          (n, x) => n + files.get("assets/" + x).length,
          0,
        );
        if (release === "R5") {
          await p.locator("#engine summary").click();
          assert.match(
            await p.locator("#checks").innerText(),
            /decryption verified/,
          );
          await p.locator("#engine summary").click();
          await p.evaluate(() => document.fonts.ready);
          await p.screenshot({
            path: join(out, engine + "-" + width + ".png"),
            fullPage: true,
          });
        }
        await click("Decrypt");
        assert.equal(await p.locator("#plain").innerText(), "£50,700");
        await click("Hide");
        await p.locator("#plain").waitFor({ state: "detached" });
        assert.equal(await p.locator("#plain").count(), 0);
        if (release === "R5") {
          const action = async (name, expected) => {
            await click(name);
            await p.waitForFunction(
              () => document.querySelector("#notice").dataset.state !== "wait",
            );
            assert.match(await p.locator("#notice").innerText(), expected);
            assert.ok(
              await p.evaluate(
                () => document.documentElement.scrollWidth <= innerWidth,
              ),
              name,
            );
          };
          await action("Run example", /Example sealed/);
          await action("Read award", /verified/);
          assert.equal(
            await p.locator("#plain").innerText(),
            "Offer 02 · 4.0 units",
          );
          await action("Treasury", /Local EVM/);
          await action("Audit", /Local EVM/);
          await p.selectOption("#records", { label: "Receipt Award" });
          await action("Verify access", /Access denied/);
          await action("Grant access", /Grant confirmed/);
          await action("Verify access", /verified/);
          assert.equal(await p.locator("#plain").innerText(), "4.0 units");
          await p.screenshot({
            path: join(out, engine + "-audit-" + width + ".png"),
            fullPage: true,
          });
          await p.selectOption("#records", { label: "Receipt Example" });
          await action("Verify access", /Access denied/);
          assert.equal(await p.locator("#plain").count(), 0);
          await action("Intents", /Local EVM/);
          await p.selectOption("#records", { label: "Receipt Award" });
          await action("Prepare locally", /Prepared/);
          assert.match(
            await p.locator("#route").innerText(),
            /4000000000000000000/,
          );
          result.workflow =
            "example · winner 02 · deny/grant/read/deny · local NEAR route";
        }
        assert.equal(result.documents, 1);
        assert.deepEqual(errors, []);
        if (width === 360 && release === "R5" && hold > 0) {
          result.cleanRequests = result.requests;
          result.cleanDocuments = result.documents;
          fail = true;
          const retry = await browser.newPage({
            ignoreHTTPSErrors: true,
            viewport: { width, height: 840 },
          });
          await retry.goto(url);
          await retry.waitForSelector("#retry:visible");
          assert.equal(await retry.locator("form button").isDisabled(), true);
          await retry.locator('[data-page="1"]').click();
          await retry.fill("#Daily-limit", "10");
          fail = false;
          await retry.locator("#retry").click();
          await retry.waitForSelector('#engine[data-state="ready"]');
          assert.equal(await retry.locator("#Daily-limit").inputValue(), "10");
          assert.equal(result.documents, 2);
          result.injectedFailure =
            "503 on separate page · gated, navigable, manual retry recovered without reload";
        }
        result.pass = true;
      } catch (e) {
        result.pass = false;
        result.error = e.message.slice(0, 260);
        process.exitCode = 1;
      } finally {
        await browser?.close();
        server.close();
        console.log(JSON.stringify(result));
        writeFileSync(
          join(
            out,
            "startup-" +
              engines.join("-") +
              "-" +
              hold +
              (isolated ? "-isolated" : "") +
              ".json",
          ),
          JSON.stringify(report, null, 2),
        );
      }
    }
