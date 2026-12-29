import type { AppState, ProxyProfile } from '../shared/types';

export interface AuthChallengeInfo {
  requestId: string;
  isProxy: boolean;
  challenger: {
    host: string;
    port: number;
  };
}

export type AuthCallbackResponse = chrome.webRequest.BlockingResponse;

const STALE_ATTEMPT_MS = 60_000;

function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/^\[|\]$/g, '');
}

/**
 * Pure, deterministic proxy auth resolver — guaranteed never to throw and
 * always return a valid BlockingResponse (so asyncBlocking never hangs Incognito).
 */
export function resolveAuthChallenge(
  details: AuthChallengeInfo,
  proxies: ProxyProfile[],
  activeProxyId: string | undefined,
  pendingAttempts: Map<string, number>,
  now = Date.now()
): AuthCallbackResponse {
  // Prune stale requestIds
  for (const [reqId, ts] of pendingAttempts.entries()) {
    if (now - ts > STALE_ATTEMPT_MS) {
      pendingAttempts.delete(reqId);
    }
  }

  // Only handle proxy auth challenges; let normal website HTTP Basic auth pass through
  if (!details.isProxy) {
    return {};
  }

  // Loop guard: if we already supplied credentials for this requestId and it challenged again,
  // cancel instead of infinite-looping.
  if (pendingAttempts.has(details.requestId)) {
    return { cancel: true };
  }

  const targetHost = normalizeHost(details.challenger.host);
  const targetPort = Number(details.challenger.port);

  // Prefer the currently active proxy if it matches host:port, then any matching proxy with creds
  const candidates = proxies.filter(
    (p) =>
      normalizeHost(p.host) === targetHost &&
      Number(p.port) === targetPort &&
      Boolean(p.username) &&
      typeof p.password === 'string'
  );

  const match =
    (activeProxyId ? candidates.find((p) => p.id === activeProxyId) : undefined) ??
    candidates[0];

  if (!match || !match.username || typeof match.password !== 'string') {
    // Do NOT hang: return empty object so browser can prompt or handle cleanly
    return {};
  }

  pendingAttempts.set(details.requestId, now);
  return {
    authCredentials: {
      username: match.username,
      password: match.password,
    },
  };
}

/**
 * Registers the top-level synchronous MV3 webRequest.onAuthRequired listener.
 * Uses a fast in-memory state cache + chrome.storage.local fallback, and ALWAYS
 * invokes `callback(...)` in a try/finally so Incognito can NEVER hang.
 */
export function registerAuthListener(getState: () => Promise<AppState>): void {
  const pendingAttempts = new Map<string, number>();

  const clearRequest = (details: { requestId: string }) => {
    pendingAttempts.delete(details.requestId);
  };

  chrome.webRequest.onAuthRequired.addListener(
    (details, callback) => {
      if (!callback) return;

      // Fast path: non-proxy HTTP auth doesn't need storage lookup
      if (!details.isProxy) {
        callback({});
        return;
      }

      void (async () => {
        let response: AuthCallbackResponse = {};
        try {
          const state = await getState();
          let preferredProxyId = state.active.proxyId;
          const override = state.settings.incognitoOverride;
          if (
            override &&
            override !== 'inherit' &&
            override !== 'direct' &&
            typeof details.tabId === 'number' &&
            details.tabId >= 0
          ) {
            try {
              const tab = await chrome.tabs.get(details.tabId);
              if (tab?.incognito) {
                preferredProxyId = override;
              }
            } catch {
              // Tab may have closed or be non-tab request; fall back to primary activeProxyId
            }
          }
          response = resolveAuthChallenge(
            {
              requestId: details.requestId,
              isProxy: details.isProxy,
              challenger: details.challenger,
            },
            state.proxies,
            preferredProxyId,
            pendingAttempts
          );
        } catch (err) {
          console.error('[KiwiProxy] onAuthRequired error:', err);
          response = {};
        } finally {
          try {
            callback(response);
          } catch (cbErr) {
            console.error('[KiwiProxy] onAuthRequired callback error:', cbErr);
          }
        }
      })();
    },
    { urls: ['<all_urls>'] },
    ['asyncBlocking']
  );

  chrome.webRequest.onCompleted.addListener(clearRequest, { urls: ['<all_urls>'] });
  chrome.webRequest.onErrorOccurred.addListener(clearRequest, { urls: ['<all_urls>'] });
}
