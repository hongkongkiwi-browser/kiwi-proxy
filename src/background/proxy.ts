import {
  getFirefoxBrowser,
  hasBrowserProxyApi,
  isExtensionAllowedIncognito,
  isFirefoxProxyApi,
  sendSafariNativeMessage,
} from '../shared/browser';
import { compileAutoSwitchPac } from '../shared/pac';
import type { AppState, ProxyControlStatus, ProxyProfile } from '../shared/types';

function buildFixedServerConfig(
  proxy: ProxyProfile,
  bypassList: string[],
  allProxies: ProxyProfile[] = []
): chrome.proxy.ProxyConfig {
  // If a failover proxy is configured, emit a lightweight PAC script so Chromium
  // natively fails over (`PROXY primary; PROXY failover`) when the primary is unreachable.
  if (
    proxy.failoverProxyId &&
    proxy.failoverProxyId !== proxy.id &&
    allProxies.some((p) => p.id === proxy.failoverProxyId)
  ) {
    const pacCode = compileAutoSwitchPac([], allProxies, bypassList, proxy.id, []);
    return {
      mode: 'pac_script',
      pacScript: { data: pacCode, mandatory: false },
    };
  }

  // Expand `*.domain.tld` to also include apex `domain.tld` for Chromium fixed_servers
  const expandedBypass: string[] = [];
  const seen = new Set<string>();
  for (const raw of bypassList) {
    const entry = raw.trim();
    if (!entry) continue;
    const key = entry.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      expandedBypass.push(entry);
    }
    if (key.startsWith('*.') && !key.slice(2).includes('*')) {
      const apex = entry.slice(2).replace(/^\.+/, '');
      if (apex && !seen.has(apex.toLowerCase())) {
        seen.add(apex.toLowerCase());
        expandedBypass.push(apex);
      }
    }
  }

  return {
    mode: 'fixed_servers',
    rules: {
      singleProxy: {
        scheme: proxy.protocol,
        host: proxy.host,
        port: Number(proxy.port),
      },
      bypassList: expandedBypass,
    },
  };
}

export function mergeBypassLists(base: string[], extra: string[] = []): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const raw of [...base, ...extra]) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(trimmed);
  }
  return merged;
}

function buildPrimaryProxyConfig(
  state: AppState,
  effectiveBypassList: string[]
): {
  config: chrome.proxy.ProxyConfig | null;
  active: boolean;
  badgeText: string;
  badgeColor: string;
  title: string;
} {
  const { active, proxies, pacScripts, autoSwitchRules, ruleSubscriptions } = state;

  if (active.mode === 'proxy' && active.proxyId) {
    const proxy = proxies.find((p) => p.id === active.proxyId);
    if (proxy) {
      const badge = (proxy.countryCode || proxy.protocol.slice(0, 3)).toUpperCase();
      return {
        config: buildFixedServerConfig(proxy, effectiveBypassList, proxies),
        active: true,
        badgeText: badge,
        badgeColor: proxy.color || '#10b981',
        title: `KiwiProxy — ${proxy.name} (${proxy.protocol.toUpperCase()} ${proxy.host}:${proxy.port})`,
      };
    }
  }

  if (active.mode === 'pac' && active.pacId) {
    const pac = pacScripts.find((p) => p.id === active.pacId);
    if (pac && pac.mode === 'inline' && isFirefoxProxyApi()) {
      return {
        config: null,
        active: false,
        badgeText: '',
        badgeColor: '#64748b',
        title: 'KiwiProxy — Inline PAC unsupported on Firefox (use PAC URL or Auto-Switch)',
      };
    }
    if (pac && (pac.mode === 'url' ? Boolean(pac.url?.trim()) : Boolean(pac.code?.trim()))) {
      const pacScript: chrome.proxy.PacScript =
        pac.mode === 'url'
          ? { url: pac.url!.trim(), mandatory: false }
          : { data: pac.code ?? '', mandatory: false };
      return {
        config: { mode: 'pac_script', pacScript },
        active: true,
        badgeText: 'PAC',
        badgeColor: pac.color || '#8b5cf6',
        title: `KiwiProxy — PAC: ${pac.name}`,
      };
    }
  }

  if (active.mode === 'auto-switch') {
    const pacCode = compileAutoSwitchPac(
      autoSwitchRules,
      proxies,
      effectiveBypassList,
      active.autoSwitchFallbackId || 'direct',
      ruleSubscriptions
    );
    const activeSubCount = ruleSubscriptions.filter((s) => s.enabled && s.ruleCount > 0).length;
    const subSuffix = activeSubCount > 0 ? ` + ${activeSubCount} list${activeSubCount === 1 ? '' : 's'}` : '';
    return {
      config: { mode: 'pac_script', pacScript: { data: pacCode, mandatory: false } },
      active: true,
      badgeText: 'AUTO',
      badgeColor: '#3b82f6',
      title: `KiwiProxy — Auto-Switch (${autoSwitchRules.filter((r) => r.enabled).length} rules${subSuffix})`,
    };
  }

  return {
    config: null,
    active: false,
    badgeText: '',
    badgeColor: '#64748b',
    title: 'KiwiProxy — Direct (Disconnected)',
  };
}

async function applyWebRtcPolicy(protect: boolean): Promise<void> {
  try {
    const ff = getFirefoxBrowser();
    const policy =
      ff?.privacy?.network?.webRTCIPHandlingPolicy ??
      chrome.privacy?.network?.webRTCIPHandlingPolicy;
    if (!policy) return;
    await policy.set({
      value: protect ? 'disable_non_proxied_udp' : 'default',
    });
  } catch (err) {
    console.warn('[KiwiProxy] WebRTC policy update skipped:', err);
  }
}

async function updateActionUi(
  active: boolean,
  badgeText: string,
  badgeColor: string,
  title: string,
  showBadge: boolean
): Promise<void> {
  try {
    const suffix = active ? '' : '-inactive';
    await chrome.action.setIcon({
      path: {
        16: `icons/icon16${suffix}.png`,
        32: `icons/icon32${suffix}.png`,
        48: `icons/icon48${suffix}.png`,
        128: `icons/icon128${suffix}.png`,
      },
    });
    await chrome.action.setTitle({ title });
    await chrome.action.setBadgeText({ text: showBadge && active ? badgeText : '' });
    if (showBadge && active) {
      await chrome.action.setBadgeBackgroundColor({ color: badgeColor });
    }
  } catch (err) {
    console.warn('[KiwiProxy] Action UI update error:', err);
  }
}

export async function applyProxyState(
  state: AppState,
  extraBypassHosts: string[] = []
): Promise<void> {
  const effectiveBypassList = mergeBypassLists(state.settings.bypassList, extraBypassHosts);
  const primary = buildPrimaryProxyConfig(state, effectiveBypassList);
  const incognitoAllowed = await isExtensionAllowedIncognito();
  const rawOverride = state.settings.incognitoOverride || 'inherit';
  const overrideProxy =
    rawOverride !== 'inherit' && rawOverride !== 'direct'
      ? state.proxies.find((p) => p.id === rawOverride)
      : undefined;
  const override =
    rawOverride === 'inherit' || rawOverride === 'direct' || overrideProxy ? rawOverride : 'inherit';

  if (!hasBrowserProxyApi()) {
    // Safari WebExtensions do not expose browser.proxy / chrome.proxy.
    // Forward desired routing state to the native Swift SafariWebExtensionHandler
    // so a future NetworkExtension (NEAppProxyProvider / NETunnelProviderManager) can apply it.
    await sendSafariNativeMessage({
      action: 'syncProxyState',
      active: state.active,
      proxy:
        state.active.mode === 'proxy' && state.active.proxyId
          ? state.proxies.find((p) => p.id === state.active.proxyId) ?? null
          : null,
      pacScript: primary.config?.mode === 'pac_script' ? primary.config.pacScript ?? null : null,
      bypassList: effectiveBypassList,
    });
  } else if (isFirefoxProxyApi()) {
    // Firefox routes all requests dynamically via `browser.proxy.onRequest`.
    // Only URL-based PAC scripts use `browser.proxy.settings` (`autoConfigUrl`).
    const ff = getFirefoxBrowser();
    const activePac =
      state.active.mode === 'pac' && state.active.pacId
        ? state.pacScripts.find((p) => p.id === state.active.pacId)
        : undefined;
    try {
      if (activePac && activePac.mode === 'url' && activePac.url?.trim()) {
        await ff?.proxy?.settings?.set({
          value: {
            proxyType: 'autoConfig',
            autoConfigUrl: activePac.url.trim(),
          },
        });
      } else {
        await ff?.proxy?.settings?.clear({});
      }
    } catch (err) {
      console.warn('[KiwiProxy] Firefox proxy.settings update skipped:', err);
    }
  } else {
    const clearScope = async (scope: chrome.types.ChromeSettingScope): Promise<void> => {
      try {
        await chrome.proxy.settings.clear({ scope });
      } catch {
        // ignore unsupported/unavailable scope errors
      }
    };

    // Set active target scope before clearing unused scopes so switching proxies or scopes
    // never creates a transient unproxied window.
    if (primary.config) {
      const useRegularOnly =
        state.settings.proxyScope === 'regular_only' ||
        (incognitoAllowed && override !== 'inherit');
      const targetScope: chrome.types.ChromeSettingScope = useRegularOnly ? 'regular_only' : 'regular';
      const unusedScope: chrome.types.ChromeSettingScope = useRegularOnly ? 'regular' : 'regular_only';
      await chrome.proxy.settings.set({
        value: primary.config,
        scope: targetScope,
      });
      await clearScope(unusedScope);
    } else {
      await clearScope('regular');
      await clearScope('regular_only');
    }

    // Apply explicit Incognito override if configured and extension has Incognito access
    if (incognitoAllowed && override !== 'inherit') {
      if (override === 'direct') {
        await chrome.proxy.settings.set({
          value: { mode: 'direct' },
          scope: 'incognito_persistent',
        });
      } else if (overrideProxy) {
        await chrome.proxy.settings.set({
          value: buildFixedServerConfig(overrideProxy, effectiveBypassList, state.proxies),
          scope: 'incognito_persistent',
        });
      }
    } else if (incognitoAllowed) {
      await clearScope('incognito_persistent');
    }
  }

  const hasActiveProxy = primary.active || (incognitoAllowed && Boolean(overrideProxy));
  const title =
    !primary.active && incognitoAllowed && overrideProxy
      ? `KiwiProxy — Direct (Incognito: ${overrideProxy.name})`
      : overrideProxy && incognitoAllowed
        ? `${primary.title} (Incognito: ${overrideProxy.name})`
        : primary.title;
  const badgeText = primary.active
    ? primary.badgeText
    : incognitoAllowed && overrideProxy
      ? 'INC'
      : '';
  const badgeColor = primary.active
    ? primary.badgeColor
    : incognitoAllowed && overrideProxy
      ? overrideProxy.color || '#8b5cf6'
      : primary.badgeColor;

  await applyWebRtcPolicy(hasActiveProxy && state.settings.webrtcProtection);
  await updateActionUi(
    hasActiveProxy,
    badgeText,
    badgeColor,
    title,
    state.settings.showBadge
  );
}

export async function getProxyControlStatus(): Promise<ProxyControlStatus> {
  if (!hasBrowserProxyApi()) {
    return 'native_bridge_required';
  }
  if (isFirefoxProxyApi()) {
    // Firefox `proxy.onRequest` always works regardless of `proxy.settings` levelOfControl
    return 'controlled_by_this_extension';
  }
  try {
    const details = await chrome.proxy.settings.get({ incognito: false });
    const level = details?.levelOfControl;
    if (
      level === 'controlled_by_this_extension' ||
      level === 'controllable_by_this_extension' ||
      level === 'controlled_by_other_extensions' ||
      level === 'not_controllable'
    ) {
      return level;
    }
  } catch {
    // ignore
  }
  return 'controllable_by_this_extension';
}
