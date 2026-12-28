/**
 * Evidence that a launch on the JangiVillage policy graduated, read from the chain.
 *
 * A policy goes into qualified.ts only with this evidence behind it: the curve is authentic and
 * migrated, exactly one migration event exists, its receipt succeeded on the canonical chain, the
 * pool it names holds code and matches the curve's own state, and the launch itself was created
 * on the exact JangiVillage policy id and hash. Reads only.
 */
import type { Address, Hex, PublicClient } from "viem";
import { ammoraLaunchFactoryV4Abi, ammoraLaunchPoolV4Abi, parseAmmoraV4MigratedReceipt } from "@ammora-protocol/sdk";
import { ANEWONEFUN_POLICY } from "./anewonefun";
import { explorerUrl, giwaSepolia, launch, readBlockNumber } from "./chain";
import { CURVE_STATUS, readCurve } from "./curve";
import { chunkRange } from "./launches";

export interface GraduationEvidence {
  readonly curve: Address;
  readonly token: Address;
  readonly creator: Address;
  readonly launchTx: Hex;
  readonly launchBlock: bigint;
  readonly migrateTx: Hex;
  readonly migrateBlock: bigint;
  readonly canonicalPool: Address;
  readonly baseAmount: bigint;
  readonly quoteAmount: bigint;
  readonly liquidity: bigint;
  readonly checkedAtBlock: bigint;
}

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

async function canonicalReceipt(client: PublicClient, hash: Hex) {
  const receipt = await client.getTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`Transaction ${hash} did not succeed.`);
  const block = await client.getBlock({ blockNumber: receipt.blockNumber });
  if (block.hash !== receipt.blockHash) throw new Error(`Transaction ${hash} is not on the canonical chain.`);
  return receipt;
}

export async function verifyGraduation(client: PublicClient, curve: Address, fromBlock: bigint = ANEWONEFUN_POLICY.createdBlock): Promise<GraduationEvidence> {
  const block = await readBlockNumber(client);
  const view = await readCurve(client, curve, block);
  if (view.state.configId !== ANEWONEFUN_POLICY.configId) throw new Error(`Curve is on config #${view.state.configId}, not the JangiVillage policy.`);
  if (view.state.status !== CURVE_STATUS.MIGRATED) throw new Error("The curve has not graduated yet.");

  // The launch: created by the reviewed factory on the exact policy id and hash.
  const created = [];
  const migrations = [];
  for (const [start, end] of chunkRange(fromBlock, block)) {
    created.push(
      ...(await client.getContractEvents({ address: launch.factory, abi: ammoraLaunchFactoryV4Abi, eventName: "LaunchCreated", args: { curve }, fromBlock: start, toBlock: end })),
    );
    migrations.push(...(await client.getContractEvents({ address: curve, abi: ammoraLaunchPoolV4Abi, eventName: "MigratedV4", fromBlock: start, toBlock: end })));
  }
  const [launchLog] = created;
  if (created.length !== 1 || !launchLog?.transactionHash) throw new Error(`Expected one LaunchCreated for this curve, found ${created.length}.`);
  const launchArgs = launchLog.args;
  if (launchArgs.configId !== ANEWONEFUN_POLICY.configId || !launchArgs.configHash || !same(launchArgs.configHash, ANEWONEFUN_POLICY.configHash)) {
    throw new Error("The launch was not created on the exact JangiVillage policy hash.");
  }
  if (!launchArgs.token || !same(launchArgs.token, view.state.baseToken)) throw new Error("The launch event names a different token.");
  await canonicalReceipt(client, launchLog.transactionHash);

  // The graduation: exactly one migration, successful and canonical, matching the curve state.
  const [migrationLog] = migrations;
  if (migrations.length !== 1 || !migrationLog?.transactionHash) throw new Error(`Expected one migration event, found ${migrations.length}.`);
  const migrationReceipt = await canonicalReceipt(client, migrationLog.transactionHash);
  const migrated = parseAmmoraV4MigratedReceipt(migrationReceipt, curve);
  if (migrated.configId !== ANEWONEFUN_POLICY.configId) throw new Error("The migration names a different config.");
  if (!same(migrated.canonicalPool, view.state.canonicalPool)) throw new Error("The migration pool differs from the curve's recorded pool.");
  const code = await client.getCode({ address: migrated.canonicalPool, blockNumber: block });
  if (!code || code === "0x") throw new Error("The graduation pool holds no code.");
  if (migrated.baseAmount === 0n || migrated.quoteAmount === 0n || migrated.liquidity === 0n) throw new Error("The graduation pool was seeded with nothing.");

  return {
    curve,
    token: view.state.baseToken,
    creator: launchArgs.creator ?? view.state.creator,
    launchTx: launchLog.transactionHash,
    launchBlock: launchLog.blockNumber ?? 0n,
    migrateTx: migrationLog.transactionHash,
    migrateBlock: migrationReceipt.blockNumber,
    canonicalPool: migrated.canonicalPool,
    baseAmount: migrated.baseAmount,
    quoteAmount: migrated.quoteAmount,
    liquidity: migrated.liquidity,
    checkedAtBlock: block,
  };
}

/** The one-line evidence string recorded next to the policy in qualified.ts. */
export function evidenceText(e: GraduationEvidence): string {
  return `Graduated on ${giwaSepolia.name}: launch ${e.launchTx} (block ${e.launchBlock}), migration ${e.migrateTx} (block ${e.migrateBlock}), pool ${e.canonicalPool}.`;
}

/** The qualified.ts entry to paste, so the record is written from the checked evidence only. */
export function qualifiedEntry(e: GraduationEvidence): string {
  return [
    "{",
    `  chainId: ${ANEWONEFUN_POLICY.chainId},`,
    `  registry: "${ANEWONEFUN_POLICY.registry}",`,
    `  configId: ${ANEWONEFUN_POLICY.configId}n,`,
    `  configHash: "${ANEWONEFUN_POLICY.configHash}",`,
    `  evidence: ${JSON.stringify(evidenceText(e))},`,
    "}",
  ].join("\n");
}

export const migrationUrl = (e: GraduationEvidence): string => (explorerUrl ? `${explorerUrl}/tx/${e.migrateTx}` : e.migrateTx);
