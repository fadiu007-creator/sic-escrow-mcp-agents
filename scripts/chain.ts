/**
 * Local chain bootstrap: start ganache (pure-JS, works on Android/Termux),
 * deploy the vendored MockUSDC and SICEscrow contracts (solc-js paris
 * bytecode), and mint test USDC to the poster.
 *
 * This replaces the Foundry/Anvil flow where Anvil is unavailable (Foundry's
 * binaries do not run on this Android/Termux box).
 *
 * All accounts come from the public development mnemonic
 * ("test test ... junk"); override any with SIC_<ROLE>_PRIVATE_KEY.
 */
import { createPublicClient, createWalletClient, http, encodeAbiParameters, parseAbiParameters } from "viem";
import { anvil } from "viem/chains";
import { mnemonicToAccount } from "viem/accounts";
import ganache from "ganache";
import { readFileSync } from "node:fs";
import { LOCAL_DEV_MNEMONIC } from "../src/devAccounts.js";

const TREASURY = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const ARBITER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const POSTER = "0x90F79bf6EB2c4f870365E785982E1f101E93b906";

export type BootstrapResult = {
  rpcUrl: string;
  port: number;
  accounts: { address: string; privateKey: string }[];
  escrow: string;
  usdc: string;
  poster: string;
  treasury: string;
  arbiter: string;
  worker: string;
  artifacts: { MockUSDC: { bytecode: string; abi: unknown[] }; SICEscrow: { bytecode: string; abi: unknown[] } };
  stop: () => Promise<void>;
};

export async function bootstrapChain(): Promise<BootstrapResult> {
  const server = ganache.server({
    wallet: { mnemonic: LOCAL_DEV_MNEMONIC, totalAccounts: 5 },
    chain: { chainId: 31337 },
    logging: { quiet: true },
  });
  await new Promise<void>((resolve, reject) => {
    (server as unknown as { once: (event: string, cb: (err: Error) => void) => void }).once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const port = (server as unknown as { address: () => { port: number } }).address().port;
  const rpcUrl = `http://127.0.0.1:${port}`;
  const accounts = [0, 1, 2, 3, 4].map((i) => mnemonicToAccount(LOCAL_DEV_MNEMONIC, { addressIndex: i }));
  const publicClient = createPublicClient({ transport: http(rpcUrl) });
  const deployerWallet = createWalletClient({ account: accounts[0], transport: http(rpcUrl), chain: anvil });

  const artifacts = JSON.parse(readFileSync("contracts/artifacts.json", "utf8")) as {
    contracts: { MockUSDC: { bytecode: string; abi: unknown[] }; SICEscrow: { bytecode: string; abi: unknown[] } };
  };

  const deploy = async (creationBytecode: string, ctorArgs?: unknown[]): Promise<string> => {
    const data = ctorArgs
      ? creationBytecode + encodeAbiParameters(parseAbiParameters("address, address, address, uint16, uint64, bool"), ctorArgs as never).replace(/^0x/, "")
      : creationBytecode;
    const hash = await deployerWallet.sendTransaction({ data } as never);
    const receipt = await publicClient.waitForTransactionReceipt({ hash: hash as never });
    return ((receipt as unknown as { contractAddress?: string }).contractAddress as string) ?? "";
  };

  const usdc = await deploy(artifacts.contracts.MockUSDC.bytecode);
  const escrow = await deploy(artifacts.contracts.SICEscrow.bytecode, [usdc, TREASURY, ARBITER, 50, 259200, false]);

  // Mint test USDC to the poster (mint is permissionless).
  const posterWallet = createWalletClient({ account: accounts[3], transport: http(rpcUrl), chain: anvil });
  await posterWallet.writeContract({
    address: usdc as `0x${string}`,
    abi: artifacts.contracts.MockUSDC.abi as never,
    functionName: "mint",
    args: [POSTER, 10000n * 10n ** 6n],
  } as never);

  return {
    rpcUrl,
    port,
    stop: () => new Promise<void>((resolve) => (server as unknown as { close: (cb?: () => void) => void }).close(() => resolve())),
    accounts: accounts.map((a) => ({ address: a.address as string, privateKey: "0x" + ((a.getHdKey() as unknown as { privKey?: bigint }).privKey ?? 0n).toString(16).padStart(64, "0") })),
    escrow,
    usdc,
    poster: POSTER,
    worker: accounts[4].address,
    treasury: TREASURY,
    arbiter: ARBITER,
    artifacts: artifacts.contracts,
  };
}
