import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
const runtimeHash = createHash("sha256");
for (const file of ["tfhe.js", "tfhe_bg.wasm"])
  runtimeHash.update(readFileSync("node_modules/tfhe/" + file));
const version = runtimeHash.digest("hex").slice(0, 16);
import { defineConfig, type ViteDevServer, type PreviewServer } from "vite";
import { headers, handleQuote } from "./intents/http.ts";
function backend(server: ViteDevServer | PreviewServer) {
  server.middlewares.use("/api/quote", handleQuote);
}
export default defineConfig(({ mode }) => ({
  base: mode === "static" ? "./" : "/",
  root: "web",
  envDir: false,
  define: { __TFHE_VERSION__: JSON.stringify(version) },
  worker: {
    format: "es",
    // The in-browser VM has no peers. Omit public node lists from the
    // worker bundle without changing chain rules or installed dependencies.
    plugins: () => [
      {
        name: "offline-vm",
        transform(source, id) {
          if (!id.endsWith("/@ethereumjs/common/dist/esm/chains.js")) return;
          return source.replace(
            /\b(bootstrapNodes|dnsNetworks): \[[^\[\]]*\],/g,
            "$1: [],",
          );
        },
      },
    ],
  },
  plugins: [
    {
      name: "fhevm-browser-assets",
      enforce: "pre",
      apply: "build",
      transform(src, id) {
        if (!id.includes("/@fhevm/sdk/_esm/wasm/")) return;
        // Browser ESM has import.meta.url. The SDK fallback is only for CommonJS.
        if (id.endsWith("/wasmBaseUrl.js"))
          return "export const wasmBaseUrl = import.meta.url;";
        if (!id.endsWith(".wasm.base64.js")) return;
        const match = src.match(/export const (\w+) = "([A-Za-z0-9+/=]+)"/);
        if (!match) throw Error("Unexpected WASM asset encoding");
        const ref = this.emitFile({
          type: "asset",
          name: match[1] + ".txt",
          source: match[2],
        });
        return `const r=await fetch(import.meta.ROLLUP_FILE_URL_${ref});if(!r.ok)throw Error("Missing WASM asset");${src.slice(match.index).replace('"' + match[2] + '"', "await r.text()")}`;
      },
    },
    {
      name: "dry-route",
      configureServer: backend,
      configurePreviewServer: backend,
    },
  ],
  server: { headers },
  preview: { headers },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "preload",
              test: /preload-helper|vite.preload/i,
              priority: 80,
            },
            { name: "ethers", test: /node_modules\/ethers\//, priority: 30 },
            { name: "viem-client", test: /node_modules\/viem\//, priority: 20 },
          ],
        },
      },
    },
    target: "es2022",
    outDir: mode === "static" ? "../dist-static" : "../dist",
    emptyOutDir: true,
  },
}));
