/** Read-only: prints the Orchard rehearsal key's address and balance. Key comes from .env (git-ignored), never printed. */
import * as fs from "fs";
import { Wallet } from "quais";
const m = fs.readFileSync(".env", "utf8").match(/ORCHARD_REHEARSAL_KEY=(0x[0-9a-fA-F]{64})/);
if (!m) throw new Error("ORCHARD_REHEARSAL_KEY missing in .env");
const addr = new Wallet(m[1]).address;
fetch("https://orchard.rpc.quai.network/cyprus1", { method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "quai_getBalance", params: [addr, "latest"] }) })
  .then(r => r.json()).then((j: any) => console.log(addr, (Number(BigInt(j.result) / 10n ** 14n) / 1e4).toString(), "QUAI"));
