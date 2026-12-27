// Compare two releases on a single read-only BSC fork. The only signers
// are ephemeral and connected to the local Hardhat provider.
import { execFileSync } from "node:child_process";
import solc from "solc";
import {
  ContractFactory,
  Contract,
  Wallet,
  BrowserProvider,
  id,
  keccak256,
  AbiCoder,
} from "ethers";
import { readFileSync } from "node:fs";
import { network } from "hardhat";
import assert from "node:assert/strict";
import { ZamaSDK } from "@zama-fhe/sdk";
import { node, bscTestnet } from "@zama-fhe/sdk/node";
import { createConfig } from "@zama-fhe/sdk/ethers";
import { token, executor, config } from "../packages/network.ts";
import { TestnetProvider } from "../packages/rpc.ts";

const base = "52458b6cfaeb40364d30fcfea0707c302d4a051a";
const url =
  process.env.BSC_TESTNET_RPC_URL || "https://bsc-testnet-rpc.publicnode.com";
const remote = new TestnetProvider(url);
let chain, rpc, sdk;
let phase = "compile baseline";
const timeout = setTimeout(() => {
  console.error("Timeout", phase);
  process.exit(1);
}, 900000);
try {
  const input = JSON.parse(readFileSync("artifacts/input.json"));
  for (const key in input.sources)
    if (key.startsWith("contracts/"))
      input.sources[key].content = execFileSync(
        "git",
        ["show", base + ":code/" + key],
        { encoding: "utf8" },
      );
  const baseline = JSON.parse(solc.compile(JSON.stringify(input)));
  assert.ok(baseline.contracts);
  phase = "fork";
  assert.equal((await remote.getNetwork()).chainId, 97n);
  const blockNumber = await remote.getBlockNumber();
  chain = await network.create({
    network: "rehearsal",
    override: { forking: { enabled: true, url, blockNumber } },
  });
  assert.equal(chain.networkConfig.type, "edr-simulated");
  rpc = new BrowserProvider(chain.provider, undefined, { cacheTimeout: -1 });
  for (const addr of [executor, token, config.aclContractAddress]) {
    const code = await remote.getCode(addr, blockNumber);
    assert.notEqual(code, "0x");
    assert.equal(await rpc.getCode(addr), code);
  }
  const wallets = Array.from({ length: 5 }, () =>
    Wallet.createRandom().connect(rpc),
  );
  const [owner, first, second, agent, auditor] = wallets;
  for (const w of wallets)
    await rpc.send("hardhat_setBalance", [w.address, "0x56BC75E2D63100000"]);
  sdk = new ZamaSDK(
    createConfig({
      chains: [{ ...bscTestnet, network: url }],
      relayers: { 97: node({ timeout: 150000 }) },
      signer: owner,
      telemetry: false,
    }),
  );
  const start = (await rpc.getBlock("latest")).timestamp;
  const day = (Math.floor(start / 86400) + 1) * 86400;
  const snapshot = await rpc.send("evm_snapshot", []);
  const inputs = new Map(),
    calldata = new Map();
  const results = {
    base,
    blockNumber,
    compiler: solc.version(),
    localOnly: true,
    settings: {
      viaIR: input.settings.viaIR,
      optimizer: input.settings.optimizer,
      evmVersion: input.settings.evmVersion,
    },
    runs: {},
  };
  for (const version of ["R4", "R5"]) {
    if (version === "R5")
      assert.equal(await rpc.send("evm_revert", [snapshot]), true);
    const run = (results.runs[version] = {});
    let time = day;
    async function step(name, send) {
      phase = version + " " + name;
      console.error(phase);
      await rpc.send("evm_setNextBlockTimestamp", [++time]);
      const tx = await send();
      const receipt = await tx.wait();
      assert.equal(receipt.status, 1);
      const logCount = (addr) =>
        receipt.logs.filter(
          (l) => l.address.toLowerCase() === addr.toLowerCase(),
        ).length;
      run[name] = {
        gas: Number(receipt.gasUsed),
        executorLogs: logCount(executor),
        aclLogs: logCount(config.aclContractAddress),
      };
      if (tx.to) {
        const digest = keccak256(tx.data);
        if (version === "R4") calldata.set(name, digest);
        else assert.equal(calldata.get(name), digest);
        run[name].calldataDigest = digest;
      }
      return receipt;
    }
    async function deploy(name, ...args) {
      const current = JSON.parse(readFileSync("artifacts/" + name + ".json"));
      const bytecode =
        version === "R4"
          ? "0x" +
            baseline.contracts["contracts/" + name + ".sol"][name].evm.bytecode
              .object
          : current.bytecode;
      const factory = new ContractFactory(current.abi, bytecode, owner);
      const r = await step(name, async () =>
        (await factory.deploy(...args)).deploymentTransaction(),
      );
      return new Contract(r.contractAddress, current.abi, owner);
    }
    async function proof(c, w, ...values) {
      const key = [c.target, w.address, ...values].join("/");
      if (!inputs.has(key)) {
        assert.equal(version, "R4");
        const r = await sdk.encrypt({
          contractAddress: c.target,
          userAddress: w.address,
          values: values.map((value) => ({ type: "euint64", value })),
        });
        inputs.set(key, [...r.encryptedValues, r.inputProof]);
      }
      return inputs.get(key);
    }
    const auction = await deploy("VaultVeilAuction"),
      audit = await deploy("SelectiveAuditRegistry");
    const t = await deploy(
      "VaultVeilAgentTreasury",
      auction.target,
      audit.target,
      token,
    );
    await step("bindAuction", () => auction.bind(t.target));
    await step("bindRegistry", () => audit.bind(t.target));
    const lot = id("benchmark"),
      end = day + 3600;
    for (const [i, w] of [first, second].entries())
      await step("accredit" + i, () => auction.accredit(w.address, true));
    await step("open", async () =>
      auction.open(lot, end, ...(await proof(auction, owner, 5000000n))),
    );
    for (const [i, w] of [first, second].entries())
      await step("bid" + i, async () =>
        auction.connect(w).bid(lot, ...(await proof(auction, w, 4000000n))),
      );
    const acl = new Contract(
      config.aclContractAddress,
      ["function persistAllowed(bytes32,address) view returns(bool)"],
      rpc,
    );
    const { price, winner } = await auction.lots(lot);
    for (const h of [price, winner])
      assert.equal(await acl.persistAllowed(h, owner.address), false);
    time = end - 1;
    await step("close", () => auction.close(lot));
    for (const h of [price, winner])
      assert.equal(await acl.persistAllowed(h, owner.address), true);
    const configure = async (cap) =>
      t.configure(agent.address, ...(await proof(t, owner, 5000000n, cap)));
    await step("configure", () => configure(10000000n));
    for (const [i, w] of [first, second].entries())
      await step("settle" + i, () => t.connect(agent).settle(lot, w.address));
    const key = keccak256(
      AbiCoder.defaultAbiCoder().encode(
        ["string", "bytes32", "address"],
        ["award", lot, first.address],
      ),
    );
    const h = await audit.receipt(key);
    assert.ok(BigInt(h));
    assert.equal(await acl.persistAllowed(h, auditor.address), false);
    await step("disclose", () => audit.disclose(key, auditor.address));
    assert.equal(await acl.persistAllowed(h, auditor.address), true);
    await step("vendor", () => t.approveVendor(first.address, true));
    async function invoice(n) {
      return t
        .connect(agent)
        .spend(id(String(n)), first.address, ...(await proof(t, agent, n)));
    }
    await step("spend", () => invoice(1000000n));
    const d = day / 86400,
      before = await t.spent(d);
    assert.ok(BigInt(before));
    await step("pause", () => t.pause());
    assert.equal(BigInt(await t.agent()), 0n);
    await step("resume", () => configure(2000000n));
    assert.equal(await t.agent(), agent.address);
    assert.equal(await t.spent(d), before);
    assert.equal(BigInt(await t.spent(d + 1)), 0n);
    time = day + 86400 - 1;
    await step("nextDay", () => invoice(2000000n));
    assert.ok(BigInt(await t.spent(d + 1)));
    assert.equal(await t.spent(d), before);
  }
  console.log(JSON.stringify(results, null, 2));
} catch (e) {
  console.error(
    "Benchmark incomplete",
    phase,
    e.name,
    String(e.shortMessage || e.message)
      .replace(/https?:\S+|0x[\da-f]+/gi, "[redacted]")
      .slice(0, 160),
  );
  process.exitCode = 1;
} finally {
  clearTimeout(timeout);
  sdk?.terminate();
  rpc?.destroy();
  await chain?.close();
  remote.destroy();
}
await new Promise((resolve) => process.stdout.write("", resolve));
process.exit(process.exitCode ?? 0);
