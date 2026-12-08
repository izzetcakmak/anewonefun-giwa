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
 * Serialize reads on the shared public RPC. The SDK fires many calls through Promise.all, and the
 * public endpoint counts each JSON-RPC method, so batching alone does not prevent rate limits.
 * Nothing here retries or writes.
 */
export function pacedHttp(url?: string, intervalMs = 600): Transport {
  let tail: Promise<unknown> = Promise.resolve();
  let nextStart = 0;
  return (parameters) => {
    const base = http(url, { retryCount: 0 })(parameters);
    return custom(
      {
        request: (args) => {
          const result = tail.then(async () => {
            await new Promise((resolve) => setTimeout(resolve, Math.max(0, nextStart - Date.now())));
            try {
              return await base.request(args);
            } finally {
              nextStart = Date.now() + intervalMs;
            }
          });
          tail = result.catch(() => undefined);
          return result;
        },
      },
      { retryCount: 0 },
    )(parameters);
  };
}

/** A read client that proves the RPC is really on the expected chain before anything is trusted. */
export async function reader(transport: Transport = pacedHttp()): Promise<PublicClient> {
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
