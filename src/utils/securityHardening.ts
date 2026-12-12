import dns from "node:dns/promises";
import net from "node:net";
import crypto from "node:crypto";
import { verifyMessage, getAddress, isAddress } from "ethers";

export type ExecutionStatus = "waiting" | "confirmed" | "dry_run" | "failed";
export type ExecutionMode = "onchain" | "paper_dry_run" | "queued";

export interface ExecutionTransitionInput {
  existingStatus: ExecutionStatus;
  existingMode: ExecutionMode;
  existingIsDryRun?: boolean;
  existingTxHash?: string | null;
  existingWalletAddress?: string | null;
  nextStatus: ExecutionStatus;
  nextMode: ExecutionMode;
  nextIsDryRun?: boolean;
  nextTxHash?: string | null;
  nextWalletAddress?: string | null;
}

export function validateExecutionStateTransition(input: ExecutionTransitionInput): {
  allowed: boolean;
  reason?: string;
} {
  if (input.existingStatus !== "waiting") {
    return {
      allowed: false,
      reason: "Terminal status " + input.existingStatus + " cannot transition to " + input.nextStatus,
    };
  }
  if (!["waiting", "confirmed", "dry_run", "failed"].includes(input.nextStatus)) {
    return { allowed: false, reason: "Invalid target status" };
  }
  if (input.nextStatus === "confirmed" && input.nextMode !== "onchain") {
    return { allowed: false, reason: "Confirmed executions must have mode === onchain." };
  }
  if (input.nextStatus === "dry_run" && input.nextMode !== "paper_dry_run") {
    return { allowed: false, reason: "Dry-run executions must have mode === paper_dry_run." };
  }
  if (input.nextStatus === "waiting" && input.nextMode !== "queued") {
    return { allowed: false, reason: "Waiting executions must have mode === queued." };
  }
  if (
    typeof input.existingIsDryRun === "boolean" &&
    typeof input.nextIsDryRun === "boolean" &&
    input.existingIsDryRun !== input.nextIsDryRun
  ) {
    return { allowed: false, reason: "isDryRun flag is immutable once created." };
  }
  if (input.nextStatus === "confirmed" && input.nextIsDryRun === true) {
    return { allowed: false, reason: "Dry-run record cannot transition to confirmed on-chain." };
  }
  if (
    input.existingTxHash &&
    input.existingTxHash.trim() !== "" &&
    input.nextTxHash &&
    input.nextTxHash.toLowerCase() !== input.existingTxHash.toLowerCase()
  ) {
    return { allowed: false, reason: "txHash is immutable once set." };
  }
  if (
    input.existingWalletAddress &&
    input.existingWalletAddress.trim() !== "" &&
    input.nextWalletAddress &&
    input.nextWalletAddress.toLowerCase() !== input.existingWalletAddress.toLowerCase()
  ) {
    return { allowed: false, reason: "walletAddress is immutable once set." };
  }
  return { allowed: true };
}

export interface WalletChallenge {
  nonce: string;
  uid: string;
  walletAddress: string;
  domain: string;
  issuedAt: number;
  expiresAt: number;
  message: string;
  consumed: boolean;
}

export class WalletOwnershipVerifier {
  private challenges = new Map<string, WalletChallenge>();
  private verifiedWalletsByUid = new Map<string, Set<string>>();

  issueChallenge(params: {
    uid: string;
    walletAddress: string;
    domain: string;
    ttlMs?: number;
    now?: number;
  }): WalletChallenge {
    if (!isAddress(params.walletAddress)) {
      throw new Error("Invalid EVM wallet address.");
    }
    const checksummed = getAddress(params.walletAddress);
    const now = params.now ?? Date.now();
    const ttlMs = params.ttlMs ?? 5 * 60 * 1000;
    const nonce = crypto.randomBytes(16).toString("hex");
    const message = [
      params.domain + " wants you to verify wallet ownership.",
      "Account: " + checksummed,
      "User ID: " + params.uid,
      "Nonce: " + nonce,
      "Issued At: " + new Date(now).toISOString(),
      "Expiration Time: " + new Date(now + ttlMs).toISOString(),
    ].join("\n");

    const challenge: WalletChallenge = {
      nonce,
      uid: params.uid,
      walletAddress: checksummed,
      domain: params.domain,
      issuedAt: now,
      expiresAt: now + ttlMs,
      message,
      consumed: false,
    };
    this.challenges.set(nonce, challenge);
    return challenge;
  }

  verifyChallenge(params: {
    uid: string;
    nonce: string;
    signature: string;
    expectedDomain: string;
    now?: number;
  }): { verified: boolean; walletAddress?: string; error?: string } {
    const challenge = this.challenges.get(params.nonce);
    if (!challenge) return { verified: false, error: "Unknown or expired challenge nonce." };
    if (challenge.consumed) return { verified: false, error: "Challenge nonce already used." };
    const now = params.now ?? Date.now();
    if (now > challenge.expiresAt) {
      challenge.consumed = true;
      return { verified: false, error: "Ownership challenge expired." };
    }
    if (challenge.uid !== params.uid) return { verified: false, error: "Challenge uid mismatch." };
    if (challenge.domain !== params.expectedDomain) return { verified: false, error: "Domain mismatch." };

    let recovered: string;
    try {
      recovered = getAddress(verifyMessage(challenge.message, params.signature));
    } catch {
      return { verified: false, error: "Invalid EIP-191 signature." };
    }
    if (recovered !== challenge.walletAddress) {
      return { verified: false, error: "Recovered signer does not match walletAddress." };
    }
    challenge.consumed = true;
    const set = this.verifiedWalletsByUid.get(params.uid) ?? new Set<string>();
    set.add(recovered);
    this.verifiedWalletsByUid.set(params.uid, set);
    return { verified: true, walletAddress: recovered };
  }

  isWalletVerified(uid: string, walletAddress: string): boolean {
    if (!isAddress(walletAddress)) return false;
    const set = this.verifiedWalletsByUid.get(uid);
    return Boolean(set && set.has(getAddress(walletAddress)));
  }
}

export function isDisallowedIpAddress(ipRaw: string): boolean {
  const cleaned = ipRaw.trim().replace(new RegExp("^\\[|\\]$", "g"), "").toLowerCase();
  if (!cleaned) return true;
  if (cleaned.startsWith("::ffff:")) {
    const tail = cleaned.slice(7);
    if (net.isIPv4(tail)) return isDisallowedIpAddress(tail);
    const hexParts = tail.split(":");
    if (hexParts.length === 2) {
      const hi = parseInt(hexParts[0], 16);
      const lo = parseInt(hexParts[1], 16);
      if (Number.isFinite(hi) && Number.isFinite(lo)) {
        return isDisallowedIpAddress(((hi >> 8) & 255) + "." + (hi & 255) + "." + ((lo >> 8) & 255) + "." + (lo & 255));
      }
    }
    return true;
  }
  if (net.isIPv4(cleaned)) {
    const parts = cleaned.split(".").map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    return false;
  }
  if (net.isIPv6(cleaned)) {
    if (cleaned === "::" || cleaned === "::1") return true;
    if (cleaned.startsWith("fc") || cleaned.startsWith("fd") || cleaned.startsWith("ff")) return true;
    if (/^fe[89ab]/.test(cleaned)) return true;
    return false;
  }
  return true;
}

export async function validateRpcUrlStrict(
  rawUrl: string,
  options?: {
    allowHttpLocalhost?: boolean;
    lookupFn?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
  }
): Promise<{ valid: boolean; normalizedUrl?: string; resolvedIps?: string[]; reason?: string }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { valid: false, reason: "Malformed RPC URL." };
  }
  if (parsed.username || parsed.password) return { valid: false, reason: "Embedded credentials blocked." };
  const host = parsed.hostname.toLowerCase();
  const isLocal = host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  if (parsed.protocol !== "https:" && !(options?.allowHttpLocalhost && parsed.protocol === "http:" && isLocal)) {
    return { valid: false, reason: "RPC URL must use https://." };
  }
  if (!options?.allowHttpLocalhost && (isLocal || host.endsWith(".local") || host.endsWith(".internal"))) {
    return { valid: false, reason: "Loopback/internal hosts blocked." };
  }
  const bare = host.replace(new RegExp("^\\[|\\]$", "g"), "");
  if (net.isIP(bare)) {
    if (!options?.allowHttpLocalhost && isDisallowedIpAddress(bare)) {
      return { valid: false, reason: "Disallowed IP: " + bare };
    }
    return { valid: true, normalizedUrl: parsed.toString(), resolvedIps: [bare] };
  }
  const lookup = options?.lookupFn ?? ((h: string) => dns.lookup(h, { all: true, verbatim: true }));
  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookup(bare);
  } catch {
    return { valid: false, reason: "DNS lookup failed." };
  }
  if (!records || records.length === 0) return { valid: false, reason: "No DNS records." };
  for (const r of records) {
    if (!options?.allowHttpLocalhost && isDisallowedIpAddress(r.address)) {
      return { valid: false, reason: "DNS resolved to disallowed IP: " + r.address };
    }
  }
  return { valid: true, normalizedUrl: parsed.toString(), resolvedIps: records.map((r) => r.address) };
}

export function isAuthorizedContractTestAdmin(
  uid: string | undefined,
  adminClaim: unknown,
  adminUidsEnv = process.env.ADMIN_UIDS ?? ""
): boolean {
  if (!uid) return false;
  if (adminClaim === true) return true;
  return adminUidsEnv.split(",").map((s) => s.trim()).filter(Boolean).includes(uid);
}
