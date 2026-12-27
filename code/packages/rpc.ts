import { FetchRequest, JsonRpcProvider, type JsonRpcPayload } from "ethers";

const retryableReads = new Set([
  "eth_chainId",
  "eth_blockNumber",
  "eth_getBlockByNumber",
  "eth_getCode",
  "eth_getBalance",
  "eth_call",
  "eth_estimateGas",
  "eth_getTransactionReceipt",
  "eth_getTransactionByHash",
  "eth_getTransactionCount",
  "eth_gasPrice",
  "eth_maxPriorityFeePerGas",
]);
export function canRetry(method: string, error: unknown) {
  if (!retryableReads.has(method)) return false;
  const e = error as {
    code?: string;
    response?: { statusCode?: number };
    name?: string;
  };
  return (
    e?.name === "TypeError" ||
    [
      "ECONNRESET",
      "ETIMEDOUT",
      "EAI_AGAIN",
      "NETWORK_ERROR",
      "TIMEOUT",
    ].includes(e?.code ?? "") ||
    [429, 502, 503, 504].includes(e?.response?.statusCode ?? 0)
  );
}
export class TestnetProvider extends JsonRpcProvider {
  constructor(url: string) {
    if (!URL.canParse(url) || new URL(url).protocol !== "https:")
      throw Error("HTTPS RPC required");
    const request = new FetchRequest(url);
    request.timeout = 20000;
    super(request, 97, { batchMaxCount: 1, cacheTimeout: -1 });
  }
  override async _send(payload: JsonRpcPayload | JsonRpcPayload[]) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await super._send(payload);
      } catch (error) {
        if (
          attempt >= 2 ||
          Array.isArray(payload) ||
          !canRetry(payload.method, error)
        )
          throw error;
        await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
      }
    }
  }
}
