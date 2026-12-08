import type { PublicClient } from "viem";
import { getAmmoraV4ConfigAtBlock, getAmmoraV4NextConfigId } from "@ammora-protocol/sdk";
import { giwaSepolia, launch, readBlockNumber } from "./chain";
import { judgePolicy, type PolicyIdentity, type PolicyVerdict } from "./policy";
import { QUALIFIED_POLICIES } from "./qualified";

type ConfigEntry = Awaited<ReturnType<typeof getAmmoraV4ConfigAtBlock>>;

export interface ConfigRow {
  readonly id: bigint;
  readonly hash: string;
  readonly enabled: boolean;
  readonly owner: string;
  readonly segments: number;
  readonly totalSupply: bigint;
  readonly tokenDecimals: number;
  /** Native ETH paid with the creation transaction. */
  readonly poolCreationFee: bigint;
  readonly migrationQuoteThreshold: bigint;
  readonly migrationBaseThreshold: bigint;
  readonly cliffFeeBps: number;
  readonly migrationMode: number;
  readonly identity: PolicyIdentity;
  readonly verdict: PolicyVerdict;
}

export function toRow(entry: ConfigEntry): ConfigRow {
  const identity: PolicyIdentity = {
    chainId: giwaSepolia.id,
    registry: launch.configRegistry,
    configId: entry.configId,
    configHash: entry.configHash,
  };
  return {
    id: entry.configId,
    hash: entry.configHash,
    enabled: entry.enabled,
    owner: entry.identity.owner,
    segments: entry.segments.length,
    totalSupply: entry.config.totalSupply,
    tokenDecimals: Number(entry.config.tokenDecimals),
    poolCreationFee: entry.config.poolCreationFee,
    migrationQuoteThreshold: entry.config.migrationQuoteThreshold,
    migrationBaseThreshold: entry.config.migrationBaseThreshold,
    cliffFeeBps: Number(entry.config.cliffFeeBps),
    migrationMode: Number(entry.config.migrationMode),
    identity,
    verdict: judgePolicy(identity, entry.enabled, QUALIFIED_POLICIES),
  };
}

/** Newest first. Reads are sequential because the public RPC is shared and rate limited. */
export async function loadConfigs(
  client: PublicClient,
  limit = 16,
  onRow?: (row: ConfigRow) => void,
): Promise<{ block: bigint; rows: ConfigRow[] }> {
  const block = await readBlockNumber(client);
  const next = await getAmmoraV4NextConfigId(client, launch.configRegistry, block);
  const last = next - 1n;
  const first = last > BigInt(limit) ? last - BigInt(limit) + 1n : 1n;
  const rows: ConfigRow[] = [];
  for (let id = last; id >= first; id--) {
    const entry = await getAmmoraV4ConfigAtBlock(client, launch.configRegistry, id, block);
    const row = toRow(entry);
    rows.push(row);
    onRow?.(row);
  }
  return { block, rows };
}
