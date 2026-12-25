/**
 * MCP client wrapper around `sic-escrow-mcp`.
 *
 * Spawns the published MCP server (`npx -y sic-escrow-mcp`) over stdio and
 * exposes its tools through a typed, safe surface. Agents call these tools;
 * every call passes through the safety gates in `safety.ts`.
 *
 * Safe by default:
 * - reads always work; writes throw unless `writeMode: "live"` was requested
 *   for this agent (or "dryRun" to preview only),
 * - Base mainnet is refused unless `allowMainnet: true` AND the server env has
 *   `SIC_MAINNET=true`,
 * - private keys never appear in tool output or errors (redacted),
 * - the per-task spend cap is enforced client-side before `sic_post_task`.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { Address } from "viem";
import { SafetyError, WriteMode, assertToolAllowed, makeRedactor, parseUsdcToBaseUnits } from "./safety.js";

export type SicToolName =
  | "sic_config"
  | "sic_quote"
  | "sic_list_tasks"
  | "sic_read_task"
  | "sic_preview_resolve"
  | "sic_post_task"
  | "sic_assign_worker"
  | "sic_claim"
  | "sic_submit"
  | "sic_accept"
  | "sic_dispute"
  | "sic_resolve"
  | "sic_refund"
  | "sic_cancel"
  | "sic_finalize";

/** What an agent may do. `read` agents cannot move funds by construction. */
export type AgentCapability = {
  role: "poster" | "worker" | "arbiter";
  writeMode: WriteMode;
  privateKey?: string;
};

export type SicMcpClientOptions = {
  /** MCP server env (see defaultServerEnv). `SIC_MAINNET=true` is required for Base mainnet (8453). */
  env?: Record<string, string>;
  /** How to launch the server. `npx` (published package) or `local` (installed dependency). */
  serverSource?: "npx" | "local";
  /** Agent capability: role and write mode. */
  capability: AgentCapability;
  /** USDC spend cap per task, decimal string like "5" or "0.5". Default 5 USDC. */
  maxTaskUsdc?: string;
  /** allow Base mainnet (chain 8453). Default false. */
  allowMainnet?: boolean;
  /** Forward child stderr. Default true. */
  quiet?: boolean;
};

export type SicToolResult = {
  tool: SicToolName;
  input: Record<string, unknown>;
  output: Record<string, unknown>;
  dryRun: boolean;
};

const WRITE_TOOLS: readonly SicToolName[] = [
  "sic_post_task", "sic_assign_worker", "sic_claim", "sic_submit", "sic_accept",
  "sic_dispute", "sic_resolve", "sic_refund", "sic_cancel", "sic_finalize",
];

const MAX_TASK_USDC_DEFAULT = "5";

export class SicMcpClient {
  readonly role: "poster" | "worker" | "arbiter";
  readonly address: Address;
  private readonly writeMode: WriteMode;
  private readonly redactor: (text: string) => string;
  private readonly client: Client;
  private readonly maxTaskBaseUnits: bigint;
  private readonly allowMainnet: boolean;
  private closed = false;

  private constructor(options: SicMcpClientOptions, client: Client, address: Address) {
    this.role = options.capability.role;
    this.address = address;
    this.writeMode = options.capability.writeMode;
    this.redactor = makeRedactor([options.capability.privateKey]);
    this.client = client;
    this.maxTaskBaseUnits = parseUsdcToBaseUnits(options.maxTaskUsdc ?? MAX_TASK_USDC_DEFAULT);
    this.allowMainnet = options.allowMainnet === true;
  }

  /** Spawn the sic-escrow-mcp server and connect. */
  static async connect(options: SicMcpClientOptions): Promise<SicMcpClient> {
    const command = options.serverSource === "local" ? process.execPath : "npx";
    const args =
      options.serverSource === "local"
        ? [join(dirname(createRequire(import.meta.url).resolve("sic-escrow-mcp/package.json")), "dist", "mcp.js")]
        : ["-y", "sic-escrow-mcp"];
    const client = new Client({ name: "sic-agent-client", version: "0.1.0" });
    const transport = new StdioClientTransport({
      command,
      args,
      env: { ...defaultServerEnv(), ...(options.env ?? {}) },
      stderr: options.quiet === true ? "pipe" : "inherit",
    });
    await client.connect(transport);
    const probe = (await client.callTool({ name: "sic_config", arguments: {} })) as {
      content: { text: string }[];
    };
    if (!probe.content?.[0]?.text) {
      throw new SafetyError("sic-escrow-mcp did not return a config payload");
    }
    let config: Record<string, unknown>;
    try {
      config = JSON.parse(probe.content[0].text);
    } catch {
      throw new SafetyError("sic-escrow-mcp config output is not JSON");
    }
    const chainId = Number(config.chainId ?? config.chain_id);
    if (chainId === 8453 && options.allowMainnet !== true) {
      await client.close();
      throw new SafetyError(
        `chain ${chainId} (Base mainnet) refused: set allowMainnet: true and SIC_MAINNET=true to use Base mainnet.`,
      );
    }
    if (!options.capability.privateKey && options.capability.writeMode === "live") {
      throw new SafetyError(
        `${options.capability.role} agent writeMode "live" requires a private key (SIC_PRIVATE_KEY) to sign on a local chain.`,
      );
    }
    return new SicMcpClient(options, client, (config.signer ?? "0x0000000000000000000000000000000000000000") as Address);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    try {
      await this.client.close();
    } catch {
      /* already closed */
    }
  }

  private assertWriteAllowed(tool: SicToolName): void {
    if (WRITE_TOOLS.includes(tool)) {
      assertToolAllowed(tool, this.writeMode);
    }
  }

  private enforceSpendCap(input: Record<string, unknown>): void {
    if (!WRITE_TOOLS.includes("sic_post_task")) return;
    const amount = typeof input.amount === "string" ? input.amount : undefined;
    const amountUsdc = typeof input.amountUsdc === "string" ? input.amountUsdc : undefined;
    let baseUnits: bigint | undefined;
    if (amount !== undefined) baseUnits = BigInt(amount);
    if (amountUsdc !== undefined) {
      const candidate = parseUsdcToBaseUnits(amountUsdc);
      if (baseUnits !== undefined && baseUnits !== candidate) {
        throw new SafetyError("pass either amount or amountUsdc, not conflicting values");
      }
      baseUnits = candidate;
    }
    if (baseUnits !== undefined && baseUnits > this.maxTaskBaseUnits) {
      throw new SafetyError(
        `task amount exceeds the client spend cap of ${this.maxTaskBaseUnits.toString()} base units; raise it via maxTaskUsdc in config`,
      );
    }
  }

  private async call(tool: SicToolName, input: Record<string, unknown> = {}): Promise<SicToolResult> {
    this.assertWriteAllowed(tool);
    if (tool === "sic_post_task") {
      this.enforceSpendCap(input);
    }
    let response: Awaited<ReturnType<Client["callTool"]>>;
    try {
      response = await this.client.callTool({ name: tool, arguments: input });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`sic tool "${tool}" failed: ${this.redactor(message)}`);
    }
    const text = response.content?.[0]?.text;
    if (!text) {
      throw new Error(`sic tool "${tool}" returned no content`);
    }
    let output: Record<string, unknown>;
    try {
      output = JSON.parse(text);
    } catch {
      throw new Error(`sic tool "${tool}" returned non-JSON output`);
    }
    if (response.isError || output.error) {
      const detail = output.error ?? JSON.stringify(output).slice(0, 300);
      throw new Error(`sic tool "${tool}" failed: ${this.redactor(String(detail))}`);
    }
    const dryRun = output.dryRun === true;
    if (isWrite(tool)) {
      if (this.writeMode === "off") {
        throw new SafetyError(`tool "${tool}" moved funds while writeMode is "off" (it should have been refused before the call)`);
      }
      if (this.writeMode === "dryRun" && !dryRun) {
        throw new SafetyError(`tool "${tool}" broadcast a transaction while this agent is dry-run only (writeMode: "dryRun")`);
      }
    }
    return { tool, input, output, dryRun };
  }

  // --- typed surface ------------------------------------------------------

  async config(): Promise<Record<string, unknown>> {
    return (await this.call("sic_config")).output;
  }

  async quote(amountBaseUnits: bigint): Promise<Record<string, unknown>> {
    return (await this.call("sic_quote", { amount: amountBaseUnits.toString() })).output;
  }

  async listTasks(): Promise<Record<string, unknown>> {
    return (await this.call("sic_list_tasks")).output;
  }

  async readTask(taskId: string | number | bigint): Promise<Record<string, unknown>> {
    return (await this.call("sic_read_task", { taskId: String(taskId) })).output;
  }

  async previewResolve(taskId: string | number | bigint, workerBps: number): Promise<Record<string, unknown>> {
    return (await this.call("sic_preview_resolve", { taskId: String(taskId), workerBps: String(workerBps) })).output;
  }

  async postTask(input: { amountUsdc?: string; amount?: string; inSeconds?: string; deadline?: string; spec: string; worker?: string }): Promise<Record<string, unknown>> {
    return (await this.call("sic_post_task", { ...input })).output;
  }

  async assignWorker(taskId: string | number | bigint, worker: Address): Promise<Record<string, unknown>> {
    return (await this.call("sic_assign_worker", { taskId: String(taskId), worker })).output;
  }

  async claim(taskId: string | number | bigint): Promise<Record<string, unknown>> {
    return (await this.call("sic_claim", { taskId: String(taskId) })).output;
  }

  async submit(taskId: string | number | bigint, result: string): Promise<Record<string, unknown>> {
    return (await this.call("sic_submit", { taskId: String(taskId), result })).output;
  }

  async accept(taskId: string | number | bigint): Promise<Record<string, unknown>> {
    return (await this.call("sic_accept", { taskId: String(taskId) })).output;
  }

  async refund(taskId: string | number | bigint): Promise<Record<string, unknown>> {
    return (await this.call("sic_refund", { taskId: String(taskId) })).output;
  }

  async dispute(taskId: string | number | bigint, reason: string): Promise<Record<string, unknown>> {
    return (await this.call("sic_dispute", { taskId: String(taskId), reason })).output;
  }

  async resolve(taskId: string | number | bigint, workerShareBps: number): Promise<Record<string, unknown>> {
    return (await this.call("sic_resolve", { taskId: String(taskId), workerShareBps })).output;
  }

  async finalize(taskId: string | number | bigint): Promise<Record<string, unknown>> {
    return (await this.call("sic_finalize", { taskId: String(taskId) })).output;
  }
}

function isWrite(tool: SicToolName): boolean {
  return WRITE_TOOLS.includes(tool);
}

function defaultServerEnv(): Record<string, string> {
  return {
    SIC_MCP_ALLOW_WRITES: "false",
    SIC_MCP_MAX_TASK_USDC: "5",
    SIC_MAINNET: "false",
  };
}

export { SafetyError } from "./safety.js";
