import { parseBulkProxies } from '../shared/parsers';
import type { ProviderAccount } from '../shared/types';
import type { ProviderFetchResult, ProxyProviderAdapter } from './types';

function validateSubscriptionUrl(rawUrl?: string): string | null {
  const url = rawUrl?.trim() ?? '';
  if (!url) {
    return 'Subscription URL is empty';
  }
  try {
    const parsedUrl = new URL(url);
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return 'Subscription URL must start with http:// or https://';
    }
    return null;
  } catch {
    return 'Subscription URL is invalid';
  }
}

export const subscriptionProvider: ProxyProviderAdapter = {
  type: 'subscription',
  displayName: 'URL Subscription / API List',
  description:
    'Sync proxies from any HTTP/HTTPS plain-text, CSV, or JSON proxy list URL (e.g. Webshare, IPRoyal, Decodo/Smartproxy, or self-hosted endpoints).',
  authKind: 'url-and-optional-token',
  defaultAutoSyncMinutes: 30,

  validateConfig(account: ProviderAccount): string | null {
    return validateSubscriptionUrl(account.subscriptionUrl);
  },

  async fetchProxies(account: ProviderAccount): Promise<ProviderFetchResult> {
    const validationError = validateSubscriptionUrl(account.subscriptionUrl);
    if (validationError) {
      return {
        authenticated: false,
        proxies: [],
        error: validationError,
      };
    }
    const url = account.subscriptionUrl!.trim();

    try {
      const headers: Record<string, string> = {
        Accept: 'application/json, text/plain, */*',
        ...(account.subscriptionHeaders ?? {}),
      };
      if (account.token?.trim() && !headers.Authorization) {
        headers.Authorization = account.token.trim().startsWith('Bearer ')
          ? account.token.trim()
          : `Bearer ${account.token.trim()}`;
      }

      const resp = await fetch(url, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(15000),
      });
      if (resp.status === 401 || resp.status === 403) {
        return {
          authenticated: false,
          proxies: [],
          error: `Authentication failed (HTTP ${resp.status})`,
        };
      }
      if (!resp.ok) {
        return {
          authenticated: account.authenticated ?? true,
          proxies: [],
          error: `HTTP ${resp.status} fetching subscription`,
        };
      }

      const body = await resp.text();
      const proxies = parseBulkProxies(body, 'subscription', account.id);
      return {
        authenticated: true,
        proxies,
      };
    } catch (err) {
      return {
        authenticated: account.authenticated ?? false,
        proxies: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  },
};
