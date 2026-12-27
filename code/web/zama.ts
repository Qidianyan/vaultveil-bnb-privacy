import { disposable } from "../packages/disposable.ts";
import { TestnetProvider } from "../packages/rpc.ts";
import { MemoryStorage, ZamaSDK } from "@zama-fhe/sdk";
import { web } from "@zama-fhe/sdk/web";
import { bscTestnet } from "@zama-fhe/sdk/chains";
import { createConfig } from "@zama-fhe/sdk/ethers";
import type { Signer, Eip1193Provider } from "ethers";
import type { FheChain } from "@zama-fhe/sdk/chains";

export function createSession(signer: Signer, e: Eip1193Provider | string) {
  const chain = { ...bscTestnet, network: e as FheChain["network"] };
  if (chain.id !== 97) throw Error("Wrong chain");
  return new ZamaSDK(
    createConfig({
      chains: [chain],
      signer,
      relayers: { 97: web({ offloadEncrypt: true, timeout: 120000 }) },
      storage: new MemoryStorage(),
      permitTTL: 1,
      telemetry: false,
    }),
  );
}
import { initFhevmRuntime as init } from "@fhevm/sdk/viem";
import { JsonRpcProvider, VoidSigner, ZeroAddress } from "ethers";

export async function initFhevmRuntime() {
  // Construct through the same SDK adapter so both paths use the same runtime defaults.
  const provider = new JsonRpcProvider(String(bscTestnet.network), 97, {
    staticNetwork: true,
  });
  try {
    const instance = new ZamaSDK(
      createConfig({
        chains: [bscTestnet],
        signer: new VoidSigner(ZeroAddress, provider),
        relayers: { 97: web({ offloadEncrypt: true }) },
        storage: new MemoryStorage(),
        telemetry: false,
      }),
    );
    try {
      await init();
    } finally {
      instance.terminate();
    }
  } finally {
    provider.destroy();
  }
}

// No injected provider, user data or transaction is involved in this check.
import { Contract, dataLength } from "ethers";
import { token, executor } from "../packages/network.ts";
export async function verifyLiveInput() {
  const url = "https://bsc-testnet-rpc.publicnode.com";
  const provider = new TestnetProvider(url);
  const participant = disposable().connect(provider);
  let sdk: ZamaSDK | undefined;
  try {
    if ((await provider.getNetwork()).chainId !== 97n)
      throw Error("Wrong chain");
    sdk = createSession(participant, url);
    const { encryptedValues, inputProof } = await sdk.encrypt({
      values: [{ type: "euint64", value: 1n }],
      contractAddress: token,
      userAddress: participant.address as `0x${string}`,
    });
    const verifier = new Contract(
      executor,
      ["function verifyInput(bytes32,address,bytes,uint8) returns(bytes32)"],
      provider,
    );
    const checked = await verifier.verifyInput.staticCall(
      encryptedValues[0],
      participant.address,
      inputProof,
      5,
      { from: token },
    );
    if (checked !== encryptedValues[0] || dataLength(checked) !== 32)
      throw Error("Input check failed");
    return (
      "BSC 97 accepted a test input · " +
      dataLength(inputProof) +
      " proof bytes · read only"
    );
  } finally {
    sdk?.terminate();
    provider.destroy();
  }
}
