import { testState, checkProxy } from "../tests/bsc-state.mjs";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { network } from "hardhat";
import {
  BrowserProvider,
  ContractFactory,
  ZeroAddress,
  ZeroHash,
  id,
  keccak256,
} from "ethers";
import { readFileSync } from "node:fs";
let chain, rpc, owner, supplier, archive, auction, audit, treasury;
let sessionChain, sessionRpc;
async function deploy(name, ...args) {
  const { abi, bytecode } = JSON.parse(
    readFileSync("artifacts/" + name + ".json"),
  );
  const signer =
    name === "CipherArchive" ? await sessionRpc.getSigner(0) : owner;
  const c = await new ContractFactory(abi, bytecode, signer).deploy(...args);
  const r = await c.deploymentTransaction().wait();
  assert.equal(r.status, 1);
  console.log(name, "creation gas", String(r.gasUsed));
  return c;
}
before(async () => {
  const snapshot = await testState();
  chain = await network.create(
    snapshot.forking
      ? { network: "rehearsal", override: { forking: snapshot.forking } }
      : "rehearsal",
  );
  assert.equal(chain.networkConfig.type, "edr-simulated");
  rpc = new BrowserProvider(chain.provider, undefined, { cacheTimeout: -1 });
  owner = await rpc.getSigner(0);
  supplier = await rpc.getSigner(1);
  // The browser session archive belongs to chain 31337, not the public fork.
  // Keep its large storage batches local even while testing BSC contracts live.
  sessionChain = await network.create({
    network: "rehearsal",
    override: { chainId: 31337 },
  });
  sessionRpc = new BrowserProvider(sessionChain.provider);
  assert.equal((await sessionRpc.getNetwork()).chainId, 31337n);
  archive = await deploy("CipherArchive");
  auction = await deploy("VaultVeilAuction");
  audit = await deploy("SelectiveAuditRegistry");
  // Constructor requires deployed code. This local suite does not exercise token methods.
  await checkProxy(rpc, snapshot);
  treasury = await deploy(
    "VaultVeilAgentTreasury",
    auction.target,
    audit.target,
    snapshot.token,
  );
});
after(async () => {
  sessionRpc?.destroy();
  await sessionChain?.close();
  rpc?.destroy();
  await chain?.close();
});
test("owner and immutable references match the creation arguments", async () => {
  for (const c of [auction, audit, treasury])
    assert.equal(await c.owner(), owner.address);
  assert.equal(await treasury.auction(), auction.target);
  assert.equal(await treasury.audit(), audit.target);
  assert.equal(await treasury.agent(), ZeroAddress);
});
test("binding requires reciprocal references and is permanent", async () => {
  const other = await deploy("VaultVeilAuction");
  const otherAudit = await deploy("SelectiveAuditRegistry");
  for (const c of [other, otherAudit])
    await assert.rejects(c.bind.staticCall(treasury.target), /mismatch/);
  for (const c of [auction, audit]) {
    await (await c.bind(treasury.target)).wait();
    await assert.rejects(c.bind.staticCall(treasury.target), /binding/);
  }
  assert.equal(await auction.treasury(), treasury.target);
  assert.equal(await audit.issuer(), treasury.target);
});
for (const enabled of [true, false])
  test("separate procurement and invoice permissions " + enabled, async () => {
    await (await auction.accredit(supplier.address, enabled)).wait();
    assert.equal(await auction.accredited(supplier.address), enabled);
    assert.equal(await treasury.approved(supplier.address), !enabled);
    await (await treasury.approveVendor(supplier.address, enabled)).wait();
    assert.equal(await treasury.approved(supplier.address), enabled);
  });
test("uninitialized records have no disclosure", async () => {
  assert.equal(await audit.receipt(id("no record")), ZeroHash);
  assert.equal(await audit.disclosed(id("no record"), supplier.address), false);
  await assert.rejects(
    audit.disclose.staticCall(id("no record"), supplier.address),
    /invalid disclosure/,
  );
});
test("paused delegation, empty proof and deadline rules", async () => {
  await (await treasury.pause()).wait();
  await assert.rejects(
    treasury.recover.staticCall(ZeroHash, "0x"),
    /input replay/,
  );
  const { timestamp } = await rpc.getBlock("latest");
  await assert.rejects(
    auction.open.staticCall(id("expired"), timestamp, ZeroHash, "0x"),
    /invalid lot/,
  );
  await assert.rejects(
    auction.open.staticCall(id("fresh"), timestamp + 60, ZeroHash, "0x"),
    /fresh proof/,
  );
  assert.equal((await auction.lots(id("fresh"))).deadline, 0n);
});
test("archive stores and grants one receipt with a matching digest", async () => {
  const key = id("receipt");
  const r = await (await archive.commit([key], ["0x42"], [true])).wait();
  assert.equal(
    archive.interface.parseLog(r.logs[0]).args.digest,
    keccak256("0x42"),
  );
  await (await archive.grant(key, supplier.address)).wait();
  assert.equal(await archive.granted(key, supplier.address), true);
  assert.equal(await archive.granted(key, owner.address), false);
});
test("archive maximum batch fits local transaction budget", async () => {
  const keys = Array.from({ length: 4 }, (_, i) => id("max" + i)),
    data = "0x" + "ff".repeat(4096);
  const r = await (
    await archive.commit(
      keys,
      keys.map(() => data),
      keys.map(() => false),
      { gasLimit: 16000000 },
    )
  ).wait();
  console.log("4 x 4096 archive gas", String(r.gasUsed));
  assert.ok(r.gasUsed < 16000000n);
  for (const k of keys) assert.equal(await archive.payload(k), data);
});
test("invalid size and duplicate batches leave storage unchanged", async () => {
  const k = id("unwritten");
  for (const data of [
    ["0x12", "0x34"],
    ["0x" + "aa".repeat(4097)],
    Array(5).fill("0x01"),
  ]) {
    await assert.rejects(
      archive.commit.staticCall(
        data.map(() => k),
        data,
        data.map(() => false),
      ),
      /batch|duplicate or empty/,
    );
  }
  assert.equal(await archive.payload(k), "0x");
});

import { reconcile, save } from "../scripts/suite.mjs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Wallet } from "ethers";
test("deploy, verify, resume and reconcile without further sends", async () => {
  const file = join(
    mkdtempSync(join(tmpdir(), "vaultveil-")),
    "deployment.json",
  );
  const w = Wallet.createRandom().connect(rpc);
  await rpc.send("hardhat_setBalance", [w.address, "0x56BC75E2D63100000"]);
  const { manifest } = await reconcile(rpc, file, w);
  assert.equal(await rpc.getTransactionCount(w.address), 5);
  assert.deepEqual((await reconcile(rpc, file)).manifest, manifest);
  assert.deepEqual((await reconcile(rpc, file, w)).manifest, manifest);
  const journal = JSON.parse(readFileSync(file));
  delete journal.bind_issuer;
  save(file, journal);
  assert.deepEqual((await reconcile(rpc, file, w)).manifest, manifest);
  assert.equal(await rpc.getTransactionCount(w.address), 5);
  save(file, { ...journal, VaultVeilAuction: null });
  await assert.rejects(reconcile(rpc, file, w), /Incomplete deployment/);
  save(file, { ...journal, chainId: 56 });
  await assert.rejects(reconcile(rpc, file, w), /Wrong chain/);
  save(file, { ...journal, SelectiveAuditRegistry: journal.VaultVeilAuction });
  await assert.rejects(reconcile(rpc, file, w), /Transaction mismatch/);
  assert.equal(await rpc.getTransactionCount(w.address), 5);
});

import { mkdirSync as makeDirectory } from "node:fs";
import { checkRelease } from "../scripts/release.mjs";
import { settlement } from "../packages/network.ts";
test("published asset address equals the treasury settlement token", async () => {
  assert.equal(await treasury.token(), settlement.address);
  assert.notEqual(await treasury.token(), settlement.base.address);
});
test("two supplier records remain independent across a policy update", async () => {
  const other = await rpc.getSigner(2);
  await (await auction.accredit(other.address, true)).wait();
  await (await treasury.approveVendor(supplier.address, true)).wait();
  await (await treasury.pause()).wait();
  assert.equal(await auction.accredited(other.address), true);
  assert.equal(await treasury.approved(other.address), false);
  assert.equal(await treasury.approved(supplier.address), true);
  assert.equal(await treasury.agent(), ZeroAddress);
  await (await auction.accredit(other.address, false)).wait();
  await (await treasury.approveVendor(supplier.address, false)).wait();
});
test("verified runtime manifest matches both frontend copies", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vaultveil-release-"));
  const file = join(dir, "deployment.json");
  const w = Wallet.createRandom().connect(rpc);
  await rpc.send("hardhat_setBalance", [w.address, "0x56BC75E2D63100000"]);
  const { manifest } = await reconcile(rpc, file, w);
  for (const folder of ["web/public", "dist"]) {
    makeDirectory(join(dir, folder), { recursive: true });
    save(join(dir, folder, "deployment.json"), manifest);
  }
  const checked = await reconcile(rpc, file);
  checkRelease(checked.manifest, dir);
  save(join(dir, "dist", "deployment.json"), { chainId: 97 });
  assert.throws(
    () => checkRelease(checked.manifest, dir),
    /App manifest mismatch/,
  );
  assert.equal(await rpc.getTransactionCount(w.address), 5);
});

test("only the institution manages delegation, recovery and disclosure", async () => {
  for (const [contract, method, args] of [
    [treasury, "pause", []],
    [treasury, "recover", [ZeroHash, "0x"]],
    [treasury, "configure", [supplier.address, ZeroHash, ZeroHash, "0x"]],
    [audit, "disclose", [id("none"), supplier.address]],
    [auction, "accredit", [supplier.address, true]],
  ])
    await assert.rejects(
      contract.connect(supplier)[method].staticCall(...args),
      /institution only/,
    );
  assert.equal(await treasury.agent(), ZeroAddress);
});
test("paused treasury accepts neither invoice nor procurement processing", async () => {
  await (await treasury.pause()).wait();
  for (const [op, args] of [
    ["spend", [id("invoice"), supplier.address, ZeroHash, "0x"]],
    ["settle", [id("lot"), supplier.address]],
  ])
    await assert.rejects(
      treasury.connect(supplier)[op].staticCall(...args),
      /agent only/,
    );
  assert.equal(await treasury.agent(), ZeroAddress);
});
test("absent encrypted input cannot configure a policy or consume a lot", async () => {
  const key = id("no input");
  const { timestamp } = await rpc.getBlock("latest");
  await assert.rejects(
    auction.open.staticCall(key, timestamp + 100, ZeroHash, "0x"),
    /fresh proof/,
  );
  await assert.rejects(
    treasury.configure.staticCall(supplier.address, ZeroHash, ZeroHash, "0x"),
    /input replay/,
  );
  assert.equal((await auction.lots(key)).deadline, 0n);
  assert.equal(await treasury.single(), ZeroHash);
  assert.equal(await treasury.daily(), ZeroHash);
});
test("archive grants apply only to the named receipt and auditor", async () => {
  const keys = [id("alpha"), id("beta"), id("private")];
  await (
    await archive.commit(keys, ["0x11", "0x22", "0x33"], [true, true, false])
  ).wait();
  await (await archive.grant(keys[0], supplier.address)).wait();
  assert.equal(await archive.granted(keys[0], supplier.address), true);
  for (const k of keys.slice(1))
    assert.equal(await archive.granted(k, supplier.address), false);
  await assert.rejects(archive.grant.staticCall(keys[2], supplier.address));
  await assert.rejects(archive.grant.staticCall(keys[0], supplier.address));
});
