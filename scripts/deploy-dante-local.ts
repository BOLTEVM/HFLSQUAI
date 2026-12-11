import * as fs from "fs";
import * as path from "path";
import { ethers } from "hardhat";

const LOCAL_CHAIN_ID = 31_337n;
const DAY = 86_400n;
const SEED = 1_000_000_000_000n;
const E18 = 10n ** 18n;

/**
 * Deploys and exercises the explicitly development-only Dante strategy on a Hardhat localhost node.
 * No private key is read and no non-local network is accepted.
 */
async function main() {
    const { chainId } = await ethers.provider.getNetwork();
    if (chainId !== LOCAL_CHAIN_ID) throw new Error(`Dante local deployment requires chain ${LOCAL_CHAIN_ID}, received ${chainId}.`);

    const [owner, dante, alice, bob] = await ethers.getSigners();
    const wquai = await (await ethers.getContractFactory("MockWQUAI")).deploy();
    await wquai.waitForDeployment();
    const strategy: any = await (await ethers.getContractFactory("DanteLocalQuaiStrategy")).deploy(await wquai.getAddress(), dante.address);
    await strategy.waitForDeployment();
    const vault: any = await (await ethers.getContractFactory("QuaiLiquidStaking")).deploy(
        await wquai.getAddress(),
        await strategy.getAddress(),
        DAY,
        owner.address,
        { value: SEED }
    );
    await vault.waitForDeployment();
    await (await strategy.connect(dante).bindVault(await vault.getAddress())).wait();
    const token = await ethers.getContractAt("HflsQuai", await vault.hflsQUAI());

    const latest = await ethers.provider.getBlock("latest");
    if (!latest) throw new Error("The localhost node did not return a latest block.");
    await (await vault.connect(alice).depositNative(0, BigInt(latest.timestamp + 3600), { value: 100n * E18 })).wait();
    await (await vault.invest(90n * E18)).wait();
    await (await strategy.connect(dante).fundNativeYield({ value: 10n * E18 })).wait();

    const shares = await token.balanceOf(alice.address);
    const assets = await vault.previewRedeem(shares);
    await (await vault.connect(alice).requestWithdrawal(shares, assets, bob.address)).wait();
    await ethers.provider.send("evm_increaseTime", [Number(DAY)]);
    await ethers.provider.send("evm_mine", []);
    await (await vault.processWithdrawals(1)).wait();
    const beforeClaim = await ethers.provider.getBalance(bob.address);
    await (await vault.claimWithdrawal(0)).wait();
    const claimed = await ethers.provider.getBalance(bob.address) - beforeClaim;
    if (claimed !== assets) throw new Error(`Claim paid ${claimed}, expected ${assets}.`);
    if (!(await vault.withdrawalRequests(0)).claimed) throw new Error("The localhost withdrawal was not marked claimed.");

    const record = {
        network: "hardhat-localhost",
        chainId: chainId.toString(),
        developmentOnly: true,
        yieldModel: "Dante-funded, fully WQUAI-backed simulated yield; no external yield source",
        owner: owner.address,
        dante: dante.address,
        WQUAI: await wquai.getAddress(),
        DANTE_LOCAL_STRATEGY: await strategy.getAddress(),
        LIQUID_STAKING: await vault.getAddress(),
        HFLSQUAI: await token.getAddress(),
        demo: {
            deposit: (100n * E18).toString(),
            invested: (90n * E18).toString(),
            simulatedYield: (10n * E18).toString(),
            claimedNativeQuai: claimed.toString()
        }
    };
    const output = path.resolve(__dirname, "../deployments/dante-local.json");
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, JSON.stringify(record, null, 2) + "\n");

    console.log("Dante localhost deployment and end-to-end withdrawal passed.");
    console.log(`WQUAI:          ${record.WQUAI}`);
    console.log(`Dante strategy: ${record.DANTE_LOCAL_STRATEGY}`);
    console.log(`Vault:          ${record.LIQUID_STAKING}`);
    console.log(`hflsQUAI:         ${record.HFLSQUAI}`);
    console.log(`Claim paid:     ${ethers.formatEther(claimed)} QUAI`);
    console.log(`Record:         ${output}`);
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
