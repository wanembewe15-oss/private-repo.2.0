import { onLog } from 'firebase/app';
import {
  collection,
  deleteDoc,
  disableNetwork,
  doc,
  enableNetwork,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  type Timestamp,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import { db, handleFirestoreError, OperationType } from './firebase.ts';
import type {
  ChainGasThresholds,
  ChainKey,
  ContractExecutionRecord,
  MevProtectionMode,
  ProfitAlertConfig,
  ScanAuditLog,
  UserPreferences,
} from '../types/arbitrage.ts';
import { sanitizeAddressBook, type ExecutorAddressBook } from './executorAddresses.ts';
import { sanitizeProfitAlertConfig } from './alerts.ts';

function sanitizeRpcUrlMap(raw: unknown): Partial<Record<ChainKey, string>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const next: Partial<Record<ChainKey, string>> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== 'string') continue;
    const trimmed = v.trim();
    if (!trimmed) continue;
    if (/^https?:\/\//i.test(trimmed) || /^wss?:\/\//i.test(trimmed)) {
      next[k as ChainKey] = trimmed.slice(0, 256);
    }
  }
  return next;
}

function sanitizeSafeDocId(rawId: string): string {
  const cleaned = rawId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  return cleaned || `id_${Date.now()}`;
}

function finiteNum(val: unknown, fallback = 0): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function nonNegNum(val: unknown, fallback = 0): number {
  return Math.max(0, finiteNum(val, fallback));
}

const QUOTA_PAUSE_STORAGE_KEY = `vektor:firestore_quota_paused:${firebaseConfig.projectId}:${
  (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId ?? 'default'
}`;

function getNextPacificMidnightMs(nowMs = Date.now()): number {
  try {
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles',
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    const parts = Object.fromEntries(
      fmt.formatToParts(new Date(nowMs)).map((p) => [p.type, p.value])
    );
    const h = Number(parts.hour === '24' ? '0' : parts.hour);
    const m = Number(parts.minute);
    const s = Number(parts.second);
    if (Number.isFinite(h) && Number.isFinite(m) && Number.isFinite(s)) {
      const elapsedTodayMs = ((h * 60 + m) * 60 + s) * 1000;
      const msUntilMidnight = Math.max(60_000, 24 * 3600_000 - elapsedTodayMs + 60_000);
      return nowMs + msUntilMidnight;
    }
  } catch {
    // Fallback if Intl timezone lookup is unavailable
  }
  return nowMs + 12 * 3600_000;
}

function loadPersistedQuotaPausedUntil(): number {
  try {
    if (typeof window === 'undefined') return 0;
    const raw = window.localStorage.getItem(QUOTA_PAUSE_STORAGE_KEY);
    if (!raw) return 0;
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed > Date.now()) {
      return parsed;
    }
    window.localStorage.removeItem(QUOTA_PAUSE_STORAGE_KEY);
  } catch {
    // Ignore storage read errors
  }
  return 0;
}

let quotaPausedUntil = loadPersistedQuotaPausedUntil();
const quotaListeners = new Set<(paused: boolean) => void>();

export function isFirestoreWritesPaused(): boolean {
  if (quotaPausedUntil > 0 && Date.now() >= quotaPausedUntil) {
    quotaPausedUntil = 0;
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.removeItem(QUOTA_PAUSE_STORAGE_KEY);
      }
    } catch {
      // Ignore storage cleanup errors
    }
  }
  return quotaPausedUntil > 0 && Date.now() < quotaPausedUntil;
}

export function onFirestoreQuotaExceeded(listener: (paused: boolean) => void): () => void {
  quotaListeners.add(listener);
  if (isFirestoreWritesPaused()) {
    listener(true);
  }
  return () => {
    quotaListeners.delete(listener);
  };
}

function pauseFirestoreWritesForQuota(): void {
  const nextReset = getNextPacificMidnightMs();
  const alreadyPaused = isFirestoreWritesPaused();
  quotaPausedUntil = Math.max(quotaPausedUntil, nextReset);
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(QUOTA_PAUSE_STORAGE_KEY, String(quotaPausedUntil));
    }
  } catch {
    // Ignore storage write errors
  }
  // Stop Firestore SDK WriteStream background backoff retries immediately
  void disableNetwork(db).catch(() => undefined);
  if (!alreadyPaused) {
    for (const listener of quotaListeners) {
      listener(true);
    }
  }
}

export async function retryFirestoreSync(): Promise<void> {
  quotaPausedUntil = 0;
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.removeItem(QUOTA_PAUSE_STORAGE_KEY);
    }
  } catch {
    // Ignore storage cleanup errors
  }
  for (const listener of quotaListeners) {
    listener(false);
  }
  await enableNetwork(db).catch(() => undefined);
}

function isQuotaExceededError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : '';
  return (
    code === 'resource-exhausted' ||
    /resource-exhausted|quota\s+(limit\s+)?exceeded/i.test(msg)
  );
}

// Detect Firestore SDK WriteStream RESOURCE_EXHAUSTED errors even before write promises reject
try {
  onLog(
    (log) => {
      if (
        log.type.includes('firestore') &&
        /resource-exhausted|quota\s+(limit\s+)?exceeded/i.test(log.message)
      ) {
        pauseFirestoreWritesForQuota();
      }
    },
    { level: 'error' }
  );
} catch {
  // Ignore if Firebase logger hook cannot be attached
}

class QuotaPausedAbortError extends Error {
  readonly code = 'resource-exhausted';
  constructor() {
    super('Firestore daily write quota exceeded; cloud sync paused until quota resets.');
  }
}

async function runGuardedWrite<T>(writeFn: () => Promise<T>): Promise<T> {
  if (isFirestoreWritesPaused()) {
    throw new QuotaPausedAbortError();
  }
  let cleanup: (() => void) | null = null;
  const abortOnQuota = new Promise<never>((_, reject) => {
    cleanup = onFirestoreQuotaExceeded((paused) => {
      if (paused) {
        reject(new QuotaPausedAbortError());
      }
    });
  });
  try {
    return await Promise.race([writeFn(), abortOnQuota]);
  } finally {
    cleanup?.();
  }
}

function handleWriteError(error: unknown, operationType: OperationType, path: string | null): never {
  if (error instanceof QuotaPausedAbortError || isQuotaExceededError(error)) {
    pauseFirestoreWritesForQuota();
    throw new QuotaPausedAbortError();
  }
  handleFirestoreError(error, operationType, path);
}

export async function ensureUserDocuments(user: User): Promise<void> {
  if (isFirestoreWritesPaused()) return;
  const profilePath = `users/${user.uid}`;
  const privatePath = `users/${user.uid}/private/info`;

  try {
    const profileRef = doc(db, 'users', user.uid);
    const snap = await getDoc(profileRef);
    const displayName = (user.displayName ?? '').slice(0, 120);
    const photoURL = (user.photoURL ?? '').slice(0, 512);

    if (!snap.exists()) {
      await runGuardedWrite(() =>
        setDoc(profileRef, {
          uid: user.uid,
          displayName,
          photoURL,
          role: 'trader',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
    } else {
      const existingData = snap.data();
      if (existingData.displayName !== displayName || existingData.photoURL !== photoURL) {
        await runGuardedWrite(() =>
          updateDoc(profileRef, {
            displayName,
            photoURL,
            updatedAt: serverTimestamp(),
          })
        );
      }
    }
  } catch (error) {
    handleWriteError(error, OperationType.WRITE, profilePath);
  }

  if (isFirestoreWritesPaused()) return;

  if (user.email) {
    try {
      const privateRef = doc(db, 'users', user.uid, 'private', 'info');
      const snap = await getDoc(privateRef);
      const safeEmail = user.email.slice(0, 254);
      if (!snap.exists()) {
        await runGuardedWrite(() =>
          setDoc(privateRef, {
            uid: user.uid,
            email: safeEmail,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
        );
      } else if (snap.data().email !== safeEmail) {
        await runGuardedWrite(() =>
          updateDoc(privateRef, {
            email: safeEmail,
            updatedAt: serverTimestamp(),
          })
        );
      }
    } catch (error) {
      handleWriteError(error, OperationType.WRITE, privatePath);
    }
  }
}

export async function loadUserPreferences(uid: string): Promise<UserPreferences | null> {
  const prefPath = `users/${uid}/settings/preferences`;
  try {
    const prefRef = doc(db, 'users', uid, 'settings', 'preferences');
    const snap = await getDoc(prefRef);
    if (!snap.exists()) return null;
    const data = snap.data();
    return {
      executionMode: data.executionMode === 'live' ? 'live' : 'simulation',
      simExecutorAddresses: sanitizeAddressBook(data.simExecutorAddresses),
      liveExecutorAddresses: sanitizeAddressBook(data.liveExecutorAddresses),
      customPrivateRpcUrls: sanitizeRpcUrlMap(data.customPrivateRpcUrls),
      mevProtectionDefault: (['flashbots_fast', 'flashbots', 'mev_blocker', 'public_mempool'].includes(
        String(data.mevProtectionDefault)
      )
        ? data.mevProtectionDefault
        : 'flashbots_fast') as MevProtectionMode,
      emergencyPaused: Boolean(data.emergencyPaused),
      maxGasGwei:
        typeof data.maxGasGwei === 'number' && Number.isFinite(data.maxGasGwei) && data.maxGasGwei >= 0
          ? data.maxGasGwei
          : null,
      dailyLossLimitUsd:
        typeof data.dailyLossLimitUsd === 'number' &&
        Number.isFinite(data.dailyLossLimitUsd) &&
        data.dailyLossLimitUsd >= 0
          ? data.dailyLossLimitUsd
          : null,
      gasUnits:
        typeof data.gasUnits === 'number' && data.gasUnits >= 21000 && data.gasUnits <= 5000000
          ? data.gasUnits
          : 340000,
      gasThresholds: (data.gasThresholds && typeof data.gasThresholds === 'object'
        ? data.gasThresholds
        : {}) as ChainGasThresholds,
      profitAlertConfig: sanitizeProfitAlertConfig(data.profitAlertConfig) as ProfitAlertConfig,
      blockAgeFeatureSeen: Boolean(data.blockAgeFeatureSeen),
      dryRunStartingBalanceUsd:
        typeof data.dryRunStartingBalanceUsd === 'number' && data.dryRunStartingBalanceUsd >= 0
          ? data.dryRunStartingBalanceUsd
          : 100000,
      dryRunResetAt: typeof data.dryRunResetAt === 'number' && data.dryRunResetAt >= 0 ? data.dryRunResetAt : 0,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, prefPath);
  }
}

export async function saveUserPreferences(
  uid: string,
  prefs: UserPreferences
): Promise<void> {
  if (isFirestoreWritesPaused()) return;
  const prefPath = `users/${uid}/settings/preferences`;
  try {
    const prefRef = doc(db, 'users', uid, 'settings', 'preferences');
    const existing = await getDoc(prefRef);

    // Strip any accidental secret-like keys and strictly allowlist schema fields
    const coreFields = {
      uid,
      executionMode: prefs.executionMode === 'live' ? 'live' : 'simulation',
      simExecutorAddresses: sanitizeAddressBook(prefs.simExecutorAddresses ?? ({} as ExecutorAddressBook)),
      liveExecutorAddresses: sanitizeAddressBook(prefs.liveExecutorAddresses ?? ({} as ExecutorAddressBook)),
      customPrivateRpcUrls: sanitizeRpcUrlMap(prefs.customPrivateRpcUrls ?? {}),
      mevProtectionDefault: prefs.mevProtectionDefault ?? 'flashbots_fast',
      emergencyPaused: Boolean(prefs.emergencyPaused),
      maxGasGwei:
        typeof prefs.maxGasGwei === 'number' && Number.isFinite(prefs.maxGasGwei) && prefs.maxGasGwei >= 0
          ? Math.min(10000, prefs.maxGasGwei)
          : null,
      dailyLossLimitUsd:
        typeof prefs.dailyLossLimitUsd === 'number' &&
        Number.isFinite(prefs.dailyLossLimitUsd) &&
        prefs.dailyLossLimitUsd >= 0
          ? Math.min(10000000, prefs.dailyLossLimitUsd)
          : null,
      gasUnits: Math.min(5000000, Math.max(21000, Math.round(prefs.gasUnits ?? 340000))),
      gasThresholds: prefs.gasThresholds ?? {},
      profitAlertConfig: sanitizeProfitAlertConfig(prefs.profitAlertConfig),
      blockAgeFeatureSeen: Boolean(prefs.blockAgeFeatureSeen),
      dryRunStartingBalanceUsd: Math.min(
        1000000000,
        nonNegNum(prefs.dryRunStartingBalanceUsd, 100000)
      ),
      dryRunResetAt: nonNegNum(prefs.dryRunResetAt, 0),
    };

    if (!existing.exists()) {
      await runGuardedWrite(() =>
        setDoc(prefRef, {
          ...coreFields,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
    } else {
      const existingData = existing.data();
      const unchanged = (Object.keys(coreFields) as Array<keyof typeof coreFields>).every(
        (key) => JSON.stringify(existingData[key] ?? null) === JSON.stringify(coreFields[key] ?? null)
      );
      if (unchanged) return;
      await runGuardedWrite(() =>
        updateDoc(prefRef, {
          ...coreFields,
          updatedAt: serverTimestamp(),
        })
      );
    }
  } catch (error) {
    handleWriteError(error, OperationType.WRITE, prefPath);
  }
}

export async function loadUserExecutions(uid: string): Promise<ContractExecutionRecord[]> {
  const execPath = `users/${uid}/executions`;
  try {
    const q = query(
      collection(db, 'users', uid, 'executions'),
      orderBy('clientCreatedAt', 'desc'),
      limit(100)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: String(data.id ?? d.id),
        chainId: data.chainId as ChainKey,
        chainIdNum: Number(data.chainIdNum ?? 1),
        chainName: String(data.chainName ?? ''),
        pair: String(data.pair ?? ''),
        route: String(data.route ?? ''),
        flashLoanProvider: data.flashLoanProvider,
        targetContract: String(data.targetContract ?? ''),
        calldataHex: '0x',
        borrowUsd: Number(data.borrowUsd ?? 0),
        expectedNetProfitUsd: Number(data.expectedNetProfitUsd ?? 0),
        grossProfitUsd: typeof data.grossProfitUsd === 'number' ? data.grossProfitUsd : undefined,
        feesAndGasUsd: typeof data.feesAndGasUsd === 'number' ? data.feesAndGasUsd : undefined,
        gasPaidUsd: typeof data.gasPaidUsd === 'number' ? data.gasPaidUsd : undefined,
        estimatedGasUsd: typeof data.estimatedGasUsd === 'number' ? data.estimatedGasUsd : undefined,
        expectedSlippageUsd:
          typeof data.expectedSlippageUsd === 'number' ? data.expectedSlippageUsd : undefined,
        actualSlippageUsd:
          typeof data.actualSlippageUsd === 'number' ? data.actualSlippageUsd : undefined,
        netPnlUsd: typeof data.netPnlUsd === 'number' ? data.netPnlUsd : undefined,
        isDryRun: Boolean(data.isDryRun),
        estimatedGasUnits: Number(data.estimatedGasUnits ?? 0),
        maxFeePerGasGwei: Number(data.maxFeePerGasGwei ?? 0),
        maxPriorityFeeGwei: Number(data.maxPriorityFeeGwei ?? 0),
        status: data.status,
        mode: data.mode,
        txHash: typeof data.txHash === 'string' ? data.txHash : undefined,
        blockNumber: typeof data.blockNumber === 'number' ? data.blockNumber : null,
        liquidityBlockHeight:
          typeof data.liquidityBlockHeight === 'number' ? data.liquidityBlockHeight : null,
        blockAgeAtExecution:
          typeof data.blockAgeAtExecution === 'number' ? data.blockAgeAtExecution : null,
        blockDelayMs: typeof data.blockDelayMs === 'number' ? data.blockDelayMs : null,
        mevProtection: data.mevProtection as MevProtectionMode | undefined,
        explorerUrl: typeof data.explorerUrl === 'string' ? data.explorerUrl : undefined,
        detail: String(data.detail ?? ''),
        walletAddress: typeof data.walletAddress === 'string' ? data.walletAddress : null,
        createdAt: Number(data.clientCreatedAt ?? Date.now()),
        executedAt: typeof data.executedAt === 'number' ? data.executedAt : null,
      } satisfies ContractExecutionRecord;
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, execPath);
  }
}

export async function saveUserExecutionRecord(
  uid: string,
  record: ContractExecutionRecord
): Promise<void> {
  if (isFirestoreWritesPaused()) return;
  const safeId = sanitizeSafeDocId(record.id);
  const docPath = `users/${uid}/executions/${safeId}`;
  try {
    const ref = doc(db, 'users', uid, 'executions', safeId);
    const existing = await getDoc(ref);
    const validTarget = /^0x[0-9a-fA-F]{40}$/.test(record.targetContract)
      ? record.targetContract
      : '0x000000000000000000000000000000000000dEaD';

    const safeChainId = (String(record.chainId || '').trim() || 'ethereum').slice(0, 32);
    const safeChainName = (String(record.chainName || '').trim() || safeChainId).slice(0, 64);
    const safePair = (String(record.pair || '').trim() || 'UNKNOWN').slice(0, 48);
    const safeRoute = (String(record.route || '').trim() || 'DEX -> DEX').slice(0, 120);
    const safeExpectedNet = finiteNum(record.expectedNetProfitUsd, 0);
    const safeGasPaid = nonNegNum(record.gasPaidUsd ?? record.feesAndGasUsd, 0);

    const basePayload = {
      uid,
      id: safeId,
      chainId: safeChainId,
      chainIdNum: Math.max(1, Math.round(finiteNum(record.chainIdNum, 1))),
      chainName: safeChainName,
      pair: safePair,
      route: safeRoute,
      flashLoanProvider: ['aave_v3', 'balancer_v2', 'uniswap_v3', 'spark_dai'].includes(
        record.flashLoanProvider
      )
        ? record.flashLoanProvider
        : 'aave_v3',
      targetContract: validTarget,
      borrowUsd: nonNegNum(record.borrowUsd, 0),
      expectedNetProfitUsd: safeExpectedNet,
      grossProfitUsd: finiteNum(record.grossProfitUsd ?? safeExpectedNet, 0),
      feesAndGasUsd: nonNegNum(record.feesAndGasUsd, 0),
      gasPaidUsd: safeGasPaid,
      estimatedGasUsd:
        typeof record.estimatedGasUsd === 'number' ? nonNegNum(record.estimatedGasUsd, 0) : null,
      expectedSlippageUsd:
        typeof record.expectedSlippageUsd === 'number'
          ? nonNegNum(record.expectedSlippageUsd, 0)
          : null,
      actualSlippageUsd:
        typeof record.actualSlippageUsd === 'number'
          ? nonNegNum(record.actualSlippageUsd, 0)
          : null,
      netPnlUsd: finiteNum(
        record.netPnlUsd ?? (record.status === 'failed' ? -safeGasPaid : safeExpectedNet),
        0
      ),
      isDryRun: Boolean(record.isDryRun ?? record.mode === 'paper_dry_run'),
      estimatedGasUnits: nonNegNum(record.estimatedGasUnits, 0),
      maxFeePerGasGwei: nonNegNum(record.maxFeePerGasGwei, 0),
      maxPriorityFeeGwei: nonNegNum(record.maxPriorityFeeGwei, 0),
      status: record.status,
      mode: record.mode,
      txHash: (record.txHash ?? '').slice(0, 128),
      blockNumber:
        typeof record.blockNumber === 'number' && Number.isFinite(record.blockNumber)
          ? record.blockNumber
          : null,
      liquidityBlockHeight:
        typeof record.liquidityBlockHeight === 'number' && Number.isFinite(record.liquidityBlockHeight)
          ? record.liquidityBlockHeight
          : null,
      blockAgeAtExecution:
        typeof record.blockAgeAtExecution === 'number' && Number.isFinite(record.blockAgeAtExecution)
          ? record.blockAgeAtExecution
          : null,
      blockDelayMs:
        typeof record.blockDelayMs === 'number' && Number.isFinite(record.blockDelayMs)
          ? record.blockDelayMs
          : null,
      mevProtection: (record.mevProtection ?? 'public_mempool').slice(0, 32),
      explorerUrl: (record.explorerUrl ?? '').slice(0, 256),
      detail: String(record.detail ?? '').slice(0, 512),
      walletAddress: record.walletAddress ? String(record.walletAddress).slice(0, 64) : null,
      clientCreatedAt: Math.max(1, Math.round(finiteNum(record.createdAt, Date.now()))),
      executedAt:
        typeof record.executedAt === 'number' && Number.isFinite(record.executedAt)
          ? record.executedAt
          : null,
      updatedAt: serverTimestamp(),
    };

    if (!existing.exists()) {
      await runGuardedWrite(() =>
        setDoc(ref, {
          ...basePayload,
          createdAt: serverTimestamp(),
        })
      );
    } else if (existing.data().status === 'waiting') {
      await runGuardedWrite(() =>
        updateDoc(ref, {
          status: basePayload.status,
          mode: basePayload.mode,
          isDryRun: basePayload.isDryRun,
          txHash: basePayload.txHash,
          blockNumber: basePayload.blockNumber,
          liquidityBlockHeight: basePayload.liquidityBlockHeight,
          blockAgeAtExecution: basePayload.blockAgeAtExecution,
          gasPaidUsd: basePayload.gasPaidUsd,
          netPnlUsd: basePayload.netPnlUsd,
          explorerUrl: basePayload.explorerUrl,
          detail: basePayload.detail,
          walletAddress: basePayload.walletAddress,
          executedAt: basePayload.executedAt,
          updatedAt: serverTimestamp(),
        })
      );
    }
  } catch (error) {
    handleWriteError(error, OperationType.WRITE, docPath);
  }
}

export async function deleteUserExecutionRecord(uid: string, id: string): Promise<void> {
  if (isFirestoreWritesPaused()) return;
  const safeId = sanitizeSafeDocId(id);
  const docPath = `users/${uid}/executions/${safeId}`;
  try {
    await runGuardedWrite(() => deleteDoc(doc(db, 'users', uid, 'executions', safeId)));
  } catch (error) {
    handleWriteError(error, OperationType.DELETE, docPath);
  }
}

export async function loadUserScanAudits(uid: string): Promise<ScanAuditLog[]> {
  const path = `users/${uid}/scanAudits`;
  try {
    const q = query(
      collection(db, 'users', uid, 'scanAudits'),
      orderBy('scannedAt', 'desc'),
      limit(50)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data() as Record<string, unknown> & { createdAt?: Timestamp };
      return {
        id: String(data.id ?? d.id),
        scannedAt: Number(data.scannedAt ?? Date.now()),
        totalScanned: Number(data.totalScanned ?? 0),
        eligibleCount: Number(data.eligibleCount ?? 0),
        filteredBlockAgeCount: Number(data.filteredBlockAgeCount ?? 0),
        filteredLowProfitCount: Number(data.filteredLowProfitCount ?? 0),
        topPair: typeof data.topPair === 'string' ? data.topPair : undefined,
        topChainId: typeof data.topChainId === 'string' ? (data.topChainId as ChainKey) : undefined,
        topNetProfitUsd:
          typeof data.topNetProfitUsd === 'number' ? data.topNetProfitUsd : undefined,
        avgRpcLatencyMs:
          typeof data.avgRpcLatencyMs === 'number' ? data.avgRpcLatencyMs : undefined,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export function buildScanAuditPayload(uid: string, audit: ScanAuditLog) {
  const safeId = sanitizeSafeDocId(audit.id);
  const safeTopPair = typeof audit.topPair === 'string' ? audit.topPair.trim().slice(0, 48) : '';
  const safeTopChainId =
    typeof audit.topChainId === 'string' ? audit.topChainId.trim().slice(0, 32) : '';

  return {
    uid,
    id: safeId,
    scannedAt: Math.max(1, Math.round(finiteNum(audit.scannedAt, Date.now()))),
    totalScanned: Math.round(nonNegNum(audit.totalScanned, 0)),
    eligibleCount: Math.round(nonNegNum(audit.eligibleCount, 0)),
    filteredBlockAgeCount: Math.round(nonNegNum(audit.filteredBlockAgeCount, 0)),
    filteredLowProfitCount: Math.round(nonNegNum(audit.filteredLowProfitCount, 0)),
    topPair: safeTopPair,
    topChainId: safeTopChainId,
    topNetProfitUsd: Number(finiteNum(audit.topNetProfitUsd, 0).toFixed(4)),
    avgRpcLatencyMs: Math.round(nonNegNum(audit.avgRpcLatencyMs, 0)),
  };
}

export async function saveUserScanAudit(uid: string, audit: ScanAuditLog): Promise<void> {
  if (isFirestoreWritesPaused()) return;
  const payload = buildScanAuditPayload(uid, audit);
  const docPath = `users/${uid}/scanAudits/${payload.id}`;
  try {
    await runGuardedWrite(() =>
      setDoc(doc(db, 'users', uid, 'scanAudits', payload.id), {
        ...payload,
        createdAt: serverTimestamp(),
      })
    );
  } catch (error) {
    handleWriteError(error, OperationType.CREATE, docPath);
  }
}
