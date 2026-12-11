/** Orchard TESTNET smoke test of the deployed hflsQUAI vault: identity, deposit, withdrawal request. Key from .env. */
import * as fs from "fs";
import { Wallet, QuaiTransaction, getAddress, Interface } from "quais";
import { ARTIFACTS } from "../src/generated/artifacts";
const RPC = "https://orchard.rpc.quai.network/cyprus1";
const m = fs.readFileSync(".env", "utf8").match(/ORCHARD_REHEARSAL_KEY=(0x[0-9a-fA-F]{64})/)!;
const d = JSON.parse(fs.readFileSync("deployments/orchard.hflsquai-staking.json", "utf8"));
const wallet = new Wallet(m[1]); const FROM = getAddress(wallet.address);
const rpc = async (method: string, params: any[]) => { const r: any = await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(30000) })).json(); if (r.error) throw new Error(`${method}: ${JSON.stringify(r.error)}`); return r.result; };
const V = new Interface(ARTIFACTS.QuaiLiquidStaking.abi), T = new Interface(ARTIFACTS.HflsQuai.abi);
const view = async (i: Interface, to: string, fn: string, a: any[] = []) => { const o = await rpc("quai_call", [{ to, data: i.encodeFunctionData(fn, a) }, "latest"]); const r = i.decodeFunctionResult(fn, o); return r.length === 1 ? r[0] : r; };
async function send(to: string, data: string, value = 0n) {
  const base = { from: FROM, to, data, value: "0x" + value.toString(16) };
  const est = BigInt(await rpc("quai_estimateGas", [base]));
  const al: any = await rpc("quai_createAccessList", [base]); if (al?.vmError) throw new Error("access list error " + al.vmError);
  const nonce = Number(BigInt(await rpc("quai_getTransactionCount", [FROM, "pending"])));
  const gasPrice = BigInt(await rpc("quai_gasPrice", []));
  const tx = QuaiTransaction.from({ type: 0, from: FROM, to, chainId: 15000n, nonce, gasLimit: est * 2n, gasPrice, minerTip: gasPrice, data, value, ...(al.accessList?.length ? { accessList: al.accessList } : {}) } as any);
  const hash = await rpc("quai_sendRawTransaction", [await wallet.signTransaction(tx as any)]);
  let rc: any = null; for (let i = 0; i < 80 && !rc; i++) { await new Promise(r => setTimeout(r, 3000)); rc = await rpc("quai_getTransactionReceipt", [hash]); }
  if (!rc || rc.status !== "0x1") throw new Error(`tx ${hash} failed: ${rc?.status} gasUsed ${rc?.gasUsed}`);
  return hash;
}
const check = (name: string, ok: boolean, extra = "") => { console.log(ok ? "PASS" : "FAIL", name, extra); if (!ok) process.exitCode = 1; };
(async () => {
  const vault = d.liquidStaking, token = d.hflsquai;
  check("token name", (await view(T, token, "name")) === "Hashference Liquid Staked QUAI");
  check("token symbol", (await view(T, token, "symbol")) === "hflsQUAI");
  check("token.vault == vault", getAddress(await view(T, token, "vault")) === getAddress(vault));
  check("vault.hflsQUAI == token", getAddress(await view(V, vault, "hflsQUAI")) === getAddress(token));
  check("vault.strategy == dante", getAddress(await view(V, vault, "strategy")) === getAddress(d.strategy));
  check("seed locked at dead", (await view(T, token, "balanceOf", ["0x000000000000000000000000000000000000dEaD"])) === 1000000000000n);
  const amt = 10n * 10n ** 18n;
  const before = await view(T, token, "balanceOf", [FROM]);
  const dl = BigInt(Math.floor(Date.now() / 1000) + 3600);
  console.log("deposit tx", await send(vault, V.encodeFunctionData("depositNative", [0n, dl]), amt));
  const shares = ((await view(T, token, "balanceOf", [FROM])) as bigint) - (before as bigint);
  check("deposit minted shares ~1:1", shares > 0n && shares <= amt, `shares=${shares}`);
  check("managed assets include deposit", (await view(V, vault, "totalManagedAssets")) >= amt);
  console.log("request tx", await send(vault, V.encodeFunctionData("requestWithdrawal", [shares / 2n, 0n, FROM])));
  check("withdrawal request recorded", (await view(V, vault, "withdrawalRequestCount")) === 1n);
  check("shares burned on request", (await view(T, token, "balanceOf", [FROM])) === (before as bigint) + shares - shares / 2n);
  console.log("claim is locked for", d.withdrawalDelaySeconds, "s by design; not claimable in this run");
})().catch(e => { console.error(e?.message ?? e); process.exit(1); });
