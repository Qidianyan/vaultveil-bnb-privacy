import { createVM, runTx } from "@ethereumjs/vm";
import { Mainnet, createCustomCommon } from "@ethereumjs/common";
import {
  createAccount,
  createAddressFromPrivateKey,
  createAddressFromString,
} from "@ethereumjs/util";
import { createLegacyTx } from "@ethereumjs/tx";
import {
  Interface,
  hexlify,
  getBytes,
  randomBytes,
  id,
  keccak256,
} from "ethers";
import archive from "../artifacts/CipherArchive.json" with { type: "json" };

export async function ledger(
  chainId = 31337,
  genesisCode: ReadonlyMap<string, string> = new Map(),
) {
  const common = createCustomCommon({ chainId }, Mainnet, {
    hardfork: "cancun",
  });
  const vm = await createVM({ common });
  for (const [address, code] of genesisCode)
    await vm.stateManager.putCode(
      createAddressFromString(address),
      getBytes(code),
    );
  async function actor() {
    const key = randomBytes(32),
      sender = createAddressFromPrivateKey(key);
    await vm.stateManager.putAccount(
      sender,
      createAccount({ balance: 10n ** 20n }),
    );
    async function send(data: string, to?: string) {
      const nonce = (await vm.stateManager.getAccount(sender))!.nonce;
      const tx = createLegacyTx(
        {
          nonce,
          gasPrice: 10n ** 9n,
          gasLimit: 16000000n,
          to: to ? createAddressFromString(to) : undefined,
          data: getBytes(data),
        },
        { common },
      ).sign(key);
      const result = await runTx(vm, { tx });
      if (result.execResult.exceptionError)
        throw Error("EVM rejected transaction");
      return {
        tx: hexlify(tx.hash()),
        address: result.createdAddress?.toString(),
      };
    }
    return { send, address: sender.toString() };
  }
  async function read(to: string, data: string) {
    const r = await vm.evm.runCall({
      to: createAddressFromString(to),
      data: getBytes(data),
      isStatic: true,
    });
    if (r.execResult.exceptionError) throw Error("EVM read failed");
    return hexlify(r.execResult.returnValue);
  }
  return { actor, read };
}
export type Entry = { name: string; cipher: string; receipt: boolean };
export async function archiveSession() {
  const evm = await ledger(),
    owner = await evm.actor(),
    auditor = await evm.actor();
  const address = (await owner.send(archive.bytecode)).address!;
  const abi = new Interface(archive.abi);
  const send = (method: string, args: unknown[]) =>
    owner.send(abi.encodeFunctionData(method, args), address);
  const read = async (method: string, args: unknown[]) =>
    abi.decodeFunctionResult(
      method,
      await evm.read(address, abi.encodeFunctionData(method, args)),
    )[0];
  async function commit(rows: Entry[]) {
    const { tx } = await send("commit", [
      rows.map((r) => id(r.name)),
      rows.map((r) => r.cipher),
      rows.map((r) => r.receipt),
    ]);
    return rows.map((row) => ({ ...row, tx, digest: keccak256(row.cipher) }));
  }
  return {
    address,
    auditor: auditor.address,
    commit,
    async payload(name: string) {
      return String(await read("payload", [id(name)]));
    },
    grant: (name: string) => send("grant", [id(name), auditor.address]),
    granted: async (name: string) =>
      Boolean(await read("granted", [id(name), auditor.address])),
  };
}
