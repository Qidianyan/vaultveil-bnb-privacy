import test from "node:test";
import assert from "node:assert/strict";
import { formatUnits, ZeroAddress, ZeroHash, id, getAddress } from "ethers";
import {
  requireTestnet,
  checkAccount,
  validateFields,
  lotDeadline,
  lotDate,
} from "../web/validation.ts";
import { positive, allowed, MAX } from "../packages/session.ts";
import { token, executor } from "../packages/network.ts";
import { bscTestnet } from "@zama-fhe/sdk/chains";
import { config } from "../packages/network.ts";
import { buildQuote } from "../intents/quote.ts";

test("SDK and application use one BSC configuration", () => {
  assert.equal(config.chainId, bscTestnet.id);
  for (const [k, v] of Object.entries(config)) {
    if (k === "chainId") continue;
    assert.equal(
      String(v).toLowerCase(),
      String(bscTestnet[k]).toLowerCase(),
      k,
    );
  }
});
test("wallet chain 97 in hexadecimal only", () => {
  requireTestnet("0x61");
  for (const v of ["0x38", "0x1", "97", null, 97, "0x"])
    assert.throws(() => requireTestnet(v), /Switch/);
});
test("the selected signer must remain first", () => {
  checkAccount([token.toLowerCase()], token);
  for (const v of [[], [executor, token], null])
    assert.throws(() => checkAccount(v, token));
});
test("checksummed recipient, receipt and address rules", () => {
  validateFields(
    ["Receipt ID", "Auditor address"],
    [id("r"), getAddress(executor)],
  );
  for (const a of [
    "",
    ZeroAddress,
    "alice",
    token.slice(1),
    token.slice(0, -1),
  ])
    assert.throws(() => validateFields(["Agent address"], [a]));
  for (const key of [ZeroHash, "0x00", id("a") + "ab"])
    assert.throws(() => validateFields(["Receipt ID"], [key]));
});
test("references, arity and no-argument pause", () => {
  validateFields([], []);
  validateFields(["Lot reference"], ["a".repeat(128)]);
  for (const ref of ["", " ", " a", "b\n", "x".repeat(129)])
    assert.throws(() => validateFields(["Invoice reference"], [ref]));
  assert.throws(() => validateFields(["Bid"], []));
  assert.throws(() => validateFields([], ["1"]));
});
test("deadline uses latest block and large timestamps render", () => {
  assert.equal(lotDeadline(100, "1"), 160n);
  assert.equal(lotDeadline(100, "99999"), 6000040n);
  assert.match(lotDate(160n), /1970/);
  assert.match(lotDate(MAX), /Unix seconds/);
  for (const m of ["0", "-1", "999999", "1.5", "1e2"])
    assert.throws(() => lotDeadline(100, m));
});
test("every amount field shares the six-place parser", () => {
  for (const label of [
    "Amount",
    "Ceiling",
    "Bid",
    "Per payment",
    "Daily limit",
  ]) {
    for (const v of ["0.000001", formatUnits(MAX, 6)])
      validateFields([label], [v]);
    for (const v of ["1e3", "0", "0.0000001", formatUnits(MAX + 1n, 6)])
      assert.throws(() => validateFields([label], [v]));
  }
});
test("uint64 decimal round trips and policy model, 4096 deterministic samples", () => {
  let seed = 97n;
  const next = () =>
    (seed = (seed * 6364136223846793005n + 1442695040888963407n) & MAX);
  for (let i = 0; i < 4096; i++) {
    const amount = next(),
      single = next(),
      daily = next(),
      prior = next();
    assert.equal(positive(formatUnits(amount, 6)), amount);
    assert.equal(
      allowed(amount, single, daily, prior),
      amount > 0n && amount <= single && prior + amount <= daily,
    );
  }
});
test("payment limits on the inclusive boundaries", () => {
  for (const n of [0n, 1n, MAX - 1n, MAX])
    for (const prior of [0n, 1n, MAX - 1n, MAX])
      for (const daily of [0n, 1n, MAX - 1n, MAX])
        for (const cap of [0n, 1n, MAX - 1n, MAX])
          assert.equal(
            allowed(n, cap, daily, prior),
            n > 0n && n <= cap && prior + n <= daily,
          );
});
test("dry route amounts retain full precision", () => {
  assert.equal(buildQuote(MAX).amount, String(MAX * 10n ** 12n));
  assert.throws(() => buildQuote(MAX + 1n));
});

import { canRetry, TestnetProvider } from "../packages/rpc.ts";
test("only read requests can retry a transport failure", () => {
  assert.throws(() => new TestnetProvider("http://localhost"), /HTTPS/);
  for (const error of [
    { code: "ECONNRESET" },
    { code: "TIMEOUT" },
    { response: { statusCode: 503 } },
  ]) {
    assert.equal(canRetry("eth_call", error), true);
    for (const method of [
      "eth_sendRawTransaction",
      "eth_sendTransaction",
      "eth_signTypedData_v4",
    ])
      assert.equal(canRetry(method, error), false);
  }
  assert.equal(canRetry("eth_call", { code: "CALL_EXCEPTION" }), false);
});

import { checkedInputs } from "../web/validation.ts";
test("SDK input context must match active contract, chain, signer and arity", () => {
  const scope = { contract: token, sender: executor, count: 1 };
  const context = { ...scope, chain: "0x61" };
  // Encoding fixtures only. These are never submitted to a verifier.
  const handles = [id("encoded handle")];
  assert.deepEqual(checkedInputs(scope, context, handles, "0x01"), [
    ...handles,
    "0x01",
  ]);
  for (const overrides of [
    { contract: executor },
    { sender: token },
    { chain: "0x38" },
  ])
    assert.throws(() =>
      checkedInputs(scope, { ...context, ...overrides }, handles, "0x01"),
    );
  for (const invalid of [[], [ZeroHash], ["0x12"], [...handles, ...handles]])
    assert.throws(() => checkedInputs(scope, context, invalid, "0x01"));
  for (const invalid of ["", "0x", "0x1", "not bytes"])
    assert.throws(() => checkedInputs(scope, context, handles, invalid));
});
