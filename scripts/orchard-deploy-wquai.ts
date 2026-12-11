/** Orchard TESTNET ONLY: deploys the WETH9-style MockWQUAI so the rehearsal has a wrapped-QUAI contract. Key from .env. */
import * as fs from "fs";
import * as path from "path";
import { Wallet, QuaiTransaction, getAddress } from "quais";
const m = fs.readFileSync(".env", "utf8").match(/ORCHARD_REHEARSAL_KEY=(0x[0-9a-fA-F]{64})/);
if (!m) throw new Error("ORCHARD_REHEARSAL_KEY missing in .env");
const RPC = "https://orchard.rpc.quai.network/cyprus1";
const art = JSON.parse(fs.readFileSync("artifacts/contracts/mocks/AmmMocks.sol/MockWQUAI.json", "utf8"));
const rpc = async (method: string, params: any[]) => {
  const r: any = await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(30000) })).json();
  if (r.error) throw new Error(`${method}: ${JSON.stringify(r.error)}`);
  return r.result;
};
(async () => {
  const wallet = new Wallet(m[1]);
  const from = getAddress(wallet.address);
  const nonce = Number(BigInt(await rpc("quai_getTransactionCount", [from, "latest"])));
  const gasPrice = BigInt(await rpc("quai_gasPrice", []));
  let est = 0n; try { est = BigInt(await rpc("quai_estimateGas", [{ from, data: art.bytecode }])); } catch (e: any) { console.log("estimate failed:", e.message); }
  const gasLimit = est * 3n; console.log("estimate", est, "limit", gasLimit);
  const al: any = await rpc("quai_createAccessList", [{ from, data: art.bytecode }]); if (al?.error || al?.vmError) throw new Error("access list reported error: " + JSON.stringify(al));
  const accessList = al?.accessList ?? []; console.log("accessList entries", accessList.length);
  const tx = QuaiTransaction.from({ type: 0, from, chainId: 15000n, nonce, gasLimit, accessList, gasPrice, minerTip: gasPrice, data: art.bytecode, value: 0n } as any);
  const signed = await wallet.signTransaction(tx as any);
  const hash = await rpc("quai_sendRawTransaction", [signed]);
  console.log("tx", hash);
  let rc: any = null;
  for (let i = 0; i < 80 && !rc; i++) { await new Promise(r => setTimeout(r, 3000)); rc = await rpc("quai_getTransactionReceipt", [hash]); }
  if (!rc || rc.status !== "0x1") throw new Error("deploy failed or timed out: " + JSON.stringify({ status: rc?.status, gasUsed: rc?.gasUsed }));
  console.log("WQUAI", rc.contractAddress);
  fs.mkdirSync("deployments", { recursive: true });
  fs.writeFileSync(path.join("deployments", "orchard.wquai.json"), JSON.stringify({ chainId: 15000, wquai: rc.contractAddress, deployer: from, tx: hash }, null, 2));
})().catch(e => { console.error(e?.message ?? e); process.exit(1); });
