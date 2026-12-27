import { getBytes, hexlify, keccak256 } from "ethers";
import { archiveSession } from "./ledger.ts";
export const MAX = (1n << 64n) - 1n;
export function positive(input: string) {
  if (!/^\d{1,20}(\.\d{1,6})?$/.test(input))
    throw Error("Use a positive amount with up to six decimals");
  const [a, b = ""] = input.split(".");
  const n = BigInt(a) * 1000000n + BigInt(b.padEnd(6, "0"));
  if (n < 1n || n > MAX) throw Error("Outside the uint64 range");
  return n;
}
export function allowed(
  n: bigint,
  single: bigint,
  daily: bigint,
  spent: bigint,
) {
  return n > 0n && n <= single && spent <= daily && n <= daily - spent;
}
type Library = Pick<
  typeof import("tfhe"),
  "TfheConfigBuilder" | "TfheClientKey" | "CompressedFheUint64"
>;
export type RecordRow = {
  name: string;
  tx: string;
  digest: string;
  cipher: string;
  receipt: boolean;
  granted?: boolean;
};
export async function session(lib: Library) {
  const { TfheConfigBuilder, TfheClientKey, CompressedFheUint64 } = lib;
  const vault = await archiveSession();
  const newKey = () =>
    TfheClientKey.generate(TfheConfigBuilder.default().build());
  const key = newKey();
  const receiptKeys = new Map<string, typeof key>();
  const grants = new Map<string, typeof key>();
  const rows: RecordRow[] = [];
  let closed = false,
    locked = false;
  const bids: string[] = [];
  function seal(name: string, n: bigint, receipt = false) {
    if (n < 0n || n > MAX) throw Error("uint64");
    const scopedKey = receipt ? newKey() : key;
    const c = CompressedFheUint64.encrypt_with_client_key(n, scopedKey);
    try {
      return { name, cipher: hexlify(c.serialize()), receipt, scopedKey };
    } finally {
      c.free();
    }
  }
  async function write(...items: ReturnType<typeof seal>[]) {
    try {
      const saved = await vault.commit(
        items.map(({ name, cipher, receipt }) => ({ name, cipher, receipt })),
      );
      for (const item of items)
        if (item.receipt) receiptKeys.set(item.name, item.scopedKey);
      rows.push(...saved);
    } catch (error) {
      for (const item of items) if (item.receipt) item.scopedKey.free();
      throw error;
    }
  }
  async function load(name: string, auditor = false) {
    const row = rows.find((r) => r.name === name);
    if (!row) throw Error("No sealed record");
    const scope = auditor
      ? grants.get(name)
      : row.receipt
        ? receiptKeys.get(name)
        : key;
    if (!scope) throw Error("Missing decryption capability");
    const bytes = await vault.payload(name);
    if (keccak256(bytes) !== row.digest) throw Error("Digest mismatch");
    const c = CompressedFheUint64.deserialize(getBytes(bytes)),
      full = c.decompress();
    try {
      return full.decrypt(scope);
    } finally {
      full.free();
      c.free();
    }
  }
  async function action(op: string, args: string[], time = Date.now()) {
    if (locked) throw Error("Operation pending");
    locked = true;
    try {
      const [a, b] = args;
      if (op === "open") {
        await write(seal("Ceiling", positive(a)));
      } else if (op === "bid") {
        if (closed || !rows.some((r) => r.name === "Ceiling"))
          throw Error("Open a lot first");
        const name = "Offer " + String(bids.length + 1).padStart(2, "0");
        await write(seal(name, positive(a)));
        bids.push(name);
      } else if (op === "close") {
        if (closed || !bids.length) throw Error("No open offers");
        let best = 0n,
          winner = 0n;
        const cap = await load("Ceiling");
        for (const [i, name] of bids.entries()) {
          const n = await load(name);
          if (n <= cap && (!best || n < best)) {
            best = n;
            winner = BigInt(i + 1);
          }
        }
        await write(seal("Award", best, true), seal("Winner", winner));
        closed = true;
      } else if (op === "policy") {
        await write(seal("Single", positive(a)), seal("Daily", positive(b)));
      } else if (op === "spend" || op === "settle") {
        const n = op === "settle" ? await load("Award") : positive(a);
        if (!n) throw Error("No qualifying supplier");
        const date = Math.floor(time / 86400000);
        const prefix = "Balance " + date + "/";
        const history = rows.filter((r) => r.name.startsWith(prefix));
        const spent = history.length ? await load(history.at(-1)!.name) : 0n;
        const approved = allowed(
          n,
          await load("Single"),
          await load("Daily"),
          spent,
        );
        const paid = approved ? n : 0n;
        const ref = op === "settle" ? "Award" : b;
        if (
          !ref ||
          !/^[-a-zA-Z0-9]{1,48}$/.test(ref) ||
          (op === "spend" && ref === "Award")
        )
          throw Error("Invalid invoice");
        await write(
          seal("Request " + ref, n),
          seal("Receipt " + ref, paid, true),
          seal(prefix + history.length, spent + paid),
        );
        return approved ? "Approved" : "Blocked";
      } else if (op === "read") {
        if (
          !["Winner", "Award", "PPE 8036"].includes(a) &&
          !a.startsWith("Receipt ")
        )
          throw Error("Private input");
        return String(await load(a));
      } else if (op === "grant") {
        const { tx } = await vault.grant(a);
        const receiptKey = receiptKeys.get(a);
        if (!receiptKey || !(await vault.granted(a)))
          throw Error("Grant not confirmed");
        grants.set(a, receiptKey);
        rows.find((r) => r.name === a)!.granted = true;
        return tx;
      } else if (op === "audit") {
        if (!(await vault.granted(a)))
          throw Error("Access denied · no grant for this record");
        return String(await load(a, true));
      } else throw Error("Unknown operation");
      return "";
    } finally {
      locked = false;
    }
  }
  await write(seal("PPE 8036", 50700000000n));
  return { action, rows, address: vault.address, auditor: vault.auditor };
}
