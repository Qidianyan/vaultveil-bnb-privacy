import { createApp } from "../scripts/serve.mjs";
import { testState, checkProxy } from "./bsc-state.mjs";
import { network } from "hardhat";
import { BrowserProvider, Contract, Wallet, id } from "ethers";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { reconcile } from "../scripts/suite.mjs";

export async function walletFlow(browser) {
  const keys = Array.from({ length: 4 }, () => Wallet.createRandom());
  const [key, vendor, agent, auditor] = keys;
  const state = await testState();
  const { forking } = state;
  const fork = Boolean(forking);
  const chain = await network.create({
    network: "rehearsal",
    override: {
      accounts: keys.map((k) => ({
        privateKey: k.privateKey,
        balance: 10n ** 20n,
      })),
      ...(forking ? { forking } : {}),
    },
  });
  assert.equal(chain.networkConfig.type, "edr-simulated");
  const rpc = new BrowserProvider(chain.provider, undefined, {
    cacheTimeout: -1,
  });
  const page = await browser.newPage();
  let server;
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  page.on("console", (m) => {
    if (["warning", "error"].includes(m.type())) errors.push(m.type());
  });
  try {
    if (fork) page.setDefaultTimeout(240000);
    await checkProxy(rpc, state);
    const file = join(
      mkdtempSync(join(tmpdir(), "vaultveil-browser-")),
      "deployment.json",
    );
    const { manifest } = await reconcile(rpc, file, key.connect(rpc));
    const abi = JSON.parse(readFileSync("artifacts/abi.json"));
    const auction = new Contract(
      manifest.VaultVeilAuction.address,
      abi.VaultVeilAuction,
      rpc,
    );
    const supplier = vendor.address;
    let selected = key.address;
    server = createApp(manifest);
    await new Promise((resolve) => server.listen(0, "localhost", resolve));
    const base = "http://localhost:" + server.address().port;
    assert.deepEqual(
      await (await page.request.get(base + "/deployment.json")).json(),
      manifest,
    );
    await page.exposeFunction(
      "requestLocal",
      async ({ method, params = [] }) => {
        if (method === "eth_requestAccounts" || method === "eth_accounts") {
          const accounts = await chain.provider.request({
            method: "eth_accounts",
          });
          return accounts.filter(
            (a) => a.toLowerCase() === selected.toLowerCase(),
          );
        }
        return chain.provider.request({ method, params });
      },
    );
    await page.addInitScript(() => {
      const events = new EventTarget();
      window.ethereum = {
        request: (args) => window.requestLocal(args),
        on: (name, callback) =>
          events.addEventListener(name, (e) => callback(e.detail)),
      };
      window.selectLocalAccount = (address) =>
        events.dispatchEvent(
          new CustomEvent("accountsChanged", { detail: [address] }),
        );
    });
    await page.goto(base);
    const idle = () =>
      page.waitForFunction(
        () => document.querySelector("#notice")?.dataset.state !== "wait",
      );
    const click = async (name) => {
      await page.getByRole("button", { name, exact: true }).click();
      await idle();
    };
    const match = async (re) =>
      assert.match(await page.locator("#notice").textContent(), re);
    await idle();
    await click("BSC");
    await click("Connect wallet");
    await match(/Wallet connected/);
    for (const [op, label, expected] of [
      ["accredit", "Accredit bidder", true],
      ["removeBidder", "Revoke bidder", false],
    ]) {
      await page.selectOption("#commands", op);
      await page.fill("form input", supplier);
      await click(label);
      await match(/Wallet operation complete/);
      assert.match(
        await page.locator("#log").textContent(),
        /Transaction confirmed/,
      );
      assert.equal(await auction.accredited(supplier), expected);
    }
    assert.equal(await rpc.getTransactionCount(key.address), 7);
    await page.selectOption("#commands", "inspect");
    await page.fill("form input", "unused");
    await click("Read encrypted lot");
    await match(/Unknown lot/);
    const select = async (w) => {
      selected = w.address;
      await page.evaluate(
        (address) => window.selectLocalAccount(address),
        selected,
      );
      await match(/Wallet context changed/);
      await click("Connect wallet");
      await match(/Wallet connected/);
    };
    await select(agent);
    await select(key);
    if (fork) {
      const run = async (op, label, ...fields) => {
        await page.selectOption("#commands", op);
        for (const [i, value] of fields.entries())
          await page.locator("form input").nth(i).fill(value);
        await click(label);
        await match(/Wallet operation complete/);
        const log = await page.locator("#log").textContent();
        assert.match(log, /Transaction confirmed/);
        console.log("Browser local fork confirmed", op);
        return log;
      };
      const lot = "procurement";
      await run("accredit", "Accredit bidder", supplier);
      await run("open", "Open procurement", lot, "5", "1440");
      await select(vendor);
      await run("bid", "Submit bid", lot, "4");
      const deadline = (await auction.lots(id(lot))).deadline;
      await rpc.send("evm_setNextBlockTimestamp", [Number(deadline)]);
      await rpc.send("evm_mine", []);
      await select(key);
      await run("close", "Close lot", lot);
      await run("configure", "Configure agent", agent.address, "5", "6");
      await run("approveVendor", "Approve invoice supplier", supplier);
      await select(agent);
      const award = await run("settle", "Process supplier", lot, supplier);
      const payment = await run("spend", "Pay invoice", "order", supplier, "7");
      const receipt = (log) => log.match(/Receipt ID (0x[0-9a-f]{64})/)[1];
      assert.notEqual(receipt(award), receipt(payment));
      await select(key);
      await run(
        "disclose",
        "Grant receipt access",
        receipt(award),
        auditor.address,
      );
      const audit = new Contract(
        manifest.SelectiveAuditRegistry.address,
        abi.SelectiveAuditRegistry,
        rpc,
      );
      assert.equal(
        await audit.disclosed(receipt(award), auditor.address),
        true,
      );
      assert.equal(
        await audit.disclosed(receipt(payment), auditor.address),
        false,
      );
      await select(auditor);
      await page.selectOption("#commands", "access");
      for (const [tx, allowed] of [
        [award, "allowed"],
        [payment, "denied"],
      ]) {
        await page.fill("form input", receipt(tx));
        await click("Check receipt ACL");
        await match(/Wallet operation complete/);
        assert.ok(
          (await page.locator("#log").textContent()).includes(
            "connected account " + allowed,
          ),
        );
      }
      console.log("Auditor persistent ACL readback · allowed then denied");
      await select(key);
      await run("pause", "Pause agent");
      console.log(
        "Two handles, one scoped grant. No decryption or positive transfer inferred.",
      );
    }
    assert.deepEqual(errors, []);
    console.log(
      "Local Hardhat EIP-1193 · connected, accreditation and revocation read back, unknown lot handled",
    );
  } finally {
    await page.close();
    server?.close();
    rpc.destroy();
    await chain.close();
  }
}
