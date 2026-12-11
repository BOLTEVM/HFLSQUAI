// The liquid-staking deployment flow as data: which transactions, in which order, with which arguments, and what to
// read back from the chain afterwards to prove each one did what was intended. Nothing here touches a wallet or the
// network except through the injected `Reader`.

import { ZeroAddress } from 'quais';
import { ARTIFACTS, type ArtifactName } from '../generated/artifacts';
import { assertCyprus1, checksum, interfaceOf, isCyprus1QuaiAddress } from './chain';
import { matchCode } from './code';

export interface Reader {
    call(to: string, data: string): Promise<string>;
    getCode(address: string): Promise<string>;
    getStorageAt(address: string, slot: string): Promise<string>;
}

/** Addresses produced so far in a flow, by key (e.g. QRB, QRB_NFT, AMM_FACTORY). */
export type FlowContext = Record<string, string>;

export interface DeployStep {
    id: string;
    label: string;
    kind: 'create' | 'call';
    contract: ArtifactName;
    /** create: constructor arguments. call: arguments of `fn`. */
    args: (ctx: FlowContext) => unknown[];
    /** call only */
    fn?: string;
    /** call only: the contract being called (a FlowContext key). */
    targetKey?: string;
    /** create only: where the new address is stored in the context. */
    resultKey?: string;
    /** Native QUAI required by a payable constructor or call, in wei. */
    value?: (ctx: FlowContext) => bigint;
    /**
     * create only: runtime code, in bytes, that the transaction deposits BEYOND the contract itself, because its
     * constructor or initialize call creates further contracts (a factory proxy creates the pool implementation and the
     * beacon). It sets the floor of the gas limit; see gas.ts.
     */
    nestedBytes?: number;
    /** Cost hint shown before anything is signed. */
    note?: string;
    /** Reads the chain and throws if the step did not leave things as intended. Runs after the step, every time. */
    verify: (ctx: FlowContext, reader: Reader) => Promise<void>;
    /** Returns true if the step's effect is already on chain (so a resumed run does not repeat it). */
    alreadyDone?: (ctx: FlowContext, reader: Reader) => Promise<boolean>;
}

export interface Flow {
    id: 'LIQUID_STAKING';
    title: string;
    steps: DeployStep[];
}

// ---------------------------------------------------------------------------------------------------- validation

const ARWEAVE_URI = /^(ar:\/\/|https:\/\/arweave\.net\/)[A-Za-z0-9_-]{43}$/;
export const MAX_EMISSION_PER_SECOND = 10n ** 36n;

function requireAddress(what: string, value: string | null | undefined): string {
    if (!value) throw new Error(`${what} is required.`);
    let sum: string;
    try {
        sum = checksum(value.trim());
    } catch {
        throw new Error(`${what} is not a valid address.`);
    }
    if (!isCyprus1QuaiAddress(sum)) throw new Error(`${what} is not a Cyprus-1 Quai address (it must start with 0x00).`);
    return sum;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

async function read(reader: Reader, name: ArtifactName, address: string, fn: string, args: unknown[] = []): Promise<any> {
    const iface = interfaceOf(name);
    const out = await reader.call(address, iface.encodeFunctionData(fn, args));
    const decoded = iface.decodeFunctionResult(fn, out);
    return decoded.length === 1 ? decoded[0] : decoded;
}

function expectEqual(what: string, got: unknown, want: unknown) {
    const eq =
        typeof got === 'string' && typeof want === 'string' && got.startsWith('0x') && want.startsWith('0x') ? same(got, want) : got === want;
    if (!eq) throw new Error(`Post-deploy check failed: ${what} is ${String(got)}, expected ${String(want)}`);
}

/**
 * The runtime code at `address` must be exactly the compiled contract: same length, and the same code once the
 * compiler's immutables are zeroed and its metadata trailer dropped (a padded imitation passes a length check).
 */
export async function verifyCode(reader: Reader, name: ArtifactName, address: string): Promise<void> {
    const m = await matchCode(reader, name, address);
    if (m.state === 'missing') throw new Error(`${name} at ${address} has no code on chain.`);
    if (m.state === 'wrong-size') throw new Error(`${name} at ${address} is ${m.size} bytes of code; the compiled contract is ${m.wantSize}.`);
    if (m.state === 'wrong-code') throw new Error(`${name} at ${address} has the right length (${m.size} bytes) but its code is not the compiled ${name}.`);
}


// --------------------------------------------------------------------------------------------- Liquid staking

export interface LiquidStakingFlowConfig {
    owner: string;
    wquai: string;
    /** Audited external strategy already deployed on Cyprus-1. Exactly one of strategy or dante is required. */
    strategy?: string;
    /** Deploy and bind Dante. initialOwner is the connected deployer when final ownership goes to a multisig. */
    dante?: { facilitator: string; initialOwner?: string };
    withdrawalDelaySeconds: bigint;
    /** Native QUAI wrapped and locked as dead-address hflsQUAI during construction. */
    seed: bigint;
}

export function liquidStakingFlow(input: LiquidStakingFlowConfig): Flow {
    const owner = requireAddress('Owner', input.owner);
    const wquai = requireAddress('WQUAI', input.wquai);
    if (input.dante && input.strategy?.trim()) throw new Error('Choose either an external strategy or a new Dante strategy, not both.');
    if (!input.dante && !input.strategy?.trim()) throw new Error('Choose an external strategy or deploy a Dante strategy.');
    const externalStrategy = input.dante ? null : requireAddress('Yield strategy', input.strategy);
    const facilitator = input.dante ? requireAddress('Dante facilitator', input.dante.facilitator) : null;
    const initialOwner = input.dante ? requireAddress('Dante deployment owner', input.dante.initialOwner ?? input.owner) : null;
    if (externalStrategy && same(wquai, externalStrategy)) throw new Error('WQUAI and the yield strategy must be different contracts.');
    if (input.withdrawalDelaySeconds <= 0n || input.withdrawalDelaySeconds > 2n ** 64n - 1n) {
        throw new Error('Withdrawal delay must fit in a positive uint64 number of seconds.');
    }
    if (input.seed < 1_000_000_000_000n) throw new Error('The vault seed must be at least 1e12 wei.');

    const steps: DeployStep[] = [];
    if (facilitator && initialOwner) {
        steps.push({
            id: 'danteStrategy',
            label: 'Deploy the non-upgradeable Dante WQUAI revenue strategy',
            kind: 'create',
            contract: 'DanteQuaiStrategy',
            resultKey: 'DANTE_STRATEGY',
            args: () => [wquai, initialOwner, facilitator],
            note: 'Dante only funds actual QUAI/WQUAI revenue. Neither Dante nor the owner can withdraw strategy assets.',
            verify: async (ctx, r) => {
                const strategy = ctx.DANTE_STRATEGY;
                await verifyCode(r, 'DanteQuaiStrategy', strategy);
                expectEqual('Dante strategy.WQUAI', await read(r, 'DanteQuaiStrategy', strategy, 'WQUAI'), wquai);
                const currentOwner = await read(r, 'DanteQuaiStrategy', strategy, 'owner') as string;
                if (!same(currentOwner, initialOwner) && !same(currentOwner, owner)) {
                    throw new Error('Post-deploy check failed: Dante strategy owner is neither the deployment owner nor the production owner.');
                }
                expectEqual('Dante strategy.facilitator', await read(r, 'DanteQuaiStrategy', strategy, 'facilitator'), facilitator);
                const bound = await read(r, 'DanteQuaiStrategy', strategy, 'vault') as string;
                if (!same(bound, ZeroAddress)) expectEqual('Dante strategy bound vault', bound, ctx.LIQUID_STAKING);
            }
        });
    }
    steps.push({
        id: 'liquidStaking',
        label: 'Deploy the QUAI liquid-staking vault and hflsQUAI',
        kind: 'create',
        contract: 'QuaiLiquidStaking',
        resultKey: 'LIQUID_STAKING',
        args: ctx => [wquai, externalStrategy ?? ctx.DANTE_STRATEGY, input.withdrawalDelaySeconds, owner],
        value: () => input.seed,
        nestedBytes: ARTIFACTS.HflsQuai.runtimeBytes,
        note: 'The seed is sent with construction, wrapped into WQUAI, and its hflsQUAI is locked at the dead address.',
        verify: async (ctx, r) => {
            const vault = ctx.LIQUID_STAKING;
            const strategy = externalStrategy ?? ctx.DANTE_STRATEGY;
            await verifyCode(r, 'QuaiLiquidStaking', vault);
            const token = await read(r, 'QuaiLiquidStaking', vault, 'hflsQUAI') as string;
            ctx.HFLSQUAI = token;
            await verifyCode(r, 'HflsQuai', token);
            expectEqual('Vault.owner', await read(r, 'QuaiLiquidStaking', vault, 'owner'), owner);
            expectEqual('Vault.WQUAI', await read(r, 'QuaiLiquidStaking', vault, 'WQUAI'), wquai);
            expectEqual('Vault.strategy', await read(r, 'QuaiLiquidStaking', vault, 'strategy'), strategy);
            expectEqual('Vault.withdrawalDelay', await read(r, 'QuaiLiquidStaking', vault, 'withdrawalDelay'), input.withdrawalDelaySeconds);
            expectEqual('hflsQUAI.vault', await read(r, 'HflsQuai', token, 'vault'), vault);
            expectEqual('Locked seed', await read(r, 'HflsQuai', token, 'balanceOf', ['0x000000000000000000000000000000000000dEaD']), input.seed);
        }
    });
    if (facilitator && initialOwner) {
        steps.push({
            id: 'bindDante',
            label: 'Permanently bind the Dante strategy to the verified vault',
            kind: 'call',
            contract: 'DanteQuaiStrategy',
            fn: 'bindVault',
            targetKey: 'DANTE_STRATEGY',
            args: ctx => [ctx.LIQUID_STAKING],
            note: 'Only the deployment owner can bind. The binding verifies the vault names this exact strategy and WQUAI token.',
            alreadyDone: async (ctx, r) => {
                const bound = await read(r, 'DanteQuaiStrategy', ctx.DANTE_STRATEGY, 'vault') as string;
                if (same(bound, ZeroAddress)) return false;
                expectEqual('Dante strategy bound vault', bound, ctx.LIQUID_STAKING);
                return true;
            },
            verify: async (ctx, r) => {
                expectEqual('Dante strategy.vault', await read(r, 'DanteQuaiStrategy', ctx.DANTE_STRATEGY, 'vault'), ctx.LIQUID_STAKING);
                expectEqual('Vault.strategy', await read(r, 'QuaiLiquidStaking', ctx.LIQUID_STAKING, 'strategy'), ctx.DANTE_STRATEGY);
            }
        });
        if (!same(initialOwner, owner)) {
            steps.push({
                id: 'handoffDante',
                label: 'Start two-step strategy ownership handoff to the production owner',
                kind: 'call',
                contract: 'DanteQuaiStrategy',
                fn: 'transferOwnership',
                targetKey: 'DANTE_STRATEGY',
                args: () => [owner],
                note: 'The production owner must accept ownership separately. Until then the deployment owner remains strategy administrator.',
                alreadyDone: async (ctx, r) => {
                    const current = await read(r, 'DanteQuaiStrategy', ctx.DANTE_STRATEGY, 'owner') as string;
                    const pending = await read(r, 'DanteQuaiStrategy', ctx.DANTE_STRATEGY, 'pendingOwner') as string;
                    if (same(current, owner)) return true;
                    expectEqual('Dante strategy deployment owner', current, initialOwner);
                    if (same(pending, ZeroAddress)) return false;
                    expectEqual('Dante strategy pending owner', pending, owner);
                    return true;
                },
                verify: async (ctx, r) => {
                    const current = await read(r, 'DanteQuaiStrategy', ctx.DANTE_STRATEGY, 'owner') as string;
                    const pending = await read(r, 'DanteQuaiStrategy', ctx.DANTE_STRATEGY, 'pendingOwner') as string;
                    if (same(current, owner)) {
                        expectEqual('Dante strategy accepted ownership clears pending owner', pending, ZeroAddress);
                    } else {
                        expectEqual('Dante strategy deployment owner', current, initialOwner);
                        expectEqual('Dante strategy pending owner', pending, owner);
                    }
                }
            });
        }
    }
    return {
        id: 'LIQUID_STAKING',
        title: facilitator ? 'QUAI liquid staking (Dante strategy, immutable vault and hflsQUAI)' : 'QUAI liquid staking (immutable vault and hflsQUAI)',
        steps
    };
}
