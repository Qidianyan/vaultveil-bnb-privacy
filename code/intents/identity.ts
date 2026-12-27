import { disposable } from "../packages/disposable.ts";
import { encodeBase58, getBytes, Signature, concat } from "ethers";
// NEAR Intents versioned nonce v0. Public production salt and LE ns timestamps.
export function timestampedNonce(now: number, salt: string) {
  const nonce = crypto.getRandomValues(new Uint8Array(32));
  if (!/^[a-f0-9]{8}$/.test(salt)) throw Error("Invalid NEAR salt");
  nonce.set(getBytes("0x5628f6c600" + salt));
  const view = new DataView(nonce.buffer);
  view.setBigUint64(9, BigInt(now + 300000) * 1000000n, true);
  view.setBigUint64(17, BigInt(now) * 1000000n, true);
  return btoa(String.fromCharCode(...nonce));
}
export async function identity() {
  const rpc = await fetch("https://rpc.mainnet.near.org", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: "vv",
      method: "query",
      params: {
        request_type: "call_function",
        finality: "final",
        account_id: "intents.near",
        method_name: "current_salt",
        args_base64: "e30=",
      },
    }),
    signal: AbortSignal.timeout(15000),
  });
  const salt = JSON.parse(
    new TextDecoder().decode(new Uint8Array((await rpc.json()).result.result)),
  );
  const account = disposable(),
    now = Date.now();
  const payload = JSON.stringify({
    signer_id: account.address.toLowerCase(),
    verifying_contract: "intents.near",
    deadline: new Date(now + 300000).toISOString(),
    nonce: timestampedNonce(now, salt),
    intents: [],
  });
  const sig = Signature.from(await account.signMessage(payload));
  const signedData = {
    standard: "erc191",
    payload,
    signature:
      "secp256k1:" +
      encodeBase58(concat([sig.r, sig.s, new Uint8Array([sig.yParity])])),
  };
  const res = await fetch(
    "https://1click.chaindefuser.com/v0/auth/authenticate",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ signedData }),
      signal: AbortSignal.timeout(20000),
    },
  );
  if (!res.ok) throw Error("NEAR authentication · HTTP " + res.status);
  const { accessToken } = await res.json();
  if (!accessToken) throw Error("NEAR session unavailable");
  return { accessToken, signer_id: account.address };
}
