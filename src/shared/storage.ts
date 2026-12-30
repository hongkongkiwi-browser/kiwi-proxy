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
    ruleSubscriptions: Array.isArray(saved.ruleSubscriptions) ? saved.ruleSubscriptions : [],
    providers,
    active: {
      mode: saved.active?.mode ?? 'direct',
      proxyId: saved.active?.proxyId,
      pacId: saved.active?.pacId,
      autoSwitchFallbackId: saved.active?.autoSwitchFallbackId ?? 'direct',
    },
    lastActive: saved.lastActive
      ? {
          mode: saved.lastActive.mode,
          proxyId: saved.lastActive.proxyId,
          pacId: saved.lastActive.pacId,
          autoSwitchFallbackId: saved.lastActive.autoSwitchFallbackId ?? 'direct',
        }
      : undefined,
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
    ruleSubscriptions: state.ruleSubscriptions.map(({ token: _t, parsed: _p, ...rest }) => rest),
    providers: state.providers.map(({ token: _omit, ...rest }) => rest),
    settings: state.settings,
  };
}

function isHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function sanitizeImportedProxy(raw: unknown, now: string): ProxyProfile | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const host = String(obj.host ?? '').trim().replace(/^\[|\]$/g, '');
  const port = Number(obj.port);
  if (!host || /\s/.test(host) || !Number.isInteger(port) || port <= 0 || port > 65535) return null;
  const protoRaw = String(obj.protocol ?? 'http').toLowerCase();
  const protocol =
    protoRaw === 'https' || protoRaw === 'socks4' || protoRaw === 'socks5' || protoRaw === 'quic'
      ? protoRaw
      : 'http';
  const sourceRaw = String(obj.source ?? 'manual');
  const source =
    sourceRaw === 'proxy-cheap' || sourceRaw === 'subscription' ? sourceRaw : 'manual';
  return {
    id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : generateId('proxy'),
    name: typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : `${host}:${port}`,
    protocol,
    host,
    port,
    username: typeof obj.username === 'string' && obj.username ? obj.username : undefined,
    password: typeof obj.password === 'string' ? obj.password : undefined,
    countryCode:
      typeof obj.countryCode === 'string' && obj.countryCode.trim()
        ? obj.countryCode.trim().toUpperCase()
        : undefined,
    proxyType: typeof obj.proxyType === 'string' ? obj.proxyType : undefined,
    color: typeof obj.color === 'string' ? obj.color : undefined,
    note: typeof obj.note === 'string' && obj.note.trim() ? obj.note.trim() : undefined,
    favorite: Boolean(obj.favorite),
    failoverProxyId:
      typeof obj.failoverProxyId === 'string' && obj.failoverProxyId.trim()
        ? obj.failoverProxyId.trim()
        : undefined,
    source,
    providerId: typeof obj.providerId === 'string' ? obj.providerId : undefined,
    externalId: typeof obj.externalId === 'string' ? obj.externalId : undefined,
    expiresAt: typeof obj.expiresAt === 'string' ? obj.expiresAt : undefined,
    createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : now,
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : now,
  };
}

/**
 * Supports both native KiwiProxy backups and Proxy-Cheap JSON backups.
 */
export function parseBackupJson(jsonText: string, current: AppState): AppState {
  const parsedRaw = JSON.parse(jsonText) as unknown;
  if (!parsedRaw || typeof parsedRaw !== 'object' || Array.isArray(parsedRaw)) {
    throw new Error('Invalid backup JSON: expected an object');
  }
  const parsed = parsedRaw as Record<string, unknown>;
  const now = new Date().toISOString();

  if (parsed.format === 'kiwi-proxy-backup') {
    const payload = parsed as unknown as BackupPayload;
    const providerProxies = current.proxies.filter((p) => p.source !== 'manual');
    const seenIds = new Set(providerProxies.map((p) => p.id));
    const importedManual: ProxyProfile[] = [];
    if (Array.isArray(payload.proxies)) {
      for (const item of payload.proxies) {
        const clean = sanitizeImportedProxy(item, now);
        if (!clean || clean.source !== 'manual') continue;
        if (seenIds.has(clean.id)) {
          clean.id = generateId('proxy');
        }
        seenIds.add(clean.id);
        importedManual.push(clean);
      }
    }
    const validMatchTypes = new Set(['wildcard', 'domain', 'exact', 'regex']);
    const seenProvIds = new Set<string>();
    const rawProviders =
      Array.isArray(payload.providers) && payload.providers.length > 0
        ? payload.providers
            .filter(
              (p) =>
                p &&
                typeof p.id === 'string' &&
                p.id.trim().length > 0 &&
                !seenProvIds.has(p.id) &&
                typeof p.name === 'string' &&
                (p.type === 'proxy-cheap' ||
                  (p.type === 'subscription' &&
                    typeof p.subscriptionUrl === 'string' &&
                    isHttpUrl(p.subscriptionUrl.trim())))
            )
            .map((p) => {
              seenProvIds.add(p.id);
              const trimmedUrl =
                p.type === 'subscription' && typeof p.subscriptionUrl === 'string'
                  ? p.subscriptionUrl.trim()
                  : undefined;
              const existing = current.providers.find((e) => e.id === p.id);
              const canReuseToken =
                Boolean(existing) &&
                existing!.type === p.type &&
                (p.type !== 'subscription' || existing!.subscriptionUrl === trimmedUrl);
              return {
                ...p,
                name: p.name.trim() || p.name,
                ...(p.type === 'subscription' ? { subscriptionUrl: trimmedUrl } : {}),
                enabled: typeof p.enabled === 'boolean' ? p.enabled : true,
                autoSyncMinutes: Math.max(5, Math.floor(Number(p.autoSyncMinutes)) || 15),
                token: canReuseToken ? existing?.token : undefined,
              };
            })
        : [];
    const mergedProviders = rawProviders.length > 0 ? rawProviders : current.providers;

    const nextProxies = [...providerProxies, ...importedManual];
    const seenPacIds = new Set<string>();
    const nextPacScripts = Array.isArray(payload.pacScripts)
      ? payload.pacScripts
          .filter(
            (p) =>
              p &&
              typeof p.id === 'string' &&
              p.id.trim().length > 0 &&
              typeof p.name === 'string' &&
              (p.mode === 'inline' ||
                (p.mode === 'url' && typeof p.url === 'string' && isHttpUrl(p.url.trim())))
          )
          .map((p) => {
            const id = seenPacIds.has(p.id) ? generateId('pac') : p.id;
            seenPacIds.add(id);
            return {
              ...p,
              id,
              code: typeof p.code === 'string' ? p.code : '',
              url: p.mode === 'url' && typeof p.url === 'string' ? p.url.trim() : undefined,
              updatedAt: typeof p.updatedAt === 'string' ? p.updatedAt : now,
            };
          })
      : current.pacScripts;
    const seenRuleIds = new Set<string>();
    const nextRules = Array.isArray(payload.autoSwitchRules)
      ? payload.autoSwitchRules
          .filter(
            (r) =>
              r &&
              typeof r.id === 'string' &&
              r.id.trim().length > 0 &&
              typeof r.pattern === 'string' &&
              r.pattern.trim().length > 0 &&
              validMatchTypes.has(r.matchType) &&
              typeof r.targetId === 'string'
          )
          .map((r) => {
            const id = seenRuleIds.has(r.id) ? generateId('rule') : r.id;
            seenRuleIds.add(id);
            return {
              ...r,
              id,
              enabled: typeof r.enabled === 'boolean' ? r.enabled : true,
              pattern: r.pattern.trim(),
            };
          })
      : current.autoSwitchRules;
    const proxyIds = new Set(nextProxies.map((p) => p.id));
    for (const p of nextProxies) {
      if (p.failoverProxyId && (p.failoverProxyId === p.id || !proxyIds.has(p.failoverProxyId))) {
        p.failoverProxyId = undefined;
      }
    }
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

    const rawSettings = (payload.settings ?? {}) as Partial<AppState['settings']>;
    const nextSettings = {
      ...DEFAULT_SETTINGS,
      ...current.settings,
      ...rawSettings,
      proxyScope:
        rawSettings.proxyScope === 'regular_only' || rawSettings.proxyScope === 'regular'
          ? rawSettings.proxyScope
          : current.settings.proxyScope,
      webrtcProtection:
        typeof rawSettings.webrtcProtection === 'boolean'
          ? rawSettings.webrtcProtection
          : current.settings.webrtcProtection,
      showBadge:
        typeof rawSettings.showBadge === 'boolean'
          ? rawSettings.showBadge
          : current.settings.showBadge,
      autoSyncEnabled:
        typeof rawSettings.autoSyncEnabled === 'boolean'
          ? rawSettings.autoSyncEnabled
          : current.settings.autoSyncEnabled,
      bypassList: Array.isArray(rawSettings.bypassList)
        ? rawSettings.bypassList.map((s) => String(s).trim()).filter(Boolean)
        : current.settings.bypassList,
    };
    if (
      nextSettings.incognitoOverride &&
      nextSettings.incognitoOverride !== 'inherit' &&
      nextSettings.incognitoOverride !== 'direct' &&
      !proxyIds.has(nextSettings.incognitoOverride)
    ) {
      nextSettings.incognitoOverride = 'inherit';
    }

    let nextLastActive = current.lastActive;
    if (
      nextLastActive &&
      ((nextLastActive.mode === 'proxy' &&
        (!nextLastActive.proxyId || !proxyIds.has(nextLastActive.proxyId))) ||
        (nextLastActive.mode === 'pac' &&
          (!nextLastActive.pacId || !pacIds.has(nextLastActive.pacId))))
    ) {
      nextLastActive = undefined;
    } else if (
      nextLastActive?.autoSwitchFallbackId &&
      nextLastActive.autoSwitchFallbackId !== 'direct' &&
      !proxyIds.has(nextLastActive.autoSwitchFallbackId)
    ) {
      nextLastActive = { ...nextLastActive, autoSwitchFallbackId: 'direct' };
    }

    const seenRuleSubIds = new Set<string>();
    const validSubFormats = new Set(['auto', 'autoproxy', 'domains']);
    const nextRuleSubscriptions = Array.isArray(payload.ruleSubscriptions)
      ? payload.ruleSubscriptions
          .filter(
            (s) =>
              s &&
              typeof s.id === 'string' &&
              s.id.trim().length > 0 &&
              typeof s.name === 'string' &&
              typeof s.url === 'string' &&
              isHttpUrl(s.url.trim()) &&
              typeof s.targetId === 'string'
          )
          .map((s) => {
            const id = seenRuleSubIds.has(s.id) ? generateId('rsub') : s.id;
            seenRuleSubIds.add(id);
            const url = s.url.trim();
            const format = validSubFormats.has(s.format) ? s.format : ('auto' as const);
            const existing = current.ruleSubscriptions.find((e) => e.id === id);
            const canReuseCache =
              Boolean(existing) && existing!.url === url && existing!.format === format;
            return {
              ...s,
              id,
              name: s.name.trim() || url,
              url,
              format,
              enabled: typeof s.enabled === 'boolean' ? s.enabled : true,
              autoSyncMinutes: Math.max(15, Math.floor(Number(s.autoSyncMinutes)) || 360),
              ruleCount: canReuseCache ? (existing?.ruleCount ?? 0) : 0,
              parsed: canReuseCache ? existing?.parsed : undefined,
              lastSyncedAt: canReuseCache ? existing?.lastSyncedAt : undefined,
              lastError: canReuseCache ? existing?.lastError : undefined,
              token: existing && existing.url === url ? existing.token : undefined,
            };
          })
      : current.ruleSubscriptions;

    return {
      ...current,
      proxies: nextProxies,
      pacScripts: nextPacScripts,
      autoSwitchRules: nextRules,
      ruleSubscriptions: nextRuleSubscriptions,
      providers: mergedProviders,
      active: nextActive,
      lastActive: nextLastActive,
      settings: nextSettings,
    };
  }

  // Fallback: detect Proxy-Cheap backup shape ({ manualProxies / proxies, bypassList, pacScripts, autoSwitchRules })
  if (
    !Array.isArray(parsed.manualProxies) &&
    !Array.isArray(parsed.proxies) &&
    !Array.isArray(parsed.bypassList)
  ) {
    throw new Error('Unrecognized backup format');
  }
  const importedProxies: ProxyProfile[] = [];
  const rawList = (parsed.manualProxies ?? parsed.proxies) as unknown;
  if (Array.isArray(rawList)) {
    const existingKeys = new Set(
      current.proxies.map(
        (p) => `${p.protocol}:${p.host.toLowerCase()}:${p.port}:${p.username ?? ''}`
      )
    );
    for (const item of rawList) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const host = String(obj.host ?? obj.ip ?? '')
        .trim()
        .replace(/^\[|\]$/g, '');
      const port = Number(obj.port);
      if (!host || /\s/.test(host) || !Number.isInteger(port) || port <= 0 || port > 65535) continue;
      const protoRaw = String(obj.protocol ?? 'http').toLowerCase();
      const protocol =
        protoRaw === 'https' || protoRaw === 'socks4' || protoRaw === 'socks5' || protoRaw === 'quic'
          ? protoRaw
          : 'http';
      const username = obj.username ? String(obj.username) : undefined;
      const dedupeKey = `${protocol}:${host.toLowerCase()}:${port}:${username ?? ''}`;
      if (existingKeys.has(dedupeKey)) continue;
      existingKeys.add(dedupeKey);
      importedProxies.push({
        id: generateId('proxy'),
        name: String(obj.title ?? obj.name ?? `${host}:${port}`),
        protocol,
        host,
        port,
        username,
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
