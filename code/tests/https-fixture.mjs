import { execFileSync } from "node:child_process";
import { X509Certificate, createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";

import { tmpdir } from "node:os";
import { extname, join } from "node:path";

export function staticFiles(root) {
  const types = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css",
    ".js": "text/javascript",
    ".json": "application/json",
    ".wasm": "application/wasm",
    ".woff2": "font/woff2",
    ".txt": "text/plain",
  };
  const files = new Map();
  for (const file of readdirSync(root, { recursive: true })) {
    if (Object.hasOwn(types, extname(file)))
      files.set(file.replaceAll("\\", "/"), readFileSync(join(root, file)));
  }

  return { types, files };
}
export function certificate() {
  const dir = mkdtempSync(join(tmpdir(), "vaultveil-tls-"));

  try {
    const secret = join(dir, "key.pem"),
      pub = join(dir, "cert.pem");
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-nodes",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:P-256",
        "-days",
        "1",
        "-subj",
        "/CN=localhost",
        "-addext",
        "subjectAltName=IP:127.0.0.1",
        "-keyout",
        secret,
        "-out",
        pub,
      ],
      { stdio: "pipe" },
    );
    const tls = { key: readFileSync(secret), cert: readFileSync(pub) };
    const pin = createHash("sha256")
      .update(
        new X509Certificate(tls.cert).publicKey.export({
          type: "spki",
          format: "der",
        }),
      )
      .digest("base64");

    return { pin, tls };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
