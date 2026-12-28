# Jangivillage on GIWA

A token launchpad frontend for **GIWA Sepolia** (chain 91342), built on the public
[Ammora SDK](https://docs.ammora.org/) `@ammora-protocol/sdk@0.4.4`. Testnet only.

Live at <https://jangivillage.anewone.xyz>.

## Run it

```bash
npm install --ignore-scripts
npm run dev        # http://localhost:5173
npm test           # offline unit tests
LIVE=1 npm test    # also reads the real GIWA Sepolia registry (slow: the public RPC is paced)
npm run build
```

End-to-end on a local fork (needs [Foundry](https://getfoundry.sh/) `anvil`; nothing reaches the
real chain, the test wallet is impersonated on the fork only):

```bash
anvil --fork-url https://sepolia-rpc.giwa.io --chain-id 91342 --port 8547
FORK_RPC=http://127.0.0.1:8547 npx vitest run tests/fork-e2e.test.ts
```

It launches on Config #177, wraps ETH, buys, sells half, takes the final buy (consumes only what
the curve needs and returns the rest), revokes the leftover allowance and graduates to the pool.

Node 22 or newer. No private key is needed to read policies or preview a launch.

## How it keeps launches safe

A launch policy (an Ammora "Config") is immutable once tokens exist on it. Ammora documents one
policy, GIWA Sepolia **Config #6**, that can sell every base token and then has nothing left to seed
its graduation pool, so migration reverts. This app treats that as a hard rule:

- `src/policy.ts` blocks Config #6 by id **and** by hash, and checks the graduation supply budget in
  exact integers (`totalSupply >= sold + migrationBase + locked`, quote and base at migration).
- A policy is offered for real creation only if it is listed in `src/qualified.ts` with evidence
  **and** matches the live registry id and hash. That list is empty today, so every policy is
  "demo only": the transaction plan is shown but signing stays off.
- The registry is permissionless (176+ configs, owned by many wallets, one with a 50% cliff fee), so
  "enabled" never means "safe".

Source: <https://docs.ammora.org/ai/launchpad-graduation-safety.md>

## Jangivillage's own policy

Created once from the operator panel (`/#operator`) with the owner's browser wallet; no key is
stored anywhere in this project.

| Setting | Value |
| --- | --- |
| Template | GIWA Sepolia Config #12 (concentrated, reserved graduation inventory) |
| Sold on the curve | 1,000,000,000 tokens (9 decimals) |
| Reserved for the graduation pool | ~10,204,082 tokens (derived, never zero) |
| Graduates at | 1 WETH |
| Trading fee on the curve | 1.5% |
| Non-protocol fee split | creator 70% · Jangivillage 30% |
| Revenue wallet | partner fees, partner LP and leftover tokens |
| Config owner | the wallet that signed the creation (here the same owner wallet) |

The planner reproduces the official `launch:fee-config` + `launch:config-json preview` reviewHash
byte for byte. The policy is live as **Config #177** (hash `0x50cca151…3601`, created in
[`0x63aec086…560e`](https://sepolia-explorer.giwa.io/tx/0x63aec08656ff744b5fc43337cbf5b8c2111a58ac16c28716f80d549d0ec8560e));
`LIVE=1 npx vitest run tests/live-policy.test.ts` re-encodes the stored Config and checks it
against the plan. It is **qualified**: Noah Coin (curve `0xA8b5D00b…dEf00D`) graduated on it in
[`0x27e0f85e…10aa`](https://sepolia-explorer.giwa.io/tx/0x27e0f85e5023329d59ccd9ec4412ab57ad92340699af9ab5b9731734778310aa)
(block 43414148), and `src/qualified.ts` holds the entry that evidence produced.

## Trading and graduation

Each launch has a page at `#/token/<curve>`. Every read is pinned to one confirmed block
(head − 12), the curve is proven against the reviewed factory and fee policy, and the factory must
map the curve to the same token.

- **WETH**: the curve trades WETH (an ERC-20). The page wraps ETH with `deposit()` and always
  leaves 0.0005 ETH for gas; unwrapping is there too.
- **Buy / sell**: an exact-input quote at the confirmed block, a minimum output from the chosen
  slippage (default 1%, max 10%), a 20-minute deadline from that block's timestamp. Right before
  signing the plan is rebuilt at a fresh block and refused if the kind of fill changed.
- **Approvals** are exactly the input, to the curve, never unlimited. Leftovers (after a final
  buy) show a one-click revoke.
- **Final buy**: a buy that reaches the end of the curve uses only what it needs and returns the
  rest. It is held until the person ticks that they accept it.
- **Graduation** is its own permissionless transaction, offered once a confirmed block shows the
  curve as ready, simulated at that block, and checked against the curve state after it lands.
- **Sending**: refused while the wallet has a pending transaction, simulated, signed once, and
  confirmed after 13 blocks on the canonical chain. Nothing is ever resent; if confirmation fails
  the hash stays on screen.

Config #177 is qualified, so every connected wallet gets a signable launch plan on it. Before
that, only the operator wallets (the owner and the team test wallet) got a "test launch" plan.

A fixed bar at the bottom of the token page shows the step in progress (re-check, simulate, wallet,
confirmations); every step and failure also stays in the session log. `#/docs` is the in-app guide.

## Market

`#/market` lists every Jangivillage launch: trending (by 24h volume), newest, top market cap,
graduating, graduated, and a watchlist kept in the browser. Each launch's curve and token are read
in one Multicall3 call at a confirmed block; the 24h numbers come from the curve's `Swap` events
over the last 86,400 blocks (one-second blocks), cached locally so a return visit scans only the
new blocks. The page refreshes every 30 seconds while it is visible.

## Token images

The launch form takes the image straight from the device. It is checked by its first bytes
(PNG, JPEG, GIF, WebP; no SVG; 1 MB max) and, only when the person clicks **Upload to Walrus**,
stored on Walrus Testnet as a permanent blob for 53 one-day epochs, followed by a
`{name, symbol, description, image}` JSON that becomes the launch's metadata URI. No API key is
involved. Walrus Testnet can reset, so images are not guaranteed to outlive it.

## Layout

| Path | Purpose |
| --- | --- |
| `src/chain.ts` | GIWA Sepolia chain, paced RPC transport, chain check, finalized-head read |
| `src/configs.ts` | Reads configs from the registry and attaches a policy verdict |
| `src/policy.ts` | Blocked identities, graduation budget invariants, verdicts |
| `src/qualified.ts` | The reviewed policies allowed for real creation (Config #177) |
| `src/launch.ts` | Builds the unsigned creation transaction (live / operator test / demo), never signs |
| `src/curve.ts` | Block-pinned curve reads, trade plans, fill rules, graduation plan |
| `src/funding.ts` | ETH ⇄ WETH and allowance-revoke plans |
| `src/tx.ts` | The one send path: pending check, simulate, sign once, confirm |
| `src/launches.ts` | Jangivillage launches from `LaunchCreated`, in 9,000-block windows |
| `src/launch-history.ts` | Launches already found on chain, so a first visit scans only newer blocks |
| `src/token-page.ts` | The token page |
| `src/qualify.ts` | Graduation evidence check and the `qualified.ts` entry it supports |
| `src/market.ts` | Market reads: per-launch snapshots, 24h swaps and their cache, sorting, watchlist |
| `src/market-page.ts` | The market page at `#/market` |
| `src/docs.ts` | The in-app guide at `#/docs` |
| `src/main.ts` | Home, launch form, header and routing (all chain and user text is inserted as text) |

## Status

Done: live registry reads, policy gate, own policy (Config #177) created and verified on chain,
Walrus token images, operator test launch, buy/sell with ETH → WETH, final-buy handling,
graduation, launches list, a real graduation on GIWA Sepolia that qualified Config #177, the
in-app docs, unit tests and a fork end-to-end test.

To check a graduation again, or qualify another policy, print the `src/qualified.ts` entry from
the on-chain evidence:

```bash
QUALIFY_CURVE=0x... npx vitest run tests/live-qualify.test.ts
```

The check needs the curve migrated, exactly one `LaunchCreated` on the exact policy hash and one
`MigratedV4`, both receipts successful and canonical, and a pool with code that matches the
curve's own state. Once the entry is in `src/qualified.ts`, the public form signs on the policy.

Refresh the shipped launch history now and then (a full rescan, about 30 seconds), because a first
visit scans every block after it:

```bash
HISTORY=1 npx vitest run tests/live-history.test.ts
```
