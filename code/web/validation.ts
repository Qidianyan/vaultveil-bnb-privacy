import {
  getAddress,
  isHexString,
  ZeroAddress,
  ZeroHash,
  type Eip1193Provider,
} from "ethers";
import { positive } from "../packages/session.ts";
export function validateFields(labels: readonly string[], values: string[]) {
  if (values.length !== labels.length) throw Error("Invalid field count");
  labels.forEach((label, i) => {
    const v = values[i];
    if (!v || v !== v.trim()) throw Error("Empty field or surrounding spaces");
    if (label.endsWith("address")) {
      if (!/^0x[0-9a-fA-F]{40}$/.test(v)) throw Error("Invalid EVM address");
      try {
        if (getAddress(v) === ZeroAddress) throw Error();
      } catch {
        throw Error("Invalid EVM address");
      }
    } else if (label === "Minutes") {
      if (!/^[1-9]\d{0,4}$/.test(v)) throw Error("Minutes must be 1–99999");
    } else if (label === "Receipt ID") {
      if (!isHexString(v, 32) || v === ZeroHash)
        throw Error("Invalid receipt ID");
    } else if (label.endsWith("reference")) {
      if (v.length > 128 || /[\x00-\x1F\x7F]/.test(v))
        throw Error("Invalid reference");
    } else positive(v);
  });
}
export function requireTestnet(chain: unknown) {
  if (
    typeof chain !== "string" ||
    !/^0x[0-9a-f]+$/i.test(chain) ||
    BigInt(chain) !== 97n
  )
    throw Error("Switch your wallet to BSC Testnet · 97");
}
export function checkAccount(accounts: unknown, expected: string) {
  if (
    !Array.isArray(accounts) ||
    !accounts.length ||
    getAddress(accounts[0]) !== getAddress(expected)
  )
    throw Error("Wallet changed · reconnect");
}
export function sessionProvider(
  raw: Eip1193Provider,
  account: string,
  active: () => boolean,
): Eip1193Provider {
  const assertActive = () => {
    if (!active()) throw Error("Wallet changed · reconnect");
  };
  return {
    async request(args) {
      assertActive();
      if (
        ["eth_sendTransaction", "eth_signTypedData_v4"].includes(args.method)
      ) {
        const accounts = await raw.request({ method: "eth_accounts" });
        checkAccount(accounts, account);
        requireTestnet(await raw.request({ method: "eth_chainId" }));
        assertActive();
      }
      const result = await raw.request(args);
      assertActive();
      return result;
    },
  };
}
export function lotDeadline(timestamp: number, minutes: string) {
  validateFields(["Minutes"], [minutes]);
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0)
    throw Error("Invalid block timestamp");
  return BigInt(timestamp) + BigInt(minutes) * 60n;
}
export function lotDate(deadline: bigint) {
  return deadline <= 8640000000000n
    ? new Date(Number(deadline) * 1000).toISOString()
    : deadline + " Unix seconds";
}

// Reject stale SDK work before offering a transaction to a wallet. This
// checks context and encoding only. The host remains the proof verifier.
export function checkedInputs(
  scope: { contract: string; sender: string; count: number },
  current: { contract: string; sender: string; chain: unknown },
  handles: readonly string[],
  proof: string,
) {
  requireTestnet(current.chain);
  if (
    getAddress(scope.contract) !== getAddress(current.contract) ||
    getAddress(scope.sender) !== getAddress(current.sender)
  )
    throw Error("Wallet changed · generate fresh inputs");
  if (
    scope.count < 1 ||
    handles.length !== scope.count ||
    handles.some((h) => !isHexString(h, 32) || h === ZeroHash) ||
    new Set(handles.map((h) => h.toLowerCase())).size !== handles.length ||
    !isHexString(proof, true) ||
    proof === "0x"
  )
    throw Error("Invalid encrypted input bundle");
  return [...handles, proof];
}
