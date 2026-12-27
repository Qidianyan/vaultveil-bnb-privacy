import assert from "node:assert/strict";
import { keccak256 } from "ethers";
import snapshot from "./token-runtime.json" with { type: "json" };
import { TestnetProvider } from "../packages/rpc.ts";
import { token } from "../packages/network.ts";

// Offline constructor tests use the archived proxy bytecode only. Live runs
// require a fresh chain-97 read and never fall back to the archive.
export async function testState() {
  if (process.env.LIVE_FORK !== "1") {
    assert.equal(snapshot.token, token);
    assert.equal(keccak256(snapshot.runtime), snapshot.hash);
    return { token, runtime: snapshot.runtime };
  }
  const url =
    process.env.BSC_TESTNET_RPC_URL || "https://bsc-testnet-rpc.publicnode.com";
  const remote = new TestnetProvider(url);
  try {
    assert.equal((await remote.getNetwork()).chainId, 97n);
    const blockNumber = await remote.getBlockNumber();
    const runtime = await remote.getCode(token, blockNumber);
    assert.notEqual(runtime, "0x");
    console.log("BSC 97 public state block", blockNumber);
    return { token, runtime, forking: { url, blockNumber, enabled: true } };
  } finally {
    remote.destroy();
  }
}
export async function checkProxy(rpc, state) {
  if (!state.forking)
    await rpc.send("hardhat_setCode", [state.token, state.runtime]);
  assert.equal(await rpc.getCode(state.token), state.runtime);
}
