import { createServer } from "node:http";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname } from "node:path";
import { handleQuote, headers } from "../intents/http.ts";
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".txt": "text/plain",
  ".json": "application/json",
  ".css": "text/css",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2",
};
const files = new Map();
for (const path of readdirSync("dist", { recursive: true })) {
  if (!types[extname(path)] || !statSync("dist/" + path).isFile()) continue;
  files.set("/" + path.replaceAll("\\", "/"), {
    type: types[extname(path)],
    body: readFileSync("dist/" + path),
  });
}
export function createApp(manifest) {
  const assets = new Map(files);
  if (manifest)
    assets.set("/deployment.json", {
      type: types[".json"],
      body: Buffer.from(JSON.stringify(manifest)),
    });
  return createServer((req, res) => {
    for (const [name, value] of Object.entries(headers))
      res.setHeader(name, value);
    res.setHeader("X-Content-Type-Options", "nosniff");
    const path = req.url.split("?")[0];
    if (path === "/api/quote") {
      void handleQuote(req, res);
      return;
    }
    const file = assets.get(path === "/" ? "/index.html" : path);
    if (!file || !["GET", "HEAD"].includes(req.method)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": file.type,
      "Content-Length": file.body.length,
    });
    res.end(req.method === "HEAD" ? undefined : file.body);
  });
}
export const app = createApp();
if (import.meta.main)
  app.listen(
    Number(process.env.PORT || 4173),
    process.env.HOST || "localhost",
    () => console.log("VaultVeil ready on port", app.address().port),
  );
