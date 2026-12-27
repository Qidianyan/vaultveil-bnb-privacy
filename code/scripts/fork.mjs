import { TestnetProvider } from "../packages/rpc.ts";
// BSC fork integration. Remote provider is used for reads and proof preparation only.
import { network } from "hardhat";
import {
  Wallet,
  BrowserProvider,
  Contract,
  id,
  AbiCoder,
  keccak256,
} from "ethers";
import { node, bscTestnet } from "@zama-fhe/sdk/node";
import { ZamaSDK } from "@zama-fhe/sdk";
import { createConfig } from "@zama-fhe/sdk/ethers";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { reconcile } from "./suite.mjs";
import { token, executor } from "../packages/network.ts";

const url =
  process.env.BSC_TESTNET_RPC_URL || "https://bsc-testnet-rpc.publicnode.com";
const remote = new TestnetProvider(url);
let chain,
  local,
  sdk,
  phase = "chain";
const watchdog = setTimeout(() => {
  console.error("Fork timeout", phase);
  process.exit(1);
}, 900000);
try {
  assert.equal(new URL(url).protocol, "https:");
  assert.equal((await remote.getNetwork()).chainId, 97n);
  const blockNumber = await remote.getBlockNumber();
  console.log("BSC 97 read-only fork block", blockNumber);
  phase = "fork";
  chain = await network.create({
    network: "rehearsal",
    override: { forking: { url, blockNumber, enabled: true } },
  });
  assert.equal(chain.networkConfig.type, "edr-simulated");
  local = new BrowserProvider(chain.provider, undefined, { cacheTimeout: -1 });
  for (const addr of [token, executor]) {
    const code = await local.getCode(addr);
    assert.notEqual(code, "0x");
    assert.equal(code, await remote.getCode(addr, blockNumber));
  }
  phase = "deployment";
  const wallets = Array.from({ length: 5 }, () =>
    Wallet.createRandom().connect(local),
  );
  const [owner, bidder, agent, auditor, second] = wallets;
  for (const w of wallets)
    await local.send("hardhat_setBalance", [w.address, "0x56BC75E2D63100000"]);
  const file = join(
    mkdtempSync(join(tmpdir(), "vaultveil-fork-")),
    "deployment.json",
  );
  const { manifest } = await reconcile(local, file, owner);
  const nonce = await local.getTransactionCount(owner.address);
  assert.equal(nonce, 5);
  assert.deepEqual((await reconcile(local, file)).manifest, manifest);
  assert.deepEqual((await reconcile(local, file, owner)).manifest, manifest);
  assert.equal(await local.getTransactionCount(owner.address), nonce);
  console.log(
    "Readback and resume verified · five local transactions, no duplicates",
  );
  const abi = JSON.parse(readFileSync("artifacts/abi.json"));
  const at = (name) => new Contract(manifest[name].address, abi[name], owner);
  const auction = at("VaultVeilAuction"),
    audit = at("SelectiveAuditRegistry"),
    treasury = at("VaultVeilAgentTreasury");
  const lot = id("fork lot");
  phase = "sdk";
  sdk = new ZamaSDK(
    createConfig({
      chains: [{ ...bscTestnet, network: url }],
      relayers: { 97: node({ timeout: 150000 }) },
      signer: owner,
      telemetry: false,
    }),
  );
  async function encrypt(c, w, ...values) {
    const label = phase;
    console.log("Preparing Zama input for", label);
    let timer;
    try {
      const { encryptedValues, inputProof } = await Promise.race([
        sdk.encrypt({
          contractAddress: c.target,
          userAddress: w.address,
          values: values.map((value) => ({ type: "euint64", value })),
        }),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("Input preparation timed out")),
            240000,
          );
        }),
      ]);
      console.log("Zama input ready for", label);
      return [...encryptedValues, inputProof];
    } finally {
      clearTimeout(timer);
    }
  }
  async function step(name, action) {
    phase = name;
    const r = await (await action()).wait(1, 60000);
    assert.equal(r.status, 1);
    console.log("Local fork", name, "gas", String(r.gasUsed));
    return r;
  }
  await step("accredit", () => auction.accredit(bidder.address, true));
  await step("accredit second", () => auction.accredit(second.address, true));
  const end = (await local.getBlock("latest")).timestamp + 86400;
  await step("open", async () =>
    auction.open(lot, end, ...(await encrypt(auction, owner, 5000000n))),
  );
  await step("bid", async () =>
    auction
      .connect(bidder)
      .bid(lot, ...(await encrypt(auction, bidder, 4000000n))),
  );
  assert.equal(await auction.entered(lot, bidder.address), true);
  await step("second bid", async () =>
    auction
      .connect(second)
      .bid(lot, ...(await encrypt(auction, second, 4500000n))),
  );
  assert.equal(await auction.entered(lot, second.address), true);
  await local.send("evm_setNextBlockTimestamp", [end]);
  await step("close", () => auction.close(lot));
  const closed = await auction.lots(lot);
  assert.equal(closed.closed, true);
  assert.equal(closed.deadline, BigInt(end));
  assert.equal((await local.getBlock("latest")).timestamp, end);
  await step("configure", async () =>
    treasury.configure(
      agent.address,
      ...(await encrypt(treasury, owner, 5000000n, 10000000n)),
    ),
  );
  const asset = new Contract(
    token,
    ["function confidentialBalanceOf(address) view returns(bytes32)"],
    local,
  );
  assert.equal(BigInt(await asset.confidentialBalanceOf(treasury.target)), 0n);
  // Verify the encrypted data flow from the real wrapper through the executor
  // to both stored outputs. No fork handle is submitted to the public KMS.
  async function verifyAccounting(r, vendor, prior) {
    const topic = (address) => address.toLowerCase().slice(2).padStart(64, "0");
    const transfer = r.logs.find(
      (l) =>
        l.address === token &&
        [
          "ConfidentialTransfer(address,address,bytes32)",
          "ConfidentialTransfer(address,address,bytes32,bytes32)",
        ]
          .map(id)
          .includes(l.topics[0]) &&
        l.topics[1]?.slice(2) === topic(treasury.target) &&
        l.topics[2]?.slice(2) === topic(vendor),
    );
    assert.ok(transfer, "Missing wrapper transfer event");
    const actual =
      transfer.data === "0x" ? transfer.topics[3] : transfer.data.slice(0, 66);
    assert.ok(BigInt(actual));
    const additions = r.logs
      .filter(
        (l) =>
          l.address === executor &&
          l.topics[0] ===
            id("FheAdd(address,bytes32,bytes32,bytes1,bytes32)") &&
          l.topics[1]?.slice(2) === topic(treasury.target),
      )
      .map((l) =>
        AbiCoder.defaultAbiCoder().decode(
          ["bytes32", "bytes32", "bytes1", "bytes32"],
          l.data,
        ),
      );
    const day = Math.floor(
      (await local.getBlock(r.blockNumber)).timestamp / 86400,
    );
    const spent = await treasury.spent(day);
    const key = keccak256(
      AbiCoder.defaultAbiCoder().encode(
        ["string", "bytes32", "address"],
        ["award", lot, vendor],
      ),
    );
    const isolated = await audit.receipt(key);
    assert.ok(
      additions.some(
        ([a, b, scalar, out]) =>
          (!prior || a === prior) &&
          b === actual &&
          scalar === "0x00" &&
          out === spent,
      ),
      "Spend must add the wrapper return handle",
    );
    assert.ok(
      additions.some(
        ([a, b, scalar, out]) =>
          a === actual &&
          BigInt(b) === 0n &&
          scalar === "0x01" &&
          out === isolated,
      ),
      "Receipt must derive from the same transfer",
    );
    assert.notEqual(actual, isolated);
    console.log(
      "Unfunded fork · ERC-7984 transfer handle matched FheAdd counter and scoped receipt",
    );
    return { day, spent };
  }
  const firstTx = await step("settle", () =>
    treasury.connect(agent).settle(lot, bidder.address),
  );
  const before = await verifyAccounting(firstTx, bidder.address);
  const secondTx = await step("settle second", () =>
    treasury.connect(agent).settle(lot, second.address),
  );
  const sameDay =
    Math.floor(
      (await local.getBlock(secondTx.blockNumber)).timestamp / 86400,
    ) === before.day;
  await verifyAccounting(
    secondTx,
    second.address,
    sameDay ? before.spent : undefined,
  );
  const secondReceipt = keccak256(
    AbiCoder.defaultAbiCoder().encode(
      ["string", "bytes32", "address"],
      ["award", lot, second.address],
    ),
  );
  assert.equal(await treasury.consumed(secondReceipt), true);
  const otherHandle = await audit.receipt(secondReceipt);
  assert.ok(BigInt(otherHandle));
  const receipt = keccak256(
    AbiCoder.defaultAbiCoder().encode(
      ["string", "bytes32", "address"],
      ["award", lot, bidder.address],
    ),
  );
  assert.equal(await treasury.consumed(receipt), true);
  assert.ok(BigInt(await audit.receipt(receipt)));
  assert.equal(await audit.disclosed(receipt, auditor.address), false);
  await step("disclose", () => audit.disclose(receipt, auditor.address));
  assert.equal(await audit.disclosed(receipt, auditor.address), true);
  assert.notEqual(await audit.receipt(receipt), otherHandle);
  assert.equal(await audit.disclosed(secondReceipt, auditor.address), false);
  console.log("Two bids, both participants processed, one grant verified");
  console.log(
    "Local fork handle and disclosure recorded; no funded transfer or KMS result claimed",
  );
} catch (e) {
  console.error(
    "Fork incomplete",
    phase,
    e.name,
    typeof e.code === "number" ? e.code : "",
    String(e.shortMessage || e.message)
      .replace(/https?:\S+|0x[a-fA-F0-9]+/g, "[redacted]")
      .slice(0, 120),
  );
  process.exitCode = 1;
} finally {
  clearTimeout(watchdog);
  sdk?.terminate();
  local?.destroy();
  await chain?.close();
  remote.destroy();
}
await Promise.all(
  [process.stdout, process.stderr].map(
    (stream) => new Promise((resolve) => stream.write("", resolve)),
  ),
);
process.exit(process.exitCode ?? 0);
