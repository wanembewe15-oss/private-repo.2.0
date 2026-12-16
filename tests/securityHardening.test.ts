import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { Wallet } from "ethers";
import { validateExecutionStateTransition, WalletOwnershipVerifier, isDisallowedIpAddress, validateRpcUrlStrict, isAuthorizedContractTestAdmin } from "../src/utils/securityHardening.js";

test("Item 4: execution state transitions block terminal reverts and mode mismatches", () => {
  assert.equal(validateExecutionStateTransition({ existingStatus: "waiting", existingMode: "queued", existingIsDryRun: false, nextStatus: "confirmed", nextMode: "onchain", nextIsDryRun: false }).allowed, true);
  assert.equal(validateExecutionStateTransition({ existingStatus: "confirmed", existingMode: "onchain", nextStatus: "waiting", nextMode: "queued" }).allowed, false);
  assert.equal(validateExecutionStateTransition({ existingStatus: "waiting", existingMode: "paper_dry_run", existingIsDryRun: true, nextStatus: "confirmed", nextMode: "onchain", nextIsDryRun: true }).allowed, false);
});

test("Item 5: wallet challenge blocks wrong signer and nonce replay", async () => {
  const v = new WalletOwnershipVerifier();
  const owner = Wallet.createRandom();
  const attacker = Wallet.createRandom();
  const ch = v.issueChallenge({ uid: "u1", walletAddress: owner.address, domain: "https://onrender.com", now: 1000, ttlMs: 60000 });
  const badSig = await attacker.signMessage(ch.message);
  assert.equal(v.verifyChallenge({ uid: "u1", nonce: ch.nonce, signature: badSig, expectedDomain: "https://onrender.com", now: 2000 }).verified, false);
  const goodSig = await owner.signMessage(ch.message);
  assert.equal(v.verifyChallenge({ uid: "u1", nonce: ch.nonce, signature: goodSig, expectedDomain: "https://onrender.com", now: 2000 }).verified, true);
  assert.equal(v.verifyChallenge({ uid: "u1", nonce: ch.nonce, signature: goodSig, expectedDomain: "https://onrender.com", now: 3000 }).verified, false);
});

test("Item 6: SSRF validator blocks metadata, private, credentials, and IPv4-mapped IPv6", async () => {
  assert.equal(isDisallowedIpAddress("169.254.169.254"), true);
  assert.equal(isDisallowedIpAddress("::ffff:127.0.0.1"), true);
  const cred = await validateRpcUrlStrict("https://" + "user:pass@" + "https://example.com", { lookupFn: async () => [{ address: "104.18.10.1", family: 4 }] });
  assert.equal(cred.valid, false);
  const rebind = await validateRpcUrlStrict("https://rebind.test", { lookupFn: async () => [{ address: "169.254.169.254", family: 4 }] });
  assert.equal(rebind.valid, false);
  const ok = await validateRpcUrlStrict("https://alchemy.com", { lookupFn: async () => [{ address: "104.18.10.1", family: 4 }] });
  assert.equal(ok.valid, true);
});

test("Item 8 & 10: admin test runner check and FlashArbitrageExecutor invariants", () => {
  assert.equal(isAuthorizedContractTestAdmin("user1", false, "admin1"), false);
  assert.equal(isAuthorizedContractTestAdmin("admin1", false, "admin1"), true);
  const sol = fs.readFileSync("contracts/FlashArbitrageExecutor.sol", "utf8");
  assert.match(sol, /modifier onlyOwner\(\)/);
  assert.match(sol, /ACTIVE_FLASH_HASH_SLOT/);
  assert.match(sol, /tload\(/);
  assert.match(sol, /tstore\(/);
  assert.match(sol, /InsufficientArbitrageProfit/);
});
