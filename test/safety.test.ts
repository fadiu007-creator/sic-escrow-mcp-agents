/**
 * Unit tests for the safety gates. Run with: node --test dist/test/ (after build).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SafetyError,
  assertToolAllowed,
  assertChainAllowed,
  parseUsdcToBaseUnits,
  makeRedactor,
} from "../src/safety.js";

test("write tools are refused when writeMode is off", () => {
  assert.throws(() => assertToolAllowed("sic_post_task", "off"), SafetyError);
});

test("read tools are always allowed", () => {
  assert.doesNotThrow(() => assertToolAllowed("sic_list_tasks", "off"));
});

test("dryRun allows write tools but they must not broadcast", () => {
  assert.doesNotThrow(() => assertToolAllowed("sic_post_task", "dryRun"));
});

test("live allows write tools", () => {
  assert.doesNotThrow(() => assertToolAllowed("sic_post_task", "live"));
});

test("Base mainnet (chain 8453) is refused unless explicitly allowed", () => {
  assert.throws(() => assertChainAllowed(8453), SafetyError);
  assert.doesNotThrow(() => assertChainAllowed(8453, { allowMainnet: true }));
  assert.doesNotThrow(() => assertChainAllowed(31337));
});

test("parseUsdcToBaseUnits accepts plain decimals only", () => {
  assert.equal(parseUsdcToBaseUnits("5"), 5000000n);
  assert.equal(parseUsdcToBaseUnits("0.5"), 500000n);
  assert.equal(parseUsdcToBaseUnits("0.000001"), 1n);
  assert.throws(() => parseUsdcToBaseUnits("1e5"));
  assert.throws(() => parseUsdcToBaseUnits("-1"));
  assert.throws(() => parseUsdcToBaseUnits("1.1234567"));
});

test("redactor hides private keys but keeps public hashes", () => {
  const secret = "0x" + "ab".repeat(32);
  const redact = makeRedactor([secret]);
  const text = `signing with ${secret} for tx 0xdeadbeef`;
  const out = redact(text);
  assert.ok(!out.includes(secret));
  assert.ok(!out.includes(secret.slice(2)));
  assert.ok(out.includes("tx 0xdeadbeef"), "public hashes must stay");
});
