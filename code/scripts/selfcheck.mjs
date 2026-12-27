import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

// No .env loader, private signer or deployment task. Fork wallets are local.
export function checkEnvironment(source) {
  const env = { LIVE_FORK: "1" };
  for (const name of [
    "PATH",
    "HOME",
    "TMPDIR",
    "TEMP",
    "TMP",
    "LANG",
    "SystemRoot",
    "USERPROFILE",
    "BSC_TESTNET_RPC_URL",
    "PLAYWRIGHT_BROWSERS_PATH",
    "NODE_EXTRA_CA_CERTS",
  ])
    if (source[name]) env[name] = source[name];
  return env;
}
export function steps(hasJournal) {
  return [
    ["Host chain and registered assets", "scripts/network.mjs", "check"],
    ["Zama proof via eth_call", "scripts/relayer.mjs"],
    ["Compile application", "scripts/compile.mjs"],
    ["Prepare browser libraries", "scripts/vendor.mjs"],
    [
      "Protocol, UI and ABI",
      "--test",
      "--test-concurrency=1",
      "tests/*.test.mjs",
    ],
    [
      "Hardhat on a local BSC fork",
      "node_modules/.bin/hardhat",
      "test",
      "nodejs",
      "--no-compile",
    ],
    ["TypeScript", "node_modules/.bin/tsc", "--noEmit"],
    ["Production build", "node_modules/vite/bin/vite.js", "build"],
    ...(hasJournal
      ? [["Existing deployment and app", "scripts/network.mjs", "release"]]
      : []),
    ["Settlement rehearsal on a local BSC fork", "scripts/fork.mjs"],
    ["Browser wallet flow on a local BSC fork", "tests/browser.mjs"],
  ];
}
if (import.meta.main) {
  const journal = existsSync("deployment.json");
  if (!journal && existsSync("web/public/deployment.json"))
    throw Error(
      "Restore the corresponding deployment journal before checking a published app",
    );
  const env = checkEnvironment(process.env);
  for (const [label, ...args] of steps(journal)) {
    console.log("\n==", label, "==");
    const result = spawnSync(process.execPath, args, { env, stdio: "inherit" });
    if (result.error || result.status !== 0) {
      console.error("Self-check stopped at", label);
      process.exitCode = 1;
      break;
    }
  }
  if (!process.exitCode) {
    console.log("PASS · BSC 97 read-only checks and local fork execution");
    console.log(
      journal
        ? "Existing deployment and manifests verified"
        : "No deployment journal · public deployment unverified",
    );
    console.log(
      "Funded transfer, KMS decryption and public hosting require separate evidence.",
    );
  }
}
