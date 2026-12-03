/**
 * The ONE place that strips secrets from anything that is logged, thrown or written to an evidence file:
 *   - RPC api keys carried in a URL query (`?api-key=...`, also `api_key=` / `apikey=`): web3.js errors embed the
 *     endpoint URL, and `Connection.rpcEndpoint` is the keyed URL itself;
 *   - `Authorization: Bearer <token>` values (Pyth Hermes / Lazer).
 * Dependency-free on purpose (cluster.ts, the keepers and every script import it). `maskPythSecrets` in pyth.ts is the
 * same transformation under its historical name.
 */
export function maskSecrets(s: unknown): string {
  return String(s)
    .replace(/(api[-_]?key=)[^&\s"'`)<>]+/gi, "$1***")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer ***");
}

/** Message of a thrown value (Error or not), masked — for `catch (e) { log(errText(e)) }`. */
export function errText(e: unknown): string {
  return maskSecrets((e as { message?: unknown } | null | undefined)?.message ?? e);
}
