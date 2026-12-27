import { disposable } from "../packages/disposable.ts";
import { identity } from "./identity.ts";
const endpoint = "https://1click.chaindefuser.com/v0";
export const origin =
  "nep141:bnb-0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d.omdep.near";
export const destination = "nep141:usdt.tether-token.near";
export function buildQuote(micros: bigint) {
  if (micros <= 0n || micros > 2n ** 64n - 1n)
    throw Error("A positive USDC amount is required");
  // Disposable destinations. This adapter cannot request deposit addresses.
  return {
    refundTo: disposable().address,
    recipient: disposable().signingKey.compressedPublicKey.slice(4),
    dry: true,
    swapType: "EXACT_INPUT",
    originAsset: origin,
    depositType: "ORIGIN_CHAIN",
    destinationAsset: destination,
    amount: (micros * 10n ** 12n).toString(),
    recipientType: "DESTINATION_CHAIN",
    refundType: "ORIGIN_CHAIN",
    confidentiality: "basic",
    slippageTolerance: 100,
    deadline: new Date(Date.now() + 600000).toISOString(),
  };
}
export async function checkRoute() {
  const { accessToken } = await identity();
  const res = await fetch(endpoint + "/account/balances", {
    headers: { Authorization: "Bearer " + accessToken },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok || !Array.isArray((await res.json()).balances))
    throw Error("Private balance read unavailable");
  const tokens = await (
    await fetch(endpoint + "/tokens", { signal: AbortSignal.timeout(15000) })
  ).json();
  for (const [assetId, decimals] of [
    [origin, 18],
    [destination, 6],
  ])
    if (
      !tokens.some(
        (t: { assetId: string; decimals: number }) =>
          t.assetId === assetId && t.decimals === decimals,
      )
    )
      throw Error("Asset listing changed");
  return "Private balance read verified · both assets listed";
}
export async function quote(micros: bigint, partnerKey?: string) {
  const req = buildQuote(micros);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (partnerKey) headers["X-API-Key"] = partnerKey;
  const res = await fetch(endpoint + "/quote", {
    method: "POST",
    headers,
    body: JSON.stringify(req),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw Error("NEAR 1Click declined quote · HTTP " + res.status);
  const { quote: q, quoteRequest: r } = await res.json();
  if (
    r?.confidentiality !== req.confidentiality ||
    r?.originAsset !== origin ||
    r?.destinationAsset !== destination ||
    r?.dry !== true ||
    q?.amountIn !== req.amount ||
    !/^\d+$/.test(q?.minAmountOut) ||
    BigInt(q.minAmountOut) <= 0n
  )
    throw Error("Unconfirmed confidential route");
  return BigInt(q.minAmountOut);
}
