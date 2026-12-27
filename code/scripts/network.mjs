import { TestnetProvider } from "../packages/rpc.ts";
import { reconcile, save } from "./suite.mjs";
import { checkRelease } from "./release.mjs";
import fs from "node:fs";
import { Contract, Wallet, AbiCoder } from "ethers";
import {
  config,
  executor,
  token,
  protocolConfig,
  wrapperRegistry,
  underlying,
  settlement,
} from "../packages/network.ts";
const command = process.argv[2];
const rpc =
  process.env.BSC_TESTNET_RPC_URL || "https://bsc-testnet-rpc.publicnode.com";
const provider = new TestnetProvider(rpc);
const file = "deployment.json";
let lock = false;
async function main() {
  if (!["deploy", "check", "verify", "release", "publish"].includes(command))
    throw Error("Unknown operation");
  if (
    command === "deploy" &&
    (!process.env.BSC_TESTNET_PRIVATE_KEY ||
      process.env.BSC_TESTNET_CONFIRM !== "97")
  )
    throw Error("Set testnet key and BSC_TESTNET_CONFIRM=97");
  if (Number((await provider.getNetwork()).chainId) !== 97)
    throw Error("Wrong chain");
  const blockTag = await provider.getBlockNumber();
  const hosts = {
    executor,
    acl: config.aclContractAddress,
    kmsVerifier: config.kmsContractAddress,
    inputVerifier: config.inputVerifierContractAddress,
    protocolConfig,
    wrapperRegistry,
    underlying,
    token,
  };
  for (const [role, addr] of Object.entries(hosts)) {
    const code = await provider.getCode(addr, blockTag);
    if (code === "0x") throw Error("Missing code for " + role);
    console.log(role, addr, (code.length - 2) / 2, "bytes");
  }
  const meta = [
    "function decimals() view returns(uint8)",
    "function symbol() view returns(string)",
  ];
  const wrapped = new Contract(
    token,
    [
      ...meta,
      "function underlying() view returns(address)",
      "function rate() view returns(uint256)",
      "function supportsInterface(bytes4) view returns(bool)",
      "function confidentialBalanceOf(address) view returns(bytes32)",
    ],
    provider,
  );
  const base = new Contract(
    underlying,
    [
      ...meta,
      "function balanceOf(address) view returns(uint256)",
      "function allowance(address,address) view returns(uint256)",
      "function totalSupply() view returns(uint256)",
    ],
    provider,
  );
  const registry = new Contract(
    wrapperRegistry,
    [
      "function getTokenAddress(address) view returns(bool,address)",
      "function isConfidentialTokenValid(address) view returns(bool)",
    ],
    provider,
  );
  const [listed, registeredBase] = await registry.getTokenAddress(token, {
    blockTag,
  });
  if (
    !listed ||
    registeredBase !== underlying ||
    !(await registry.isConfidentialTokenValid(token, { blockTag }))
  )
    throw Error("Sponsor registry mismatch");
  if (
    (await wrapped.underlying({ blockTag })) !== underlying ||
    (await wrapped.rate({ blockTag })) !== 1n
  )
    throw Error("Wrapper or rate mismatch");
  if (!(await wrapped.supportsInterface(settlement.interfaceId, { blockTag })))
    throw Error("Missing ERC-7984 support");
  // Use public contract addresses only. Do not print balances or handles.
  const [supply, reserve, allowance, handle] = await Promise.all([
    base.totalSupply({ blockTag }),
    base.balanceOf(token, { blockTag }),
    base.allowance(token, wrapperRegistry, { blockTag }),
    wrapped.confidentialBalanceOf(wrapperRegistry, { blockTag }),
  ]);
  if (
    reserve > supply ||
    typeof allowance !== "bigint" ||
    !/^0x[0-9a-f]{64}$/i.test(handle)
  )
    throw Error("Test asset read mismatch");
  for (const [contract, asset] of [
    [wrapped, settlement],
    [base, settlement.base],
  ]) {
    if (
      (await contract.symbol({ blockTag })) !== asset.symbol ||
      (await contract.decimals({ blockTag })) !== BigInt(asset.decimals)
    )
      throw Error("Test asset metadata mismatch");
  }
  console.log(
    "BSC 97 block",
    blockTag,
    "registry valid, cUSDCMock ERC-7984 / USDCMock ERC-20, decimals 6 / 6, rate 1",
  );
  if (command === "check") return;
  const wallet =
    command === "deploy"
      ? new Wallet(process.env.BSC_TESTNET_PRIVATE_KEY, provider)
      : null;
  if (wallet && (await provider.getBalance(wallet.address)) === 0n)
    throw Error("Fund test signer");
  if (wallet) {
    const fd = fs.openSync("deployment.lock", "wx", 0o600);
    lock = true;
    fs.closeSync(fd);
  }
  const { manifest, sources } = await reconcile(provider, file, wallet);
  if (command === "release") checkRelease(manifest);
  if (wallet) {
    fs.mkdirSync("web/public", { recursive: true });
    save("web/public/deployment.json", manifest);
  }
  for (const { name, address, args } of sources) {
    if (command === "publish") {
      const key = process.env.ETHERSCAN_API_KEY;
      if (!key) throw Error("Missing explorer key");
      const form = new URLSearchParams({
        module: "contract",
        action: "verifysourcecode",
        optimizationUsed: "1",
        runs: "200",
        evmVersion: "cancun",
        contractaddress: address,
        sourceCode: fs.readFileSync("artifacts/input.json", "utf8"),
        codeformat: "solidity-standard-json-input",
        contractname: "contracts/" + name + ".sol:" + name,
        compilerversion: "v0.8.30+commit.73712a01",
        constructorArguments: AbiCoder.defaultAbiCoder()
          .encode(
            args.map(() => "address"),
            args,
          )
          .slice(2),
      });
      const result = await (
        await fetch(
          "https://api.etherscan.io/v2/api?" +
            new URLSearchParams({ chainid: "97", apikey: key }),
          {
            signal: AbortSignal.timeout(30000),
            method: "POST",
            body: form,
          },
        )
      ).json();
      if (result.status !== "1" && !/already verified/i.test(result.result))
        throw Error("Explorer declined");
      if (result.status === "1") {
        let verified = false;
        for (let attempt = 0; attempt < 12; attempt++) {
          await new Promise((resolve) => setTimeout(resolve, 5000));
          const query = new URLSearchParams({
            chainid: "97",
            module: "contract",
            action: "checkverifystatus",
            guid: result.result,
            apikey: key,
          });
          const status = await (
            await fetch("https://api.etherscan.io/v2/api?" + query, {
              signal: AbortSignal.timeout(30000),
            })
          ).json();
          if (status.status === "1") {
            verified = true;
            break;
          }
          if (!/pending|queue/i.test(status.result)) break;
        }
        if (!verified) throw Error("Explorer verification incomplete");
      }
      console.log(name, "source verified");
    }
  }
}
main()
  .catch((e) => {
    console.error(
      "Network step incomplete",
      e.code ??
        (/^[A-Za-z0-9 =_-]{1,59}$/.test(e.message)
          ? e.message
          : "Check RPC and signer"),
    );
    process.exitCode = 1;
  })
  .finally(() => {
    provider.destroy();
    if (lock) fs.unlinkSync("deployment.lock");
  });
