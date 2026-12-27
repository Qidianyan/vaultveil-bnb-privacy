import { defineConfig, type ViteDevServer, type PreviewServer } from "vite";
import { headers, handleQuote } from "./intents/http.ts";
function backend(server: ViteDevServer | PreviewServer) {
  server.middlewares.use("/api/quote", handleQuote);
}
export default defineConfig({
  root: "web",
  envDir: false,
  worker: { format: "es" },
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
            { name: "ethers", test: /node_modules\/ethers\//, priority: 30 },
            { name: "viem-client", test: /node_modules\/viem\//, priority: 20 },
          ],
        },
      },
    },
    target: "es2022",
    outDir: "../dist",
    emptyOutDir: true,
  },
});
