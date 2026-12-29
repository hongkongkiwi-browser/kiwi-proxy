import {
  DEFAULT_PROXY_CHEAP_PROVIDER,
  DEFAULT_SETTINGS,
  DEFAULT_STATE,
  generateId,
} from './defaults';
import type { AppState, BackupPayload, ProxyProfile } from './types';

export const STORAGE_KEY = 'kiwi_proxy_state_v1';

export async function loadState(): Promise<AppState> {
  const raw = await chrome.storage.local.get(STORAGE_KEY);
  const saved = raw[STORAGE_KEY] as Partial<AppState> | undefined;
  if (!saved) {
    return structuredClone(DEFAULT_STATE);
  }

  const providers = Array.isArray(saved.providers) && saved.providers.length > 0
    ? saved.providers
    : [structuredClone(DEFAULT_PROXY_CHEAP_PROVIDER)];

  return {
    proxies: Array.isArray(saved.proxies) ? saved.proxies : [],
    pacScripts: Array.isArray(saved.pacScripts) ? saved.pacScripts : [],
    autoSwitchRules: Array.isArray(saved.autoSwitchRules) ? saved.autoSwitchRules : [],
    providers,
    active: {
      mode: saved.active?.mode ?? 'direct',
      proxyId: saved.active?.proxyId,
      pacId: saved.active?.pacId,
      autoSwitchFallbackId: saved.active?.autoSwitchFallbackId ?? 'direct',
    },
    settings: {
      ...DEFAULT_SETTINGS,
      ...(saved.settings ?? {}),
      bypassList: Array.isArray(saved.settings?.bypassList)
        ? saved.settings.bypassList
        : [...DEFAULT_SETTINGS.bypassList],
    },
  };
}

export async function saveState(state: AppState): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEY]: state });
}

export function buildBackupPayload(state: AppState): BackupPayload {
  return {
    format: 'kiwi-proxy-backup',
    version: 1,
    exportedAt: new Date().toISOString(),
    proxies: state.proxies.filter((p) => p.source === 'manual'),
    pacScripts: state.pacScripts,
    autoSwitchRules: state.autoSwitchRules,
    providers: state.providers.map(({ token: _omit, ...rest }) => rest),
    settings: state.settings,
  };
}

/**
 * Supports both native KiwiProxy backups and Proxy-Cheap JSON backups.
 */
export function parseBackupJson(jsonText: string, current: AppState): AppState {
  const parsed = JSON.parse(jsonText) as Record<string, unknown>;
  const now = new Date().toISOString();

  if (parsed.format === 'kiwi-proxy-backup') {
    const payload = parsed as unknown as BackupPayload;
    const importedManual = Array.isArray(payload.proxies) ? payload.proxies : [];
    const providerProxies = current.proxies.filter((p) => p.source !== 'manual');
    const mergedProviders = Array.isArray(payload.providers) && payload.providers.length > 0
      ? payload.providers.map((p) => {
          const existing = current.providers.find((e) => e.id === p.id);
          return { ...p, token: existing?.token };
        })
      : current.providers;

    const nextProxies = [...providerProxies, ...importedManual];
    const nextPacScripts = Array.isArray(payload.pacScripts) ? payload.pacScripts : current.pacScripts;
    const proxyIds = new Set(nextProxies.map((p) => p.id));
    const pacIds = new Set(nextPacScripts.map((p) => p.id));

    const nextActive = { ...current.active };
    if (nextActive.mode === 'proxy' && (!nextActive.proxyId || !proxyIds.has(nextActive.proxyId))) {
      nextActive.mode = 'direct';
      nextActive.proxyId = undefined;
    }
    if (nextActive.mode === 'pac' && (!nextActive.pacId || !pacIds.has(nextActive.pacId))) {
      nextActive.mode = 'direct';
      nextActive.pacId = undefined;
    }
    if (
      nextActive.autoSwitchFallbackId &&
      nextActive.autoSwitchFallbackId !== 'direct' &&
      !proxyIds.has(nextActive.autoSwitchFallbackId)
    ) {
      nextActive.autoSwitchFallbackId = 'direct';
    }

    const nextSettings = {
      ...current.settings,
      ...(payload.settings ?? {}),
    };
    if (
      nextSettings.incognitoOverride &&
      nextSettings.incognitoOverride !== 'inherit' &&
      nextSettings.incognitoOverride !== 'direct' &&
      !proxyIds.has(nextSettings.incognitoOverride)
    ) {
      nextSettings.incognitoOverride = 'inherit';
    }

    return {
      ...current,
      proxies: nextProxies,
      pacScripts: nextPacScripts,
      autoSwitchRules: Array.isArray(payload.autoSwitchRules)
        ? payload.autoSwitchRules
        : current.autoSwitchRules,
      providers: mergedProviders,
      active: nextActive,
      settings: nextSettings,
    };
  }

  // Fallback: detect Proxy-Cheap backup shape ({ manualProxies / proxies, bypassList, pacScripts, autoSwitchRules })
  const importedProxies: ProxyProfile[] = [];
  const rawList = (parsed.manualProxies ?? parsed.proxies) as unknown;
  if (Array.isArray(rawList)) {
    for (const item of rawList) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const host = String(obj.host ?? '').trim();
      const port = Number(obj.port);
      if (!host || !Number.isFinite(port) || port <= 0 || port > 65535) continue;
      const protoRaw = String(obj.protocol ?? 'http').toLowerCase();
      const protocol =
        protoRaw === 'https' || protoRaw === 'socks4' || protoRaw === 'socks5' || protoRaw === 'quic'
          ? protoRaw
          : 'http';
      importedProxies.push({
        id: generateId('proxy'),
        name: String(obj.title ?? obj.name ?? `${host}:${port}`),
        protocol,
        host,
        port,
        username: obj.username ? String(obj.username) : undefined,
        password: obj.password ? String(obj.password) : undefined,
        countryCode: obj.countryCode ? String(obj.countryCode).toUpperCase() : undefined,
        source: 'manual',
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  const bypassList = Array.isArray(parsed.bypassList)
    ? parsed.bypassList.map((s) => String(s).trim()).filter(Boolean)
    : current.settings.bypassList;

  return {
    ...current,
    proxies: [...current.proxies, ...importedProxies],
    settings: {
      ...current.settings,
      bypassList,
    },
  };
}
