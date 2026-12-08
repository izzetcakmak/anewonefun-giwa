# AnewOneFun on GIWA

A token launchpad frontend for **GIWA Sepolia** (chain 91342), built on the public
[Ammora SDK](https://docs.ammora.org/) `@ammora-protocol/sdk@0.3.9`. Testnet only.

## Run it

```bash
npm install --ignore-scripts
npm run dev        # http://localhost:5173
npm test           # offline unit tests
LIVE=1 npm test    # also reads the real GIWA Sepolia registry (slow: the public RPC is paced)
npm run build
```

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

## AnewOneFun's own policy

Created once from the operator panel (`/#operator`) with the owner's browser wallet; no key is
stored anywhere in this project.

| Setting | Value |
| --- | --- |
| Template | GIWA Sepolia Config #12 (concentrated, reserved graduation inventory) |
| Sold on the curve | 1,000,000,000 tokens (9 decimals) |
| Reserved for the graduation pool | ~10,204,082 tokens (derived, never zero) |
| Graduates at | 1 WETH |
| Trading fee on the curve | 1.5% |
| Non-protocol fee split | creator 70% · AnewOneFun 30% |
| Revenue wallet | partner fees, partner LP and leftover tokens |
| Config owner | the wallet that signed the creation (here the same owner wallet) |

The planner reproduces the official `launch:fee-config` + `launch:config-json preview` reviewHash
byte for byte. The policy is live as **Config #177** (hash `0x50cca151…3601`, created in
[`0x63aec086…560e`](https://sepolia-explorer.giwa.io/tx/0x63aec08656ff744b5fc43337cbf5b8c2111a58ac16c28716f80d549d0ec8560e));
`LIVE=1 npx vitest run tests/live-policy.test.ts` re-encodes the stored Config and checks it
against the plan. It is not "qualified" yet: that needs a test launch through graduation.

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
| `src/qualified.ts` | The reviewed policies allowed for real creation (currently none) |
| `src/launch.ts` | Builds the unsigned creation transaction, never signs |
| `src/main.ts` | The UI (all chain and user text is inserted as text, never as HTML) |

## Status

Done: live registry reads, policy gate, unsigned launch plan preview, own-policy authoring with
wallet signing (operator panel), tests.

Next: create the policy on chain, qualify it with a test launch through graduation, then buy/sell
with SDK quotes (including ETH → WETH wrapping) and the graduation view.
