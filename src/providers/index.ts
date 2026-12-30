import type { AppState, ProviderAccount, ProviderType, ProxyProfile, SyncResult } from '../shared/types';
import { proxyCheapProvider } from './proxyCheap';
import { subscriptionProvider } from './subscription';
import type { ProxyProviderAdapter } from './types';

/**
 * Built-in provider plugins. To add a new proxy provider in the future:
 * 1. Implement `ProxyProviderAdapter` in `src/providers/<name>.ts`
 * 2. Add its type to `ProviderType` / `ProxySource` in `src/shared/types.ts`
 * 3. Register it in `BUILT_IN_ADAPTERS` below.
 */
const BUILT_IN_ADAPTERS: ProxyProviderAdapter[] = [
  subscriptionProvider,
  proxyCheapProvider,
];

const ADAPTER_MAP = new Map<string, ProxyProviderAdapter>(
  BUILT_IN_ADAPTERS.map((adapter) => [adapter.type, adapter])
);

export function listProviderAdapters(): ProxyProviderAdapter[] {
  return Array.from(ADAPTER_MAP.values());
}

export function getProviderAdapter(type: ProviderType | string): ProxyProviderAdapter | undefined {
  return ADAPTER_MAP.get(type);
}

export function registerProviderAdapter(adapter: ProxyProviderAdapter): void {
  ADAPTER_MAP.set(adapter.type, adapter);
}

export function validateProviderAccount(account: ProviderAccount): string | null {
  const adapter = getProviderAdapter(account.type);
  if (!adapter) {
    return `Unsupported provider type: ${String(account.type)}`;
  }
  return adapter.validateConfig ? adapter.validateConfig(account) : null;
}

export function findMatchingCookieProviders(
  cookie: { name: string; domain: string },
  providers: ProviderAccount[]
): ProviderAccount[] {
  return providers.filter((prov) => {
    if (!prov.enabled) return false;
    const watch = getProviderAdapter(prov.type)?.cookieWatch;
    if (!watch) return false;
    return cookie.name === watch.cookieName && cookie.domain.includes(watch.domainIncludes);
  });
}

/**
 * Merges freshly fetched proxies for a provider into existing state,
 * preserving stable IDs, favorites, and custom colors for existing proxies.
 */
export function mergeProviderProxies(
  existingProxies: ProxyProfile[],
  providerId: string,
  fetched: ProxyProfile[]
): {
  proxies: ProxyProfile[];
  added: number;
  updated: number;
  removed: number;
  activeRemoved: boolean;
  removedIds: Set<string>;
} {
  const otherProxies = existingProxies.filter((p) => p.providerId !== providerId);
  const oldProviderProxies = existingProxies.filter((p) => p.providerId === providerId);

  const byExternal = new Map<string, ProxyProfile>();
  const byHostPortUser = new Map<string, ProxyProfile>();
  for (const old of oldProviderProxies) {
    if (old.externalId) byExternal.set(old.externalId, old);
    const key = `${old.host}:${old.port}:${old.username ?? ''}`;
    if (!byHostPortUser.has(key)) {
      byHostPortUser.set(key, old);
    }
  }

  let added = 0;
  let updated = 0;
  const keptOldIds = new Set<string>();
  const mergedForProvider: ProxyProfile[] = [];

  for (const fresh of fetched) {
    const hostPortUserKey = `${fresh.host}:${fresh.port}:${fresh.username ?? ''}`;
    const externalMatch = fresh.externalId ? byExternal.get(fresh.externalId) : undefined;
    const hostMatch = byHostPortUser.get(hostPortUserKey);
    const candidate = externalMatch ?? hostMatch;
    const match = candidate && !keptOldIds.has(candidate.id) ? candidate : undefined;

    if (match) {
      keptOldIds.add(match.id);
      if (match.externalId) byExternal.delete(match.externalId);
      byHostPortUser.delete(`${match.host}:${match.port}:${match.username ?? ''}`);
      updated += 1;
      mergedForProvider.push({
        ...fresh,
        id: match.id,
        favorite: match.favorite,
        color: match.color,
        failoverProxyId: match.failoverProxyId,
        createdAt: match.createdAt,
      });
    } else {
      added += 1;
      mergedForProvider.push(fresh);
    }
  }

  const removedIds = new Set<string>();
  for (const old of oldProviderProxies) {
    if (!keptOldIds.has(old.id)) {
      removedIds.add(old.id);
    }
  }

  return {
    proxies: [...otherProxies, ...mergedForProvider],
    added,
    updated,
    removed: removedIds.size,
    activeRemoved: false,
    removedIds,
  };
}

export async function syncSingleProvider(
  state: AppState,
  providerId: string
): Promise<{ nextState: AppState; result: SyncResult }> {
  const account = state.providers.find((p) => p.id === providerId);
  if (!account) {
    return {
      nextState: state,
      result: {
        providerId,
        ok: false,
        authenticated: false,
        added: 0,
        updated: 0,
        removed: 0,
        total: 0,
        error: 'Provider not found',
      },
    };
  }

  const adapter = getProviderAdapter(account.type);
  if (!adapter) {
    return {
      nextState: state,
      result: {
        providerId,
        ok: false,
        authenticated: false,
        added: 0,
        updated: 0,
        removed: 0,
        total: state.proxies.filter((p) => p.providerId === providerId).length,
        error: `Unsupported provider type: ${String(account.type)}`,
      },
    };
  }
  const fetched = await adapter.fetchProxies(account);
  const now = new Date().toISOString();

  // If unauthenticated or API error, preserve existing proxies instead of wiping on transient network glitch,
  // unless explicitly unauthenticated for proxy-cheap (logged out).
  if (fetched.error && fetched.proxies.length === 0) {
    const updatedProviders = state.providers.map((p) =>
      p.id === providerId
        ? {
            ...p,
            authenticated: fetched.authenticated,
            lastError: fetched.error,
          }
        : p
    );
    return {
      nextState: { ...state, providers: updatedProviders },
      result: {
        providerId,
        ok: false,
        authenticated: fetched.authenticated,
        added: 0,
        updated: 0,
        removed: 0,
        total: state.proxies.filter((p) => p.providerId === providerId).length,
        error: fetched.error,
      },
    };
  }

  const merged = mergeProviderProxies(state.proxies, providerId, fetched.proxies);
  const updatedProviders = state.providers.map((p) =>
    p.id === providerId
      ? {
          ...p,
          authenticated: fetched.authenticated,
          lastSyncedAt: now,
          lastError: undefined,
          proxyCount: fetched.proxies.length,
        }
      : p
  );

  // If active proxy or fallback/override was removed, cleanly disconnect/reset so user isn't stuck on a dead proxy
  let nextActive = state.active;
  if (nextActive.mode === 'proxy' && nextActive.proxyId && merged.removedIds.has(nextActive.proxyId)) {
    nextActive = { ...nextActive, mode: 'direct', proxyId: undefined };
  }
  if (nextActive.autoSwitchFallbackId && merged.removedIds.has(nextActive.autoSwitchFallbackId)) {
    nextActive = { ...nextActive, autoSwitchFallbackId: 'direct' };
  }

  let nextSettings = state.settings;
  if (
    nextSettings.incognitoOverride !== 'inherit' &&
    nextSettings.incognitoOverride !== 'direct' &&
    merged.removedIds.has(nextSettings.incognitoOverride)
  ) {
    nextSettings = { ...nextSettings, incognitoOverride: 'inherit' };
  }

  let nextLastActive = state.lastActive;
  if (
    nextLastActive?.mode === 'proxy' &&
    nextLastActive.proxyId &&
    merged.removedIds.has(nextLastActive.proxyId)
  ) {
    nextLastActive = undefined;
  } else if (
    nextLastActive?.autoSwitchFallbackId &&
    merged.removedIds.has(nextLastActive.autoSwitchFallbackId)
  ) {
    nextLastActive = { ...nextLastActive, autoSwitchFallbackId: 'direct' };
  }

  const cleanedProxies =
    merged.removedIds.size > 0
      ? merged.proxies.map((p) =>
          p.failoverProxyId && merged.removedIds.has(p.failoverProxyId)
            ? { ...p, failoverProxyId: undefined }
            : p
        )
      : merged.proxies;

  return {
    nextState: {
      ...state,
      proxies: cleanedProxies,
      providers: updatedProviders,
      active: nextActive,
      lastActive: nextLastActive,
      settings: nextSettings,
    },
    result: {
      providerId,
      ok: true,
      authenticated: fetched.authenticated,
      added: merged.added,
      updated: merged.updated,
      removed: merged.removed,
      total: fetched.proxies.length,
    },
  };
}
