import { PROXY_CHEAP_COOKIE_NAME } from '../providers/proxyCheap';
import { syncSingleProvider } from '../providers/index';
import { buildBackupPayload, loadState, parseBackupJson, saveState } from '../shared/storage';
import type { AppState, IpCheckResult, RuntimeMessage, SyncResult } from '../shared/types';
import { registerAuthListener } from './auth';
import { applyProxyState } from './proxy';

const SYNC_ALARM_NAME = 'kiwi-proxy-auto-sync';

let cachedState: AppState | null = null;
let statePromise: Promise<AppState> | null = null;
let stateQueue: Promise<unknown> = Promise.resolve();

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
    statePromise = loadState().then((s) => {
      cachedState = s;
      statePromise = null;
      return s;
    });
  }
  return statePromise;
}

async function commitState(next: AppState, reapplyProxy = false): Promise<AppState> {
  cachedState = next;
  await saveState(next);
  if (reapplyProxy) {
    await applyProxyState(next);
  }
  return next;
}

async function scheduleSyncAlarm(state: AppState): Promise<void> {
  await chrome.alarms.clear(SYNC_ALARM_NAME);
  if (!state.settings.autoSyncEnabled) return;
  const enabledProviders = state.providers.filter((p) => p.enabled && p.autoSyncMinutes > 0);
  if (enabledProviders.length === 0) return;
  const minMinutes = Math.max(5, Math.min(...enabledProviders.map((p) => p.autoSyncMinutes)));
  chrome.alarms.create(SYNC_ALARM_NAME, { periodInMinutes: minMinutes });
}

async function syncAllProviders(): Promise<SyncResult[]> {
  return withStateLock(async () => {
    let state = await getState();
    const results: SyncResult[] = [];
    for (const provider of state.providers) {
      if (!provider.enabled) continue;
      const { nextState, result } = await syncSingleProvider(state, provider.id);
      state = nextState;
      results.push(result);
    }
    await commitState(state, true);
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

// 1. Register onAuthRequired SYNCHRONOUSLY at top level (MV3 requirement + Incognito-safe)
registerAuthListener(getState);

// 2. Startup & Install hooks
chrome.runtime.onInstalled.addListener(() => {
  void (async () => {
    const state = await getState();
    await applyProxyState(state);
    await scheduleSyncAlarm(state);
    await syncAllProviders();
  })();
});

chrome.runtime.onStartup.addListener(() => {
  void (async () => {
    const state = await getState();
    await applyProxyState(state);
    await scheduleSyncAlarm(state);
    await syncAllProviders();
  })();
});

// 3. Periodic auto-sync alarm
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === SYNC_ALARM_NAME) {
    void syncAllProviders();
  }
});

// 4. Auto-detect Proxy-Cheap login/logout via cookie changes
chrome.cookies.onChanged.addListener((changeInfo) => {
  const { cookie, removed, cause } = changeInfo;
  // Ignore the transient removal event that precedes an overwrite
  if (removed && cause === 'overwrite') return;
  if (
    cookie.name === PROXY_CHEAP_COOKIE_NAME &&
    cookie.domain.includes('proxy-cheap.com')
  ) {
    void withStateLock(async () => {
      const state = await getState();
      const pcProvider = state.providers.find((p) => p.type === 'proxy-cheap' && p.enabled);
      if (!pcProvider) return;
      const { nextState } = await syncSingleProvider(state, pcProvider.id);
      await commitState(nextState, true);
    });
  }
});

// 5. Message router for Popup & Options UI
chrome.runtime.onMessage.addListener((msg: RuntimeMessage, _sender, sendResponse) => {
  void (async () => {
    try {
      if (msg.type === 'GET_STATE') {
        const state = await getState();
        sendResponse({ ok: true, state });
        return;
      }

      if (msg.type === 'CHECK_IP') {
        const ipResult = await checkCurrentIp();
        sendResponse({ ok: ipResult.ok, ipResult });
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
            const next = await commitState({ ...state, active: msg.active }, true);
            sendResponse({ ok: true, state: next });
            return;
          }

          case 'SAVE_PROXY': {
            const exists = state.proxies.some((p) => p.id === msg.proxy.id);
            const proxies = exists
              ? state.proxies.map((p) => (p.id === msg.proxy.id ? msg.proxy : p))
              : [...state.proxies, msg.proxy];
            const shouldReapply =
              state.active.mode === 'auto-switch' ||
              (state.active.mode === 'proxy' && state.active.proxyId === msg.proxy.id) ||
              state.settings.incognitoOverride === msg.proxy.id;
            const next = await commitState({ ...state, proxies }, shouldReapply);
            sendResponse({ ok: true, state: next });
            return;
          }

          case 'DELETE_PROXY': {
            const proxies = state.proxies.filter((p) => p.id !== msg.id);
            const wasActive = state.active.mode === 'proxy' && state.active.proxyId === msg.id;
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
            const next = await commitState(
              { ...state, proxies, active, settings },
              wasActive || wasIncOverride || state.active.mode === 'auto-switch'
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
            const next = await commitState(
              { ...state, proxies: [...state.proxies, ...msg.proxies] },
              false
            );
            sendResponse({ ok: true, state: next });
            return;
          }

          case 'SAVE_PAC': {
            const exists = state.pacScripts.some((p) => p.id === msg.pac.id);
            const pacScripts = exists
              ? state.pacScripts.map((p) => (p.id === msg.pac.id ? msg.pac : p))
              : [...state.pacScripts, msg.pac];
            const shouldReapply = state.active.mode === 'pac' && state.active.pacId === msg.pac.id;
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
            const next = await commitState({ ...state, pacScripts, active }, wasActive);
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
            const next = await commitState(
              { ...state, autoSwitchRules: [msg.rule, ...state.autoSwitchRules] },
              state.active.mode === 'auto-switch'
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
            const clean = msg.host.trim();
            if (!clean || state.settings.bypassList.includes(clean)) {
              sendResponse({ ok: true, state });
              return;
            }
            const next = await commitState(
              {
                ...state,
                settings: {
                  ...state.settings,
                  bypassList: [...state.settings.bypassList, clean],
                },
              },
              true
            );
            sendResponse({ ok: true, state: next });
            return;
          }

          case 'REMOVE_BYPASS_HOST': {
            const next = await commitState(
              {
                ...state,
                settings: {
                  ...state.settings,
                  bypassList: state.settings.bypassList.filter((h) => h !== msg.host),
                },
              },
              true
            );
            sendResponse({ ok: true, state: next });
            return;
          }

          case 'SAVE_PROVIDER': {
            const exists = state.providers.some((p) => p.id === msg.provider.id);
            const providers = exists
              ? state.providers.map((p) => (p.id === msg.provider.id ? msg.provider : p))
              : [...state.providers, msg.provider];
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
            const proxies = state.proxies.filter((p) => p.providerId !== msg.id);
            const wasActive =
              state.active.mode === 'proxy' &&
              Boolean(state.active.proxyId && removedIds.has(state.active.proxyId));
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
            const next = await commitState({ ...state, providers, proxies, active, settings }, true);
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

          case 'IMPORT_BACKUP': {
            const merged = parseBackupJson(msg.json, state);
            const next = await commitState(merged, true);
            await scheduleSyncAlarm(next);
            sendResponse({ ok: true, state: next });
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
