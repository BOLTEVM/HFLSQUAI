# hflsQUAI — Hashference Liquid Staked QUAI

Standalone repository for the QUAI liquid-staking vault and its receipt token, extracted from
`DarkCircle/q0/packages/contracts` at the request of the Quai Foundation team.

| Old name | New name |
|---|---|
| `StQuai` (contract) | `HflsQuai` |
| "Staked QUAI" / `stQUAI` | "Hashference Liquid Staked QUAI" / `hflsQUAI` |
| vault getter `stQUAI()` | `hflsQUAI()` |

`QuaiLiquidStaking` (the vault) keeps its name.

## Contents
- `contracts/staking/` — `QuaiLiquidStaking`, `HflsQuai`, `DanteQuaiStrategy`, `DanteLocalQuaiStrategy`, `IQuaiYieldStrategy`
- `contracts/amm/interfaces/IWQUAI.sol`, `contracts/mocks/` — only what the staking tests need
- `test/` (Hardhat) and `test/foundry/` (fuzz + invariants)
- `docs/QUAI_LIQUID_STAKING_PLAN.md` — original design plan

## LIVE DEPLOYMENT — READ FIRST
The vault on Quai mainnet (Cyprus-1, chain 9) was deployed from the **old** `StQuai` source and has real stakers:

- vault `0x004eF4600F538eAef5Ba834E05c497A8f30c1941`
- token (name "Staked QUAI", symbol `stQUAI`) `0x002A93ad9369f660Ec8130795C041A83065114Dd`
- Dante strategy `0x0045ECe049e708b28409bc0f3EcA72642F99Bc3f`

Token name, symbol and bytecode are immutable on-chain. **This repo does not change that deployment.** The rename takes
effect only for a fresh deployment from this source. Moving live stakers to a new hflsQUAI vault is a separate,
owner-approved migration (withdraw/redeem on the old vault, deposit on the new one); nothing here does it.
Until that happens, DarkCircle keeps its copy of the old source and records so the live deployment stays verifiable.

## Use
```
npm install
npm run setup:forge   # clones forge-std at the pinned commit
npm run compile
npm test
npm run test:forge
```

Deploy runner: `npm run export:artifacts` then `npm run deploy:hflsquai -- --net mainnet --wquai ... --owner ... --facilitator ...` (dry run unless `--broadcast`; needs `QUAI_PRIVATE_KEY` in a git-ignored env). Rehearsal: `npm run rehearse:hflsquai`. See `docs/MIGRATION_PLAN.md` before any deployment.

## NEW DEPLOYMENT (hflsQUAI), Quai mainnet Cyprus-1, deployed 2026-12-10
- vault `0x0025c37B1F46d53643f4b6B68f6d84825721d38E`
- token "Hashference Liquid Staked QUAI" / `hflsQUAI` `0x001162C91606819eDF32Ed72FD7b3756729d6324`
- Dante strategy `0x003548cFd756ccDCCCd068595807F994D6CB597d` (ownership hand-off to the production owner is pending acceptance)

Record: `deployments/mainnet.hflsquai-staking.json`. Verify any time, read-only: `npx ts-node --transpile-only scripts/verify-deployment.ts mainnet`.
The old stQUAI vault above remains live and is untouched.
