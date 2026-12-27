import type { session } from "../packages/session.ts";

let s: Awaited<ReturnType<typeof session>>;
const progress = (progress: string, bytes = 0) =>
  self.postMessage({ progress, bytes });

async function runtime(url: string) {
  const wasm = new URL("tfhe_bg.wasm", url);
  wasm.search = new URL(url).search;
  const response = await fetch(wasm, { signal: AbortSignal.timeout(120000) });
  if (!response.ok || !response.body) throw Error("TFHE download failed");
  let bytes = 0,
    last = 0;
  const body = response.body.pipeThrough(
    new TransformStream({
      transform(chunk: Uint8Array, controller) {
        bytes += chunk.byteLength;
        if (bytes - last >= 131072) {
          progress("download", bytes);
          last = bytes;
        }
        controller.enqueue(chunk);
      },
      flush() {
        progress("compile", bytes);
      },
    }),
  );
  // Keep streaming compilation and count decoded bytes, even on gzip hosts.
  return new Response(body, {
    headers: { "Content-Type": "application/wasm" },
  });
}

self.onmessage = async ({ data: { op, args, tfhe } }) => {
  try {
    if (op === "init") {
      const url: string = tfhe;
      const [lib, module_or_path, { session }] = await Promise.all([
        import(/* @vite-ignore */ url) as Promise<typeof import("tfhe")>,
        runtime(url),
        import("../packages/session.ts"),
      ]);
      await lib.default({ module_or_path });
      progress("key");
      s = await session(lib);
      progress("verify");
      if ((await s.action("read", ["PPE 8036"])) !== "50700000000")
        throw Error("Unexpected archive reference");
    }
    const value = op === "init" ? "" : await s.action(op, args);
    self.postMessage({
      value,
      rows: s.rows,
      auditor: s.auditor,
      address: s.address,
    });
  } catch (e) {
    self.postMessage({ error: (e as Error).message });
  }
};
