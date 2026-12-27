declare const __TFHE_VERSION__: string;
import "@fontsource-variable/manrope/index.css";
import "@fontsource/instrument-serif/latin-400.css";
import "@fontsource/instrument-serif/latin-400-italic.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "./style.css";
import {
  createIcons,
  Landmark,
  ShieldCheck,
  LockKeyhole,
  Wallet,
  ArrowRight,
  Layers,
  FileCheck2,
  Route,
  KeyRound,
  Eye,
  EyeOff,
  Fingerprint,
  Network,
  ArrowLeftRight,
} from "lucide";
import { settlement } from "../packages/network.ts";

import { engrave } from "./seal";
import { fields, type Command } from "./commands";

import type { RecordRow } from "../packages/session.ts";
const icons = {
  Landmark,
  ShieldCheck,
  LockKeyhole,
  Wallet,
  ArrowRight,
  Layers,
  FileCheck2,
  Route,
  KeyRound,
  Eye,
  EyeOff,
  Fingerprint,
  Network,
  ArrowLeftRight,
};
const $ = (s: string) => document.querySelector<HTMLElement>(s)!;
const icon = (name: string) => '<i data-lucide="' + name + '"></i>';
const button = (op: string, label: string, symbol = "", cls = "") =>
  '<button type="button" class="' +
  cls +
  '" data-op="' +
  op +
  '">' +
  (symbol ? icon(symbol) : "") +
  label +
  "</button>";
const form = (op: string, label: string, content: string) =>
  '<form autocomplete="off" data-action="' +
  op +
  '">' +
  content +
  '<button class="gold">' +
  icon("lock-keyhole") +
  label +
  "</button></form>";
const input = (label: string, privateInput = true) =>
  '<label for="' +
  label.replaceAll(" ", "-") +
  '">' +
  label +
  '</label><input id="' +
  label.replaceAll(" ", "-") +
  '" required autocomplete="off" ' +
  (privateInput
    ? 'type="password" inputmode="decimal" placeholder="Enter amount"'
    : 'type="text"') +
  ">";
const title = (s: string, t: string) =>
  '<div class="paneltitle"><h2>' + s + "</h2>" + icon(t) + "</div>";
const tag = (s: string) => '<span class="tag">' + s + "</span>";
const pages = [
  [
    "Auction",
    "layers",
    "Sealed <em>bids</em>",
    "Compare supplier offers against a private ceiling. Only the winning terms leave the vault.",
  ],
  [
    "Treasury",
    "shield-check",
    "Agent <em>treasury</em>",
    "Set limits once. Authorize an invoice or route the winning offer through the same daily budget.",
  ],
  [
    "Audit",
    "file-check-2",
    "Selective <em>audit</em>",
    "Grant one auditor access to one receipt. Supplier offers and spending limits stay sealed.",
  ],
  [
    "Intents",
    "route",
    "Confidential <em>intents</em>",
    "Prepare a NEAR Intents route from an approved payment. No funds move during a quote.",
  ],
  [
    "BSC",
    "network",
    "BSC <em>testnet</em>",
    "Use Zama encrypted inputs, signed decryption permits and confidential token transfers on chain 97.",
  ],
];
let privateAmount: bigint | undefined;
let handles: string[] = [];
let generation = 0;
let tab = 0,
  account = "",
  auditor = "",
  address = "",
  rows: RecordRow[] = [],
  choice = "",
  view = "",
  busy = false,
  chain: Command = "inspect",
  last = "",
  proof = "",
  route = "",
  grantTx = "";
const has = (name: string) => rows.some((r) => r.name === name);
const short = (s: string) => s.slice(0, 7) + "…" + s.slice(-5);
const money = (s: string) => {
  const n = BigInt(s);
  return (
    String(n / 1000000n) +
    "." +
    (n % 1000000n).toString().padStart(6, "0").replace(/0+$/, "").padEnd(1, "0")
  );
};
let state: "warming" | "ready" | "failed" = "warming";
let worker: Worker;
let transferred = 0;
let started = 0;
function phase(label: string) {
  $("#phase").textContent = label;
  $("#engine").dataset.state = state;
  $("#runtime").textContent =
    "TFHE-rs · " +
    transferred.toLocaleString("en-US") +
    " WASM bytes · " +
    (crossOriginIsolated ? "isolated" : "non-isolated") +
    " · " +
    ((performance.now() - started) / 1000).toFixed(2) +
    " s";
  $("#checks").textContent =
    state === "ready"
      ? "Key generated · EVM commit, Keccak-256 digest and reference decryption verified"
      : state === "warming"
        ? "No verified archive yet. You can navigate and fill in amounts."
        : "Session unavailable. Retry on HTTPS or use the BSC tools.";
}
function gate() {
  document
    .querySelectorAll<HTMLButtonElement>(
      'form:not([data-action="chain"]) button,[data-op="example"]',
    )
    .forEach((b) => {
      b.disabled = busy || state !== "ready";
      b.title = state === "ready" ? "" : "Requires a verified TFHE session";
    });
}

function call(op: string, ...args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    worker.onerror = () =>
      reject(
        Error("TFHE unavailable · check secure context and isolation headers"),
      );
    worker.onmessage = ({ data }) => {
      if (op === "init" && data.progress) {
        if (data.bytes) transferred = data.bytes;
        phase(
          data.progress === "download"
            ? "TFHE · " + (transferred / 1048576).toFixed(1) + " MiB received"
            : data.progress === "compile"
              ? "Compiling TFHE…"
              : data.progress === "key"
                ? "Creating session key…"
                : "Checking archive…",
        );
        return;
      }
      if (data.error) return reject(Error(data.error));
      rows = data.rows;
      auditor = data.auditor;
      address = data.address;
      resolve(data.value);
    };
    worker.postMessage({
      op,
      args,
      tfhe:
        op === "init"
          ? new URL("tfhe/tfhe.js?v=" + __TFHE_VERSION__, document.baseURI).href
          : undefined,
    });
  });
}
function notify(msg: string, state = "ok") {
  $("#notice").textContent = msg;
  $("#notice").dataset.state = state;
}
function select(names: string[], label: string) {
  if (!names.includes(choice)) choice = names.at(-1) ?? "";
  return (
    '<label for="records">' +
    label +
    '</label><select id="records">' +
    names
      .map(
        (n) =>
          "<option " + (n === choice ? "selected" : "") + ">" + n + "</option>",
      )
      .join("") +
    "</select>"
  );
}
function purchase() {
  const count = rows.filter((r) => r.name.startsWith("Offer ")).length;
  return (
    title("Laboratory gloves", "landmark") +
    '<div class="flex">' +
    tag("LLIG  /  PPE 8036") +
    tag(has("Award") ? "Closed" : count + " sealed") +
    '</div><hr class="rule">' +
    (!has("Ceiling")
      ? "<p>Scotland’s published glove contract was worth <strong>£50,700</strong>. Open a new procurement exercise with your own ceiling in test units.</p>" +
        form("open", "Seal ceiling", input("Private ceiling")) +
        (!has("Daily")
          ? '<div class="example"><p>Try a ceiling of 5, offers of 4.5 and 4, limits of 5 and 10, then an invoice of 6. Local test units only.</p>' +
            button("example", "Run example", "arrow-right", "link") +
            "</div>"
          : "")
      : has("Award")
        ? '<p>The lowest qualifying offer wins. Equal prices favor the first entry. A zero award means no offer qualified.</p><div class="sub">' +
          button("winner", "Read award", "key-round", "gold") +
          " " +
          button("treasury", "Open treasury", "arrow-right") +
          "</div>"
        : "<p>Enter one quote per supplier. Each submission receives a separate numbered envelope.</p>" +
          form("bid", "Seal offer", input("Supplier offer")) +
          (count
            ? '<div class="sub">' +
              button("close", "Close & select winner", "fingerprint", "link") +
              "</div>"
            : ""))
  );
}
function treasury() {
  return (
    title("Spending policy", "shield-check") +
    tag("Procurement agent  /  UTC day") +
    (has("Daily")
      ? form("spend", "Evaluate invoice", input("Payment amount")) +
        (has("Award") && !has("Receipt Award")
          ? '<div class="sub">' +
            button("settle", "Evaluate award once", "arrow-right", "link") +
            "</div>"
          : "")
      : form(
          "policy",
          "Seal policy",
          input("Single payment limit") + input("Daily limit"),
        )) +
    '<hr class="rule"><p>Local decisions use test units. A blocked request consumes no budget. Limits stay fixed for this session.</p>'
  );
}
function audit() {
  const receipts = rows.filter((r) => r.receipt);
  return (
    title("Disclosure register", "file-check-2") +
    (receipts.length
      ? tag("Session auditor  /  " + short(auditor)) +
        select(
          receipts.map((r) => r.name),
          "Receipt",
        ) +
        '<div class="sub flex">' +
        button("audit", "Verify access", "key-round") +
        button("grant", "Grant access", "fingerprint", "gold") +
        '</div><hr class="rule"><p>A grant is permanent for this session. Verify before and after the grant to check the boundary.</p><output id="grant"></output>'
      : '<p>Close a lot or evaluate a payment to produce the first receipt.</p><div class="sub">' +
        button("treasury", "Open treasury", "arrow-right") +
        "</div>")
  );
}
function intents() {
  const receipts = rows.filter((r) => r.name.startsWith("Receipt "));
  return (
    title("NEAR Intents", "route") +
    tag("1Click  /  Confidential · Basic") +
    '<div class="route"><strong>USDC · BSC mainnet</strong><span></span>' +
    icon("arrow-right") +
    '<strong>USDT · NEAR mainnet</strong></div><p>Check a fresh private account and the live asset directory. The mainnet quote uses the receipt’s numeric amount as USDC. It cannot move test tokens.</p><div class="sub">' +
    button("check", "Check connection", "network") +
    "</div>" +
    (privateAmount !== undefined
      ? '<p class="sub">Source · authorized BSC transfer receipt</p>' +
        button("prepare", "Prepare locally", "lock-keyhole", "gold")
      : receipts.length
        ? select(
            receipts.map((r) => r.name),
            "Payment receipt",
          ) +
          '<div class="sub">' +
          button("prepare", "Prepare locally", "lock-keyhole", "gold") +
          "</div>"
        : '<div class="sub">' +
          button(
            "treasury",
            "Create a payment receipt",
            "arrow-right",
            "link",
          ) +
          "</div>") +
    (route && import.meta.env.MODE === "static"
      ? '<hr class="rule"><p>Local preparation only. This static site has no quote server.</p>'
      : route
        ? '<hr class="rule"><p>Requesting a quote shares the amount with the server and 1Click. The supplier identity stays local. No public fallback.</p><div class="sub">' +
          button("quote", "Request private quote", "arrow-right") +
          "</div>"
        : "")
  );
}
function evidence() {
  const names = rows.map((r) => r.name);
  const menu = tab < 2 ? select(names, "Archived record") : "";
  const row = rows.find((r) => r.name === choice) ?? rows.at(-1);
  if (!row)
    return (
      '<section class="proof"><div>' +
      title("Encrypted record", "lock-keyhole") +
      '<p>Start with a ceiling of 5. Try offers of 4.5 and 4, then close the lot. Only the winning terms can be read.</p></div><div><h3>Access rules</h3><p class="sub">The buyer can read the award. The auditor needs a separate grant for each receipt. Offer amounts stay sealed.</p></div></section>'
    );
  const canSee =
    row.name === "PPE 8036" ||
    row.name === "Award" ||
    row.name === "Winner" ||
    row.name.startsWith("Receipt ");
  return (
    '<section class="proof"><div><div class="paneltitle"><h3>Encrypted record</h3>' +
    tag("TFHE  /  uint64") +
    "</div>" +
    menu +
    '<div class="hex">' +
    row.cipher.slice(2, 98) +
    "…</div><details><summary>Full ciphertext · " +
    (row.cipher.length - 2) / 2 +
    " bytes</summary><pre>" +
    row.cipher +
    "</pre><small>Transaction</small><pre>" +
    row.tx +
    "</pre><small>Keccak-256</small><pre>" +
    row.digest +
    '</pre></details></div><div><div class="flex"><h3>' +
    (tab === 2 ? "Auditor" : "Authorized view") +
    "</h3>" +
    (view
      ? button("hide", "Hide", "eye-off")
      : tab < 2 && canSee
        ? button("reveal", "Decrypt", "eye")
        : tag(tab === 2 && row.granted ? "Granted" : "Sealed")) +
    '</div><div class="sub">' +
    (view
      ? '<output class="value" id="plain"></output>'
      : "<p>" +
        (tab === 2
          ? "Verify the selected receipt against the archive ACL."
          : row.name === "PPE 8036"
            ? "Public reference · encrypted in this session."
            : canSee
              ? "Request the authorized output."
              : "Private input · no disclosure available.") +
        "</p>") +
    '</div><div class="permissions" aria-label="Session read permissions"><span>Buyer <b>' +
    (canSee ? "Allowed" : "Denied") +
    "</b></span><span>Auditor <b>" +
    (row.granted ? "Granted" : "Denied") +
    "</b></span></div></div></section>"
  );
}
function chainView() {
  const labels: Record<Command, string> = {
    accredit: "Accredit bidder",
    removeBidder: "Revoke bidder",
    revoke: "Revoke invoice supplier",
    recover: "Recover after pause",
    inspect: "Read encrypted lot",
    open: "Open procurement",
    bid: "Submit bid",
    close: "Close lot",
    award: "Decrypt award",
    configure: "Configure agent",
    fund: "Fund treasury",
    approveVendor: "Approve invoice supplier",
    spend: "Pay invoice",
    settle: "Process supplier",
    disclose: "Grant receipt access",
    access: "Check receipt ACL",
    decrypt: "Decrypt receipt",
    pause: "Pause agent",
  };
  return (
    "<article>" +
    title("Wallet operations", "wallet") +
    '<label for="commands">Action</label><select id="commands">' +
    Object.entries(labels)
      .map(
        ([k, v]) =>
          '<option value="' +
          k +
          '" ' +
          (chain === k ? "selected" : "") +
          ">" +
          v +
          "</option>",
      )
      .join("") +
    "</select>" +
    `<p id="asset-note">BSC 97 · <strong>${settlement.symbol}</strong> · ${settlement.standard} · ${settlement.decimals} decimals. Test tokens only.</p>` +
    (chain === "fund"
      ? `<p>Fund with the confidential wrapper. Its ${settlement.base.standard} underlying, ${settlement.base.symbol}, cannot be used here. Keep tBNB for gas.</p>`
      : "") +
    form(
      "chain",
      labels[chain],
      fields[chain]
        .map((f) => input(f, /Ceiling|Bid|payment|limit|Amount/.test(f)))
        .join(""),
    ) +
    "</article><article>" +
    title("Execution log", "fingerprint") +
    '<p>Need tBNB for gas? <a href="https://www.hackquest.io/faucets/97" target="_blank" rel="noopener noreferrer">HackQuest Faucet</a> · <a href="https://www.bnbchain.org/en/testnet-faucet" target="_blank" rel="noopener noreferrer">BNB Chain Faucet</a>. Use a public test address only. Payment tokens are separate.</p>' +
    '<div class="sub flex">' +
    button("switch97", "Switch wallet to 97", "network") +
    button("runtime", "Check FHE runtime", "shield-check") +
    button("liveInput", "Verify test input", "network") +
    "</div><p>Verify test input encrypts one test unit with a disposable identity and checks it by read-only RPC. No wallet required.</p>" +
    (chain === "disclose"
      ? "<p>Permanent access to this receipt. Confirm the auditor address before signing.</p>"
      : "") +
    '<p>Check the test wallet and chain before signing. A confirmed transaction can transfer zero. Decrypt the receipt to verify the amount.</p><hr class="rule"><output id="log"></output></article>' +
    (handles.length
      ? '<section class="comparison"><article><h3>On-chain handles</h3><output id="handles"></output></article><article><h3>Authorized result</h3><output id="authorized"></output>' +
        button("conceal", "Hide", "eye-off") +
        (privateAmount
          ? button("bridge", "Prepare NEAR route", "route", "gold")
          : "") +
        "</article></section>"
      : "")
  );
}
function draw() {
  const page = pages[tab];
  $("#chapter").textContent =
    "VaultVeil   /   " +
    (tab === 4 ? "Zama FHEVM" : "Confidential procurement") +
    "   /   0" +
    (tab + 1);
  $("h1").innerHTML = page[2];
  $("#intro").textContent = page[3];
  if ($("#seal").dataset.page !== String(tab)) {
    engrave(tab);
    $("#seal").dataset.page = String(tab);
  }
  $("#mode").innerHTML =
    icon("arrow-left-right") + (tab === 4 ? "Local vault" : "BSC Testnet");
  $("#wallet").innerHTML =
    icon("wallet") + (account ? short(account) : "Connect wallet");
  $("nav").innerHTML = pages
    .map(
      ([n, i], j) =>
        '<button data-page="' +
        j +
        '" aria-current="' +
        (j === tab) +
        '">' +
        icon(i) +
        n +
        "</button>",
    )
    .join("");
  $("#desk").innerHTML =
    tab === 4
      ? chainView()
      : "<article>" +
        [purchase, treasury, audit, intents][tab]() +
        "</article>" +
        (tab === 3
          ? "<article>" +
            title("Route inspection", "network") +
            '<p>Dry quote only · disposable destinations · no deposit address.</p><hr class="rule"><output id="route"></output></article>'
          : evidence());
  if (view && document.querySelector("#plain")) $("#plain").textContent = view;
  if (tab === 4) {
    $("#log").textContent = handles.length
      ? "Signed disclosure verified"
      : last || "Awaiting wallet operation";
    if (handles.length) {
      $("#handles").textContent = handles.join(" · ");
      $("#authorized").textContent = last;
    }
  }
  if (tab === 3)
    $("#route").textContent = route || proof || "No route prepared";
  if (document.querySelector("#grant") && grantTx)
    $("#grant").textContent = "Grant transaction · " + grantTx;
  contextLabel();
  gate();
  createIcons({ icons });
}
function contextLabel() {
  $("#context").textContent =
    tab === 4
      ? "BNB Smart Chain · 97"
      : !address
        ? "Session EVM · no verified archive"
        : "Session EVM · " +
          short(address) +
          " · key held in worker · reset on reload";
}
const ready = () =>
  tab === 4
    ? "BSC Testnet · wallet signatures required"
    : state === "warming"
      ? "Explore now · enter amounts while TFHE loads"
      : state === "failed"
        ? "Session unavailable · retry to enable encryption"
        : "Local EVM · TFHE ciphertexts · comparisons run with the session key";
function conceal() {
  if (handles.length) last = "";
  handles = [];
  privateAmount = undefined;
}
function change(j: number, carry = false) {
  if (!carry) conceal();
  tab = j;
  view = choice = route = grantTx = "";
  draw();
  notify(ready(), tab < 3 && state === "warming" ? "wait" : "ok");
}
async function run(op: string, args: string[] = []) {
  if (busy) return;
  busy = true;
  const epoch = generation;
  if (op === "chain" || op === "wallet") {
    conceal();
    last = "";
    draw();
  }
  document
    .querySelectorAll("button,input,select")
    .forEach((el) => el.setAttribute("disabled", ""));
  notify(
    op === "liveInput"
      ? "Encrypting a test unit and checking the proof on BSC 97…"
      : op === "chain"
        ? "Waiting for wallet or testnet confirmation…"
        : "Processing · " + op + "…",
    "wait",
  );
  try {
    let msg = ready();
    if (op === "switch97") {
      await (await import("./bsc")).switchTestnet();
      msg = "BSC Testnet · 97 confirmed. Connect your wallet.";
    } else if (op === "liveInput") {
      msg = await (await import("./zama")).verifyLiveInput();
    } else if (op === "runtime") {
      await (await import("./bsc")).runtimeCheck();
      msg = "FHE runtime ready · TFHE and KMS loaded locally";
    } else if (op === "wallet") {
      account = await (await import("./bsc")).connect();
      msg = "Wallet connected · " + short(account);
    } else if (op === "chain") {
      conceal();
      last = await (
        await import("./bsc")
      ).execute(
        chain,
        args,
        account,
        () => epoch === generation,
        (h, n) => {
          if (epoch === generation) {
            handles = h;
            privateAmount = n;
          }
        },
      );
      if (epoch !== generation) {
        last = "";
        conceal();
        throw Error("Wallet changed");
      }
      msg = "Wallet operation complete";
    } else if (op === "check") {
      proof = await (await import("../intents/quote.ts")).checkRoute();
      msg = proof;
    } else if (op === "prepare" || op === "quote") {
      const amount =
        privateAmount !== undefined
          ? String(privateAmount)
          : await call("read", choice);
      const req = (await import("../intents/quote.ts")).buildQuote(
        BigInt(amount),
      );
      if (op === "prepare") {
        route =
          "Dry quote · mainnet USDC base units · " +
          req.amount +
          "\n\n" +
          req.swapType +
          " · " +
          req.confidentiality +
          " · 1% slippage limit\n\nLocal only. No quote requested.";
        msg =
          "Prepared · " +
          (privateAmount !== undefined ? "BSC receipt" : choice);
      } else {
        if (import.meta.env.MODE === "static")
          throw Error("Quote server unavailable on this static site");
        const res = await fetch("api/quote", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ amount }),
          signal: AbortSignal.timeout(25000),
        });
        if (
          !res.headers.get("content-type")?.includes("json") &&
          res.ok &&
          res.headers.get("content-type")?.includes("html")
        )
          throw Error("Quote backend unavailable");
        const q = await res.json();
        if (!res.ok || !q.min) throw Error(q.error || "No quote");
        route = "Minimum output · " + money(q.min) + " USDT";
        msg = "Confidential quote received · no transfer";
      }
    } else if (op === "example") {
      for (const [label, action, ...values] of [
        ["Sealing ceiling", "open", "5"],
        ["Sealing offer 01", "bid", "4.5"],
        ["Sealing offer 02", "bid", "4"],
        ["Closing lot", "close"],
        ["Setting limits", "policy", "5", "10"],
        ["Evaluating award", "settle"],
        ["Evaluating invoice", "spend", "6", "Example"],
      ]) {
        notify(label + "…", "wait");
        await call(action, ...values);
      }
      choice = "Award";
      view = "";
      msg =
        "Example sealed · read the award, then compare Receipt Award and Receipt Example in Audit";
    } else if (op === "hide") view = "";
    else if (op === "reveal" || op === "audit" || op === "winner") {
      if (op === "winner") {
        choice = "Award";
        op = "reveal";
      }
      view = "";
      const value = await call(op === "audit" ? "audit" : "read", choice);
      view =
        choice === "Winner"
          ? value === "0"
            ? "No qualifying bid"
            : "Offer " + value.padStart(2, "0")
          : choice === "PPE 8036"
            ? "£" + Number(money(value)).toLocaleString("en-GB")
            : money(value) + " units";
      if (choice === "Award" && op === "reveal") {
        const w = await call("read", "Winner");
        view =
          w === "0"
            ? "No qualifying bid"
            : "Offer " + w.padStart(2, "0") + " · " + view;
      }
      msg = "Ciphertext digest verified · " + choice;
    } else if (op === "grant") {
      grantTx = await call("grant", choice);
      msg = "Grant confirmed · " + choice;
    } else {
      view = "";
      const result = await call(op, ...args);
      if (op === "spend" || op === "settle") {
        choice = "Receipt " + (op === "settle" ? "Award" : args[1]);
        msg = result + " · receipt sealed";
      } else {
        choice = op === "close" ? "Award" : rows.at(-1)!.name;
        msg = choice + " sealed · EVM write confirmed";
      }
    }
    if (epoch !== generation && ["quote", "prepare", "chain"].includes(op)) {
      conceal();
      route = last = "";
      throw Error("Wallet changed · reconnect");
    }
    draw();
    notify(msg);
  } catch (e) {
    if (op === "chain") conceal();
    const message =
      op === "liveInput"
        ? "Test input unconfirmed · check RPC and relayer availability"
        : (e as { code?: string }).code === "ACTION_REJECTED"
          ? "Wallet request declined"
          : op === "chain" || op === "wallet" || op === "switch97"
            ? /^(Switch|Deploy|No injected|Minutes|Unknown lot|No handle|Lot still|Wallet changed|Invalid|Connect wallet|Outside the uint64|Use a positive|Confirmation pending)/.test(
                (e as Error).message,
              )
              ? (e as Error).message
              : "Wallet or network operation failed · check role, proof and chain"
            : (e as Error).message;
    if (op === "chain") last = message;
    if (op === "quote") route = "No verified quote. No funds moved.";
    draw();
    notify(message, "error");
  } finally {
    busy = false;
    document
      .querySelectorAll("[disabled]")
      .forEach((el) => el.removeAttribute("disabled"));
    gate();
  }
}
document.addEventListener("click", (e) => {
  const b = (e.target as Element).closest("button");
  if (!b || busy) return;
  if (b.disabled) return;
  if (b.id === "retry" && state === "failed") return void warm();
  if (b.dataset.op === "bridge") return change(3, true);
  if (b.dataset.op === "conceal") {
    conceal();
    draw();
    return;
  }
  if (b.dataset.page) return change(+b.dataset.page);
  if (b.id === "mode") return change(tab === 4 ? 0 : 4);
  if (b.dataset.op === "treasury") return change(1);
  if (b.dataset.op || b.id === "wallet") void run(b.dataset.op || "wallet");
});
document.addEventListener("submit", (e) => {
  e.preventDefault();
  const form = e.target as HTMLFormElement;
  if (busy || (form.dataset.action !== "chain" && state !== "ready")) return;
  const args = Array.from(form.querySelectorAll("input"), (i) =>
    i.value.trim(),
  );
  form.reset();
  if (form.dataset.action === "spend")
    args.push(crypto.randomUUID().slice(0, 8));
  void run(form.dataset.action!, args);
});
document.addEventListener("change", (e) => {
  const s = e.target as HTMLSelectElement;
  if (s.id === "records") {
    choice = s.value;
    view = route = grantTx = "";
    notify(ready(), tab < 3 && state === "warming" ? "wait" : "ok");
    draw();
  }
  if (s.id === "commands") {
    conceal();
    chain = s.value as Command;
    last = "";
    notify(ready(), tab < 3 && state === "warming" ? "wait" : "ok");
    draw();
  }
});
const injectedWallet = (
  window as Window & {
    ethereum?: { on?: (event: string, f: () => void) => void };
  }
).ethereum;
for (const event of ["chainChanged", "accountsChanged", "disconnect"])
  injectedWallet?.on?.(event, () => {
    generation++;
    account = "";
    conceal();
    route = last = view = "";
    for (const id of ["#authorized", "#handles", "#route", "#plain", "#log"]) {
      const node = document.querySelector(id);
      if (node) node.textContent = "";
    }
    if (!busy) {
      draw();
      notify("Wallet context changed · reconnect");
    }
  });
async function warm() {
  state = "warming";
  started = performance.now();
  transferred = 0;
  $("#retry").hidden = true;
  phase("Loading TFHE…");
  if (tab < 3) notify(ready(), "wait");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    worker = new Worker(new URL("./worker.ts", import.meta.url), {
      type: "module",
    });
    await Promise.race([
      call("init"),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error("Session timeout")), 150000);
      }),
    ]);
    state = "ready";
    phase("TFHE verified");
    performance.mark("vault-ready");
    // Keep the active form, its unsent private input and focus in place.
    const proofPanel = document.querySelector(".proof");
    if (proofPanel && !busy) {
      proofPanel.outerHTML = evidence();
      createIcons({ icons });
    }
    contextLabel();
  } catch {
    worker?.terminate();
    state = "failed";
    phase("TFHE unavailable");
    $("#retry").hidden = false;
  } finally {
    clearTimeout(timer);
    gate();
    if (tab < 3 && !busy) notify(ready(), state === "failed" ? "error" : "ok");
  }
}
draw();
performance.mark("vault-interactive");
void warm();
