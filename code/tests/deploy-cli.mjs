// Run the shipping npm commands against a loopback-only Hardhat fork.
// No public send transport, user signer, application journal or .env is reused.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { createServer } from "node:https";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { network } from "hardhat";
import { BrowserProvider, Wallet } from "ethers";
import { testState } from "./bsc-state.mjs";
import { checkEnvironment } from "../scripts/selfcheck.mjs";
import { checkRelease } from "../scripts/release.mjs";
import { reconcile } from "../scripts/suite.mjs";

const dir = mkdtempSync(join(tmpdir(), "vaultveil-cli-"));
let fork,
  server,
  local,
  sends = 0;
try {
  for (const path of [
    "package.json",
    "tsconfig.json",
    "vite.config.ts",
    "web/index.html",
    "web/style.css",
    "web/public/_headers",
    ...["contracts", "scripts", "packages", "intents", "web"].flatMap((d) =>
      readdirSync(d)
        .filter((name) => /\.(ts|mjs|sol)$/.test(name))
        .map((name) => join(d, name)),
    ),
  ])
    cpSync(path, join(dir, path), { recursive: true });
  symlinkSync(resolve("node_modules"), join(dir, "node_modules"), "dir");
  assert.ok(!existsSync(join(dir, ".env")));
  process.env.LIVE_FORK = "1";
  const { forking } = await testState();
  assert.ok(forking);
  fork = await network.create({ network: "rehearsal", override: { forking } });
  assert.equal(fork.networkConfig.type, "edr-simulated");
  local = new BrowserProvider(fork.provider, undefined, { cacheTimeout: -1 });
  // Pinned eth_call on the fork root would require historical BSC activation
  // data. Use the first local Cancun block for the same pinned preflight.
  await local.send("evm_mine", []);
  assert.equal(await local.getBlockNumber(), forking.blockNumber + 1);
  console.log("Preflight on first local Cancun block");
  const identity = Wallet.createRandom();
  await local.send("hardhat_setBalance", [
    identity.address,
    "0x56BC75E2D63100000",
  ]);
  const cert = join(dir, "localhost.crt");
  // The key travels over a private pipe. Only the temporary certificate is saved.
  const key = execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-noenc",
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
      "-keyout",
      "-",
      "-out",
      cert,
    ],
    { cwd: dir, stdio: ["ignore", "pipe", "ignore"] },
  );
  server = createServer({ cert: readFileSync(cert), key }, async (req, res) => {
    let message;
    try {
      let data = "";
      for await (const chunk of req) data += chunk;
      message = JSON.parse(data);
      if (!/^eth_[a-zA-Z]+$/.test(message.method)) throw Error();
      // This transport has exactly one backend, the in-process EDR instance.
      const result = await fork.provider.request({
        method: message.method,
        params: message.params,
      });
      if (message.method === "eth_sendRawTransaction") sends++;
      res.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
    } catch {
      if (/^eth_[a-zA-Z]+$/.test(message?.method))
        console.error("Local EDR method failed", message.method);
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: message?.id ?? null,
          error: { code: -32000, message: "Local EDR request failed" },
        }),
      );
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const env = {
    ...checkEnvironment(process.env),
    BSC_TESTNET_RPC_URL: "https://127.0.0.1:" + server.address().port,
    NODE_EXTRA_CA_CERTS: cert,
  };
  async function run(task) {
    console.log("Loopback EDR · npm run", task);
    const child = spawn(
      process.execPath,
      [process.env.npm_execpath, "run", task],
      {
        cwd: dir,
        stdio: ["ignore", "pipe", "pipe"],
        env:
          task === "deploy"
            ? {
                ...env,
                BSC_TESTNET_CONFIRM: "97",
                BSC_TESTNET_PRIVATE_KEY: identity.privateKey,
              }
            : env,
      },
    );
    let output = "";
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (chunk) => {
        output += chunk;
      });
    const [exit] = await once(child, "close");
    if (exit !== 0) {
      const reason = output
        .split("\n")
        .find((line) => line.startsWith("Network step incomplete "));
      throw Error(reason || "Local npm step failed: " + task);
    }
    if (task === "deploy")
      assert.ok(
        output.includes("Verified app and dist manifests against chain 97"),
      );
    assert.ok(output.includes("Bindings verified"));
    assert.equal(sends, 5);
    assert.equal(await local.getTransactionCount(identity.address), 5);
    console.log(task, "passed · cumulative local sends", sends);
  }
  await run("deploy");
  await run("verify");
  const journal = join(dir, "deployment.json");
  const first = readFileSync(journal, "utf8");
  await run("deploy");
  assert.equal(readFileSync(journal, "utf8"), first);
  assert.ok(!existsSync(join(dir, "deployment.lock")));
  // Reconcile independently with the same release compiler output.
  const { manifest } = await reconcile(local, journal);
  checkRelease(manifest, dir);
  console.log(
    "PASS · three contracts, two bindings, no duplicate sends, no public transactions",
  );
} finally {
  server?.close();
  local?.destroy();
  await fork?.close();
  rmSync(dir, { recursive: true, force: true });
}
