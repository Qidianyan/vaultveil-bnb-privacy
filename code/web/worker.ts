import { session } from "../packages/session.ts";
let s: Awaited<ReturnType<typeof session>>;
self.onmessage = async ({ data: { op, args, tfhe } }) => {
  try {
    if (op === "init") {
      const url: string = tfhe;
      const lib = (await import(
        /* @vite-ignore */ url
      )) as typeof import("tfhe");
      await lib.default();
      self.postMessage({ progress: "runtime-ready" });
      s = await session(lib);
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
