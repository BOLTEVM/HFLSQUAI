/**
 * Read-only Cyprus-1 preflight plus a complete in-memory deployment rehearsal.
 *
 * The public RPC is restricted to read/estimate methods and the wallet always throws. No transaction is signed or
 * broadcast to Cyprus-1. The full flow then runs only on Hardhat's in-memory EVM using the live WQUAI runtime code
 * with empty local storage. Local transaction hashes and addresses are rehearsal artifacts, never deployment records.
 *
 * Optional environment overrides: DANTE_OWNER, DANTE_FACILITATOR, DANTE_WQUAI, CYPRUS1_RPC.
 */
import * as fs from "fs";
import * as path from "path";
import { createHash } from "crypto";
import { ethers, network } from "hardhat";
import {
    liquidStakingFlow,
    emptyProgress,
    runFlow,
    quoteStep,
    projectCreationGas,
    creationBytes,
    creationGasLimit,
    depositedBytes,
    type RunnerEnv,
    type StepQuote
} from "../src/deploy";


const ROOT = path.resolve(__dirname, "..");
const OUT = path.join(ROOT, "deployments", "rehearsals", "cyprus1-hflsquai.json");
const RPC = process.env.CYPRUS1_RPC ?? "https://rpc.quai.network/cyprus1";
const DEPLOYER = "0x005c0faa361AE7c4A473343EF24bAe4d1379E638";
const OWNER = process.env.DANTE_OWNER ?? DEPLOYER;
const FACILITATOR = process.env.DANTE_FACILITATOR ?? DEPLOYER;
const WQUAI = process.env.DANTE_WQUAI ?? "0x006C3e2AaAE5DB1bCd11A1a097cE572312EADdBB";
const DELAY = 86_400n;
const SEED = 1_000_000_000_000n;
const REVENUE = 1_000_000_000_000_000_000n;
const READ_METHODS = new Set([
    "quai_chainId",
    "quai_blockNumber",
    "quai_getCode",
    "quai_getBalance",
    "quai_getTransactionCount",
    "quai_estimateGas",
    "quai_gasPrice",
    "quai_createAccessList",
    "quai_call",
    "quai_getStorageAt"
]);

let rpcId = 0;
let publicWalletRequests = 0;
async function publicRpc(method: string, params: unknown[]): Promise<any> {
    if (!READ_METHODS.has(method)) throw new Error(`Public RPC method is not permitted in this no-broadcast rehearsal: ${method}`);
    const response = await fetch(RPC, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
        signal: AbortSignal.timeout(30_000)
    });
    if (!response.ok) throw new Error(`Cyprus-1 RPC ${method} returned HTTP ${response.status}`);
    const json = await response.json();
    if (json.error) throw new Error(`Cyprus-1 RPC ${method}: ${json.error.message}`);
    return json.result;
}

function hex(value: bigint): string {
    return `0x${value.toString(16)}`;
}

function sha256(value: string): string {
    return createHash("sha256").update(value).digest("hex");
}

function requireCondition(condition: boolean, message: string): void {
    if (!condition) throw new Error(message);
}

function same(a: string, b: string): boolean {
    return a.toLowerCase() === b.toLowerCase();
}

function quoteReport(quote: StepQuote) {
    return {
        gasEstimate: quote.gasEstimate.toString(),
        gasLimit: quote.gasLimit.toString(),
        gasPrice: quote.gasPrice.toString(),
        maxFeeWei: quote.maxFee.toString(),
        valueWei: (quote.value ?? 0n).toString(),
        nonce: quote.nonce,
        predictedAddress: quote.predictedAddress,
        dataSha256: sha256(quote.data),
        accessListEntries: quote.accessList?.length ?? 0
    };
}

function localEnv(from: string): RunnerEnv {
    return {
        rpc: (method, params) => method === "quai_createAccessList"
            ? Promise.resolve({ accessList: [] })
            : ethers.provider.send(method.replace(/^quai_/, "eth_"), params as any[]),
        wallet: {
            request: async ({ method, params }) => {
                if (method !== "quai_sendTransaction") throw Object.assign(new Error("Method not found"), { code: -32601 });
                const tx: any = (params as any[])[0];
                const signer = await ethers.getSigner(tx.from);
                const sent = await signer.sendTransaction({
                    data: tx.data,
                    to: tx.to,
                    value: BigInt(tx.value ?? 0),
                    gasLimit: BigInt(tx.gas),
                    ...(tx.nonce !== undefined ? { nonce: Number(BigInt(tx.nonce)) } : {})
                });
                return sent.hash;
            }
        },
        from,
        chainId: 9,
        confirmations: 0,
        pollMs: 1,
        receiptTimeoutMs: 20_000,
        // Hardhat receipts do not follow Quai's address-zone rule. The public preflight retains the real rule.
        zoneCheck: () => {}
    };
}

async function main() {
    const chainId = BigInt(await publicRpc("quai_chainId", []));
    requireCondition(chainId === 9n, `Expected Cyprus-1 chain ID 9, received ${chainId}`);
    const [blockNumber, wquaiCode, balance, nonce] = await Promise.all([
        publicRpc("quai_blockNumber", []),
        publicRpc("quai_getCode", [WQUAI, "latest"]),
        publicRpc("quai_getBalance", [DEPLOYER, "latest"]),
        publicRpc("quai_getTransactionCount", [DEPLOYER, "pending"])
    ]);
    requireCondition(typeof wquaiCode === "string" && wquaiCode.length > 2, `WQUAI ${WQUAI} has no code on Cyprus-1`);

    const decimalsData = new ethers.Interface(["function decimals() view returns (uint8)"]).encodeFunctionData("decimals");
    const decimalsResult = await publicRpc("quai_call", [{ to: WQUAI, data: decimalsData }, "latest"]);
    const decimals = Number(BigInt(decimalsResult));
    requireCondition(decimals === 18, `WQUAI reports ${decimals} decimals instead of 18`);

    const flow = liquidStakingFlow({
        owner: OWNER,
        wquai: WQUAI,
        dante: { facilitator: FACILITATOR, initialOwner: DEPLOYER },
        withdrawalDelaySeconds: DELAY,
        seed: SEED
    });
    const publicEnv: RunnerEnv = {
        rpc: publicRpc,
        wallet: {
            request: async () => {
                publicWalletRequests++;
                throw new Error("No wallet request is permitted during the no-broadcast rehearsal");
            }
        },
        from: DEPLOYER,
        chainId: 9
    };

    const estimates: Record<string, unknown> = {};
    let reference: { estimate: bigint; bytes: number; gasPrice: bigint } | null = null;
    let pricedWorstCase = 0n;
    const unpricedSteps: string[] = [];
    for (const step of flow.steps) {
        if (step.kind === "call") {
            unpricedSteps.push(step.id);
            estimates[step.id] = { status: "deferred", reason: "Exact simulation occurs after its target contract exists." };
            continue;
        }
        try {
            const quote = await quoteStep(publicEnv, step, {});
            estimates[step.id] = { status: "quoted", ...quoteReport(quote) };
            pricedWorstCase += quote.maxFee + (quote.value ?? 0n);
            reference = { estimate: quote.gasEstimate, bytes: creationBytes(step), gasPrice: quote.gasPrice };
        } catch (error: any) {
            if (reference && /has not produced/.test(String(error?.message))) {
                const estimate = projectCreationGas(reference.estimate, reference.bytes, creationBytes(step));
                const projectedLimit = creationGasLimit(estimate, depositedBytes(step), creationBytes(step));
                estimates[step.id] = {
                    status: "projected",
                    projectedGasEstimate: estimate.toString(),
                    projectedGasLimit: projectedLimit.toString(),
                    projectedMaxFeeWei: (projectedLimit * reference.gasPrice).toString(),
                    valueWei: step.value?.({})?.toString() ?? "0"
                };
                pricedWorstCase += projectedLimit * reference.gasPrice + (step.value?.({}) ?? 0n);
                unpricedSteps.push(step.id);
            } else {
                throw error;
            }
        }
    }
    requireCondition(publicWalletRequests === 0, "The public preflight attempted to use a wallet");

    // Full deployment rehearsal: public chain code, but only an isolated in-memory EVM and empty WQUAI storage.
    await network.provider.send("hardhat_setCode", [WQUAI, wquaiCode]);
    const accounts = [...new Set([DEPLOYER, OWNER, FACILITATOR].map(a => a.toLowerCase()))];
    for (const account of accounts) {
        await network.provider.send("hardhat_impersonateAccount", [account]);
        await network.provider.send("hardhat_setBalance", [account, "0x3635C9ADC5DEA00000"]); // 1,000 native units
    }
    const progress = emptyProgress("LIQUID_STAKING", 9, DEPLOYER);
    await runFlow(localEnv(DEPLOYER), flow, progress);

    const strategy: any = await ethers.getContractAt("DanteQuaiStrategy", progress.ctx.DANTE_STRATEGY);
    const vault: any = await ethers.getContractAt("QuaiLiquidStaking", progress.ctx.LIQUID_STAKING);
    const token = await ethers.getContractAt("HflsQuai", progress.ctx.HFLSQUAI);
    requireCondition(same(await strategy.WQUAI(), WQUAI), "Rehearsed Dante names the wrong WQUAI");
    requireCondition(same(await strategy.facilitator(), FACILITATOR), "Rehearsed Dante names the wrong facilitator");
    requireCondition(same(await strategy.vault(), progress.ctx.LIQUID_STAKING), "Dante is not bound to the rehearsed vault");
    requireCondition(same(await vault.strategy(), progress.ctx.DANTE_STRATEGY), "Vault names the wrong strategy");
    requireCondition(same(await vault.WQUAI(), WQUAI), "Vault names the wrong WQUAI");
    requireCondition(same(await vault.owner(), OWNER), "Vault names the wrong owner");
    requireCondition(await vault.withdrawalDelay() === DELAY, "Vault has the wrong withdrawal delay");
    requireCondition(await token.balanceOf("0x000000000000000000000000000000000000dEaD") === SEED, "Deployment seed is not locked");
    requireCondition(same(await token.vault(), progress.ctx.LIQUID_STAKING), "hflsQUAI names the wrong vault");

    let ownershipAccepted = false;
    if (!same(DEPLOYER, OWNER)) {
        requireCondition(same(await strategy.owner(), DEPLOYER), "Deployment owner lost admin control before acceptance");
        requireCondition(same(await strategy.pendingOwner(), OWNER), "Production owner is not pending");
        await strategy.connect(await ethers.getSigner(OWNER)).acceptOwnership();
        ownershipAccepted = true;
    }
    requireCondition(same(await strategy.owner(), OWNER), "Dante ownership did not reach the production owner");
    await runFlow(localEnv(DEPLOYER), flow, progress); // resume must verify rather than redeploy

    // Exercise real WQUAI wrapping, vault investment, actual revenue backing, and divestment after deployment.
    await vault.connect(await ethers.getSigner(OWNER)).invest(SEED);
    requireCondition(await strategy.totalAssets() === SEED, "Investment did not reach Dante");
    await strategy.connect(await ethers.getSigner(FACILITATOR)).fundNativeRevenue({ value: REVENUE });
    requireCondition(await strategy.totalAssets() === SEED + REVENUE, "Revenue is not fully backed by WQUAI");
    requireCondition(await vault.totalManagedAssets() === SEED + REVENUE, "Vault did not account for funded revenue");
    await vault.connect(await ethers.getSigner(OWNER)).divest(SEED + REVENUE);
    requireCondition(await strategy.totalAssets() === 0n, "Divestment left assets in Dante");

    const deployerBalance = BigInt(balance);
    const pricedShortfall = deployerBalance < pricedWorstCase ? pricedWorstCase - deployerBalance : 0n;
    const warnings: string[] = [];
    if (same(OWNER, DEPLOYER)) warnings.push("Owner equals the deployment EOA. Use a reviewed production multisig or explicitly approve this risk.");
    if (same(FACILITATOR, DEPLOYER)) warnings.push("Facilitator equals the deployment EOA. Configure the reviewed Dante facilitator before funding revenue.");
    if (pricedShortfall > 0n) warnings.push(`Deployer balance is ${pricedShortfall} wei below the quoted-plus-projected worst case, which still excludes the deferred binding call.`);

    const report = {
        schema: "circleswap.hflsquai-cyprus1-rehearsal.v1",
        generatedAt: new Date().toISOString(),
        broadcast: false,
        publicWalletRequests,
        configuration: {
            network: "cyprus1",
            chainId: 9,
            rpc: RPC,
            deployer: DEPLOYER,
            owner: OWNER,
            facilitator: FACILITATOR,
            wquai: WQUAI,
            withdrawalDelaySeconds: DELAY.toString(),
            seedWei: SEED.toString(),
            ownershipHandoffRequired: !same(DEPLOYER, OWNER)
        },
        livePreflight: {
            blockNumber: Number(BigInt(blockNumber)),
            deployerBalanceWei: deployerBalance.toString(),
            deployerPendingNonce: Number(BigInt(nonce)),
            wquaiCodeSha256: sha256(wquaiCode),
            wquaiDecimals: decimals,
            estimates,
            pricedWorstCaseWei: pricedWorstCase.toString(),
            deployerBalanceCoversPricedWorstCase: pricedShortfall === 0n,
            pricedShortfallWei: pricedShortfall.toString(),
            pricedAmountCoversOnlyQuotedAndProjectedSteps: true,
            exactSimulationDeferredFor: unpricedSteps
        },
        inMemoryRehearsal: {
            status: "passed",
            execution: "Hardhat in-memory EVM only; live WQUAI runtime with empty local storage; no public chain state changed",
            quaiReceiptZoneCheck: "Disabled only for local Hardhat receipts; retained for the live Cyprus-1 quote",
            steps: Object.fromEntries(flow.steps.map(step => [step.id, {
                done: progress.steps[step.id]?.done === true,
                localTxHash: progress.steps[step.id]?.txHash,
                localAddress: progress.steps[step.id]?.address
            }])),
            addresses: progress.ctx,
            ownershipAccepted,
            resumeVerifiedWithoutRedeployment: true,
            investRevenueAndDivestPassed: true,
            finalManagedAssetsWei: (await vault.totalManagedAssets()).toString()
        },
        warnings,
        limitations: [
            "Dependent public steps are projected or deferred until their target contracts exist; the complete flow is rehearsed only in memory.",
            "This is not an independent audit, a production deployment, an explorer verification, or evidence of future yield.",
            "Local addresses and transaction hashes must never be copied into the Cyprus-1 deployment registry."
        ]
    };
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, `${JSON.stringify(report, null, 2)}\n`);
    console.log(`No-broadcast Cyprus-1 preflight and in-memory Dante rehearsal passed. Wrote ${OUT}`);
    for (const warning of warnings) console.log(`WARNING: ${warning}`);
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
