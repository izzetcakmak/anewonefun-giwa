import { createPublicClient, custom, defineChain, http, type PublicClient, type Transport } from "viem";
import {
  giwaSepoliaAutoRoute,
  giwaSepoliaAutoRouteDeployment,
  resolveAmmoraFinalizedHead,
} from "@ammora-protocol/sdk";

/** The reviewed GIWA Sepolia deployment shipped in SDK 0.3.9 (auto-route V4 generation). */
export const deployment = giwaSepoliaAutoRouteDeployment;

const launchContracts = deployment.contracts.launch;
if (launchContracts.protocolVersion !== 4) {
  throw new Error("this app is built for the Ammora V4 launch generation");
}
/** Narrowed to V4 above, so the config registry, factory and adapters are all present. */
export const launch = launchContracts;

export const giwaSepolia = defineChain({
  id: deployment.chain.id,
  name: deployment.chain.name,
  nativeCurrency: deployment.chain.nativeCurrency,
  rpcUrls: { default: { http: [...deployment.chain.rpcUrls] } },
  ...(deployment.chain.blockExplorerUrl
    ? { blockExplorers: { default: { name: "GIWA Explorer", url: deployment.chain.blockExplorerUrl } } }
    : {}),
});

export const explorerUrl = deployment.chain.blockExplorerUrl ?? "";

/**
 * Pace reads on the shared public RPC. The SDK fires many calls through Promise.all, and the
 * public endpoint counts each JSON-RPC method, so batching alone does not prevent rate limits.
 * At most `concurrency` requests are in flight and starts are at least `intervalMs` apart, which
 * caps the rate without paying the endpoint's ~0.4 s latency once per call in series.
 *
 * This transport only carries reads; signing goes through the wallet. A read that fails with a
 * transient HTTP status (429, 5xx, timeout) is tried once more, which viem never does for a
 * contract revert. Writes are never retried anywhere in the app.
 */
export function pacedHttp(url?: string, intervalMs = 120, concurrency = 4): Transport {
  let inFlight = 0;
  let nextStart = 0;
  const waiting: Array<() => void> = [];
  const pump = (): void => {
    while (inFlight < concurrency && waiting.length > 0) {
      const wait = Math.max(0, nextStart - Date.now());
      if (wait > 0) {
        setTimeout(pump, wait);
        return;
      }
      nextStart = Date.now() + intervalMs;
      inFlight += 1;
      waiting.shift()?.();
    }
  };
  const slot = (): Promise<void> =>
    new Promise((resolve) => {
      waiting.push(resolve);
      pump();
    });
  const release = (): void => {
    inFlight -= 1;
    pump();
  };
  return (parameters) => {
    const base = http(url, { retryCount: 1, retryDelay: 600 })(parameters);
    return custom(
      {
        request: async (args) => {
          await slot();
          try {
            return await base.request(args);
          } finally {
            release();
          }
        },
      },
      { retryCount: 0 },
    )(parameters);
  };
}

/** One pacing gate for the whole page, so every panel's reads share the same budget. */
const sharedTransport = pacedHttp();

/** A read client that proves the RPC is really on the expected chain before anything is trusted. */
export async function reader(transport: Transport = sharedTransport): Promise<PublicClient> {
  const client: PublicClient = createPublicClient({ chain: giwaSepolia, transport });
  // client.chain is only configuration; ask the node which chain it is on.
  const actual = await client.getChainId();
  if (actual !== giwaSepolia.id) {
    throw new Error(`RPC reports chain ${actual}, expected ${giwaSepolia.id}`);
  }
  return client;
}

/**
 * Pick the reviewed confirmation-window head. Public RPC replicas can announce a head before they
 * serve its state, so reads are bound to this block rather than to "latest".
 */
export async function readBlockNumber(client: PublicClient): Promise<bigint> {
  return resolveAmmoraFinalizedHead([client], giwaSepoliaAutoRoute.finality);
}

export const txUrl = (hash: string): string => (explorerUrl ? `${explorerUrl}/tx/${hash}` : hash);
export const addressUrl = (address: string): string => (explorerUrl ? `${explorerUrl}/address/${address}` : address);
