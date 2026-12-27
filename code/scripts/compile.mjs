import solc from "solc";
import fs from "node:fs";
import path from "node:path";
const sources = {};
function add(file) {
  if (sources[file]) return;
  const content = fs.readFileSync(
    (file.startsWith("contracts/") ? "" : "node_modules/") + file,
    "utf8",
  );
  sources[file] = { content };
  for (const [, dep] of content.matchAll(
    /^import\s+(?:.*?from\s+)?["']([^"']+)["']/gm,
  ))
    add(
      dep.startsWith(".")
        ? path.posix.join(path.posix.dirname(file), dep)
        : dep,
    );
}
for (const file of fs.readdirSync("contracts"))
  if (file.endsWith(".sol")) add("contracts/" + file);
const input = {
  language: "Solidity",
  sources,
  settings: {
    evmVersion: "cancun",
    optimizer: { enabled: true, runs: 200 },
    viaIR: true,
    outputSelection: {
      "*": { "*": ["abi", "evm.bytecode.object", "evm.deployedBytecode"] },
    },
  },
};
const result = JSON.parse(solc.compile(JSON.stringify(input)));
for (const err of result.errors || []) console.error(err.formattedMessage);
if (result.errors?.some((e) => ["warning", "error"].includes(e.severity)))
  process.exit(1);
fs.mkdirSync("artifacts", { recursive: true });
fs.writeFileSync("artifacts/input.json", JSON.stringify(input));
const contracts = {};
for (const [file, units] of Object.entries(result.contracts))
  if (file.startsWith("contracts/"))
    for (const [name, c] of Object.entries(units)) {
      if (!c.evm.bytecode.object) continue;
      const size = c.evm.deployedBytecode.object.length / 2;
      if (size > 24576) throw Error("EIP-170");
      console.log(solc.version().split("+")[0], name, size, "B");
      contracts[name] = { abi: c.abi, bytecode: "0x" + c.evm.bytecode.object };
      fs.writeFileSync(
        "artifacts/" + name + ".json",
        JSON.stringify({ ...contracts[name], runtime: c.evm.deployedBytecode }),
      );
    }
fs.writeFileSync(
  "artifacts/abi.json",
  JSON.stringify(
    Object.fromEntries(Object.entries(contracts).map(([k, v]) => [k, v.abi])),
  ),
);
