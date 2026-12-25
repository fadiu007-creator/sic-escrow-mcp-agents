/**
 * Compile the vendored SIC contracts with solc-js (no Foundry needed).
 *
 * Sources are taken from contracts/upstream (verbatim copies of the
 * siccfo/sic-escrow sources, MIT licensed). Uses evmVersion "paris" so the
 * bytecode also runs on chains without Cancun opcodes (Anvil, ganache),
 * and inlines all library code (verified: no `__\$` placeholders).
 *
 * Output: contracts/artifacts.json with ABI + runtime bytecode for MockUSDC
 * and SICEscrow. Requires `npm install` (solc, @openzeppelin/contracts).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve as pathResolve } from "node:path";
import solc from "solc";

const ROOT = process.cwd();
const NODE_MODULES = pathResolve(ROOT, "node_modules");

function normKey(parentKey: string, imp: string): string {
  if (imp.startsWith("@openzeppelin/contracts/")) return imp;
  if (imp.startsWith(".")) {
    const parts = parentKey.split("/");
    parts.pop();
    for (const p of imp.split("/")) {
      if (p === "." || p === "") continue;
      if (p === "..") parts.pop();
      else parts.push(p);
    }
    return parts.join("/");
  }
  throw new Error(`unsupported import in ${parentKey}: ${imp}`);
}

function absFor(key: string): string {
  if (key.startsWith("@openzeppelin/contracts/")) return join(NODE_MODULES, key);
  return pathResolve(ROOT, key);
}

const sources: Record<string, { content: string }> = {};

function addFile(key: string): void {
  if (sources[key]) return;
  const content = readFileSync(absFor(key), "utf8");
  sources[key] = { content };
  const re = /import\s+(?:{[^}]*}|\*\s+as\s+\w+|\w+)\s+from\s+"([^"]+)"\s*;/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content))) {
    const childKey = normKey(key, m[1]);
    if (!sources[childKey]) addFile(childKey);
  }
}

addFile("contracts/upstream/SICEscrow.sol");
addFile("contracts/upstream/MockUSDC.sol");

const input = {
  language: "Solidity",
  sources,
  settings: {
    optimizer: { enabled: true, runs: 200 },
    evmVersion: "paris",
    viaIR: true,
    outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
  },
};

const output = JSON.parse(solc.compile(JSON.stringify(input)));
const errors = (output.errors ?? []).filter((e: { severity: string }) => e.severity === "error");
if (errors.length > 0) {
  for (const e of errors.slice(0, 10)) console.error(String((e as { formattedMessage?: string }).formattedMessage ?? e).slice(0, 400));
  throw new Error(`contract compile failed with ${errors.length} error(s)`);
}

const contracts: Record<string, { abi: unknown[]; bytecode: string }> = {};
for (const [file, entries] of Object.entries(output.contracts)) {
  for (const [name, contract] of Object.entries(entries as Record<string, { evm?: { bytecode?: { object?: string } }; abi: unknown[] }>)) {
    if (contract.evm?.bytecode?.object) {
      contracts[name] = { abi: contract.abi, bytecode: "0x" + contract.evm.bytecode.object };
    }
  }
}

const artifacts = {
  generatedBy: "npm run compile:contracts (scripts/compile-contracts.ts)",
  compiler: solc.version(),
  settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: "paris" },
  contracts,
};

writeFileSync(join(ROOT, "contracts", "artifacts.json"), JSON.stringify(artifacts, null, 2) + "\n");
console.log(`compiled ${Object.keys(contracts).join(", ")} (evmVersion paris, viaIR on, all libs inlined)`);
