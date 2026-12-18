/**
 * One readable line for a failed transaction: WHICH program refused and WHY, in words a depositor can act on.
 *
 * Why this exists: the custom error numbers of the percolator programs overlap (the vault's 501..517 and the
 * InsuranceModule's 500..514 mean different things; leanErrorName labels every 5xx "ins.*"), the IncentivesModule's
 * 800..820 are not in LEAN_ERRORS at all ("custom:809"), and an error raised inside a CPI (SPL Token under ClaimEpoch,
 * the core under a vault deposit) surfaces as the OUTER instruction's error. The program that raised it is the first
 * "Program <id> failed" line of the logs; this module decodes by that program id.
 */
import { LEAN_ERRORS } from "./constants.js";
import { PV_ERRORS } from "./percolator-vault.js";
import { INS_MODULE_ERRORS } from "./insurance-module.js";
import { INC_ERRORS, INC_ERROR_HELP } from "./incentives-module.js";
import { GOV_ERRORS, GOV_ERROR_HELP } from "./governance-module.js";

export type LeanProgramKind = "core" | "vault" | "insurance" | "incentives" | "governance" | "adapter" | "reward" | "matcher" | "token" | "ata" | "system";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", ATA = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", SYS = "11111111111111111111111111111111";
/** SPL Token custom errors (spl-token 3.x TokenError) */
export const SPL_TOKEN_ERRORS: Readonly<Record<number, string>> = {
  0: "NotRentExempt", 1: "InsufficientFunds", 2: "InvalidMint", 3: "MintMismatch: the token account is not of this mint", 4: "OwnerMismatch",
  5: "FixedSupply", 6: "AlreadyInUse", 7: "InvalidNumberOfProvidedSigners", 8: "InvalidNumberOfRequiredSigners", 9: "UninitializedState: the token account does not exist / is not initialised",
  10: "NativeNotSupported", 11: "NonNativeHasBalance", 12: "InvalidInstruction", 13: "InvalidState", 14: "Overflow", 15: "AuthorityTypeNotSupported", 16: "MintCannotFreeze", 17: "AccountFrozen", 18: "MintDecimalsMismatch",
};
/** the vault's own codes in words (PV_ERRORS has the names) */
const PV_HELP: Readonly<Record<number, string>> = {
  501: "the lockup after this receipt's last deposit has not passed (or a withdraw in the deposit's slot while the vault holds a position)",
  510: "the withdrawal would leave the vault under five times its inventory's initial margin: withdraw less",
  511: "fewer shares than minSharesOut", 512: "no withdraw request queued: RequestWithdrawVault first", 513: "burn larger than the queued shares",
  514: "the withdraw delay has not passed yet", 515: "a withdraw request is already queued (cancel it first)", 517: "no cash shortfall: the AMM exit cannot be started",
};
const INS_HELP: Readonly<Record<number, string>> = {
  505: "the pool's cooldown after your last deposit has not passed", 509: "the receipt still holds shares (withdraw them before closing)", 510: "fewer shares than minShares",
  511: "no withdraw request queued: RequestWithdraw first", 512: "burn larger than the queued shares", 513: "the withdraw delay has not passed yet", 514: "a withdraw request is already queued (cancel it first)", 515: "the payout is below your minPayout (nothing was written)",
};
const CORE_HELP: Readonly<Record<number, string>> = {
  106: "the oracle price is not from this slot: the transaction must update the oracle first (a deposit / request needs the live mark)",
  122: "a position leg was not refreshed after this slot's oracle update", 126: "the oracle was already updated in this slot by someone else: send again",
  108: "insufficient funds (your token balance, or the vault / pool cash)", 111: "this receipt belongs to another wallet",
};
/** runtime errors that are not custom codes */
const RUNTIME_HELP: [RegExp, string][] = [
  [/AccountNotFound|no record of a prior credit/i, "the fee payer has no SOL on this cluster"],
  [/insufficient (funds|lamports)/i, "not enough SOL for the fee / rent"],
  [/MissingRequiredSignature|missing required signature/i, "a required signature is missing (the receipt's owner, or a fresh receipt's keypair)"],
  [/IllegalOwner|Provided owner is not allowed/i, "an account is owned by the wrong program (e.g. a closed / never created record, or the wrong token account)"],
  [/InvalidAccountData|invalid account data/i, "an account has the wrong size or layout (e.g. a token account that does not exist, or a receipt of another program version)"],
  [/UninitializedAccount/i, "an account that must exist does not (create it first: e.g. your token account)"],
  [/AccountAlreadyInitialized|already in use/i, "that account already exists"],
  [/NotEnoughAccountKeys/i, "the instruction is missing accounts (client bug; incentives 14ab47d+: SubmitReceipt needs the receipt owner as a 6th, signing account — an older client sends 5)"],
];

export interface ExplainedError { program: string | null; kind: LeanProgramKind | null; code: number | null; name: string; help: string; line: string }
/**
 * Decode a failed transaction. `programs`: program id (base58) -> kind, for the deployment in use (the manifest's
 * ids). `logs` = the transaction's log messages (SendTransactionError.logs / simulation logs / meta.logMessages);
 * `err` = the thrown error or the JSON `err` of the status (used when the logs say nothing).
 */
export function explainLeanError(programs: Readonly<Record<string, LeanProgramKind>>, logs: readonly string[] | null | undefined, err?: unknown): ExplainedError {
  const kinds: Record<string, LeanProgramKind> = { [TOKEN]: "token", [ATA]: "ata", [SYS]: "system", ...programs };
  let program: string | null = null, code: number | null = null, raw = "";
  for (const l of logs ?? []) {   // the FIRST failure line is the innermost program (a CPI child fails before its caller)
    const m = /^Program (\w+) failed: (.*)$/.exec(l);
    if (m) { program = m[1]; raw = m[2]; const c = /custom program error: 0x([0-9a-fA-F]+)/.exec(m[2]); code = c ? parseInt(c[1], 16) : null; break; }
  }
  const errText = err === undefined ? "" : typeof err === "string" ? err : (err as Error)?.message ?? JSON.stringify(err);
  if (code === null && !raw) { const c = /custom program error: 0x([0-9a-fA-F]+)/.exec(errText) ?? /"Custom":\s*(\d+)/.exec(errText); if (c) code = c[0].startsWith("custom") ? parseInt(c[1], 16) : Number(c[1]); raw = errText; }
  const kind = program ? kinds[program] ?? null : null;
  let name = code === null ? raw.replace(/\s+/g, " ").slice(0, 120) : `custom ${code}`, help = "";
  if (code !== null) {
    switch (kind) {
      // IncentivesModule shares GovernanceModule's record checks (checkRec / checkSized / checkPdaKey): 700 / 701 / 708 come from there
      case "incentives": name = INC_ERRORS[code] ?? (GOV_ERRORS[code] ? GOV_ERRORS[code].replace("gov.", "inc.") : name); help = INC_ERROR_HELP[code] ?? GOV_ERROR_HELP[code] ?? ""; break;
      case "governance": name = GOV_ERRORS[code] ?? name; help = GOV_ERROR_HELP[code] ?? ""; break;
      case "vault": name = PV_ERRORS[code] ? `vault.${PV_ERRORS[code]}` : `core.${LEAN_ERRORS[code] ?? code}`; help = PV_HELP[code] ?? CORE_HELP[code] ?? ""; break;
      case "insurance": name = INS_MODULE_ERRORS[code] ? `ins.${INS_MODULE_ERRORS[code]}` : `core.${LEAN_ERRORS[code] ?? code}`; help = INS_HELP[code] ?? CORE_HELP[code] ?? ""; break;
      case "token": name = `spl-token.${SPL_TOKEN_ERRORS[code] ?? code}`; help = code === 3 ? "the destination is a token account of ANOTHER mint (e.g. your USDC account instead of the reward coin's)" : code === 9 ? "the token account does not exist yet: create your associated token account of that mint" : ""; break;
      default: name = LEAN_ERRORS[code] ?? name; help = CORE_HELP[code] ?? "";
    }
  }
  if (!help) { const hay = `${raw} ${errText} ${(logs ?? []).join(" ")}`; for (const [re, h] of RUNTIME_HELP) if (re.test(hay)) { help = h; break; } }
  const who = kind ?? (program ? program.slice(0, 8) + "…" : "transaction");
  return { program, kind, code, name, help, line: `${who} refused: ${name}${code !== null ? ` (${code})` : ""}${help ? ` — ${help}` : ""}` };
}
