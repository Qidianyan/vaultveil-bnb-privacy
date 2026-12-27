import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";

// Only compare to a manifest returned by reconcile after reading the chain.
export function checkRelease(manifest, root = ".") {
  for (const dir of ["web/public", "dist"]) {
    let published;
    try {
      published = JSON.parse(
        readFileSync(join(root, dir, "deployment.json"), "utf8"),
      );
    } catch {
      throw Error("Missing or unreadable app manifest");
    }
    if (!isDeepStrictEqual(published, manifest))
      throw Error("App manifest mismatch");
  }
  console.log("Verified app and dist manifests against chain 97");
}
