import fs from "node:fs";
import {
  Contract,
  ContractFactory,
  getCreateAddress,
  keccak256,
  ZeroAddress,
} from "ethers";
import { token } from "../packages/network.ts";

const names = [
  "VaultVeilAuction",
  "SelectiveAuditRegistry",
  "VaultVeilAgentTreasury",
];

export function save(file, data) {
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), {
    mode: 0o600,
    flush: true,
  });
  fs.renameSync(tmp, file);
}

export async function reconcile(provider, file, wallet = null) {
  const state = fs.existsSync(file)
    ? JSON.parse(fs.readFileSync(file))
    : { chainId: 97 };
  async function checkChain() {
    if (
      state.chainId !== 97 ||
      BigInt(await provider.send("eth_chainId", [])) !== 97n
    )
      throw Error("Wrong chain");
  }
  await checkChain();
  if (wallet && wallet.provider !== provider)
    throw Error("Signer provider mismatch");
  const keys = [...names, "bind_treasury", "bind_issuer"];
  if (
    fs.existsSync(file) &&
    (!state[names[0]] ||
      (!state[names[1]] && state[names[2]]) ||
      (!state[names[2]] && (state.bind_treasury || state.bind_issuer)))
  )
    throw Error("Incomplete deployment journal");
  for (const key of keys) {
    if (key in state && !/^0x[0-9a-f]{64}$/i.test(state[key]?.tx))
      throw Error("Invalid deployment journal");
  }
  const deployed = [],
    sources = [],
    manifest = { chainId: 97 };
  let owner = wallet?.address;
  // Persist the expected hash before handing a signed transaction to RPC.
  // An uncertain send is reconciled by hash, never automatically repeated.
  async function submit(key, request) {
    if (!wallet) throw Error("Missing deployment record");
    await checkChain();
    const tx = await wallet.populateTransaction({ ...request, chainId: 97 });
    const raw = await wallet.signTransaction(tx);
    const hash = keccak256(raw);
    state[key] = {
      tx: hash,
      ...(!tx.to
        ? {
            address: getCreateAddress({
              from: wallet.address,
              nonce: tx.nonce,
            }),
          }
        : {}),
    };
    save(file, state);
    const sent = await provider.broadcastTransaction(raw);
    if (sent.hash !== hash) throw Error("Broadcast mismatch");
  }
  async function confirmed(key, request) {
    const { tx } = state[key];
    const receipt =
      (await provider.getTransactionReceipt(tx)) ||
      (await provider.waitForTransaction(tx, 1, 120000));
    if (!receipt || receipt.status !== 1)
      throw Error("Transaction not confirmed");
    const sent = await provider.getTransaction(tx);
    if (
      !sent ||
      sent.chainId !== 97n ||
      sent.data !== request.data ||
      sent.to !== (request.to ?? null) ||
      sent.value !== 0n
    )
      throw Error("Transaction mismatch");
    owner ??= receipt.from;
    if (owner !== receipt.from || sent.from !== owner)
      throw Error("Wrong deployer");
    return receipt;
  }
  for (const name of names) {
    const a = JSON.parse(fs.readFileSync("artifacts/" + name + ".json"));
    const args =
      deployed.length === 2 ? [...deployed.map((c) => c.target), token] : [];
    const request = await new ContractFactory(
      a.abi,
      a.bytecode,
    ).getDeployTransaction(...args);
    if (!state[name]) await submit(name, request);
    const receipt = await confirmed(name, request);
    const { address, tx } = state[name];
    const code = await provider.getCode(address);
    const normalize = (data) => {
      let raw = data.slice(2);
      for (const r of Object.values(a.runtime.immutableReferences).flat())
        raw =
          raw.slice(0, 2 * r.start) +
          "00".repeat(r.length) +
          raw.slice(2 * (r.start + r.length));
      return raw;
    };
    if (
      receipt.contractAddress !== address ||
      code.length !== a.runtime.object.length + 2 ||
      normalize(code) !== normalize("0x" + a.runtime.object)
    )
      throw Error("Runtime mismatch");
    const c = new Contract(address, a.abi, provider);
    if ((await c.owner()) !== owner) throw Error("Owner mismatch");
    deployed.push(c);
    sources.push({ address, name, args });
    manifest[name] = { address, tx, runtimeHash: keccak256(code) };
    console.log(name, "creation and runtime verified");
  }
  const [auction, registry, treasury] = deployed;
  if (
    (await treasury.token()) !== token ||
    (await treasury.auction()) !== auction.target ||
    (await treasury.audit()) !== registry.target
  )
    throw Error("Bad treasury wiring");
  const links = [
    [auction, "treasury"],
    [registry, "issuer"],
  ];
  for (const [c, field] of links) {
    const current = await c[field]();
    if (current !== ZeroAddress && current !== treasury.target)
      throw Error("Binding mismatch");
  }
  for (const [c, field] of links) {
    const key = "bind_" + field;
    const request = await c.bind.populateTransaction(treasury.target);
    if (!state[key] && (await c[field]()) === ZeroAddress)
      await submit(key, request);
    if (state[key]) await confirmed(key, request);
    if ((await c[field]()) !== treasury.target) throw Error("Binding missing");
  }
  await checkChain();
  console.log("Bindings verified");
  return { manifest, sources };
}
