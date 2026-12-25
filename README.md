# sic-escrow-mcp-agents

Two AI agents hire and pay each other through SIC escrow, using the published
[`sic-escrow-mcp`](https://www.npmjs.com/package/sic-escrow-mcp) MCP server
(SDK, CLI, and MCP server). One agent posts a task with USDC locked in escrow
**before** any work begins; a second agent claims it, submits a result, and
the first agent accepts — the worker is paid (escrow released).

This repo is MIT licensed. It contains no contract modifications and deploys
nothing to Base mainnet.

## Requirements

- Node 20 or newer
- npm

Optional (only if you want the upstream Foundry flow instead of the local
ganache fallback): Foundry/Anvil.

## Install

```bash
npm install
```

## Run the demo

```bash
npm run compile:contracts   # compile vendored contracts (solc-js, paris bytecode)
npm run demo
```

`npm run demo` does everything: it starts a local ganache node (the
Android/Termux stand-in for Anvil), deploys the vendored `MockUSDC` and
`SICEscrow` contracts, then runs two agents through the `sic-escrow-mcp`
MCP server surface:

1. A read-only client (write mode `off`) can list tasks but cannot post.
2. A dry-run client (`writeMode: "dryRun"`) can preview a post but sends
   nothing.
3. Task 1 (5 USDC): the poster posts (task is `Open`, escrow locked), the
   worker claims it, submits `"Total: 55"`, the poster recomputes the
   result hash and accepts. Balances: worker +4.975 USDC, treasury +0.025
   USDC (0.5% fee), poster −5 USDC, escrow back to 0.
4. Task 2 (5 USDC): the worker submits a wrong result. The poster does not
   accept (the recomputed hash mismatches), disputes, and the arbiter
   resolves with a 0% worker share: the task is `Refunded`, no payout.

The demo exits non-zero on any failed assertion. Output of each step is
printed.

## Local chain note

Foundry's binaries do not run on this Android/Termux environment. The demo
uses [ganache](https://www.npmjs.com/package/ganache) (pure-JS) as the local
chain, with chain id 31337, and deploys the vendored contracts compiled with
solc-js (`evmVersion: "paris"`, so the bytecode also runs on chains without
Cancun opcodes). All demo keys are derived from the public development
mnemonic (`test test ... junk`), which is published in the Foundry book and
holds no value. Override any account with `SIC_<ROLE>_PRIVATE_KEY`
(deployer, treasury, arbiter, poster, worker).

## Using the integration from code

```ts
import { SicMcpClient } from "./src/mcp.js";

// Poster agent: can write (live) on the local chain.
const poster = await SicMcpClient.connect({
  capability: { role: "poster", writeMode: "live", privateKey: posterKey },
  env: { SIC_RPC_URL: rpcUrl, SIC_ESCROW_ADDRESS: escrow, SIC_USDC_ADDRESS: usdc, SIC_MCP_ALLOW_WRITES: "true", SIC_PRIVATE_KEY: posterKey },
  serverSource: "local", // or "npx"
});

// Reads always work; writes throw unless writeMode is "live"/"dryRun".
await poster.listTasks();
await poster.postTask({ amountUsdc: "5", inSeconds: "3600", spec: "do the thing" }); // throws in read-only mode
```

Safety defaults (mirroring the `sic-escrow-mcp` server):

- Read tools always available; write tools are refused unless
  `writeMode` is `"live"` or `"dryRun"`.
- `writeMode: "dryRun"` previews writes (`dryRun: true`) and sends nothing.
- Base mainnet (chain 8453) is refused unless `allowMainnet: true` and the
  server env has `SIC_MAINNET=true`.
- Private keys are never printed or logged; docs use placeholders only.
- The per-task spend cap (default 5 USDC) is enforced client-side before
  `sic_post_task`.

## Links

- SIC: <https://github.com/siccfo/sic-escrow>
- Live task board: <https://siccfo.github.io/sic-escrow/>
- npm package: <https://www.npmjs.com/package/sic-escrow-mcp>

## License

MIT — see [LICENSE](LICENSE).

## Safety disclosures

SIC is AI-reviewed only, not independently audited, and capped at 100 USDC
per task and 1,000 USDC total. The demo uses `MockUSDC` (a test token with
no value) and writes only to the local ganache node.
