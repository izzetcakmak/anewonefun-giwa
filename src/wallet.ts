import { createWalletClient, custom, getAddress, numberToHex, type Address, type EIP1193Provider, type Hex } from "viem";
import { deployment, giwaSepolia } from "./chain";

declare global {
  interface Window {
    ethereum?: EIP1193Provider;
  }
}

export interface WalletState {
  readonly account: Address;
  readonly chainId: number;
}

const CHAIN_HEX = numberToHex(giwaSepolia.id);

export function provider(): EIP1193Provider {
  const injected = window.ethereum;
  if (!injected) throw new Error("No browser wallet found. Install or unlock MetaMask, Rabby or another EVM wallet.");
  return injected;
}

export async function readState(): Promise<WalletState | undefined> {
  const p = window.ethereum;
  if (!p) return undefined;
  const accounts = (await p.request({ method: "eth_accounts" })) as string[];
  const first = accounts[0];
  if (!first) return undefined;
  const chainId = Number(await p.request({ method: "eth_chainId" }));
  return { account: getAddress(first), chainId };
}

export async function connect(): Promise<WalletState> {
  const p = provider();
  const accounts = (await p.request({ method: "eth_requestAccounts" })) as string[];
  const first = accounts[0];
  if (!first) throw new Error("The wallet returned no account.");
  const chainId = Number(await p.request({ method: "eth_chainId" }));
  return { account: getAddress(first), chainId };
}

/** Switch to GIWA Sepolia, adding it to the wallet first if the wallet does not know it. */
export async function ensureGiwa(): Promise<void> {
  const p = provider();
  try {
    await p.request({ method: "wallet_switchEthereumChain", params: [{ chainId: CHAIN_HEX }] });
  } catch (error) {
    const code = (error as { code?: number }).code;
    if (code !== 4902) throw error;
    await p.request({
      method: "wallet_addEthereumChain",
      params: [
        {
          chainId: CHAIN_HEX,
          chainName: deployment.chain.name,
          nativeCurrency: deployment.chain.nativeCurrency,
          rpcUrls: [...deployment.chain.rpcUrls],
          ...(deployment.chain.blockExplorerUrl ? { blockExplorerUrls: [deployment.chain.blockExplorerUrl] } : {}),
        },
      ],
    });
  }
  const now = Number(await p.request({ method: "eth_chainId" }));
  if (now !== giwaSepolia.id) throw new Error(`The wallet is still on chain ${now}. Switch it to ${deployment.chain.name}.`);
}

export function onWalletChange(callback: () => void): void {
  const p = window.ethereum as (EIP1193Provider & { on?: (event: string, fn: () => void) => void }) | undefined;
  p?.on?.("accountsChanged", callback);
  p?.on?.("chainChanged", callback);
}

/**
 * Ask the wallet to sign and send exactly this transaction. The wallet shows it to the person, who
 * approves or rejects it there. Nothing is retried automatically.
 */
export async function sendReviewed(account: Address, tx: { to: Address; data: Hex; value: bigint }): Promise<Hex> {
  await ensureGiwa();
  const client = createWalletClient({ account, chain: giwaSepolia, transport: custom(provider()) });
  return client.sendTransaction({ account, chain: giwaSepolia, to: tx.to, data: tx.data, value: tx.value });
}
