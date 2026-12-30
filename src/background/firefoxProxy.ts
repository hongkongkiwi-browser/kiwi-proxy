import {
  getFirefoxBrowser,
  type FirefoxProxyInfo,
  type FirefoxProxyRequestDetails,
} from '../shared/browser';
import { evaluateAutoSwitchUrl, matchesBypassEntry } from '../shared/pac';
import type { AppState, ProxyProfile } from '../shared/types';

export function buildFirefoxProxyInfo(proxy: ProxyProfile): FirefoxProxyInfo {
  const host = proxy.host.replace(/^\[|\]$/g, '');
  let type: FirefoxProxyInfo['type'];
  switch (proxy.protocol) {
    case 'https':
    case 'quic':
      type = 'https';
      break;
    case 'socks4':
      type = 'socks4';
      break;
    case 'socks5':
      type = 'socks';
      break;
    case 'http':
    default:
      type = 'http';
      break;
  }

  const info: FirefoxProxyInfo = {
    type,
    host,
    port: Number(proxy.port),
  };

  if (type === 'socks') {
    info.proxyDNS = true;
    if (proxy.username) {
      info.username = proxy.username;
      info.password = proxy.password ?? '';
    }
  } else if (type === 'socks4') {
    info.proxyDNS = true;
  }

  return info;
}

export function buildFirefoxProxyChain(
  proxy: ProxyProfile,
  allProxies: ProxyProfile[],
): FirefoxProxyInfo | FirefoxProxyInfo[] {
  const primary = buildFirefoxProxyInfo(proxy);
  if (proxy.failoverProxyId && proxy.failoverProxyId !== proxy.id) {
    const failover = allProxies.find((p) => p.id === proxy.failoverProxyId);
    if (failover) {
      return [primary, buildFirefoxProxyInfo(failover)];
    }
  }
  return primary;
}

function isHostBypassed(host: string, bypassList: string[]): boolean {
  if (!host) return true;
  if (!host.includes('.') && !host.includes(':')) return true;
  for (const entry of bypassList) {
    if (matchesBypassEntry(host, entry)) return true;
  }
  return false;
}

/**
 * Pure, deterministic Firefox `browser.proxy.onRequest` resolver.
 * Returns `undefined` for URL-based PAC scripts so Firefox falls through to `browser.proxy.settings`.
 */
export function resolveFirefoxProxyRequest(
  details: FirefoxProxyRequestDetails,
  state: AppState,
  bypassedTabIds?: ReadonlySet<number>,
): FirefoxProxyInfo | FirefoxProxyInfo[] | undefined {
  if (typeof details.tabId === 'number' && details.tabId >= 0 && bypassedTabIds?.has(details.tabId)) {
    return { type: 'direct' };
  }

  let host = '';
  try {
    host = new URL(details.url).hostname.toLowerCase();
  } catch {
    return { type: 'direct' };
  }

  const isIncognito = Boolean(details.incognito);

  // 1. Explicit Incognito override or regular_only scope
  if (isIncognito) {
    const override = state.settings.incognitoOverride;
    if (override === 'direct') {
      return { type: 'direct' };
    }
    if (override !== 'inherit') {
      const overrideProxy = state.proxies.find((p) => p.id === override);
      if (!overrideProxy) return { type: 'direct' };
      if (isHostBypassed(host, state.settings.bypassList)) return { type: 'direct' };
      return buildFirefoxProxyChain(overrideProxy, state.proxies);
    }
    if (state.settings.proxyScope === 'regular_only') {
      return { type: 'direct' };
    }
  }

  // 2. Active connection mode
  const { active, proxies, pacScripts, autoSwitchRules, ruleSubscriptions, settings } = state;

  if (active.mode === 'direct') {
    return { type: 'direct' };
  }

  if (active.mode === 'proxy' && active.proxyId) {
    const proxy = proxies.find((p) => p.id === active.proxyId);
    if (!proxy) return { type: 'direct' };
    if (isHostBypassed(host, settings.bypassList)) return { type: 'direct' };
    return buildFirefoxProxyChain(proxy, proxies);
  }

  if (active.mode === 'auto-switch') {
    const res = evaluateAutoSwitchUrl(
      details.url,
      autoSwitchRules,
      proxies,
      settings.bypassList,
      active.autoSwitchFallbackId || 'direct',
      ruleSubscriptions,
    );
    if (!res || res.targetId === 'direct') {
      return { type: 'direct' };
    }
    const targetProxy = proxies.find((p) => p.id === res.targetId);
    if (!targetProxy) return { type: 'direct' };
    return buildFirefoxProxyChain(targetProxy, proxies);
  }

  if (active.mode === 'pac' && active.pacId) {
    const pac = pacScripts.find((p) => p.id === active.pacId);
    if (pac && pac.mode === 'url' && pac.url?.trim()) {
      // Delegate to browser.proxy.settings autoConfigUrl
      return undefined;
    }
    // Firefox does not support inline PAC strings natively
    return { type: 'direct' };
  }

  return { type: 'direct' };
}

export function registerFirefoxProxyListener(
  getState: () => Promise<AppState>,
  getBypassedTabIds?: () => Promise<ReadonlySet<number>> | ReadonlySet<number>,
): void {
  const ff = getFirefoxBrowser();
  if (!ff?.proxy?.onRequest?.addListener) return;

  ff.proxy.onRequest.addListener(
    async (details) => {
      try {
        const [state, bypassedTabIds] = await Promise.all([
          getState(),
          getBypassedTabIds ? Promise.resolve(getBypassedTabIds()) : Promise.resolve(undefined),
        ]);
        return resolveFirefoxProxyRequest(details, state, bypassedTabIds);
      } catch (err) {
        console.warn('[KiwiProxy] Firefox proxy.onRequest error:', err);
        return { type: 'direct' };
      }
    },
    { urls: ['<all_urls>'] },
  );
}
