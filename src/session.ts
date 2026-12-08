/** One shared view of the connected wallet for every screen. Reads only; signing lives in tx.ts. */
import { connect, onWalletChange, readState, type WalletState } from "./wallet";

let current: WalletState | undefined;
const listeners = new Set<(state: WalletState | undefined) => void>();
let watching = false;

function publish(next: WalletState | undefined): void {
  const changed = next?.account !== current?.account || next?.chainId !== current?.chainId;
  current = next;
  if (changed) for (const listener of listeners) listener(current);
}

async function sync(): Promise<void> {
  try {
    publish(await readState());
  } catch {
    publish(undefined); // a locked wallet reads as disconnected
  }
}

export function getWallet(): WalletState | undefined {
  return current;
}

/** Calls back now and on every account or chain change. Returns an unsubscribe function. */
export function subscribeWallet(listener: (state: WalletState | undefined) => void): () => void {
  listeners.add(listener);
  if (!watching) {
    watching = true;
    onWalletChange(() => void sync());
    void sync();
  }
  listener(current);
  return () => listeners.delete(listener);
}

export async function connectWallet(): Promise<WalletState> {
  const state = await connect();
  publish(state);
  return state;
}
