import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, ExternalLink, QrCode, Smartphone, Wallet, X } from 'lucide-react';
import {
  cancelPendingWalletConnect,
  connectInjectedWallet,
  connectWalletConnect,
  connectWatchAddress,
  getDiscoveredInjectedWallets,
  getInjectedEthereum,
  getWalletConnectProjectId,
  isTransportTimeoutError,
  type DiscoveredInjectedWallet,
  type Eip1193Provider,
  type WalletState,
} from '../utils/wallet.ts';

interface WalletConnectModalProps {
  open: boolean;
  onClose: () => void;
  onConnected: (wallet: WalletState) => void;
  onDisconnected: () => void;
  onRefreshState: () => void;
}

export function WalletConnectModal({
  open,
  onClose,
  onConnected,
  onDisconnected,
  onRefreshState,
}: WalletConnectModalProps) {
  const [wcUri, setWcUri] = useState<string | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [wcStatus, setWcStatus] = useState<'idle' | 'initializing' | 'waiting' | 'error'>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState<boolean>(false);
  const [injectedBusy, setInjectedBusy] = useState<string | null>(null);
  const [watchAddress, setWatchAddress] = useState<string>('');
  const [discoveredWallets, setDiscoveredWallets] = useState<DiscoveredInjectedWallet[]>([]);
  const [transportTimedOut, setTransportTimedOut] = useState<boolean>(false);

  const hasInjected = discoveredWallets.length > 0 || Boolean(getInjectedEthereum());
  const hasWcProject = Boolean(getWalletConnectProjectId());
  const mountedRef = useRef<boolean>(false);

  useEffect(() => {
    mountedRef.current = open;
    if (!open) {
      cancelPendingWalletConnect();
      setWcUri(null);
      setQrDataUrl(null);
      setWcStatus('idle');
      setErrorMsg(null);
      setTransportTimedOut(false);
      return;
    }

    setDiscoveredWallets(getDiscoveredInjectedWallets());
    const discoveryTimer = window.setTimeout(() => {
      if (mountedRef.current) {
        setDiscoveredWallets(getDiscoveredInjectedWallets());
      }
    }, 150);

    if (hasWcProject) {
      void startWalletConnect();
    }

    return () => {
      window.clearTimeout(discoveryTimer);
      mountedRef.current = false;
      cancelPendingWalletConnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const startWalletConnect = async () => {
    setErrorMsg(null);
    setWcStatus('initializing');
    try {
      const nextWallet = await connectWalletConnect({
        onUri: async (uri) => {
          if (!mountedRef.current) return;
          setWcUri(uri);
          setWcStatus('waiting');
          try {
            const url = await QRCode.toDataURL(uri, {
              width: 240,
              margin: 2,
              color: { dark: '#0B0F17', light: '#FFFFFF' },
            });
            if (mountedRef.current) setQrDataUrl(url);
          } catch {
            // URI copy & deep link still work even if QR render fails
          }
        },
        onDisconnected,
        onUpdated: onRefreshState,
      });

      if (mountedRef.current) {
        onConnected(nextWallet);
        onClose();
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setWcStatus('error');
      setErrorMsg(
        err instanceof Error ? err.message : 'WalletConnect connection was cancelled or timed out.'
      );
    }
  };

  const handleInjectedConnect = async (
    preferredProvider?: Eip1193Provider,
    walletId = 'default'
  ) => {
    setInjectedBusy(walletId);
    setErrorMsg(null);
    setTransportTimedOut(false);
    try {
      const next = await connectInjectedWallet(preferredProvider);
      if (!next.connected) {
        setErrorMsg('No injected browser wallet extension detected (install Rabby or MetaMask).');
        return;
      }
      onConnected(next);
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Browser wallet connection was declined.';
      setTransportTimedOut(isTransportTimeoutError(err));
      setErrorMsg(msg);
    } finally {
      setInjectedBusy(null);
    }
  };

  const handleCopyUri = async () => {
    if (!wcUri) return;
    try {
      await navigator.clipboard.writeText(wcUri);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setErrorMsg('Clipboard access blocked in preview frame. Copy the URI manually or use a deep link.');
    }
  };

  const handleWatchConnect = async () => {
    setErrorMsg(null);
    try {
      const next = await connectWatchAddress(watchAddress, 1);
      onConnected(next);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Invalid wallet address.');
    }
  };

  if (!open) return null;

  const rabbyDeepLink = wcUri ? `rabby://wc?uri=${encodeURIComponent(wcUri)}` : '#';
  const metamaskDeepLink = wcUri
    ? `https://metamask.app.link/wc?uri=${encodeURIComponent(wcUri)}`
    : '#';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="wc-modal-title"
    >
      <div className="w-full max-w-md rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111724] shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Wallet className="w-4 h-4 text-sky-500" />
            <h2 id="wc-modal-title" className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Connect Wallet
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close wallet dialog"
            className="p-1 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {hasInjected && discoveredWallets.length > 0 ? (
            <div className="space-y-2">
              {discoveredWallets.map((dw) => (
                <button
                  key={dw.id}
                  type="button"
                  onClick={() => void handleInjectedConnect(dw.provider, dw.id)}
                  disabled={injectedBusy !== null}
                  className="w-full flex items-center justify-between px-4 py-3 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] hover:border-sky-500/60 transition-colors cursor-pointer disabled:opacity-60"
                >
                  <div className="flex items-center gap-2.5 text-left">
                    {dw.icon && (
                      <img src={dw.icon} alt="" className="w-5 h-5 rounded shrink-0" />
                    )}
                    <div>
                      <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        {dw.name}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        Connect directly via browser extension
                      </div>
                    </div>
                  </div>
                  <span className="text-xs font-semibold text-sky-600 dark:text-sky-400 shrink-0">
                    {injectedBusy === dw.id ? 'Connecting...' : 'Connect'}
                  </span>
                </button>
              ))}
            </div>
          ) : hasInjected ? (
            <button
              type="button"
              onClick={() => void handleInjectedConnect()}
              disabled={injectedBusy !== null}
              className="w-full flex items-center justify-between px-4 py-3 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] hover:border-sky-500/60 transition-colors cursor-pointer disabled:opacity-60"
            >
              <div className="text-left">
                <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                  Browser Extension / In-App Wallet
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  Connect directly via injected provider (Rabby / MetaMask)
                </div>
              </div>
              <span className="text-xs font-semibold text-sky-600 dark:text-sky-400 shrink-0">
                {injectedBusy ? 'Connecting...' : 'Connect'}
              </span>
            </button>
          ) : null}

          {hasWcProject && (
            <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] p-4 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Smartphone className="w-4 h-4 text-sky-500" />
                  <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    Mobile Wallet via WalletConnect
                  </span>
                </div>
                <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                  {wcStatus === 'initializing'
                    ? 'Generating session...'
                    : wcStatus === 'waiting'
                      ? 'Awaiting approval'
                      : wcStatus === 'error'
                        ? 'Retry needed'
                        : 'Ready'}
                </span>
              </div>

              {wcUri ? (
                <>
                  <div className="space-y-2">
                    <a
                      href={rabbyDeepLink}
                      className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold rounded-md bg-sky-600 text-white hover:bg-sky-500 transition-colors"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Open in Rabby Mobile</span>
                    </a>

                    <div className="grid grid-cols-2 gap-2">
                      <a
                        href={metamaskDeepLink}
                        className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111724] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                      >
                        <ExternalLink className="w-3 h-3" />
                        <span>MetaMask App</span>
                      </a>

                      <button
                        type="button"
                        onClick={handleCopyUri}
                        className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111724] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                      >
                        {copied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                        <span>{copied ? 'URI Copied' : 'Copy WC URI'}</span>
                      </button>
                    </div>
                  </div>

                  {qrDataUrl && (
                    <div className="flex flex-col items-center gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                      <div className="p-2 bg-white rounded-md border border-slate-200">
                        <img
                          src={qrDataUrl}
                          alt="WalletConnect QR Code"
                          className="w-44 h-44 block"
                        />
                      </div>
                      <p className="text-[11px] text-center text-slate-500 dark:text-slate-400">
                        Scan with <strong>Rabby Mobile</strong> (tap QR icon in app) or tap <strong>Open in Rabby Mobile</strong> above on your phone.
                      </p>
                    </div>
                  )}
                </>
              ) : wcStatus === 'error' ? (
                <button
                  type="button"
                  onClick={startWalletConnect}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold rounded-md bg-sky-600 text-white hover:bg-sky-500 cursor-pointer"
                >
                  <QrCode className="w-3.5 h-3.5" />
                  <span>Retry WalletConnect Session</span>
                </button>
              ) : (
                <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                  Creating encrypted WalletConnect relay session...
                </div>
              )}
            </div>
          )}

          {!hasWcProject && (
            <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F17] p-3 text-[11px] text-slate-500 dark:text-slate-400">
              Mobile WalletConnect QR requires a valid <code>VITE_WALLETCONNECT_PROJECT_ID</code> in Secrets. Browser extensions and read-only address tracking remain available below.
            </div>
          )}

          <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2">
            <label
              htmlFor="watch-address-input"
              className="block text-[11px] font-medium text-slate-500 dark:text-slate-400"
            >
              Or track any wallet address (real-time multi-chain balance, read-only)
            </label>
            <div className="flex items-center gap-2">
              <input
                id="watch-address-input"
                type="text"
                value={watchAddress}
                onChange={(e) => setWatchAddress(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleWatchConnect();
                  }
                }}
                placeholder="0x..."
                className="flex-1 min-w-0 px-3 py-2 text-xs font-mono rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-sky-500"
              />
              <button
                type="button"
                onClick={handleWatchConnect}
                className="px-3 py-2 text-xs font-semibold rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111724] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
              >
                Track
              </button>
            </div>
          </div>

          {errorMsg && (
            <div className="px-3 py-2.5 rounded border border-red-500/30 bg-red-500/10 text-[11px] text-red-600 dark:text-red-400 space-y-2">
              <div>{errorMsg}</div>
              {transportTimedOut && typeof window !== 'undefined' && (
                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <button
                    type="button"
                    onClick={() => void handleInjectedConnect()}
                    className="font-semibold underline cursor-pointer"
                  >
                    Retry Browser Wallet
                  </button>
                  <a
                    href={window.location.href}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 font-semibold underline"
                  >
                    <span>Open App in New Tab</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
