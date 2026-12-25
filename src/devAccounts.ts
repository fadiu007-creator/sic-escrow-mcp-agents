/**
 * Local-chain development accounts.
 *
 * These accounts are derived at runtime from the public development mnemonic
 * that ships with Foundry. Every local Anvil node uses this mnemonic, and the
 * derived addresses and keys are published in the Foundry book and in
 * siccfo/sic-escrow (`sdk/scripts/anvilAccounts.ts`). They hold no value and
 * only exist on local chains. Nothing secret is stored in this repository.
 *
 * Guards (see safety.ts):
 * - `assertLocalChain()` refuses to let these accounts sign on any chain other
 *   than 31337/1337, before any transaction is built.
 * - Keys are never logged; errors and tool output pass through `makeRedactor()`.
 *
 * For real use, do not use these accounts. Set `SIC_DEPLOYER_PRIVATE_KEY`,
 * `SIC_POSTER_PRIVATE_KEY`, and `SIC_WORKER_PRIVATE_KEY` from your own secret
 * store; those override the derived development keys everywhere. Docs use
 * placeholder keys only.
 */
import { mnemonicToAccount, privateKeyToAccount } from "viem/accounts";
import type { Address, Hex } from "viem";
import { SafetyError } from "./safety.js";

/**
 * Public Anvil/Hardhat development mnemonic. Not a secret: it is published in
 * the Foundry book and used by every local Anvil node. It holds no value on
 * any real network.
 */
export const LOCAL_DEV_MNEMONIC = "test test test test test test test test test test test junk";

export type DevRole = "deployer" | "treasury" | "arbiter" | "poster" | "worker";

/**
 * Role -> account index, matching upstream `script/DeployLocal.s.sol` and
 * `examples/agent-demo`: #0 deployer, #1 treasury (fee recipient), #2 arbiter,
 * #3 poster, #4 worker.
 */
const ROLE_ADDRESS_INDEX: Record<DevRole, number> = {
  deployer: 0,
  treasury: 1,
  arbiter: 2,
  poster: 3,
  worker: 4,
};

export type DevAccount = {
  role: DevRole;
  address: Address;
  privateKey: Hex;
  /** True when derived from the public local dev mnemonic (local chains only). */
  isPublicDevAccount: boolean;
};

function envKey(name: string): Hex | undefined {
  const value = process.env[name];
  if (!value) return undefined;
  if (!/^0x[0-9a-fA-F]{64}$/.test(value)) {
    throw new SafetyError(`${name} must be a 0x-prefixed 32-byte hex private key`);
  }
  return value as Hex;
}

/** Derive one role's account from a mnemonic (default: the public dev mnemonic). */
export function deriveDevAccount(role: DevRole, mnemonic: string = LOCAL_DEV_MNEMONIC): DevAccount {
  const account = mnemonicToAccount(mnemonic, { addressIndex: ROLE_ADDRESS_INDEX[role] });
  const privKeyBig = (account.getHdKey() as unknown as { privKey?: bigint })?.privKey;
  if (privKeyBig === undefined) {
    throw new SafetyError(`could not derive a development key for role "${role}"`);
  }
  const privateKey = ("0x" + privKeyBig.toString(16).padStart(64, "0")) as Hex;
  return { role, address: account.address, privateKey, isPublicDevAccount: true };
}

/**
 * Resolve an account for a role: environment override first, then the public
 * local development derivation. Public dev keys must only be used on local
 * chains; `deployLocal()` enforces that with `assertLocalChain()`.
 */
export function resolveDevAccount(role: DevRole, envVar: string): DevAccount {
  const override = envKey(envVar);
  if (override) {
    const account = privateKeyToAccount(override);
    return { role, address: account.address, privateKey: override, isPublicDevAccount: false };
  }
  const mnemonic = process.env.SIC_LOCAL_MNEMONIC ?? LOCAL_DEV_MNEMONIC;
  return deriveDevAccount(role, mnemonic);
}

/** Resolve all five demo roles (deployer, treasury, arbiter, poster, worker). */
export function resolveAllDevAccounts(): Record<DevRole, DevAccount> {
  return {
    deployer: resolveDevAccount("deployer", "SIC_DEPLOYER_PRIVATE_KEY"),
    treasury: resolveDevAccount("treasury", "SIC_TREASURY_PRIVATE_KEY"),
    arbiter: resolveDevAccount("arbiter", "SIC_ARBITER_PRIVATE_KEY"),
    poster: resolveDevAccount("poster", "SIC_POSTER_PRIVATE_KEY"),
    worker: resolveDevAccount("worker", "SIC_WORKER_PRIVATE_KEY"),
  };
}