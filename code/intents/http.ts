import type { IncomingMessage, ServerResponse } from "node:http";
import { quote } from "./quote.ts";
export const headers = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Referrer-Policy": "no-referrer",
};

let windowStart = 0;
let requests = 0;
export async function handleQuote(req: IncomingMessage, res: ServerResponse) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "application/json");
  if (
    req.method !== "POST" ||
    req.headers["sec-fetch-site"] === "cross-site" ||
    req.headers["content-type"] !== "application/json"
  ) {
    res.statusCode = 400;
    res.end();
    return;
  }
  if (Date.now() - windowStart >= 60000) {
    windowStart = Date.now();
    requests = 0;
  }
  if (++requests > 20) {
    res.statusCode = 429;
    res.end(JSON.stringify({ error: "Quote limit reached" }));
    return;
  }
  try {
    let body = "";
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 80) throw Error();
    }
    const { amount } = JSON.parse(body);
    if (typeof amount !== "string" || !/^[0-9]{1,20}$/.test(amount))
      throw Error();
    res.end(
      JSON.stringify({
        min: String(await quote(BigInt(amount), process.env.NEAR_PARTNER_KEY)),
      }),
    );
  } catch (e) {
    res.statusCode = 502;
    res.end(
      JSON.stringify({
        error: (e as Error).message.startsWith("NEAR")
          ? (e as Error).message
          : "No verified quote",
      }),
    );
  }
}
