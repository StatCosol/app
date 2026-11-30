import { signal } from '@angular/core';

/** Chrome/Edge/Samsung Internet install prompt (not in lib.dom yet). */
export interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

/** Set as soon as the browser says the app can be installed. */
export const installPrompt = signal<BeforeInstallPromptEvent | null>(null);
export const appInstalled = signal(false);

export const INSTALL_DISMISSED_KEY = 'statco:install-dismissed-at';

export function isStandalone(): boolean {
  try {
    return (
      window.matchMedia?.('(display-mode: standalone)').matches === true ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true
    );
  } catch {
    return false;
  }
}

/**
 * Capture the install prompt early (it fires once, before ESS may have loaded)
 * and register the static-asset service worker. Called from main.ts.
 */
export function setupPwa(production: boolean): void {
  if (typeof window === 'undefined') return;

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault(); // we show our own "Install app" card on ESS
    installPrompt.set(event as BeforeInstallPromptEvent);
  });
  window.addEventListener('appinstalled', () => {
    installPrompt.set(null);
    appInstalled.set(true);
  });

  if (!production || !('serviceWorker' in navigator)) return;
  const register = () => {
    // Resolved against <base href> so it lands on /app/sw.js with scope /app/.
    const url = new URL('sw.js', document.baseURI);
    navigator.serviceWorker
      .register(url.href, { scope: new URL('./', document.baseURI).pathname, updateViaCache: 'none' })
      .then((reg) => {
        // Long-lived phone sessions: look for a new worker every hour.
        setInterval(() => void reg.update().catch(() => undefined), 60 * 60 * 1000);
      })
      .catch(() => undefined);
  };
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });
}
