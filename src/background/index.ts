import {
  findMatchingCookieProviders,
  syncSingleProvider,
  validateProviderAccount,
} from '../providers/index';
import { fetchRuleSubscription } from '../providers/ruleSubscription';
import { getFirefoxBrowser, isDefaultCookieStore, isFirefoxProxyApi } from '../shared/browser';
import { generateId } from '../shared/defaults';
import { extractHostname, getWildcardDomain } from '../shared/parsers';
import { buildBackupPayload, loadState, parseBackupJson, saveState } from '../shared/storage';
import type {
  AppState,
  IpCheckResult,
  ProxyErrorInfo,
  ProxyTestResult,
  RuleSubscriptionSyncResult,
  RuntimeMessage,
  SyncResult,
} from '../shared/types';
import { registerAuthListener } from './auth';
import { registerFirefoxProxyListener } from './firefoxProxy';
import { applyProxyState, getProxyControlStatus } from './proxy';

const SYNC_ALARM_NAME = 'kiwi-proxy-auto-sync';
const BYPASSED_TABS_SESSION_KEY = 'kiwi_proxy_bypassed_tabs';
const MENU_PROXY_DOMAIN = 'kiwi-proxy-domain';
const MENU_BYPASS_DOMAIN = 'kiwi-bypass-domain';
const MENU_BYPASS_SITE = 'kiwi-bypass-site';
const MENU_TOGGLE_PROXY = 'kiwi-toggle-proxy';

let cachedState: AppState | null = null;
let statePromise: Promise<AppState> | null = null;
let stateQueue: Promise<unknown> = Promise.resolve();
let lastProxyError: ProxyErrorInfo | null = null;
let bypassedTabs = new Map<number, string>();
let bypassedTabsLoaded = false;
let bypassedTabsLoadPromise: Promise<void> | null = null;

async function ensureBypassedTabsLoaded(): Promise<void> {
  if (bypassedTabsLoaded) return;
  if (!bypassedTabsLoadPromise) {
    bypassedTabsLoadPromise = (async () => {
      try {
        const session = chrome.storage?.session;
        if (session) {
          const raw = await session.get(BYPASSED_TABS_SESSION_KEY);
          const stored = raw[BYPASSED_TABS_SESSION_KEY] as Record<string, string> | undefined;
          if (stored && typeof stored === 'object') {
            for (const [k, v] of Object.entries(stored)) {
              const id = Number(k);
              if (Number.isInteger(id) && id >= 0) {
                bypassedTabs.set(id, typeof v === 'string' ? v : '');
              }
            }
          }
        }
        // Prune any tabs that were closed while the service worker was asleep
        if (bypassedTabs.size > 0 && chrome.tabs?.query) {
          const openTabs = await chrome.tabs.query({});
          const openIds = new Set(
            openTabs.map((t) => t.id).filter((id): id is number => typeof id === 'number')
          );
          let pruned = false;
          for (const tabId of Array.from(bypassedTabs.keys())) {
            if (!openIds.has(tabId)) {
              bypassedTabs.delete(tabId);
              pruned = true;
            }
          }
          if (pruned) {
            await persistBypassedTabs();
          }
        }
      } catch {
        // Ignore session storage errors in unsupported environments
      } finally {
        bypassedTabsLoaded = true;
        bypassedTabsLoadPromise = null;
      }
    })();
  }
  return bypassedTabsLoadPromise;
}

async function persistBypassedTabs(): Promise<void> {
  try {
    const session = chrome.storage?.session;
    if (!session) return;
    const obj: Record<string, string> = {};
    for (const [id, host] of bypassedTabs.entries()) {
      obj[String(id)] = host;
    }
    await session.set({ [BYPASSED_TABS_SESSION_KEY]: obj });
  } catch {
    // Ignore session storage errors
  }
}

function getTemporaryBypassHosts(): string[] {
  if (isFirefoxProxyApi()) return [];
  const hosts: string[] = [];
  for (const host of bypassedTabs.values()) {
    if (host) hosts.push(host);
  }
  return hosts;
}

function getBypassedTabIds(): number[] {
  return Array.from(bypassedTabs.keys());
}

function withStateLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = stateQueue.then(fn, fn);
  stateQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

async function getState(): Promise<AppState> {
  if (cachedState) return cachedState;
  if (!statePromise) {
    statePromise = loadState()
      .then((s) => {
        cachedState = s;
        return s;
      })
      .finally(() => {
        statePromise = null;
      });
  }
  return statePromise;
}

async function commitState(next: AppState, reapplyProxy = false): Promise<AppState> {
  cachedState = next;
  await saveState(next);
  if (reapplyProxy) {
    await ensureBypassedTabsLoaded();
    lastProxyError = null;
    await applyProxyState(next, getTemporaryBypassHosts());
  }
  return next;
}

async function scheduleSyncAlarm(state: AppState): Promise<void> {
  if (!chrome.alarms) return;
  await chrome.alarms.clear(SYNC_ALARM_NAME);
  if (!state.settings.autoSyncEnabled) return;
  const intervals: number[] = [];
  for (const p of state.providers) {
    if (p.enabled && p.autoSyncMinutes > 0) intervals.push(p.autoSyncMinutes);
  }
  for (const s of state.ruleSubscriptions) {
    if (s.enabled && s.autoSyncMinutes > 0) intervals.push(s.autoSyncMinutes);
  }
  if (intervals.length === 0) return;
  const minMinutes = Math.max(5, Math.min(...intervals));
  chrome.alarms.create(SYNC_ALARM_NAME, { periodInMinutes: minMinutes });
}

async function syncSingleRuleSubscription(
  state: AppState,
  subscriptionId: string
): Promise<{ nextState: AppState; result: RuleSubscriptionSyncResult }> {
  const sub = state.ruleSubscriptions.find((s) => s.id === subscriptionId);
  if (!sub) {
    return {
      nextState: state,
      result: { subscriptionId, ok: false, ruleCount: 0, error: 'Rule subscription not found' },
    };
  }
  const fetched = await fetchRuleSubscription(sub);
  const now = new Date().toISOString();
  const nextSubs = state.ruleSubscriptions.map((s) =>
    s.id === subscriptionId
      ? {
          ...s,
          lastSyncedAt: fetched.ok ? now : s.lastSyncedAt,
          lastError: fetched.ok ? undefined : fetched.error,
          ruleCount: fetched.ok ? fetched.ruleCount : s.ruleCount,
          parsed: fetched.ok && fetched.parsed ? fetched.parsed : s.parsed,
        }
      : s
  );
  return {
    nextState: { ...state, ruleSubscriptions: nextSubs },
    result: {
      subscriptionId,
      ok: fetched.ok,
      ruleCount: fetched.ok ? fetched.ruleCount : sub.ruleCount,
      error: fetched.error,
    },
  };
}

async function syncAllRuleSubscriptions(onlyDue = false): Promise<RuleSubscriptionSyncResult[]> {
  return withStateLock(async () => {
    let state = await getState();
    const results: RuleSubscriptionSyncResult[] = [];
    const now = Date.now();
    for (const sub of state.ruleSubscriptions) {
      if (!sub.enabled) continue;
      if (onlyDue && sub.lastSyncedAt && sub.parsed) {
        const elapsedMs = now - Date.parse(sub.lastSyncedAt);
        const intervalMs = Math.max(15, sub.autoSyncMinutes || 360) * 60_000;
        if (Number.isFinite(elapsedMs) && elapsedMs < intervalMs - 30_000) {
          continue;
        }
      }
      const { nextState, result } = await syncSingleRuleSubscription(state, sub.id);
      state = nextState;
      results.push(result);
    }
    if (results.length > 0) {
      await commitState(state, state.active.mode === 'auto-switch');
    }
    return results;
  });
}

async function syncAllProviders(onlyDue = false): Promise<SyncResult[]> {
  return withStateLock(async () => {
    let state = await getState();
    const results: SyncResult[] = [];
    const now = Date.now();
    for (const provider of state.providers) {
      if (!provider.enabled) continue;
      if (onlyDue && provider.lastSyncedAt) {
        const elapsedMs = now - Date.parse(provider.lastSyncedAt);
        const intervalMs = Math.max(5, provider.autoSyncMinutes || 15) * 60_000;
        // Allow 30s clock/alarm jitter so alarms fire reliably on schedule
        if (Number.isFinite(elapsedMs) && elapsedMs < intervalMs - 30_000) {
          continue;
        }
      }
      const { nextState, result } = await syncSingleProvider(state, provider.id);
      state = nextState;
      results.push(result);
    }
    if (results.length > 0) {
      await commitState(state, true);
    }
    return results;
  });
}

async function checkCurrentIp(): Promise<IpCheckResult> {
  const start = Date.now();
  try {
    const resp = await fetch('https://ipwho.is/', {
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
    if (resp.ok) {
      const data = (await resp.json()) as {
        success?: boolean;
        ip?: string;
        country?: string;
        country_code?: string;
        connection?: { isp?: string };
      };
      if (data.ip) {
        return {
          ok: true,
          ip: data.ip,
          country: data.country,
          countryCode: data.country_code,
          isp: data.connection?.isp,
          latencyMs: Date.now() - start,
        };
      }
    }
  } catch {
    // Fallback to ipify
  }

  const fallbackStart = Date.now();
  try {
    const resp = await fetch('https://api.ipify.org?format=json', {
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = (await resp.json()) as { ip?: string };
    return {
      ok: true,
      ip: data.ip,
      latencyMs: Date.now() - fallbackStart,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function testSingleProxy(proxyId: string): Promise<ProxyTestResult> {
  return withStateLock(async () => {
    const state = await getState();
    const proxy = state.proxies.find((p) => p.id === proxyId);
    if (!proxy) {
      return { proxyId, ok: false, error: 'Proxy not found' };
    }

    const alreadyActive = state.active.mode === 'proxy' && state.active.proxyId === proxyId;
    if (alreadyActive) {
      const res = await checkCurrentIp();
      return {
        proxyId,
        ok: res.ok,
        latencyMs: res.latencyMs,
        ip: res.ip,
        countryCode: res.countryCode,
        error: res.error,
      };
    }

    const prevCached = cachedState;
    const prevProxyError = lastProxyError;
    const probeState: AppState = {
      ...state,
      active: {
        ...state.active,
        mode: 'proxy',
        proxyId,
        pacId: undefined,
      },
      settings: {
        ...state.settings,
        bypassList: [],
      },
    };
    try {
      // Update in-memory cache so Firefox `proxy.onRequest` and `onAuthRequired` see the probe proxy
      cachedState = probeState;
      await applyProxyState(probeState);
      const res = await checkCurrentIp();
      return {
        proxyId,
        ok: res.ok,
        latencyMs: res.latencyMs,
        ip: res.ip,
        countryCode: res.countryCode,
        error: res.error,
      };
    } catch (err) {
      return {
        proxyId,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      cachedState = prevCached ?? state;
      await ensureBypassedTabsLoaded();
      await applyProxyState(cachedState, getTemporaryBypassHosts());
      lastProxyError = prevProxyError;
    }
  });
}

// 1. Register onAuthRequired & Firefox proxy.onRequest SYNCHRONOUSLY at top level
registerAuthListener(getState);
registerFirefoxProxyListener(getState, async () => {
  await ensureBypassedTabsLoaded();
  return new Set(bypassedTabs.keys());
});

// 1b. Monitor Chromium & Firefox proxy / PAC errors so users get immediate diagnostics
if (chrome.proxy?.onProxyError) {
  chrome.proxy.onProxyError.addListener((details) => {
    lastProxyError = {
      error: details.error || 'Proxy error',
      details: details.details || undefined,
      fatal: Boolean(details.fatal),
      timestamp: new Date().toISOString(),
    };
    console.warn('[KiwiProxy] Proxy error:', details);
  });
}
const ffBrowser = getFirefoxBrowser();
if (ffBrowser?.proxy?.onError?.addListener) {
  ffBrowser.proxy.onError.addListener((err) => {
    const errObj = err as { message?: string; name?: string } | undefined;
    lastProxyError = {
      error: errObj?.message || errObj?.name || 'Firefox proxy error',
      fatal: false,
      timestamp: new Date().toISOString(),
    };
    console.warn('[KiwiProxy] Firefox proxy error:', err);
  });
}

// 2. Startup & Install hooks + SmartProxy-style Context Menus
async function addBypassEntry(state: AppState, pattern: string): Promise<AppState> {
  const entry = pattern.trim();
  const { bypassList } = state.settings;
  if (!entry || bypassList.some((h) => h.toLowerCase() === entry.toLowerCase())) return state;
  return commitState({
    ...state,
    settings: { ...state.settings, bypassList: [...bypassList, entry] },
  }, true);
}

function setupContextMenus(): void {
  if (!chrome.contextMenus) return;
  const ignoreLastError = () => {
    void chrome.runtime.lastError;
  };
  try {
    chrome.contextMenus.removeAll(() => {
      void chrome.runtime.lastError;
      chrome.contextMenus.create(
        {
          id: MENU_PROXY_DOMAIN,
          title: 'KiwiProxy: Always proxy this domain (Auto-Switch)',
          contexts: ['page', 'frame', 'link'],
        },
        ignoreLastError
      );
      chrome.contextMenus.create(
        {
          id: MENU_BYPASS_DOMAIN,
          title: 'KiwiProxy: Bypass this host only',
          contexts: ['page', 'frame', 'link'],
        },
        ignoreLastError
      );
      chrome.contextMenus.create(
        {
          id: MENU_BYPASS_SITE,
          title: 'KiwiProxy: Bypass domain and all subdomains',
          contexts: ['page', 'frame', 'link'],
        },
        ignoreLastError
      );
      chrome.contextMenus.create(
        {
          id: MENU_TOGGLE_PROXY,
          title: 'KiwiProxy: Toggle Proxy On / Off',
          contexts: ['page', 'action'],
        },
        ignoreLastError
      );
    });
  } catch (err) {
    console.warn('[KiwiProxy] Context menu setup skipped:', err);
  }
}

if (chrome.contextMenus?.onClicked) {
  chrome.contextMenus.onClicked.addListener((info, tab) => {
    void withStateLock(async () => {
      const state = await getState();
      if (info.menuItemId === MENU_TOGGLE_PROXY) {
        const toggled = toggleLastActiveState(state);
        if (toggled !== state) {
          await commitState(toggled, true);
        }
        return;
      }

      const rawUrl = info.linkUrl || info.frameUrl || info.pageUrl || tab?.url || '';
      const host = extractHostname(rawUrl);
      if (!host) return;

      if (info.menuItemId === MENU_BYPASS_DOMAIN || info.menuItemId === MENU_BYPASS_SITE) {
        const entry = info.menuItemId === MENU_BYPASS_SITE ? getWildcardDomain(host) : host;
        if (entry) await addBypassEntry(state, entry);
        return;
      }

      if (info.menuItemId === MENU_PROXY_DOMAIN) {
        const targetProxyId =
          (state.active.mode === 'proxy' && state.active.proxyId) ||
          (state.lastActive?.mode === 'proxy' && state.lastActive.proxyId) ||
          state.proxies.find((p) => p.favorite)?.id ||
          state.proxies[0]?.id;
        if (!targetProxyId) return;

        const matchingRule = state.autoSwitchRules.find(
          (r) =>
            r.matchType === 'domain' &&
            r.pattern.toLowerCase() === host.toLowerCase() &&
            r.targetId === targetProxyId
        );
        const nextRules = matchingRule
          ? state.autoSwitchRules.map((r) =>
              r.id === matchingRule.id ? { ...r, enabled: true } : r
            )
          : [
              {
                id: generateId('rule'),
                enabled: true,
                matchType: 'domain' as const,
                pattern: host,
                targetId: targetProxyId,
              },
              ...state.autoSwitchRules,
            ];
        const nextActive = {
          ...state.active,
          mode: 'auto-switch' as const,
          proxyId: undefined,
          pacId: undefined,
        };
        // Remove the domain from bypassList if present so the new proxy rule takes effect
        const nextBypass = state.settings.bypassList.filter(
          (h) => h.toLowerCase() !== host.toLowerCase()
        );
        await commitState(
          {
            ...state,
            autoSwitchRules: nextRules,
            settings: { ...state.settings, bypassList: nextBypass },
            active: nextActive,
            lastActive: nextActive,
          },
          true
        );
      }
    });
  });
}

async function initializeExtension(): Promise<void> {
  setupContextMenus();
  await ensureBypassedTabsLoaded();
  let shouldAutoSync = false;
  await withStateLock(async () => {
    const state = await getState();
    shouldAutoSync = state.settings.autoSyncEnabled;
    await applyProxyState(state, getTemporaryBypassHosts());
    await scheduleSyncAlarm(state);
  });
  if (shouldAutoSync) {
    await syncAllProviders(false);
    await syncAllRuleSubscriptions(true);
  }
}

// 2b. Track bypassed tabs across navigations and tab close
if (chrome.tabs?.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => {
    void withStateLock(async () => {
      await ensureBypassedTabsLoaded();
      if (!bypassedTabs.has(tabId)) return;
      const hadHost = Boolean(bypassedTabs.get(tabId));
      bypassedTabs.delete(tabId);
      await persistBypassedTabs();
      if (hadHost && !isFirefoxProxyApi()) {
        const state = await getState();
        await applyProxyState(state, getTemporaryBypassHosts());
      }
    });
  });
}

if (chrome.tabs?.onUpdated) {
  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (!changeInfo.url) return;
    void withStateLock(async () => {
      await ensureBypassedTabsLoaded();
      if (!bypassedTabs.has(tabId)) return;
      const nextHost = extractHostname(changeInfo.url) ?? '';
      if (bypassedTabs.get(tabId) === nextHost) return;
      bypassedTabs.set(tabId, nextHost);
      await persistBypassedTabs();
      if (!isFirefoxProxyApi()) {
        const state = await getState();
        await applyProxyState(state, getTemporaryBypassHosts());
      }
    });
  });
}

chrome.runtime.onInstalled.addListener(() => {
  void initializeExtension();
});

chrome.runtime.onStartup.addListener(() => {
  void initializeExtension();
});

// 3. Periodic auto-sync alarm (only sync providers & rule lists whose interval has elapsed)
if (chrome.alarms?.onAlarm) {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === SYNC_ALARM_NAME) {
      void syncAllProviders(true);
      void syncAllRuleSubscriptions(true);
    }
  });
}

// 4. Auto-detect cookie-based provider login/logout via cookie changes (default cookie store only)
if (chrome.cookies?.onChanged) {
  chrome.cookies.onChanged.addListener((changeInfo) => {
    const { cookie, removed, cause } = changeInfo;
    // Ignore the transient removal event that precedes an overwrite
    if (removed && cause === 'overwrite') return;
    // Ignore Incognito/Private/Container cookie stores so private browsing does not clobber normal auth
    if (!isDefaultCookieStore(cookie.storeId)) return;

    void withStateLock(async () => {
      const state = await getState();
      const matchingProviders = findMatchingCookieProviders(cookie, state.providers);
      if (matchingProviders.length === 0) return;
      let nextState = state;
      for (const provider of matchingProviders) {
        const synced = await syncSingleProvider(nextState, provider.id);
        nextState = synced.nextState;
      }
      await commitState(nextState, true);
    });
  });
}

function toggleLastActiveState(state: AppState): AppState {
  if (state.active.mode !== 'direct') {
    return {
      ...state,
      lastActive: state.active,
      active: {
        ...state.active,
        mode: 'direct',
        proxyId: undefined,
        pacId: undefined,
      },
    };
  }
  // Reconnect to lastActive if still valid
  const last = state.lastActive;
  if (last && last.mode !== 'direct') {
    if (last.mode === 'proxy' && last.proxyId && state.proxies.some((p) => p.id === last.proxyId)) {
      return { ...state, active: last };
    }
    if (last.mode === 'pac' && last.pacId && state.pacScripts.some((p) => p.id === last.pacId)) {
      return { ...state, active: last };
    }
    if (last.mode === 'auto-switch') {
      return { ...state, active: last };
    }
  }
  // Fallback: connect to first favorite proxy, or first available proxy
  const fallbackProxy = state.proxies.find((p) => p.favorite) ?? state.proxies[0];
  if (fallbackProxy) {
    const nextActive = {
      ...state.active,
      mode: 'proxy' as const,
      proxyId: fallbackProxy.id,
      pacId: undefined,
    };
    return { ...state, active: nextActive, lastActive: nextActive };
  }
  return state;
}

// 4b. Keyboard shortcuts (Alt+Shift+P toggle, Alt+Shift+R rotate)
if (chrome.commands?.onCommand) {
  chrome.commands.onCommand.addListener((command) => {
    if (command === 'toggle-proxy') {
      void withStateLock(async () => {
        const state = await getState();
        const toggled = toggleLastActiveState(state);
        if (toggled !== state) {
          await commitState(toggled, true);
        }
      });
    } else if (command === 'rotate-proxy') {
      void withStateLock(async () => {
        const state = await getState();
        if (state.proxies.length === 0) return;
        const currentIdx =
          state.active.mode === 'proxy' && state.active.proxyId
            ? state.proxies.findIndex((p) => p.id === state.active.proxyId)
            : -1;
        const nextProxy = state.proxies[(currentIdx + 1) % state.proxies.length];
        const nextActive = {
          ...state.active,
          mode: 'proxy' as const,
          proxyId: nextProxy.id,
          pacId: undefined,
        };
        await commitState({ ...state, active: nextActive, lastActive: nextActive }, true);
      });
    }
  });
}

// 5. Message router for Popup & Options UI
chrome.runtime.onMessage.addListener((msg: RuntimeMessage, _sender, sendResponse) => {
  void (async () => {
    try {
      if (msg.type === 'GET_STATE') {
        const [state, controlStatus] = await Promise.all([
          getState(),
          getProxyControlStatus(),
          ensureBypassedTabsLoaded(),
        ]);
        sendResponse({
          ok: true,
          state,
          controlStatus,
          lastProxyError,
          bypassedTabIds: getBypassedTabIds(),
        });
        return;
      }

      if (msg.type === 'CLEAR_PROXY_ERROR') {
        lastProxyError = null;
        sendResponse({ ok: true, lastProxyError: null });
        return;
      }

      if (msg.type === 'SYNC_ALL_RULE_SUBSCRIPTIONS') {
        const ruleSubscriptionResults = await syncAllRuleSubscriptions(false);
        const latest = await getState();
        sendResponse({ ok: true, state: latest, ruleSubscriptionResults });
        return;
      }

      if (msg.type === 'CHECK_IP') {
        const ipResult = await checkCurrentIp();
        sendResponse({ ok: ipResult.ok, ipResult });
        return;
      }

      if (msg.type === 'TEST_PROXY') {
        const proxyTestResult = await testSingleProxy(msg.id);
        sendResponse({ ok: proxyTestResult.ok, proxyTestResult, error: proxyTestResult.error });
        return;
      }

      if (msg.type === 'SYNC_ALL_PROVIDERS') {
        const results = await syncAllProviders();
        const latest = await getState();
        sendResponse({ ok: true, state: latest, results });
        return;
      }

      if (msg.type === 'EXPORT_BACKUP') {
        const state = await getState();
        const backup = buildBackupPayload(state);
        sendResponse({ ok: true, json: JSON.stringify(backup, null, 2) });
        return;
      }

      await withStateLock(async () => {
        const state = await getState();

        switch (msg.type) {
          case 'SET_ACTIVE': {
            const lastActive =
              msg.active.mode !== 'direct'
                ? msg.active
                : state.active.mode !== 'direct'
                  ? state.active
                  : state.lastActive;
            const next = await commitState({ ...state, active: msg.active, lastActive }, true);
            sendResponse({ ok: true, state: next });
            return;
          }

          case 'TOGGLE_LAST_ACTIVE': {
            const toggled = toggleLastActiveState(state);
            const next = toggled !== state ? await commitState(toggled, true) : state;
            sendResponse({ ok: true, state: next });
            return;
          }

          case 'ROTATE_PROXY': {
            const pool =
              Array.isArray(msg.candidateIds) && msg.candidateIds.length > 0
                ? msg.candidateIds
                    .map((id) => state.proxies.find((p) => p.id === id))
                    .filter((p): p is NonNullable<typeof p> => Boolean(p))
                : state.proxies;
            if (pool.length === 0) {
              sendResponse({ ok: false, state, error: 'No proxies available to rotate' });
              return;
            }
            const currentIdx =
              state.active.mode === 'proxy' && state.active.proxyId
                ? pool.findIndex((p) => p.id === state.active.proxyId)
                : -1;
            const nextProxy = pool[(currentIdx + 1) % pool.length];
            const nextActive = {
              ...state.active,
              mode: 'proxy' as const,
              proxyId: nextProxy.id,
              pacId: undefined,
            };
            const next = await commitState(
              { ...state, active: nextActive, lastActive: nextActive },
              true
            );
            sendResponse({ ok: true, state: next });
            return;
          }

          case 'SAVE_PROXY': {
            const cleanHost = msg.proxy.host?.trim().replace(/^\[|\]$/g, '');
            const portNum = Number(msg.proxy.port);
            if (
              !cleanHost ||
              /\s/.test(cleanHost) ||
              !Number.isInteger(portNum) ||
              portNum <= 0 ||
              portNum > 65535
            ) {
              sendResponse({ ok: false, state, error: 'Invalid proxy host or port' });
              return;
            }
            const failoverProxyId =
              msg.proxy.failoverProxyId &&
              msg.proxy.failoverProxyId !== msg.proxy.id &&
              state.proxies.some((p) => p.id === msg.proxy.failoverProxyId)
                ? msg.proxy.failoverProxyId
                : undefined;
            const sanitizedProxy = {
              ...msg.proxy,
              host: cleanHost,
              port: portNum,
              failoverProxyId,
            };
            const exists = state.proxies.some((p) => p.id === sanitizedProxy.id);
            const proxies = exists
              ? state.proxies.map((p) => (p.id === sanitizedProxy.id ? sanitizedProxy : p))
              : [...state.proxies, sanitizedProxy];
            const shouldReapply =
              state.active.mode === 'auto-switch' ||
              (state.active.mode === 'proxy' &&
                (state.active.proxyId === sanitizedProxy.id ||
                  proxies.find((p) => p.id === state.active.proxyId)?.failoverProxyId ===
                    sanitizedProxy.id)) ||
              state.settings.incognitoOverride === sanitizedProxy.id ||
              (state.settings.incognitoOverride !== 'inherit' &&
                state.settings.incognitoOverride !== 'direct' &&
                proxies.find((p) => p.id === state.settings.incognitoOverride)?.failoverProxyId ===
                  sanitizedProxy.id);
            const next = await commitState({ ...state, proxies }, shouldReapply);
            sendResponse({ ok: true, state: next });
            return;
          }

          case 'DELETE_PROXY': {
            const proxies = state.proxies
              .filter((p) => p.id !== msg.id)
              .map((p) =>
                p.failoverProxyId === msg.id ? { ...p, failoverProxyId: undefined } : p
              );
            const wasActive = state.active.mode === 'proxy' && state.active.proxyId === msg.id;
            const wasFailoverOfActive =
              (state.active.mode === 'proxy' &&
                state.proxies.find((p) => p.id === state.active.proxyId)?.failoverProxyId ===
                  msg.id) ||
              (state.settings.incognitoOverride !== 'inherit' &&
                state.settings.incognitoOverride !== 'direct' &&
                state.proxies.find((p) => p.id === state.settings.incognitoOverride)
                  ?.failoverProxyId === msg.id);
            const wasFallback = state.active.autoSwitchFallbackId === msg.id;
            const wasIncOverride = state.settings.incognitoOverride === msg.id;
            const active = {
              ...state.active,
              ...(wasActive ? { mode: 'direct' as const, proxyId: undefined } : {}),
              ...(wasFallback ? { autoSwitchFallbackId: 'direct' } : {}),
            };
            const settings = wasIncOverride
              ? { ...state.settings, incognitoOverride: 'inherit' }
              : state.settings;
            let lastActive = state.lastActive;
            if (lastActive?.mode === 'proxy' && lastActive.proxyId === msg.id) {
              lastActive = undefined;
            } else if (lastActive?.autoSwitchFallbackId === msg.id) {
              lastActive = { ...lastActive, autoSwitchFallbackId: 'direct' };
            }
            const next = await commitState(
              { ...state, proxies, active, lastActive, settings },
              wasActive || wasFailoverOfActive || wasIncOverride || state.active.mode === 'auto-switch'
            );
            sendResponse({ ok: true, state: next });
            return;
          }

          case 'TOGGLE_FAVORITE': {
            const proxies = state.proxies.map((p) =>
              p.id === msg.id ? { ...p, favorite: !p.favorite } : p
            );
            const next = await commitState({ ...state, proxies }, false);
            sendResponse({ ok: true, state: next });
            return;
          }

          case 'IMPORT_PROXIES': {
            const existingKeys = new Set(
              state.proxies.map(
                (p) => `${p.protocol}:${p.host.toLowerCase()}:${p.port}:${p.username ?? ''}`
              )
            );
            const uniqueNew = [];
            let skippedDuplicates = 0;
            for (const p of msg.proxies) {
              const cleanHost = p.host.trim().replace(/^\[|\]$/g, '');
              const portNum = Number(p.port);
              if (!cleanHost || /\s/.test(cleanHost) || !Number.isInteger(portNum) || portNum <= 0 || portNum > 65535) {
                continue;
              }
              const key = `${p.protocol}:${cleanHost.toLowerCase()}:${portNum}:${p.username ?? ''}`;
              if (existingKeys.has(key)) {
                skippedDuplicates += 1;
                continue;
              }
              existingKeys.add(key);
              uniqueNew.push({ ...p, host: cleanHost, port: portNum });
            }
            const next =
              uniqueNew.length > 0
                ? await commitState(
                    { ...state, proxies: [...state.proxies, ...uniqueNew] },
                    false
                  )
                : state;
            sendResponse({
              ok: true,
              state: next,
              importedCount: uniqueNew.length,
              skippedDuplicates,
            });
            return;
          }

          case 'SAVE_PAC': {
            if (msg.pac.mode === 'url') {
              const rawUrl = msg.pac.url?.trim() ?? '';
              try {
                const parsed = new URL(rawUrl);
                if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
                  sendResponse({ ok: false, state, error: 'PAC URL must start with http:// or https://' });
                  return;
                }
              } catch {
                sendResponse({ ok: false, state, error: 'Invalid PAC URL' });
                return;
              }
            }
            const sanitizedPac = {
              ...msg.pac,
              name: msg.pac.name.trim() || 'PAC Script',
              url: msg.pac.mode === 'url' ? msg.pac.url?.trim() : undefined,
            };
            const exists = state.pacScripts.some((p) => p.id === sanitizedPac.id);
            const pacScripts = exists
              ? state.pacScripts.map((p) => (p.id === sanitizedPac.id ? sanitizedPac : p))
              : [...state.pacScripts, sanitizedPac];
            const shouldReapply = state.active.mode === 'pac' && state.active.pacId === sanitizedPac.id;
            const next = await commitState({ ...state, pacScripts }, shouldReapply);
            sendResponse({ ok: true, state: next });
            return;
          }

          case 'DELETE_PAC': {
            const pacScripts = state.pacScripts.filter((p) => p.id !== msg.id);
            const wasActive = state.active.mode === 'pac' && state.active.pacId === msg.id;
            const active = wasActive
              ? { ...state.active, mode: 'direct' as const, pacId: undefined }
              : state.active;
            const lastActive =
              state.lastActive?.mode === 'pac' && state.lastActive.pacId === msg.id
                ? undefined
                : state.lastActive;
            const next = await commitState({ ...state, pacScripts, active, lastActive }, wasActive);
            sendResponse({ ok: true, state: next });
            return;
          }

          case 'SAVE_RULES': {
            const next = await commitState(
              { ...state, autoSwitchRules: msg.rules },
              state.active.mode === 'auto-switch'
            );
            sendResponse({ ok: true, state: next });
            return;
          }

          case 'ADD_RULE': {
            // If adding a domain rule targeting a proxy, remove any conflicting exact bypass entry
            const shouldClearBypass =
              msg.rule.matchType === 'domain' && msg.rule.targetId !== 'direct';
            const cleanPat = msg.rule.pattern.trim().toLowerCase().replace(/^\*\./, '').replace(/^\./, '');
            const nextBypass = shouldClearBypass
              ? state.settings.bypassList.filter((h) => h.toLowerCase() !== cleanPat)
              : state.settings.bypassList;
            const next = await commitState(
              {
                ...state,
                autoSwitchRules: [msg.rule, ...state.autoSwitchRules],
                settings: { ...state.settings, bypassList: nextBypass },
              },
              state.active.mode === 'auto-switch' || nextBypass.length !== state.settings.bypassList.length
            );
            sendResponse({ ok: true, state: next });
            return;
          }

          case 'SAVE_SETTINGS': {
            const next = await commitState(
              { ...state, settings: { ...state.settings, ...msg.settings } },
              true
            );
            await scheduleSyncAlarm(next);
            sendResponse({ ok: true, state: next });
            return;
          }

          case 'ADD_BYPASS_HOST': {
            const next = await addBypassEntry(state, msg.host);
            sendResponse({ ok: true, state: next });
            return;
          }

          case 'REMOVE_BYPASS_HOST': {
            const target = msg.host.trim().toLowerCase();
            const next = await commitState(
              {
                ...state,
                settings: {
                  ...state.settings,
                  bypassList: state.settings.bypassList.filter((h) => h.toLowerCase() !== target),
                },
              },
              true
            );
            sendResponse({ ok: true, state: next });
            return;
          }

          case 'TOGGLE_BYPASS_TAB': {
            await ensureBypassedTabsLoaded();
            if (!Number.isInteger(msg.tabId) || msg.tabId < 0) {
              sendResponse({ ok: false, state, bypassedTabIds: getBypassedTabIds(), error: 'Invalid tab ID' });
              return;
            }
            if (bypassedTabs.has(msg.tabId)) {
              bypassedTabs.delete(msg.tabId);
            } else {
              bypassedTabs.set(msg.tabId, (msg.host ?? '').trim());
            }
            await persistBypassedTabs();
            if (!isFirefoxProxyApi()) {
              lastProxyError = null;
              await applyProxyState(state, getTemporaryBypassHosts());
            }
            sendResponse({ ok: true, state, bypassedTabIds: getBypassedTabIds() });
            return;
          }

          case 'SAVE_PROVIDER': {
            const validationError = validateProviderAccount(msg.provider);
            if (validationError) {
              sendResponse({ ok: false, state, error: validationError });
              return;
            }
            const sanitizedProvider = {
              ...msg.provider,
              name: msg.provider.name.trim() || msg.provider.name,
              subscriptionUrl:
                msg.provider.type === 'subscription'
                  ? msg.provider.subscriptionUrl?.trim()
                  : msg.provider.subscriptionUrl,
              autoSyncMinutes: Math.max(5, Math.floor(Number(msg.provider.autoSyncMinutes)) || 15),
            };
            const exists = state.providers.some((p) => p.id === sanitizedProvider.id);
            const providers = exists
              ? state.providers.map((p) => (p.id === sanitizedProvider.id ? sanitizedProvider : p))
              : [...state.providers, sanitizedProvider];
            const next = await commitState({ ...state, providers }, false);
            await scheduleSyncAlarm(next);
            sendResponse({ ok: true, state: next });
            return;
          }

          case 'DELETE_PROVIDER': {
            const providers = state.providers.filter((p) => p.id !== msg.id);
            const removedIds = new Set(
              state.proxies.filter((p) => p.providerId === msg.id).map((p) => p.id)
            );
            const proxies = state.proxies
              .filter((p) => p.providerId !== msg.id)
              .map((p) =>
                p.failoverProxyId && removedIds.has(p.failoverProxyId)
                  ? { ...p, failoverProxyId: undefined }
                  : p
              );
            const wasActive =
              state.active.mode === 'proxy' &&
              Boolean(state.active.proxyId && removedIds.has(state.active.proxyId));
            const activeProxyFailover =
              state.active.mode === 'proxy'
                ? state.proxies.find((p) => p.id === state.active.proxyId)?.failoverProxyId
                : undefined;
            const incOverrideFailover =
              state.settings.incognitoOverride !== 'inherit' &&
              state.settings.incognitoOverride !== 'direct'
                ? state.proxies.find((p) => p.id === state.settings.incognitoOverride)
                    ?.failoverProxyId
                : undefined;
            const wasFailoverOfActive = Boolean(
              (activeProxyFailover && removedIds.has(activeProxyFailover)) ||
                (incOverrideFailover && removedIds.has(incOverrideFailover))
            );
            const wasFallback = Boolean(
              state.active.autoSwitchFallbackId && removedIds.has(state.active.autoSwitchFallbackId)
            );
            const wasIncOverride = removedIds.has(state.settings.incognitoOverride);
            const active = {
              ...state.active,
              ...(wasActive ? { mode: 'direct' as const, proxyId: undefined } : {}),
              ...(wasFallback ? { autoSwitchFallbackId: 'direct' } : {}),
            };
            const settings = wasIncOverride
              ? { ...state.settings, incognitoOverride: 'inherit' }
              : state.settings;
            let lastActive = state.lastActive;
            if (
              lastActive?.mode === 'proxy' &&
              lastActive.proxyId &&
              removedIds.has(lastActive.proxyId)
            ) {
              lastActive = undefined;
            } else if (
              lastActive?.autoSwitchFallbackId &&
              removedIds.has(lastActive.autoSwitchFallbackId)
            ) {
              lastActive = { ...lastActive, autoSwitchFallbackId: 'direct' };
            }
            const next = await commitState(
              { ...state, providers, proxies, active, lastActive, settings },
              wasActive ||
                wasFailoverOfActive ||
                wasFallback ||
                wasIncOverride ||
                state.active.mode === 'auto-switch'
            );
            await scheduleSyncAlarm(next);
            sendResponse({ ok: true, state: next });
            return;
          }

          case 'SYNC_PROVIDER': {
            const { nextState, result } = await syncSingleProvider(state, msg.id);
            const committed = await commitState(nextState, true);
            sendResponse({ ok: result.ok, state: committed, result });
            return;
          }

          case 'SAVE_RULE_SUBSCRIPTION': {
            const rawUrl = msg.subscription.url?.trim() ?? '';
            try {
              const parsed = new URL(rawUrl);
              if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
                sendResponse({
                  ok: false,
                  state,
                  error: 'Rule subscription URL must start with http:// or https://',
                });
                return;
              }
            } catch {
              sendResponse({ ok: false, state, error: 'Invalid rule subscription URL' });
              return;
            }
            const existingSub = state.ruleSubscriptions.find((s) => s.id === msg.subscription.id);
            const sourceChanged =
              Boolean(existingSub) &&
              (existingSub!.url !== rawUrl || existingSub!.format !== msg.subscription.format);
            const sanitizedSub = {
              ...msg.subscription,
              name: msg.subscription.name.trim() || rawUrl,
              url: rawUrl,
              autoSyncMinutes: Math.max(
                15,
                Math.floor(Number(msg.subscription.autoSyncMinutes)) || 360
              ),
              ...(sourceChanged
                ? { parsed: undefined, ruleCount: 0, lastSyncedAt: undefined, lastError: undefined }
                : {}),
            };
            const exists = state.ruleSubscriptions.some((s) => s.id === sanitizedSub.id);
            const ruleSubscriptions = exists
              ? state.ruleSubscriptions.map((s) => (s.id === sanitizedSub.id ? sanitizedSub : s))
              : [...state.ruleSubscriptions, sanitizedSub];
            const next = await commitState(
              { ...state, ruleSubscriptions },
              state.active.mode === 'auto-switch'
            );
            await scheduleSyncAlarm(next);
            sendResponse({ ok: true, state: next });
            return;
          }

          case 'DELETE_RULE_SUBSCRIPTION': {
            const ruleSubscriptions = state.ruleSubscriptions.filter((s) => s.id !== msg.id);
            const next = await commitState(
              { ...state, ruleSubscriptions },
              state.active.mode === 'auto-switch'
            );
            await scheduleSyncAlarm(next);
            sendResponse({ ok: true, state: next });
            return;
          }

          case 'SYNC_RULE_SUBSCRIPTION': {
            const { nextState, result } = await syncSingleRuleSubscription(state, msg.id);
            const committed = await commitState(nextState, state.active.mode === 'auto-switch');
            sendResponse({
              ok: result.ok,
              state: committed,
              ruleSubscriptionResult: result,
              error: result.error,
            });
            return;
          }

          case 'IMPORT_BACKUP': {
            const merged = parseBackupJson(msg.json, state);
            const next = await commitState(merged, true);
            await scheduleSyncAlarm(next);
            sendResponse({ ok: true, state: next });
            // Hydrate any newly restored enabled rule subscriptions that lack cached parsed rules
            if (next.ruleSubscriptions.some((s) => s.enabled && !s.parsed)) {
              void syncAllRuleSubscriptions(true);
            }
            return;
          }
        }
      });
    } catch (err) {
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  })();

  return true; // keep message channel open for async response
});
