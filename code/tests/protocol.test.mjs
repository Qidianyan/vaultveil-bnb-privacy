import { testState } from "./bsc-state.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import lib from "node-tfhe";
import { readFileSync } from "node:fs";
import { Interface, id, ZeroAddress, ZeroHash } from "ethers";
import { ledger } from "../packages/ledger.ts";
import { allowed, session, positive, MAX } from "../packages/session.ts";
import { buildQuote } from "../intents/quote.ts";
import { timestampedNonce } from "../intents/identity.ts";

const fixture = async (ceiling, offers) => {
  const s = await session(lib);
  await s.action("open", [ceiling]);
  for (const x of offers) await s.action("bid", [x]);
  await s.action("close", []);
  return s;
};
test("6-place fixed point and uint64 bounds", () => {
  assert.equal(positive("18446744073709.551615"), MAX);
  for (const n of ["", "0", "-1", "0.0000001", "1e3", "18446744073709.551616"])
    assert.throws(() => positive(n));
});
test("lowest eligible offer wins, stable order on ties and closed lot rejects changes", async () => {
  const s = await fixture("50", ["51", "50", "49", "49"]);
  assert.equal(await s.action("read", ["Winner"]), "3");
  assert.equal(await s.action("read", ["Award"]), "49000000");
  await assert.rejects(s.action("bid", ["48"]));
  await assert.rejects(s.action("close", []));
  await assert.rejects(s.action("read", ["Offer 03"]));
  assert.notEqual(s.rows[3].digest, s.rows[4].digest);
});
test("inclusive reserve and no qualifying offer", async () => {
  const a = await fixture("1", ["1"]);
  assert.equal(await a.action("read", ["Award"]), "1000000");
  const b = await fixture("1", ["1.000001"]);
  assert.equal(await b.action("read", ["Award"]), "0");
  await assert.rejects(b.action("settle", []));
});
test("TFHE outputs isolated by archive grant, replay refused", async () => {
  const s = await fixture("10", ["7"]);
  await assert.rejects(s.action("audit", ["Award"]), /denied/);
  await assert.rejects(s.action("grant", ["Ceiling"]), /EVM/);
  await s.action("grant", ["Award"]);
  assert.equal(await s.action("audit", ["Award"]), "7000000");
  await assert.rejects(s.action("grant", ["Award"]), /EVM/);
  await assert.rejects(s.action("audit", ["Winner"]), /denied/);
  await assert.rejects(s.action("audit", ["Offer 01"]), /denied/);
});
test("award feeds policy exactly once, blocked spend does not debit, UTC rollover", async () => {
  const s = await fixture("10", ["7"]);
  await s.action("policy", ["7", "10"]);
  const spend = (n, ref, day = 0) =>
    s.action("spend", [n, ref], day * 86400000);
  assert.equal(await spend("7.000001", "over"), "Blocked");
  assert.equal(await s.action("read", ["Receipt over"]), "0");
  assert.equal(await s.action("settle", [], 0), "Approved");
  await assert.rejects(s.action("settle", [], 0), /EVM/);
  assert.equal(await s.action("read", ["Receipt Award"]), "7000000");
  assert.ok(!JSON.stringify(s.rows).includes("scopedKey"));
  assert.equal(await spend("3", "limit"), "Approved");
  await assert.rejects(spend("3", "limit"), /EVM/);
  assert.equal(await spend("0.000001", "excess"), "Blocked");
  assert.equal(await spend("7", "next", 1), "Approved");
  await assert.rejects(s.action("read", ["Daily"]));
});
test("remaining-room arithmetic cannot wrap at 2^64 or after tightening", () => {
  assert.equal(allowed(MAX, MAX, MAX, 0n), true);
  assert.equal(allowed(MAX, MAX, MAX, 1n), false);
  assert.equal(allowed(1n, MAX, 5n, 6n), false);
  assert.equal(allowed(0n, 1n, 1n, 0n), false);
});
const art = (n) => JSON.parse(readFileSync("artifacts/" + n + ".json"));
async function deploy(w, name, ...args) {
  const a = art(name),
    iface = new Interface(a.abi);
  const { address } = await w.send(
    a.bytecode + iface.encodeDeploy(args).slice(2),
  );
  return {
    address,
    invoke: (actor, method, ...args) =>
      actor.send(iface.encodeFunctionData(method, args), address),
  };
}
test("EVM archive rejects foreign write and grant", async () => {
  const evm = await ledger(),
    owner = await evm.actor(),
    outsider = await evm.actor();
  const c = await deploy(owner, "CipherArchive");
  const row = [[id("record")], ["0x01"], [true]];
  await assert.rejects(c.invoke(outsider, "commit", ...row), /EVM/);
  await c.invoke(owner, "commit", ...row);
  await assert.rejects(
    c.invoke(outsider, "grant", id("record"), outsider.address),
    /EVM/,
  );
});
test("EVM rejects production contracts outside BSC testnet", async () => {
  const w = await (await ledger()).actor();
  await assert.rejects(deploy(w, "VaultVeilAuction"), /EVM/);
});
test("chain-97 bytecode executes bindings, role checks and fail-closed paths before FHE", async () => {
  const snapshot = await testState();
  const evm = await ledger(97, new Map([[snapshot.token, snapshot.runtime]])),
    w = await evm.actor(),
    other = await evm.actor();
  const a = await deploy(w, "VaultVeilAuction"),
    r = await deploy(w, "SelectiveAuditRegistry");
  // Chain-97 proxy code only. This constructor test makes no token calls.
  const t = await deploy(
    w,
    "VaultVeilAgentTreasury",
    a.address,
    r.address,
    snapshot.token,
  );
  for (const c of [a, r]) {
    await assert.rejects(c.invoke(other, "bind", t.address));
    await c.invoke(w, "bind", t.address);
    await assert.rejects(c.invoke(w, "bind", t.address));
  }
  await t.invoke(w, "approveVendor", other.address, true);
  await t.invoke(w, "pause");
  await a.invoke(w, "accredit", other.address, true);
  for (const [c, who, method, ...args] of [
    [a, other, "accredit", other.address, true],
    [t, other, "recover", ZeroHash, "0x"],
    [a, other, "open", id("lot"), 100, ZeroHash, "0x"],
    [a, w, "open", id("lot"), 100, ZeroHash, "0x"],
    [a, w, "close", id("lot")],
    [a, other, "bid", id("lot"), ZeroHash, "0x"],
    [a, other, "allocation", id("lot"), other.address],
    [r, other, "record", id("receipt"), ZeroHash],
    [r, w, "disclose", id("receipt"), other.address],
    [t, other, "configure", other.address, ZeroHash, ZeroHash, "0x"],
    [t, other, "approveVendor", other.address, true],
    [t, w, "approveVendor", ZeroAddress, true],
    [t, other, "pause"],
    [t, other, "settle", id("lot"), other.address],
    [t, other, "spend", id("invoice"), other.address, ZeroHash, "0x"],
  ])
    await assert.rejects(c.invoke(who, method, ...args), /EVM/);
});
test("1Click dry request retains exact decimal scaling and confidentiality", () => {
  const q = buildQuote(50700000000n);
  assert.equal(q.amount, "50700000000000000000000");
  assert.equal(q.dry, true);
  assert.equal(q.confidentiality, "basic");
  assert.throws(() => buildQuote(0n));
  const nonce = Buffer.from(timestampedNonce(123, "01020304"), "base64");
  assert.equal(nonce.length, 32);
  assert.equal(nonce.readBigUInt64LE(17), 123000000n);
});

test("TFHE maximum value survives storage, award and payment", async () => {
  const max = "18446744073709.551615";
  const s = await fixture(max, [max, max]);
  assert.equal(await s.action("read", ["Winner"]), "1");
  assert.equal(await s.action("read", ["Award"]), String(MAX));
  await s.action("policy", [max, max]);
  assert.equal(await s.action("settle", [], 0), "Approved");
  assert.equal(await s.action("spend", ["0.000001", "min"], 1), "Blocked");
  assert.equal(await s.action("read", ["Receipt Award"]), String(MAX));
});
test("TFHE session isolates simultaneous actions and resumes after validation", async () => {
  const s = await session(lib);
  await assert.rejects(s.action("open", ["1.0000001"]), /six decimals/);
  const opening = s.action("open", ["2"]);
  await assert.rejects(s.action("bid", ["1"]), /pending/);
  await opening;
  await s.action("bid", ["0.000001"]);
  await s.action("close", []);
  assert.equal(await s.action("read", ["Award"]), "1");
});
test("UTC midnight boundary and independent receipt permissions", async () => {
  const s = await session(lib);
  await s.action("policy", ["1", "1"]);
  for (const [ref, time, status] of [
    ["a", 86399998, "Approved"],
    ["b", 86399999, "Blocked"],
    ["c", 86400000, "Approved"],
  ]) {
    assert.equal(await s.action("spend", ["1", ref], time), status);
  }
  await s.action("grant", ["Receipt b"]);
  assert.equal(await s.action("audit", ["Receipt b"]), "0");
  for (const name of ["Receipt a", "Receipt c"])
    await assert.rejects(s.action("audit", [name]), /denied/);
});

test("zero offer validation preserves numbering and the earliest tied winner", async () => {
  const s = await session(lib);
  await s.action("open", ["1"]);
  await assert.rejects(s.action("bid", ["0"]), /uint64/);
  assert.equal(s.rows.filter((r) => r.name.startsWith("Offer")).length, 0);
  for (const price of ["1", "1"]) await s.action("bid", [price]);
  await s.action("close", []);
  assert.equal(await s.action("read", ["Winner"]), "1");
  assert.equal(await s.action("read", ["Award"]), "1000000");
});
test("auditor display changes only on confirmed receipt grant", async () => {
  const s = await fixture("5", ["3"]);
  await s.action("policy", ["3", "6"]);
  await s.action("settle", []);
  await s.action("grant", ["Receipt Award"]);
  assert.deepEqual(
    s.rows.filter((r) => r.granted).map((r) => r.name),
    ["Receipt Award"],
  );
  await assert.rejects(s.action("audit", ["Award"]), /denied/);
  assert.equal(await s.action("audit", ["Receipt Award"]), "3000000");
});
