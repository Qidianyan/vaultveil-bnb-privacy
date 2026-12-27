import { fields, type Command } from "./commands";
import {
  BrowserProvider,
  Contract,
  type Eip1193Provider,
  getAddress,
  id,
  AbiCoder,
  keccak256,
} from "ethers";
import { formatTestAmount } from "../packages/asset.ts";
import abi from "../artifacts/abi.json";
import { token, config } from "../packages/network.ts";
import { positive } from "../packages/session.ts";
import {
  checkAccount,
  checkedInputs,
  requireTestnet,
  sessionProvider,
  validateFields,
  lotDate,
  lotDeadline,
} from "./validation";
export async function runtimeCheck() {
  const { initFhevmRuntime } = await import("./zama");
  await initFhevmRuntime();
}
function injected() {
  const e = (window as Window & { ethereum?: Eip1193Provider }).ethereum;
  if (!e) throw Error("No injected wallet. Install an EVM wallet to use BSC.");
  return e;
}
export async function switchTestnet() {
  const raw = injected();
  await raw.request({
    method: "wallet_switchEthereumChain",
    params: [{ chainId: "0x61" }],
  });
  requireTestnet(await raw.request({ method: "eth_chainId" }));
}
export async function connect() {
  const raw = injected();
  requireTestnet(await raw.request({ method: "eth_chainId" }));
  const accounts = await raw.request({ method: "eth_requestAccounts" });
  if (!Array.isArray(accounts) || !accounts.length)
    throw Error("No wallet account");
  const account = getAddress(accounts[0]);
  requireTestnet(await raw.request({ method: "eth_chainId" }));
  checkAccount(await raw.request({ method: "eth_accounts" }), account);
  return account;
}
export async function execute(
  command: Command,
  values: string[],
  account: string,
  active: () => boolean,
  onProof: (handles: string[], payment?: bigint) => void,
) {
  validateFields(fields[command], values);
  if (!account) throw Error("Connect wallet first");
  const e = sessionProvider(injected(), account, active),
    provider = new BrowserProvider(e);
  try {
    if ((await provider.getNetwork()).chainId !== 97n)
      throw Error("Switch your wallet to BSC Testnet · 97");
    checkAccount(await e.request({ method: "eth_accounts" }), account);
    const signer = await provider.getSigner(account);
    const res = await fetch("deployment.json", {
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok || !res.headers.get("content-type")?.includes("json"))
      throw Error("Deploy the suite and rebuild to enable BSC");
    const manifest = await res.json();
    const contracts = (
      [
        "VaultVeilAuction",
        "SelectiveAuditRegistry",
        "VaultVeilAgentTreasury",
      ] as const
    ).map((k) => new Contract(getAddress(manifest[k].address), abi[k], signer));
    const [auction, audit, treasury] = contracts;
    const owners = await Promise.all(contracts.map((c) => c.owner()));
    const entries = [
      manifest.VaultVeilAuction,
      manifest.SelectiveAuditRegistry,
      manifest.VaultVeilAgentTreasury,
    ];
    for (const entry of entries) {
      const code = await provider.getCode(entry.address);
      if (code === "0x" || keccak256(code) !== entry.runtimeHash)
        throw Error("Deployment mismatch");
    }
    if (
      manifest.chainId !== 97 ||
      new Set(owners).size !== 1 ||
      (await treasury.auction()) !== auction.target ||
      (await treasury.audit()) !== audit.target ||
      (await auction.treasury()) !== treasury.target ||
      (await audit.issuer()) !== treasury.target ||
      (await treasury.token()) !== token
    )
      throw Error("Deployment mismatch");

    const [a, b, c] = values;
    const lot = id(a || "");
    async function fhe() {
      const { createSession } = await import("./zama");
      return createSession(signer, e);
    }
    async function input(contract: Contract, ...amounts: string[]) {
      const scope = {
        contract: String(contract.target),
        sender: signer.address,
        count: amounts.length,
      };
      const f = await fhe();
      try {
        const { encryptedValues, inputProof } = await f.encrypt({
          values: amounts.map((value) => ({
            type: "euint64" as const,
            value: positive(value),
          })),
          contractAddress: String(contract.target) as `0x${string}`,
          userAddress: signer.address as `0x${string}`,
        });
        checkAccount(await e.request({ method: "eth_accounts" }), account);
        return checkedInputs(
          scope,
          {
            contract: String(contract.target),
            sender: account,
            chain: await e.request({ method: "eth_chainId" }),
          },
          encryptedValues,
          inputProof,
        );
      } finally {
        f.terminate();
      }
    }
    async function decrypt(contract: Contract, handles: string[]) {
      if (handles.some((h) => !BigInt(h))) throw Error("No handle");
      const f = await fhe();
      try {
        const result = await f.decryption.decryptValues(
          handles.map((handle) => ({
            encryptedValue: handle as `0x${string}`,
            contractAddress: String(contract.target) as `0x${string}`,
          })),
        );
        const decoded = handles.map((h) => result[h as `0x${string}`]);
        if (decoded.some((v) => v === undefined))
          throw Error("Missing KMS output");
        onProof(
          handles,
          command === "decrypt" ? BigInt(String(decoded[0])) : undefined,
        );
        return decoded;
      } finally {
        f.terminate();
      }
    }
    let tx,
      receiptId = "";
    const coder = AbiCoder.defaultAbiCoder();
    switch (command) {
      case "inspect": {
        const l = await auction.lots(lot);
        if (!l.deadline) throw Error("Unknown lot");
        return (
          (l.closed ? "Closed" : "Deadline " + lotDate(l.deadline)) +
          " · Ceiling " +
          l.ceiling +
          " · Price " +
          l.price +
          " · Winner " +
          l.winner
        );
      }
      case "open":
        const cap = await input(auction, b);
        tx = await auction.open(
          lot,
          lotDeadline((await provider.getBlock("latest"))!.timestamp, c),
          ...cap,
        );
        break;
      case "bid":
        tx = await auction.bid(lot, ...(await input(auction, b)));
        break;
      case "close":
        tx = await auction.close(lot);
        break;
      case "award": {
        const l = await auction.lots(lot);
        if (!l.closed) throw Error("Lot still open");
        const [price, winner] = await decrypt(auction, [l.price, l.winner]);
        return formatTestAmount(String(price)) + " · " + winner;
      }
      case "configure":
        tx = await treasury.configure(
          getAddress(a),
          ...(await input(treasury, b, c)),
        );
        break;
      case "approveVendor":
        tx = await treasury.approveVendor(getAddress(a), true);
        break;
      case "removeBidder":
        tx = await auction.accredit(getAddress(a), false);
        break;
      case "accredit":
        tx = await auction.accredit(getAddress(a), true);
        break;
      case "revoke":
        tx = await treasury.approveVendor(getAddress(a), false);
        break;
      case "recover":
        tx = await treasury.recover(...(await input(treasury, a)));
        break;
      case "pause":
        tx = await treasury.pause();
        break;
      case "fund": {
        const asset = new Contract(
          token,
          [
            "function confidentialTransfer(address,bytes32,bytes) returns(bytes32)",
          ],
          signer,
        );
        tx = await asset.confidentialTransfer(
          treasury.target,
          ...(await input(asset, a)),
        );
        break;
      }
      case "spend":
        tx = await treasury.spend(
          lot,
          getAddress(b),
          ...(await input(treasury, c)),
        );
        receiptId = keccak256(
          coder.encode(["string", "bytes32"], ["invoice", lot]),
        );
        break;
      case "settle":
        tx = await treasury.settle(lot, getAddress(b));
        receiptId = keccak256(
          coder.encode(["string", "bytes32", "address"], ["award", lot, b]),
        );
        break;
      case "disclose":
        tx = await audit.disclose(a, getAddress(b));
        break;
      case "access": {
        const handle = await audit.receipt(a);
        if (!BigInt(handle)) throw Error("No handle for this receipt");
        const acl = new Contract(
          config.aclContractAddress,
          ["function persistAllowed(bytes32,address) view returns(bool)"],
          provider,
        );
        const [owner, reader, registry] = await Promise.all(
          [owners[1], account, audit.target].map((addr) =>
            acl.persistAllowed(handle, addr),
          ),
        );
        const status = (yes: boolean) => (yes ? "allowed" : "denied");
        return (
          "Persistent ACL · institution " +
          status(owner) +
          " · connected account " +
          status(reader) +
          " · registry " +
          status(registry) +
          " · handle " +
          handle +
          " · no KMS request"
        );
      }
      case "decrypt":
        return (
          formatTestAmount(
            String((await decrypt(audit, [await audit.receipt(a)]))[0]),
          ) + " transferred"
        );
    }
    const receipt = await tx.wait(1, 120000).catch((err: unknown) => {
      if ((err as { code?: string }).code === "TIMEOUT")
        throw Error(
          "Confirmation pending · check wallet before retrying · " + tx.hash,
        );
      throw err;
    });
    if (receipt?.status !== 1) throw Error("Unconfirmed");
    if (receiptId) {
      const handle = await audit.receipt(receiptId);
      const recorded = receipt.logs.some(
        (log: { address: string; data: string; topics: readonly string[] }) => {
          if (log.address !== treasury.target) return false;
          const event = treasury.interface.parseLog({
            data: log.data,
            topics: [...log.topics],
          });
          return (
            event?.name === "Processed" &&
            event.args[0] === receiptId &&
            event.args[1] === getAddress(b) &&
            event.args[2] === handle
          );
        },
      );
      if (!BigInt(handle) || !recorded)
        throw Error(
          "No handle confirmed · check transaction " +
            receipt.hash +
            " before retrying",
        );
    }
    return (
      "Transaction confirmed · " +
      receipt.hash +
      (receiptId
        ? " · Receipt ID " + receiptId + " · decrypt to check payment"
        : "")
    );
  } finally {
    provider.destroy();
  }
}
