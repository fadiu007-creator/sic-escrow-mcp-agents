/**
 * Safety gates for the SIC agent integration.
 *
 * These mirror the conventions of the published `sic-escrow-mcp` server:
 * read-only by default, writes are an explicit opt-in, Base mainnet is an
 * explicit opt-in, and private keys are never printed or logged.
 *
 * The gates here are checked in *this* process, before any MCP tool call is
 * made. The spawned `sic-escrow-mcp` server enforces its own copies
 * (`SIC_MCP_ALLOW_WRITES`, `SIC_MCP_MAX_TASK_USDC`, `SIC_MAINNET`), so a write
 * needs both the client gate and the server gate to be opened.
 */

/** Base mainnet chain id. Refused unless explicitly allowed. */
export const BASE_MAINNET_CHAIN_ID = 8453;

/** Chains on which the public local development accounts are allowed to sign. */
export const LOCAL_CHAIN_IDS: readonly number[] = [31337, 1337];

/** MCP tools that never change state. */
export const READ_TOOLS = [
  "sic_config",
  "sic_quote",
  "sic_list_tasks",
  "sic_read_task",
  "sic_preview_resolve",
] as const;

/** MCP tools that can lock, move, or release USDC. */
export const WRITE_TOOLS = [
  "sic_post_task",
  "sic_assign_worker",
  "sic_claim",
  "sic_submit",
  "sic_accept",
  "sic_dispute",
  "sic_resolve",
  "sic_refund",
  "sic_cancel",
  "sic_finalize",
] as const;

export class SafetyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SafetyError";
  }
}

export function isWriteTool(tool: string): boolean {
  return (WRITE_TOOLS as readonly string[]).includes(tool);
}

export function isReadTool(tool: string): boolean {
  return (READ_TOOLS as readonly string[]).includes(tool);
}

/**
 * Refuse Base mainnet (chain id 8453) unless explicitly allowed. Local chains
 * and Base Sepolia (84532) are fine. The sic-escrow-mcp server enforces the
 * same rule via `SIC_MAINNET`; this is the client-side copy.
 */
export function assertChainAllowed(chainId: number, options: { allowMainnet?: boolean } = {}): void {
  if (chainId === BASE_MAINNET_CHAIN_ID && options.allowMainnet !== true) {
    throw new SafetyError(
      `chain ${chainId} (Base mainnet) is refused. Set SIC_MAINNET=true (and allowMainnet: true) explicitly to use Base mainnet.`,
    );
  }
}

/**
 * Refuse to let the public local development accounts (see devAccounts.ts)
 * sign on anything that is not a local chain. Public dev keys hold no value
 * and must never be used on a real network.
 */
export function assertLocalChain(chainId: number): void {
  if (!LOCAL_CHAIN_IDS.includes(chainId)) {
    throw new SafetyError(
      `refusing to use the public local development accounts on chain ${chainId}; they are only valid on local chains (31337, 1337).`,
    );
  }
}

/**
 * Write policy for an agent.
 *
 * - `"off"` (default): write tools throw before any server call. Read tools work.
 * - `"dryRun"`: write tools may run, but the server must return a dry run
 *   (no transaction). The wrapper throws if a live response ever comes back.
 * - `"live"`: write tools may broadcast. Requires an explicit privateKey, and
 *   the spawned server also gets `SIC_MCP_ALLOW_WRITES=true`, so both gates
 *   must be opened for a transaction to be sent.
 */
export type WriteMode = "off" | "dryRun" | "live";

export function assertToolAllowed(tool: string, mode: WriteMode): void {
  if (!isWriteTool(tool)) return;
  if (mode === "off") {
    throw new SafetyError(
      `tool "${tool}" can move funds and this agent is read-only (writeMode: "off"). ` +
        `Use writeMode: "dryRun" to preview writes without sending, or writeMode: "live" with an explicit private key to broadcast.`,
    );
  }
}

/**
 * Strict USDC decimal string -> integer base units. No floats, no exponent
 * notation, no signs, no whitespace. `parseUsdcToBaseUnits("24.875")` is
 * `24875000n` at 6 decimals.
 */
export function parseUsdcToBaseUnits(value: string, decimals = 6): bigint {
  if (typeof value !== "string" || !/^\d+(?:\.\d+)?$/.test(value)) {
    throw new SafetyError(
      `invalid USDC amount "${String(value)}": use a plain decimal string like "25" or "0.5" (no exponent, sign, or whitespace)`,
    );
  }
  const [whole, frac = ""] = value.split(".");
  if (frac.length > decimals) {
    throw new SafetyError(`invalid USDC amount "${value}": more than ${decimals} decimal places`);
  }
  const padded = frac.padEnd(decimals, "0");
  return BigInt(whole) * 10n ** BigInt(decimals) + (padded.length > 0 ? BigInt(padded) : 0n);
}

/**
 * Build a redactor that hides the given secret values (with or without the
 * `0x` prefix, either case) from any text before it is logged or thrown.
 * Unrelated 32-byte values such as transaction and spec hashes are public and
 * stay readable.
 */
export function makeRedactor(secrets: (string | undefined | null)[]): (text: string) => string {
  const needles = new Set<string>();
  for (const secret of secrets) {
    if (!secret) continue;
    const variants = [secret.toLowerCase(), secret.toUpperCase()];
    for (const v of variants) {
      needles.add(v);
      needles.add(v.startsWith("0x") ? v.slice(2) : "0x" + v);
    }
  }
  return (text: string) => {
    let out = text;
    for (const needle of needles) {
      if (needle.length < 16) continue; // never redact absurdly short strings
      out = out.split(needle).join("[redacted]");
    }
    return out;
  };
}

/** Refuse two roles sharing one address (e.g. a poster claiming its own task). */
export function assertDistinctAddresses(entries: [label: string, address: string][]): void {
  const seen = new Map<string, string>();
  for (const [label, address] of entries) {
    const key = address.toLowerCase();
    const previous = seen.get(key);
    if (previous !== undefined) {
      throw new SafetyError(
        `distinct addresses required: "${previous}" and "${label}" are both ${address}`,
      );
    }
    seen.set(key, label);
  }
}