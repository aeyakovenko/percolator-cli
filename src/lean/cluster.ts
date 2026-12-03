/**
 * Cluster guard: the operator wallet holds mainnet SOL. Every signing devnet script must call `assertDevnet` before
 * sending, and every mainnet tool that takes an operator-supplied RPC `assertMainnet` (both check the GENESIS HASH).
 */
import type { Connection } from "@solana/web3.js";
import { maskSecrets } from "./mask.js";

export const GENESIS = {
  devnet: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
  mainnet: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
  testnet: "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY",
} as const;

export type ClusterName = keyof typeof GENESIS;
type GenesisConn = Pick<Connection, "getGenesisHash" | "rpcEndpoint">;
/** Name of the cluster a genesis hash belongs to ("unknown" for a local validator / anything else). */
export const clusterOfGenesis = (g: string): ClusterName | "unknown" =>
  (Object.entries(GENESIS).find(([, h]) => h === g)?.[0] as ClusterName | undefined) ?? "unknown";

/**
 * Refuse to go on unless the RPC behind `conn` is `want` — checked by GENESIS HASH (never by the URL's name).
 * The message carries the endpoint with its api key masked. Call it before the first signature.
 */
export async function assertCluster(conn: GenesisConn, want: ClusterName): Promise<void> {
  const g = await conn.getGenesisHash();
  if (g !== GENESIS[want]) throw new Error(`refusing to sign: RPC ${maskSecrets(conn.rpcEndpoint)} is ${clusterOfGenesis(g)} (genesis ${g}), not ${want}`);
}
export const assertDevnet = (conn: GenesisConn): Promise<void> => assertCluster(conn, "devnet");
/** For mainnet tools run against an operator-supplied RPC: the URL must really be mainnet-beta. */
export const assertMainnet = (conn: GenesisConn): Promise<void> => assertCluster(conn, "mainnet");

/**
 * The cluster a manifest CLAIMS (`network` / `cluster`: "devnet", "devnet-rehearsal", "mainnet", "mainnet-beta", ...),
 * or null when it says nothing. Manifest-driven mainnet tools assert `manifestCluster(m) ?? "mainnet"`: every devnet
 * mirror's manifest is stamped by its setup script, a manifest without a stamp is a mainnet one.
 */
export function manifestCluster(m: { network?: unknown; cluster?: unknown } | null | undefined): ClusterName | null {
  const v = String(m?.network ?? m?.cluster ?? "").toLowerCase();
  return v.startsWith("devnet") ? "devnet" : v.startsWith("mainnet") ? "mainnet" : v.startsWith("testnet") ? "testnet" : null;
}
