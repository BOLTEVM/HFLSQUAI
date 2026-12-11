# Migration plan: stQUAI vault to hflsQUAI vault

Status: Phase 2 (mainnet deploy of the new vault) DONE 2026-12-10, see README. Phases 3-5 not started; the old vault is untouched.
of the live token cannot be changed: non-upgradeable ERC20, name/symbol fixed by the constructor, no setter).

## Live state (read-only, Cyprus-1, 2026-12-10)
| Item | Value |
|---|---|
| Old vault `QuaiLiquidStaking` | `0x004eF4600F538eAef5Ba834E05c497A8f30c1941` |
| Old token "Staked QUAI" / `stQUAI` | `0x002A93ad9369f660Ec8130795C041A83065114Dd` |
| Old Dante strategy | `0x0045ECe049e708b28409bc0f3EcA72642F99Bc3f` |
| Production owner | `0x002B80AeE7880759d96a9978F30a928C553849d8` |
| stQUAI total supply | about 102,588 (includes the 1e12 wei seed locked at the dead address) |
| Managed assets | about 102,588 QUAI (rate 1:1; no yield funded yet) |
| Claim liabilities / withdrawal requests | 0 / 0 |
| Withdrawal delay | 86,400 s (24 h) |

Re-read all of these immediately before each phase; they will have moved.

## Principles
1. Old vault is never paused, drained by the owner, or altered. The owner cannot move stakers' assets (strategy rules), and
   stakers exit on their own schedule through the vault's own `requestWithdrawal` / `claimWithdrawal`.
2. Migration is opt-in per staker. No one's funds move without their signature.
3. Every on-chain step is reviewed, dry-run, and approved by the owner before broadcast. The production owner is a
   multisig; the deploy EOA only holds ownership until the hand-off step.
4. Nothing in DarkCircle (UI, registries, docs) is repointed until the new vault is deployed, verified and funded.

## Phase 0: Preparation (no chain writes)
- [x] Standalone repo, rename to `HflsQuai`, Hardhat 28 + Foundry 8 tests green.
- [x] Deploy runner + exporter ported; no-broadcast Cyprus-1 dry run and in-memory rehearsal pass.
- [ ] Independent review of the rename diff against the audited `StQuai` source (only name/symbol/permit-name strings
      and the vault getter changed; bytecode otherwise equivalent).
- [ ] Obtain Alan's / the Foundation's confirmation of exact token name ("Hashference Liquid Staked QUAI") and symbol
      (`hflsQUAI`) before deploying; they are immutable once deployed.
- [ ] Decide owner (existing multisig), facilitator, withdrawal delay, seed. Defaults: owner above, facilitator
      `0x002e596a173EE491E415b0844155CeE0dC5A6743`, 86,400 s, seed 1e12 wei.
- [ ] Snapshot holders: index `Transfer` logs of the old token to list all stQUAI holders and balances (also any
      LP/farm positions holding stQUAI; check Circleswap/Quaiswap pools and MasterChef for the token).
- [ ] Re-run the audit bundle/slither/forge deep profile on the renamed source.

## Phase 1: Orchard rehearsal (testnet, chain 15000)
- Deploy the full flow with `--net orchard`, run deposit, invest, revenue, request, process, claim end to end.
- Verify on explorer; confirm `name()`/`symbol()`, permit domain, `vault()` binding.

## Phase 2: Mainnet deploy of the new vault (owner-approved)
- Fund the deployer (the dry run quotes limits, not spend; the old deploy used about 4.9M gas in total).
- `npm run deploy:hflsquai -- --net mainnet --broadcast ...` with `QUAI_PRIVATE_KEY` from a git-ignored env file only.
- Runner verifies code hash of each contract against the compiled artifact, then binds Dante and starts the two-step
  ownership hand-off; production owner accepts from the multisig.
- Verify source on Quaiscan; record addresses in `deployments/`.
- New vault launches empty (seed only). No stakers are moved yet.

## Phase 3: Announce and open migration (staker-driven)
- Publish both vault addresses and the old-to-new steps; stakers keep earning on the old vault until they move.
- Staker steps: (1) `requestWithdrawal` on old vault, (2) wait 24 h, (3) `claimWithdrawal`, (4) `depositNative` on the new
  vault. Optional UI "Migrate" helper that batches the instructions; it must never custody funds.
- Because the old vault has a 24 h delay and fixed-value claims, migrating stakers sit out one day of yield; state that
  clearly. Withdrawals are processed from idle liquidity or by `divest`; the owner or any caller can run
  `processWithdrawals`. Make sure the strategy has enough liquid WQUAI before the first requests land.
- Monitor daily: outstanding old supply, pending claims, idle liquidity, new vault deposits.

## Phase 4: DarkCircle cutover
- Only after the new vault is live and funded: repoint the stats-app Liquid Staking page, `registries/deployed.ts`, token
  registry, docs and verification bundles to the new addresses and the hflsQUAI name; keep the old addresses
  documented as legacy.
- Keep the old read-only UI path available (or link out) while any stQUAI supply remains.

## Phase 5: Wind-down of the old vault
- Never pause or abandon it while stakers remain; exits must keep working. When supply approaches the dead-address seed
  only, mark it legacy in the UI. The contract stays on chain forever.

## Risks and controls
| Risk | Control |
|---|---|
| Wrong name/symbol deployed permanently | Confirm with the Foundation before Phase 2; rehearse on Orchard first |
| Staker loses yield or funds in transit | Opt-in, own-signature steps; no custodial migration contract |
| Insufficient liquidity for exits | Check idle + strategy liquidity; owner `divest` before announcing |
| Deploy burns gas on failure | Gas rule in `src/deploy/gas.ts`; access lists; dry run first |
| Key exposure | Keys only in git-ignored env files; multisig as production owner |
| Users confused by two tokens | Clear legacy labelling; stQUAI shown as legacy in UI |

## Not in scope here
No deployment, transaction, or funds movement has been made or authorized by this plan. Each phase needs explicit owner approval.
