import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import {ErrorBoundary} from './components/ErrorBoundary.tsx';
import {syncServerUtcClock} from './lib/clockSync.ts';
import {installExtensionTransportGuard} from './utils/wallet.ts';

installExtensionTransportGuard();
void syncServerUtcClock();

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>
);
