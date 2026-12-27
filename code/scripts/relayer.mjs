import { TestnetProvider } from "../packages/rpc.ts";
import { ZamaSDK } from "@zama-fhe/sdk";
import { node, bscTestnet } from "@zama-fhe/sdk/node";
import { createConfig } from "@zama-fhe/sdk/ethers";
import { Wallet, Contract, dataLength } from "ethers";
import { config, token, executor } from "../packages/network.ts";
const network =
  process.env.BSC_TESTNET_RPC_URL || "https://bsc-testnet-rpc.publicnode.com";
const provider = new TestnetProvider(network);
let instance;
try {
  if (new URL(network).protocol !== "https:") throw Error("HTTPS RPC required");
  if ((await provider.getNetwork()).chainId !== 97n) throw Error("Wrong chain");
  const participant = Wallet.createRandom().connect(provider);
  if (
    bscTestnet.id !== 97 ||
    bscTestnet.aclContractAddress.toLowerCase() !==
      config.aclContractAddress.toLowerCase()
  )
    throw Error("Chain configuration mismatch");
  instance = new ZamaSDK(
    createConfig({
      chains: [{ ...bscTestnet, network }],
      relayers: { 97: node({ timeout: 120000 }) },
      signer: participant,
      telemetry: false,
    }),
  );
  const { encryptedValues: handles, inputProof } = await instance.encrypt({
    values: [{ type: "euint64", value: 1n }],
    contractAddress: token,
    userAddress: participant.address,
  });
  console.log(
    "Input handle bytes",
    dataLength(handles[0]),
    "proof bytes",
    dataLength(inputProof),
  );
  const verify = new Contract(
    executor,
    ["function verifyInput(bytes32,address,bytes,uint8) returns(bytes32)"],
    provider,
  );
  const output = await verify.verifyInput.staticCall(
    handles[0],
    participant.address,
    inputProof,
    5,
    { from: token },
  );
  if (output !== handles[0]) throw Error("Proof not confirmed");
  console.log("Chain 97 executor accepted euint64 proof via eth_call");
} catch (e) {
  console.error("Relayer check incomplete", e.code || e.name, e.cause?.name);
  process.exitCode = 1;
} finally {
  instance?.terminate();
  provider.destroy();
}
// The native proof worker pool can keep the CLI alive after SDK shutdown.
await Promise.all(
  [process.stdout, process.stderr].map(
    (stream) => new Promise((resolve) => stream.write("", resolve)),
  ),
);
process.exit(process.exitCode ?? 0);
