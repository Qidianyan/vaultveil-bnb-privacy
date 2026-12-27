import test from "node:test";
import assert from "node:assert/strict";
import { settlement, token, underlying } from "../packages/network.ts";
import { formatTestAmount } from "../packages/asset.ts";
import { allowed, MAX, positive } from "../packages/session.ts";
import { steps, checkEnvironment } from "../scripts/selfcheck.mjs";

test("BSC test denominations retain exact sponsor symbols and addresses", () => {
  assert.equal(settlement.address, token);
  assert.equal(settlement.base.address, underlying);
  assert.notEqual(token, underlying);
  assert.equal(settlement.standard, "ERC-7984");
  assert.equal(settlement.base.standard, "ERC-20");
  assert.equal(settlement.base.symbol, "USDCMock");
  assert.equal(settlement.base.decimals, 6);
  assert.equal(settlement.interfaceId, "0x4958f2a4");
});
test("decrypted zero, minimum and maximum all display test units", () => {
  for (const [units, expected] of [
    [0n, "0.0"],
    ["1", "0.000001"],
    [MAX, "18446744073709.551615"],
  ])
    assert.equal(formatTestAmount(units), expected + " cUSDCMock (testnet)");
});
test("shared payment limits account for an award and an invoice in either order", () => {
  for (const [a, b] of [
    ["4", "5"],
    ["5", "4"],
    ["0.000001", "4.999999"],
  ]) {
    const cap = positive("5"),
      day = positive("10");
    let spent = 0n;
    for (const n of [a, b]) {
      assert.equal(allowed(positive(n), cap, day, spent), true);
      spent += positive(n);
    }
    assert.equal(allowed(day - spent, cap, day, spent), true);
    assert.equal(allowed(day - spent + 1n, cap, day, spent), false);
    assert.equal(allowed(positive("5"), cap, day, 0n), true);
  }
});
test("joint award and invoice sample has adequate daily room but a lower individual cap", () => {
  const cap = positive("5"),
    day = positive("10"),
    award = positive("4"),
    invoice = positive("6");
  assert.equal(allowed(award, cap, day, 0n), true);
  assert.equal(award + invoice, day);
  assert.equal(allowed(invoice, cap, day, award), false);
  assert.equal(allowed(invoice, invoice, day, award), true);
});
test("self-check isolates signer configuration, mandates fresh forks and never dispatches a deployment", () => {
  const env = checkEnvironment({
    PATH: "bin",
    BSC_TESTNET_CONFIRM: "97",
    LIVE_FORK: "0",
    NODE_OPTIONS: "unused",
  });
  assert.deepEqual(env, { PATH: "bin", LIVE_FORK: "1" });
  for (const journal of [true, false]) {
    const plan = steps(journal);
    assert.deepEqual(
      plan
        .filter(([, f]) => f === "scripts/network.mjs")
        .map(([, , action]) => action),
      journal ? ["check", "release"] : ["check"],
    );
    assert.equal(plan.at(-1)[1], "tests/browser.mjs");
    assert.ok(
      plan.every(([, ...args]) =>
        args.every((arg) => !arg.includes("env-file")),
      ),
    );
  }
});
