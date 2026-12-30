import { isDefaultCookieStore } from '../shared/browser';
import { generateId } from '../shared/defaults';
import type { ProviderAccount, ProxyProfile, ProxyProtocol } from '../shared/types';
import type { ProviderFetchResult, ProxyProviderAdapter } from './types';

export const PROXY_CHEAP_APP_URL = 'https://app.proxy-cheap.com/';
export const PROXY_CHEAP_API_URL = 'https://api.proxy-cheap.com';
export const PROXY_CHEAP_COOKIE_NAME = 'JWTproduction';

interface ProxyCheapApiItem {
  id: string | number;
  proxyType?: string;
  note?: string | null;
  status?: string;
  expiresAt?: string | null;
  location?: {
    countryCode?: string | null;
    country?: string | null;
  } | null;
  connection?: {
    connectIp?: string | null;
    httpPort?: number | null;
    httpsPort?: number | null;
    socks5Port?: number | null;
  } | null;
  authentication?: {
    username?: string | null;
    password?: string | null;
    whitelistedIps?: string[] | null;
  } | null;
}

interface ProxyCheapApiResponse {
  data?: ProxyCheapApiItem[];
  metadata?: {
    page?: number;
    pages?: number;
    total?: number;
  };
}

export function mapProxyCheapItem(
  item: ProxyCheapApiItem,
  providerId: string,
  now = new Date().toISOString()
): ProxyProfile | null {
  const conn = item.connection;
  if (!conn?.connectIp) return null;

  const username = item.authentication?.username || undefined;
  const password = item.authentication?.password || undefined;
  const whitelistedIps = Array.isArray(item.authentication?.whitelistedIps)
    ? item.authentication.whitelistedIps.filter(Boolean)
    : undefined;

  // Prefer HTTP/HTTPS ports since Chromium webRequest.onAuthRequired does not support SOCKS5 auth;
  // fall back to SOCKS5 when only socks5Port is provided.
  let protocol: ProxyProtocol;
  let port: number;

  if (conn.httpPort) {
    protocol = 'http';
    port = Number(conn.httpPort);
  } else if (conn.httpsPort) {
    protocol = 'https';
    port = Number(conn.httpsPort);
  } else if (conn.socks5Port) {
    protocol = 'socks5';
    port = Number(conn.socks5Port);
  } else {
    return null;
  }

  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;

  const countryCode = item.location?.countryCode?.toUpperCase() || undefined;
  const labelParts: string[] = [];
  if (item.note?.trim()) {
    labelParts.push(item.note.trim());
  } else {
    if (countryCode) labelParts.push(countryCode);
    if (item.proxyType) labelParts.push(formatProxyType(item.proxyType));
    labelParts.push(conn.connectIp);
  }

  return {
    id: generateId('pc'),
    externalId: String(item.id),
    providerId,
    source: 'proxy-cheap',
    name: labelParts.join(' · '),
    protocol,
    host: conn.connectIp,
    port,
    username,
    password,
    countryCode,
    proxyType: item.proxyType ? formatProxyType(item.proxyType) : undefined,
    note: item.note?.trim() || undefined,
    whitelistedIps,
    expiresAt: item.expiresAt || undefined,
    createdAt: now,
    updatedAt: now,
  };
}

function formatProxyType(raw: string): string {
  return raw
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export async function getProxyCheapCookieToken(): Promise<string | null> {
  try {
    const cookies = await chrome.cookies.getAll({ url: PROXY_CHEAP_APP_URL });
    const found = cookies.find(
      (c) => isDefaultCookieStore(c.storeId) && c.name === PROXY_CHEAP_COOKIE_NAME && c.value
    );
    return found?.value ?? null;
  } catch {
    return null;
  }
}

async function fetchProxyCheapPage(
  token: string,
  page: number
): Promise<ProxyCheapApiResponse> {
  const url = `${PROXY_CHEAP_API_URL}/services/proxies?page=${page}&perPage=100&preset=ACTIVE`;
  const resp = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(15000),
  });

  if (resp.status === 401 || resp.status === 403) {
    throw new Error('UNAUTHORIZED');
  }
  if (!resp.ok) {
    throw new Error(`Proxy-Cheap API HTTP ${resp.status}`);
  }
  return (await resp.json()) as ProxyCheapApiResponse;
}

export const proxyCheapProvider: ProxyProviderAdapter = {
  type: 'proxy-cheap',
  displayName: 'Proxy-Cheap',
  description:
    'Syncs your active Proxy-Cheap proxies automatically using your browser session on app.proxy-cheap.com or an optional Bearer token.',
  authKind: 'cookie-or-token',
  defaultAutoSyncMinutes: 15,
  loginUrl: PROXY_CHEAP_APP_URL,
  singleton: true,
  cookieWatch: {
    cookieName: PROXY_CHEAP_COOKIE_NAME,
    domainIncludes: 'proxy-cheap.com',
  },

  async fetchProxies(account: ProviderAccount): Promise<ProviderFetchResult> {
    const token = account.token?.trim() || (await getProxyCheapCookieToken());
    if (!token) {
      return {
        authenticated: false,
        proxies: [],
        error: 'Not logged in to app.proxy-cheap.com',
      };
    }

    try {
      const first = await fetchProxyCheapPage(token, 1);
      const items: ProxyCheapApiItem[] = Array.isArray(first.data) ? [...first.data] : [];
      const totalPages = Math.min(Number(first.metadata?.pages ?? 1), 25);

      if (totalPages > 1) {
        const rest = await Promise.allSettled(
          Array.from({ length: totalPages - 1 }, (_, i) => fetchProxyCheapPage(token, i + 2))
        );
        const failed = rest.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
        if (failed.length > 0) {
          const reason = failed[0].reason;
          const msg = reason instanceof Error ? reason.message : String(reason);
          if (msg === 'UNAUTHORIZED') {
            throw new Error('UNAUTHORIZED');
          }
          throw new Error(
            `Incomplete Proxy-Cheap sync (${failed.length} of ${totalPages} pages failed): ${msg}`
          );
        }
        for (const r of rest) {
          if (r.status === 'fulfilled' && Array.isArray(r.value.data)) {
            items.push(...r.value.data);
          }
        }
      }

      const now = new Date().toISOString();
      const mapped = items
        .map((it) => mapProxyCheapItem(it, account.id, now))
        .filter((p): p is ProxyProfile => p !== null);

      return {
        authenticated: true,
        proxies: mapped,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === 'UNAUTHORIZED') {
        return {
          authenticated: false,
          proxies: [],
          error: 'Proxy-Cheap session expired — please log in again on app.proxy-cheap.com',
        };
      }
      return {
        authenticated: true,
        proxies: [],
        error: msg,
      };
    }
  },
};
