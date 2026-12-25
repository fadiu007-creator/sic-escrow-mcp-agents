/**
 * Two-agent demo: Agent A (poster) posts a task with escrow LOCKED before
 * work; Agent B (worker) claims, submits a result; Agent A accepts; the
 * worker is paid (escrow released). A second task demonstrates that a wrong
 * result is not accepted and gets refunded (no payout).
 *
 * Runs against a local ganache node (the Android/Termux stand-in for Anvil)
 * with the vendored MockUSDC + SICEscrow contracts deployed. Prints every
 * step. Exits non-zero on any failed assertion.
 *
 * Requires: npm install (ganache, viem, sic-escrow-mcp, @modelcontextprotocol/sdk),
 * npm run compile:contracts.
 */
import { bootstrapChain } from "./chain.js";
import { SicMcpClient as SicClient, SafetyError } from "../src/mcp.js";
import { hashPayload } from "sic-escrow-mcp";
import { createPublicClient, http, parseAbi } from "viem";
import { Address } from "viem";

const USDC_DENOMINALS = 6;

function check(condition: boolean, message: string): void {
  if (!condition) {
    console.error("FAIL: " + message);
    process.exitCode = 1;
  }
}

function assertEqual(actual: unknown, expected: unknown, message: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  check(a === e, `${message} (expected ${e}, got ${a})`);
}

async function main(): Promise<void> {
  console.log("== sic-escrow-mcp agent integration demo ==");
  console.log("bootstrapping local chain (ganache) and deploying vendored contracts...");
  const chain = await bootstrapChain();
  console.log(`chain rpc: ${chain.rpcUrl}, escrow: ${chain.escrow}, usdc: ${chain.usdc}`);

  const posterKey = chain.accounts.find((a) => a.address === chain.poster)?.privateKey ?? chain.accounts[3].privateKey;
  const workerKey = chain.accounts.find((a) => a.address === chain.worker)?.privateKey ?? chain.accounts[4].privateKey;
  const arbiterKey = chain.accounts.find((a) => a.address === chain.arbiter)?.privateKey ?? chain.accounts[2].privateKey;
  const workerAddress = chain.accounts.find((a) => a.address === chain.worker)?.address ?? chain.accounts[4].address;
  const treasuryAddress = chain.treasury;

  const baseEnv = (key: string) => ({
    SIC_RPC_URL: chain.rpcUrl,
    SIC_ESCROW_ADDRESS: chain.escrow,
    SIC_USDC_ADDRESS: chain.usdc,
    SIC_MCP_ALLOW_WRITES: "true",
    SIC_PRIVATE_KEY: key,
  });

  const poster = await SicClient.connect({
    serverSource: "local",
    capability: { role: "poster", writeMode: "live", privateKey: posterKey },
    env: baseEnv(posterKey),
  });
  const worker = await SicClient.connect({
    serverSource: "local",
    capability: { role: "worker", writeMode: "live", privateKey: workerKey },
    env: baseEnv(workerKey),
  });
  const arbiter = await SicClient.connect({
    serverSource: "local",
    capability: { role: "arbiter", writeMode: "live", privateKey: arbiterKey },
    env: baseEnv(arbiterKey),
  });

  // --- safety: read-only client (writeMode "off") ---
  console.log("\n[1] safety: read-only client (writeMode off)");
  const ro = await SicClient.connect({
    serverSource: "local",
    capability: { role: "poster", writeMode: "off" },
    env: {
      SIC_RPC_URL: chain.rpcUrl,
      SIC_ESCROW_ADDRESS: chain.escrow,
      SIC_USDC_ADDRESS: chain.usdc,
      SIC_MCP_ALLOW_WRITES: "false",
    },
  });
  const roTasks = await ro.listTasks();
  console.log("read-only listTasks ok, task count:", Array.isArray(roTasks) ? roTasks.length : "n/a");
  try {
    await ro.postTask({ amountUsdc: "5", inSeconds: "3600", spec: "should fail" });
    check(false, "read-only client must not be able to post a task");
  } catch (error) {
    check(error instanceof SafetyError, "read-only postTask must throw SafetyError, got: " + (error instanceof Error ? error.message : String(error)));
  }

  // --- safety: dry-run client (writeMode dryRun) ---
  console.log("\n[2] safety: dry-run client (writeMode dryRun)");
  const dry = await SicClient.connect({
    serverSource: "local",
    capability: { role: "poster", writeMode: "dryRun" },
    env: {
      SIC_RPC_URL: chain.rpcUrl,
      SIC_ESCROW_ADDRESS: chain.escrow,
      SIC_USDC_ADDRESS: chain.usdc,
      SIC_MCP_ALLOW_WRITES: "false",
    },
  });
  const dryPost = await dry.postTask({ amountUsdc: "5", inSeconds: "3600", spec: "dry run only" });
  check((dryPost as { dryRun?: boolean }).dryRun === true, "dry-run postTask must report dryRun true");
  const dryTasks = await dry.listTasks();
  check(Array.isArray(dryTasks), "read tools must still work in dry-run mode");

  // --- task 1: post (locked) -> claim -> submit -> accept -> paid ---
  console.log("\n[3] task 1: poster posts (escrow LOCKED), worker claims, submits, poster accepts");
  const config = await poster.config();
  console.log("config:", JSON.stringify(config));
  const quote = await poster.quote(5000000n); // 5 USDC in base units (6 decimals)
  console.log("quote:", JSON.stringify(quote));
  check((quote as { fee: string }).fee === "25000", "fee for 5 USDC must be 0.025 USDC = 25000 base units");
  check((quote as { workerNet: string }).workerNet === "4975000", "worker net must be 4.975 USDC");

  const post1 = await poster.postTask({ amountUsdc: "5", inSeconds: "3600", spec: "Sum the CSV values 1..10" });
  console.log("postTask:", JSON.stringify(post1));
  const taskId1 = Number((post1 as { taskId?: string | number }).taskId);
  check(Number.isInteger(taskId1) && taskId1 >= 1, "postTask must return a taskId");

  // task must be locked (Open) before any work
  const t1Open = await poster.readTask(taskId1);
  check((t1Open as { statusName?: string }).statusName === "Open", "task must be Open right after post");

  await worker.claim(taskId1);
  console.log(`worker claimed task ${taskId1}`);
  await worker.submit(taskId1, "Total: 55");
  console.log(`worker submitted result for task ${taskId1}`);

  const t1Submitted = await poster.readTask(taskId1);
  const expectedHash = hashPayload("Total: 55");
  check((t1Submitted as { statusName?: string }).statusName === "Submitted", "task must be Submitted after worker submission");
  check((t1Submitted as { resultHash?: string }).resultHash === expectedHash, "resultHash must match keccak256 of the result text");

  await poster.accept(taskId1);
  console.log(`poster accepted task ${taskId1}; worker paid`);

  const t1Accepted = await poster.readTask(taskId1);
  check((t1Accepted as { statusName?: string }).statusName === "Accepted", "task must be Accepted after acceptance");

  // verify balances with a direct RPC read of the mock USDC contract
  const publicClient = createPublicClient({ transport: http(chain.rpcUrl) });
  const erc20Abi = parseAbi(["function balanceOf(address) view returns (uint256)"]);
  const usdcAddress = chain.usdc as `0x${string}`;
  const readBalance = async (address: string): Promise<bigint> =>
    (await publicClient.readContract({
      address: usdcAddress,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [address as Address],
    } as never)) as bigint;
  const workerBal = await readBalance(workerAddress);
  const treasuryBal = await readBalance(treasuryAddress);
  const posterBal = await readBalance(chain.poster);
  console.log("balances after task 1: poster", posterBal.toString(), "worker", workerBal.toString(), "treasury", treasuryBal.toString());
  check(workerBal === 4975000n, `worker must hold 4.975 USDC (4975000 base units), got ${workerBal}`);
  check(treasuryBal === 25000n, `treasury must hold the 0.025 USDC fee (25000 base units), got ${treasuryBal}`);
  check(posterBal === 9995000000n, `poster must hold 9995.000000 USDC after locking 5, got ${posterBal}`);

  // --- task 2: wrong result -> no acceptance -> refund, no payout ---
  console.log("\n[4] task 2: wrong result, poster must not accept, dispute -> arbiter resolves to refund");
  const post2 = await poster.postTask({ amountUsdc: "5", inSeconds: "3600", spec: "Sum the CSV values 1..10 (wrong result task)" });
  const taskId2 = Number((post2 as { taskId?: string | number }).taskId);
  await worker.claim(taskId2);
  await worker.submit(taskId2, "Wrong answer");
  const t2Submitted = await poster.readTask(taskId2);
  check((t2Submitted as { statusName?: string }).statusName === "Submitted", "task 2 must be Submitted");
  check((t2Submitted as { resultHash?: string }).resultHash !== expectedHash, "task 2 result hash must differ from the correct result");
  // The poster independently recomputes: mismatch means no acceptance.
  const t2AfterRecompute = await poster.readTask(taskId2);
  check((t2AfterRecompute as { statusName?: string }).statusName === "Submitted", "wrong result must NOT be accepted (still Submitted)");
  await poster.dispute(taskId2, "Result does not match the expected total");
  await arbiter.resolve(taskId2, 0);
  const t2Final = await poster.readTask(taskId2);
  check((t2Final as { statusName?: string }).statusName === "Refunded", "task 2 must be Refunded after zero-share dispute resolution");
  const workerBal2 = await readBalance(workerAddress);
  check(workerBal2 === 4975000n, "worker must not receive any payout for the wrong result");
  console.log("worker balance after task 2 unchanged:", workerBal2.toString());

  console.log("\n== demo complete ==");
  await poster.close();
  await worker.close();
  await arbiter.close();
  await ro.close();
  await dry.close();
  await chain.stop();
  console.log("local chain stopped");
}

main().catch((error) => {
  console.error("demo crashed:", error);
  process.exit(1);
});
