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

Done: live registry reads, policy gate, unsigned launch plan preview, tests.

Next: create and qualify our own policy on GIWA Sepolia, wallet connection and signing for qualified
policies, buy/sell with SDK quotes, and the graduation view.
