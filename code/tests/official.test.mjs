import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getAddress } from "ethers";
import { bscTestnet } from "@zama-fhe/sdk/chains";
import {
  config,
  executor,
  token,
  protocolConfig,
  underlying,
  wrapperRegistry,
} from "../packages/network.ts";
const abi = JSON.parse(readFileSync("artifacts/abi.json"));
const entry = (contract, name) =>
  abi[contract].find((f) => f.name === name && f.type === "function");
const auction = "VaultVeilAuction",
  treasury = "VaultVeilAgentTreasury";
test("installed SDK matches host, gateway, registry and relayer settings", () => {
  const { chainId, ...fields } = config;
  assert.equal(bscTestnet.id, chainId);
  assert.equal(bscTestnet.registryAddress, wrapperRegistry);
  for (const [name, value] of Object.entries(fields))
    assert.equal(bscTestnet[name], value, name);
});
test("BSC Solidity config matches release input and chain-97 application", () => {
  const { sources, settings } = JSON.parse(
    readFileSync("artifacts/input.json"),
  );
  assert.equal(settings.evmVersion, "cancun");
  const source = sources["@fhevm/solidity/config/ZamaConfig.sol"].content;
  const section = source.match(/function _getBscTestnetConfig\(\)[^}]+/)[0];
  for (const [name, address] of Object.entries({
    ACLAddress: config.aclContractAddress,
    CoprocessorAddress: executor,
    KMSVerifierAddress: config.kmsContractAddress,
  })) {
    const hex = section.match(new RegExp(name + ":\\s*(0x[0-9a-fA-F]{40})"))[1];
    assert.equal(getAddress(hex), getAddress(address));
  }
  assert.equal(config.chainId, 97);
  assert.equal(config.gatewayChainId, 10901);
  const addrs = [
    config.aclContractAddress,
    executor,
    config.kmsContractAddress,
    config.inputVerifierContractAddress,
    protocolConfig,
    wrapperRegistry,
    underlying,
    token,
  ].map((a) => getAddress(a));
  assert.equal(new Set(addrs).size, 8);
  assert.ok(sources["contracts/" + treasury + ".sol"].content.includes(token));
});
test("five encrypted entry points match handle count and proof ABI", () => {
  for (const [contract, method, prefix, count] of [
    [auction, "open", ["bytes32", "uint64"], 1],
    [auction, "bid", ["bytes32"], 1],
    [treasury, "configure", ["address"], 2],
    [treasury, "spend", ["bytes32", "address"], 1],
    [treasury, "recover", [], 1],
  ]) {
    const inputs = entry(contract, method).inputs;
    assert.deepEqual(
      inputs.map((x) => x.internalType),
      [...prefix, ...Array(count).fill("externalEuint64"), "bytes"],
    );
    assert.deepEqual(
      inputs.map((x) => x.type),
      [...prefix, ...Array(count).fill("bytes32"), "bytes"],
    );
  }
});
test("public award and receipt getters preserve FHE handle types", () => {
  for (const [contract, name, types] of [
    [auction, "lots", ["uint64", "bool", "euint64", "euint64", "eaddress"]],
    [auction, "allocation", ["euint64"]],
    ["SelectiveAuditRegistry", "receipt", ["euint64"]],
    [treasury, "spent", ["euint64"]],
  ]) {
    const outputs = entry(contract, name).outputs;
    assert.deepEqual(
      outputs.map((x) => x.internalType),
      types,
    );
    for (const output of outputs.filter((x) => x.internalType.startsWith("e")))
      assert.equal(output.type, "bytes32");
  }
});
