import fs from "node:fs";
const base = "web/public";
fs.mkdirSync(base, { recursive: true });
for (const file of ["tfhe.js", "tfhe_bg.wasm", "snippets", "LICENSE"])
  fs.cpSync("node_modules/tfhe/" + file, base + "/tfhe/" + file, {
    recursive: true,
  });
