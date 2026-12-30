import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Copy,
  ExternalLink,
  Globe,
  Play,
  Plus,
  Power,
  RefreshCw,
  Settings,
  Shield,
  ShieldOff,
  SkipForward,
  Sliders,
  Star,
} from 'lucide-react';
import { getProviderAdapter } from '../providers/index';
import { isExtensionAllowedIncognito, isFirefoxProxyApi, supportsSocksAuth } from '../shared/browser';
import {
  countryCodeToFlag,
  formatExpiryBadge,
  formatProxyUrl,
  generateId,
} from '../shared/defaults';
import { evaluateAutoSwitchUrl } from '../shared/pac';
import { extractHostname, getWildcardDomain } from '../shared/parsers';
import { sendRuntimeMessage } from '../shared/runtime';
import { STORAGE_KEY } from '../shared/storage';
import type {
  AppState,
  IpCheckResult,
  ProxyControlStatus,
  ProxyErrorInfo,
  ProxyProfile,
} from '../shared/types';

type FilterTab = 'all' | 'favorites' | 'synced' | 'manual' | 'pac';

export function Popup(): React.ReactElement {
  const [state, setState] = useState<AppState | null>(null);
  const [search, setSearch] = useState('');
  const [countryFilter, setCountryFilter] = useState('');
  const [tab, setTab] = useState<FilterTab>('all');
  const [syncing, setSyncing] = useState(false);
  const [checkingIp, setCheckingIp] = useState(false);
  const [ipInfo, setIpInfo] = useState<IpCheckResult | null>(null);
  const [currentTabId, setCurrentTabId] = useState<number | null>(null);
  const [currentHost, setCurrentHost] = useState<string | null>(null);
  const [currentUrl, setCurrentUrl] = useState<string | null>(null);
  const [bypassedTabIds, setBypassedTabIds] = useState<number[]>([]);
  const [incognitoAllowed, setIncognitoAllowed] = useState<boolean | null>(null);
  const [controlStatus, setControlStatus] = useState<ProxyControlStatus | null>(null);
  const [proxyError, setProxyError] = useState<ProxyErrorInfo | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    void sendRuntimeMessage({ type: 'GET_STATE' }).then((r) => {
      if (r.state) setState(r.state);
      if (r.controlStatus) setControlStatus(r.controlStatus);
      if (r.lastProxyError) setProxyError(r.lastProxyError);
      if (r.bypassedTabIds) setBypassedTabIds(r.bypassedTabIds);
    });
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const activeTab = tabs[0];
      const url = activeTab?.url ?? null;
      setCurrentTabId(typeof activeTab?.id === 'number' ? activeTab.id : null);
      setCurrentUrl(url);
      setCurrentHost(extractHostname(url ?? undefined));
    });
    void isExtensionAllowedIncognito().then((allowed) => {
      setIncognitoAllowed(allowed);
    });
    const handleStorageChange = (
      changes: { [key: string]: chrome.storage.StorageChange },
      areaName: string
    ) => {
      if (areaName === 'local' && changes[STORAGE_KEY]?.newValue) {
        setState(changes[STORAGE_KEY].newValue as AppState);
      }
    };
    chrome.storage.onChanged.addListener(handleStorageChange);
    return () => {
      chrome.storage.onChanged.removeListener(handleStorageChange);
      if (noticeTimerRef.current !== null) clearTimeout(noticeTimerRef.current);
    };
  }, []);

  const activeProxy = useMemo(() => {
    if (!state || state.active.mode !== 'proxy') return null;
    return state.proxies.find((p) => p.id === state.active.proxyId) ?? null;
  }, [state]);

  const activePac = useMemo(() => {
    if (!state || state.active.mode !== 'pac') return null;
    return state.pacScripts.find((p) => p.id === state.active.pacId) ?? null;
  }, [state]);

  const configuredProviders = useMemo(() => state?.providers ?? [], [state]);
  const hasEnabledProviders = useMemo(
    () => configuredProviders.some((p) => p.enabled),
    [configuredProviders]
  );
  const syncedProxyCount = useMemo(
    () => (state?.proxies ?? []).filter((p) => p.source !== 'manual').length,
    [state]
  );

  const wildcardHost = useMemo(() => getWildcardDomain(currentHost), [currentHost]);

  const isExactHostBypassed = useMemo(() => {
    if (!state || !currentHost) return false;
    const lower = currentHost.toLowerCase();
    return state.settings.bypassList.some((h) => h.toLowerCase() === lower);
  }, [state, currentHost]);

  const isWildcardHostBypassed = useMemo(() => {
    if (!state || !wildcardHost) return false;
    const lower = wildcardHost.toLowerCase();
    return state.settings.bypassList.some((h) => h.toLowerCase() === lower);
  }, [state, wildcardHost]);

  const isTabBypassed = useMemo(
    () => currentTabId !== null && bypassedTabIds.includes(currentTabId),
    [currentTabId, bypassedTabIds]
  );

  const currentTabRoute = useMemo(() => {
    if (!state || !currentUrl || state.active.mode !== 'auto-switch') return null;
    return evaluateAutoSwitchUrl(
      currentUrl,
      state.autoSwitchRules,
      state.proxies,
      state.settings.bypassList,
      state.active.autoSwitchFallbackId || 'direct',
      state.ruleSubscriptions
    );
  }, [state, currentUrl]);

  const quickRuleTargetProxy = useMemo(() => {
    if (!state) return null;
    if (activeProxy) return activeProxy;
    if (state.lastActive?.mode === 'proxy' && state.lastActive.proxyId) {
      const prev = state.proxies.find((p) => p.id === state.lastActive?.proxyId);
      if (prev) return prev;
    }
    return state.proxies.find((p) => p.favorite) ?? state.proxies[0] ?? null;
  }, [state, activeProxy]);

  const availableCountries = useMemo(() => {
    if (!state) return [];
    const set = new Set<string>();
    for (const p of state.proxies) {
      if (p.countryCode) set.add(p.countryCode.toUpperCase());
    }
    return Array.from(set).sort();
  }, [state]);

  const filteredProxies = useMemo(() => {
    if (!state) return [];
    const q = search.trim().toLowerCase();
    return [...state.proxies]
      .filter((p) => {
        if (tab === 'favorites' && !p.favorite) return false;
        if (tab === 'synced' && p.source === 'manual') return false;
        if (tab === 'manual' && p.source === 'proxy-cheap') return false;
        if (countryFilter && (p.countryCode ?? '').toUpperCase() !== countryFilter) return false;
        if (!q) return true;
        return (
          p.name.toLowerCase().includes(q) ||
          p.host.toLowerCase().includes(q) ||
          p.protocol.toLowerCase().includes(q) ||
          (p.proxyType ?? '').toLowerCase().includes(q) ||
          (p.countryCode ?? '').toLowerCase().includes(q) ||
          (p.note ?? '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => Number(Boolean(b.favorite)) - Number(Boolean(a.favorite)));
  }, [state, search, tab, countryFilter]);

  const showNotice = (msg: string) => {
    setNotice(msg);
    if (noticeTimerRef.current !== null) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setNotice(null), 2600);
  };

  const setDirect = async () => {
    const r = await sendRuntimeMessage({
      type: 'SET_ACTIVE',
      active: { ...state?.active, mode: 'direct', proxyId: undefined, pacId: undefined },
    });
    if (r.state) {
      setState(r.state);
      setIpInfo(null);
    }
  };

  const connectProxy = async (proxy: ProxyProfile) => {
    const r = await sendRuntimeMessage({
      type: 'SET_ACTIVE',
      active: { ...state?.active, mode: 'proxy', proxyId: proxy.id, pacId: undefined },
    });
    if (r.state) {
      setState(r.state);
      setIpInfo(null);
    }
  };

  const enableAutoSwitch = async () => {
    const r = await sendRuntimeMessage({
      type: 'SET_ACTIVE',
      active: {
        ...state?.active,
        mode: 'auto-switch',
        proxyId: undefined,
        pacId: undefined,
        autoSwitchFallbackId: state?.active.autoSwitchFallbackId || 'direct',
      },
    });
    if (r.state) {
      setState(r.state);
      setIpInfo(null);
    }
  };

  const activatePac = async (pacId: string) => {
    const r = await sendRuntimeMessage({
      type: 'SET_ACTIVE',
      active: { ...state?.active, mode: 'pac', pacId, proxyId: undefined },
    });
    if (r.state) {
      setState(r.state);
      setIpInfo(null);
    }
  };

  const toggleFavorite = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    const r = await sendRuntimeMessage({ type: 'TOGGLE_FAVORITE', id });
    if (r.state) setState(r.state);
  };

  const handleSync = async () => {
    setSyncing(true);
    const r = await sendRuntimeMessage({ type: 'SYNC_ALL_PROVIDERS' });
    setSyncing(false);
    if (r.state) setState(r.state);
    const results = r.results ?? [];
    if (results.length === 0) {
      showNotice('No enabled providers to sync');
      return;
    }
    const succeeded = results.filter((res) => res.ok);
    const failed = results.filter((res) => !res.ok);
    if (succeeded.length > 0 && failed.length === 0) {
      const total = succeeded.reduce((sum, res) => sum + res.total, 0);
      const added = succeeded.reduce((sum, res) => sum + res.added, 0);
      showNotice(`Synced ${total} proxies (+${added} new)`);
    } else if (succeeded.length > 0 && failed.length > 0) {
      const total = succeeded.reduce((sum, res) => sum + res.total, 0);
      showNotice(`Synced ${total} proxies (${failed.length} provider error)`);
    } else if (failed[0]?.error) {
      showNotice(failed[0].error);
    }
  };

  const handleCheckIp = async () => {
    setCheckingIp(true);
    const r = await sendRuntimeMessage({ type: 'CHECK_IP' });
    setCheckingIp(false);
    if (r.ipResult) setIpInfo(r.ipResult);
  };

  const toggleBypassEntry = async (pattern: string, currentlyBypassed: boolean) => {
    const r = await sendRuntimeMessage(
      currentlyBypassed
        ? { type: 'REMOVE_BYPASS_HOST', host: pattern }
        : { type: 'ADD_BYPASS_HOST', host: pattern }
    );
    if (r.state) {
      setState(r.state);
      showNotice(currentlyBypassed ? `Removed ${pattern} from bypass` : `Bypassed ${pattern}`);
    }
  };

  const toggleBypassCurrentTab = async () => {
    if (currentTabId === null) return;
    const wasBypassed = isTabBypassed;
    const r = await sendRuntimeMessage({
      type: 'TOGGLE_BYPASS_TAB',
      tabId: currentTabId,
      host: currentHost ?? undefined,
    });
    if (r.bypassedTabIds) {
      setBypassedTabIds(r.bypassedTabIds);
    }
    if (r.ok) {
      if (wasBypassed) {
        showNotice('Removed tab bypass');
      } else if (isFirefoxProxyApi()) {
        showNotice('Bypassing this tab (DIRECT until closed)');
      } else {
        showNotice(
          currentHost
            ? `Bypassing this tab (${currentHost} until closed)`
            : 'Bypassing this tab until closed'
        );
      }
    }
  };

  const quickReconnect = async () => {
    const r = await sendRuntimeMessage({ type: 'TOGGLE_LAST_ACTIVE' });
    if (r.state) {
      setState(r.state);
      setIpInfo(null);
    }
  };

  const rotateProxy = async () => {
    const pool = filteredProxies.length > 0 ? filteredProxies : state?.proxies ?? [];
    if (pool.length === 0) return;
    const r = await sendRuntimeMessage({
      type: 'ROTATE_PROXY',
      candidateIds: pool.map((p) => p.id),
    });
    if (r.state) {
      setState(r.state);
      setIpInfo(null);
      const next = r.state.proxies.find((p) => p.id === r.state?.active.proxyId);
      if (next) showNotice(`Switched to ${next.name}`);
    }
  };

  const addQuickRuleForHost = async () => {
    if (!currentHost || !quickRuleTargetProxy || !state) return;
    const existingRule = state.autoSwitchRules.find(
      (rule) =>
        rule.matchType === 'domain' &&
        rule.pattern.toLowerCase() === currentHost.toLowerCase() &&
        rule.targetId === quickRuleTargetProxy.id
    );
    if (existingRule) {
      if (existingRule.enabled) {
        showNotice(`Rule already exists for ${currentHost}`);
        return;
      }
      const r = await sendRuntimeMessage({
        type: 'SAVE_RULES',
        rules: state.autoSwitchRules.map((rule) =>
          rule.id === existingRule.id ? { ...rule, enabled: true } : rule
        ),
      });
      if (r.state) {
        setState(r.state);
        showNotice(`Re-enabled rule for ${currentHost}`);
      }
      return;
    }
    const r = await sendRuntimeMessage({
      type: 'ADD_RULE',
      rule: {
        id: generateId('rule'),
        enabled: true,
        matchType: 'domain',
        pattern: currentHost,
        targetId: quickRuleTargetProxy.id,
      },
    });
    if (r.state) {
      setState(r.state);
      showNotice(
        r.state.active.mode === 'auto-switch'
          ? `Rule added: ${currentHost} → ${quickRuleTargetProxy.name}`
          : `Rule added: ${currentHost} → ${quickRuleTargetProxy.name} (click Auto to activate)`
      );
    }
  };

  const copyProxyUrl = async (e: React.MouseEvent, proxy: ProxyProfile) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(formatProxyUrl(proxy));
      showNotice(`Copied ${proxy.name} URL`);
    } catch {
      showNotice('Clipboard copy failed');
    }
  };

  const openOptions = () => {
    chrome.runtime.openOptionsPage();
  };

  const openProviderLogin = (url: string) => {
    chrome.tabs.create({ url });
  };

  if (!state) {
    return <div className="popup-root empty-state">Loading KiwiProxy…</div>;
  }

  const isConnected = state.active.mode !== 'direct';

  return (
    <div className="popup-root">
      <div className="popup-header">
        <div className="brand">
          <span className={`brand-dot ${isConnected ? 'active' : ''}`} />
          <span>KiwiProxy</span>
        </div>
        <div style={{ display: 'flex', gap: 4 }}>
          {hasEnabledProviders && (
            <button
              className="btn btn-sm"
              onClick={handleSync}
              disabled={syncing}
              title="Sync enabled proxy providers"
            >
              <RefreshCw size={12} className={syncing ? 'spin' : ''} />
              Sync
            </button>
          )}
          <button className="btn btn-sm" onClick={openOptions} title="Open Full Manager">
            <Settings size={12} />
            Manage
          </button>
        </div>
      </div>

      {/* Status Card */}
      <div className={`status-card ${isConnected ? 'connected' : ''}`}>
        <div className="status-row">
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="status-title">
              {state.active.mode === 'direct' && 'Direct Connection'}
              {state.active.mode === 'proxy' &&
                (activeProxy
                  ? `${countryCodeToFlag(activeProxy.countryCode)} ${activeProxy.name}`
                  : 'Proxy Connected')}
              {state.active.mode === 'auto-switch' && 'Auto-Switch Mode'}
              {state.active.mode === 'pac' && `PAC: ${activePac?.name ?? 'Custom'}`}
            </div>
            <div className="status-sub">
              {state.active.mode === 'proxy' && activeProxy
                ? `${activeProxy.protocol.toUpperCase()} · ${activeProxy.host}:${activeProxy.port}`
                : state.active.mode === 'auto-switch'
                  ? `${state.autoSwitchRules.filter((r) => r.enabled).length} rules${
                      state.ruleSubscriptions.filter((s) => s.enabled && s.ruleCount > 0).length > 0
                        ? ` · ${state.ruleSubscriptions.filter((s) => s.enabled && s.ruleCount > 0).length} lists`
                        : ''
                    } · Incognito-safe`
                  : 'Traffic goes directly without proxy'}
            </div>
          </div>

          <div style={{ display: 'flex', gap: 5 }}>
            <button
              className="btn btn-sm"
              onClick={handleCheckIp}
              disabled={checkingIp}
              title="Check egress IP & latency"
            >
              <Globe size={12} className={checkingIp ? 'spin' : ''} />
              IP
            </button>
            {state.proxies.length > 1 && (
              <button
                className="btn btn-sm"
                onClick={rotateProxy}
                title="Switch to next proxy in list"
              >
                <SkipForward size={12} />
              </button>
            )}
            {isConnected ? (
              <button className="btn btn-sm btn-danger" onClick={setDirect} title="Disconnect (Alt+Shift+P)">
                <Power size={12} />
              </button>
            ) : (
              (state.lastActive || state.proxies.length > 0) && (
                <button
                  className="btn btn-sm btn-primary"
                  onClick={quickReconnect}
                  title="Reconnect last proxy (Alt+Shift+P)"
                >
                  <Play size={11} />
                </button>
              )
            )}
          </div>
        </div>

        {ipInfo && (
          <div className="status-sub" style={{ marginTop: 6, color: ipInfo.ok ? '#6ee7b7' : '#fca5a5' }}>
            {ipInfo.ok
              ? `${countryCodeToFlag(ipInfo.countryCode)} ${ipInfo.ip}${ipInfo.country ? ` · ${ipInfo.country}` : ''}${ipInfo.isp ? ` · ${ipInfo.isp}` : ''}${ipInfo.latencyMs ? ` (${ipInfo.latencyMs}ms)` : ''}`
              : `IP check failed: ${ipInfo.error}`}
          </div>
        )}

        {(controlStatus === 'controlled_by_other_extensions' ||
          controlStatus === 'not_controllable' ||
          controlStatus === 'native_bridge_required') && (
          <div
            className="status-sub"
            style={{
              marginTop: 6,
              color: controlStatus === 'native_bridge_required' ? '#93c5fd' : '#fca5a5',
              display: 'flex',
              alignItems: 'center',
              gap: 5,
            }}
          >
            <AlertTriangle size={12} style={{ flexShrink: 0 }} />
            <span>
              {controlStatus === 'controlled_by_other_extensions'
                ? 'Another extension controls proxy settings — disable conflicting proxy extensions.'
                : controlStatus === 'native_bridge_required'
                  ? 'Safari mode: browser.proxy is not exposed by Apple. Manage/sync proxies & export PAC here; native NetworkExtension routing requires an Apple Developer entitlement.'
                  : 'Proxy settings are locked by browser policy.'}
            </span>
          </div>
        )}

        {incognitoAllowed === false && controlStatus !== 'native_bridge_required' && (
          <div className="status-sub" style={{ marginTop: 6, color: '#fbbf24' }}>
            Incognito access disabled — enable &ldquo;Allow in Incognito&rdquo; in chrome://extensions
          </div>
        )}

        {proxyError && (
          <div
            className="status-sub"
            style={{
              marginTop: 6,
              color: '#fca5a5',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 6,
            }}
          >
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }} title={proxyError.details || proxyError.error}>
              Proxy error: {proxyError.error}
              {proxyError.details ? ` (${proxyError.details})` : ''}
            </span>
            <button
              className="btn btn-sm"
              style={{ padding: '1px 5px', fontSize: 10 }}
              onClick={async () => {
                await sendRuntimeMessage({ type: 'CLEAR_PROXY_ERROR' });
                setProxyError(null);
              }}
            >
              Dismiss
            </button>
          </div>
        )}
      </div>

      {/* Optional Provider Status Bar (only shown when at least one provider is configured) */}
      {configuredProviders.length > 0 && (
        <div className="quick-bar">
          <div
            style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}
            title={configuredProviders
              .map((p) => `${p.name}: ${p.lastError || (p.authenticated ? 'Connected' : 'Not Connected')}`)
              .join('\n')}
          >
            <span
              className={`pill ${
                configuredProviders.some((p) => p.authenticated) ? 'pill-green' : 'pill-amber'
              }`}
            >
              {configuredProviders.length === 1
                ? configuredProviders[0].authenticated
                  ? configuredProviders[0].name
                  : `${configuredProviders[0].name} · Off`
                : `${configuredProviders.filter((p) => p.authenticated).length}/${configuredProviders.length} Providers`}
            </span>
            <span
              style={{
                color: 'var(--text-muted)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {syncedProxyCount > 0
                ? `${syncedProxyCount} synced`
                : configuredProviders[0].lastError
                  ? configuredProviders[0].lastError
                  : 'Click Sync or Manage'}
            </span>
          </div>
          {configuredProviders.length === 1 && getProviderAdapter(configuredProviders[0].type)?.loginUrl ? (
            <button
              className={`btn btn-sm ${!configuredProviders[0].authenticated ? 'btn-primary' : 'btn-ghost'}`}
              onClick={() => openProviderLogin(getProviderAdapter(configuredProviders[0].type)!.loginUrl!)}
              title={`Open ${configuredProviders[0].name} Dashboard`}
            >
              {!configuredProviders[0].authenticated ? 'Login' : 'Dashboard'} <ExternalLink size={11} />
            </button>
          ) : (
            <button className="btn btn-ghost btn-sm" onClick={openOptions} title="Manage Providers">
              Providers
            </button>
          )}
        </div>
      )}

      {/* Current Tab Quick Bypass, Live Route & Rule */}
      {currentHost && (
        <div
          className="quick-bar"
          style={{ flexDirection: 'column', alignItems: 'stretch', gap: 6 }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, overflow: 'hidden' }}>
              <span
                style={{
                  color: 'var(--text-muted)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
                title={currentHost}
              >
                <strong style={{ color: 'var(--text)' }}>{currentHost}</strong>
              </span>
              {isTabBypassed && (
                <span
                  className="pill pill-blue"
                  title={
                    isFirefoxProxyApi()
                      ? 'This tab is bypassed (DIRECT until closed)'
                      : 'This tab is temporarily bypassing its host until closed'
                  }
                  style={{ flexShrink: 0 }}
                >
                  TAB DIRECT
                </span>
              )}
              {currentTabRoute && !isTabBypassed && (
                <span
                  className={`pill ${currentTabRoute.pacDirective === 'DIRECT' ? 'pill-blue' : 'pill-green'}`}
                  title={
                    currentTabRoute.matchedBy === 'subscription' && currentTabRoute.subscription
                      ? `Matched list: ${currentTabRoute.subscription.name} → ${currentTabRoute.targetLabel}`
                      : currentTabRoute.matchedBy === 'rule' && currentTabRoute.rule
                        ? `Matched rule: ${currentTabRoute.rule.pattern} → ${currentTabRoute.targetLabel}`
                        : currentTabRoute.targetLabel
                  }
                  style={{ flexShrink: 0 }}
                >
                  {currentTabRoute.pacDirective === 'DIRECT'
                    ? 'DIRECT'
                    : currentTabRoute.matchedBy === 'subscription'
                      ? 'LIST'
                      : 'PROXY'}
                </span>
              )}
            </div>
            {quickRuleTargetProxy && (
              <button
                className="btn btn-sm"
                style={{ flexShrink: 0 }}
                onClick={addQuickRuleForHost}
                title={`Add Auto-Switch rule: ${currentHost} → ${quickRuleTargetProxy.name}`}
              >
                <Plus size={11} /> Rule
              </button>
            )}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
            {currentTabId !== null && (
              <button
                className={`btn btn-sm ${isTabBypassed ? 'btn-primary' : ''}`}
                onClick={toggleBypassCurrentTab}
                title={
                  isTabBypassed
                    ? 'Click to stop bypassing this tab'
                    : isFirefoxProxyApi()
                      ? 'Bypass proxy for this tab only until closed'
                      : 'Temporarily bypass this tab’s host until closed (Chromium scopes proxy bypass by host)'
                }
              >
                {isTabBypassed ? '✓ Tab' : 'Bypass Tab'}
              </button>
            )}
            <button
              className={`btn btn-sm ${isExactHostBypassed ? 'btn-primary' : ''}`}
              style={{ maxWidth: 165, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
              onClick={() => toggleBypassEntry(currentHost, isExactHostBypassed)}
              title={
                isExactHostBypassed
                  ? `Remove exact host ${currentHost} from bypass list`
                  : `Bypass exact host ${currentHost}`
              }
            >
              {isExactHostBypassed ? `✓ ${currentHost}` : `Bypass ${currentHost}`}
            </button>
            {wildcardHost && (
              <button
                className={`btn btn-sm ${isWildcardHostBypassed ? 'btn-primary' : ''}`}
                style={{ maxWidth: 155, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                onClick={() => toggleBypassEntry(wildcardHost, isWildcardHostBypassed)}
                title={
                  isWildcardHostBypassed
                    ? `Remove wildcard ${wildcardHost} from bypass list`
                    : `Bypass all subdomains matching ${wildcardHost}`
                }
              >
                {isWildcardHostBypassed ? `✓ ${wildcardHost}` : `Bypass ${wildcardHost}`}
              </button>
            )}
          </div>
        </div>
      )}

      {notice && (
        <div className="quick-bar" style={{ borderColor: 'var(--accent)', color: '#6ee7b7' }}>
          {notice}
        </div>
      )}

      {/* Search + Country filter + Auto-Switch shortcut */}
      <div className="search-box">
        <input
          className="input"
          placeholder="Search name, host, protocol, country…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && tab !== 'pac' && filteredProxies.length > 0) {
              void connectProxy(filteredProxies[0]);
            } else if (e.key === 'Escape' && search) {
              setSearch('');
            }
          }}
        />
        {availableCountries.length >= 2 && tab !== 'pac' && (
          <select
            className="select"
            style={{ width: 'auto', padding: '4px 6px', fontSize: 11 }}
            value={countryFilter}
            onChange={(e) => setCountryFilter(e.target.value)}
            title="Filter by country"
          >
            <option value="">All 🌐</option>
            {availableCountries.map((cc) => (
              <option key={cc} value={cc}>
                {countryCodeToFlag(cc)} {cc}
              </option>
            ))}
          </select>
        )}
        <button
          className={`btn btn-sm ${state.active.mode === 'auto-switch' ? 'btn-primary' : ''}`}
          onClick={enableAutoSwitch}
          title="Enable Auto-Switch Rules"
        >
          <Sliders size={12} />
          Auto
        </button>
      </div>

      {/* Filter tabs */}
      <div className="tabs-bar">
        {(
          [
            ['all', `All (${state.proxies.length})`],
            ['favorites', '★ Favs'],
            ...(syncedProxyCount > 0 ? ([['synced', `Synced (${syncedProxyCount})`]] as Array<[FilterTab, string]>) : []),
            ['manual', 'Custom'],
            ['pac', `PAC (${state.pacScripts.length})`],
          ] as Array<[FilterTab, string]>
        ).map(([key, label]) => (
          <button
            key={key}
            className={`tab-chip ${tab === key ? 'active' : ''}`}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Proxy / PAC List */}
      <div className="proxy-list">
        {tab === 'pac' ? (
          state.pacScripts.length === 0 ? (
            <div className="empty-state">
              No PAC scripts yet. Click <strong>Manage</strong> to add one.
            </div>
          ) : (
            state.pacScripts.map((pac) => {
              const isAct = state.active.mode === 'pac' && state.active.pacId === pac.id;
              const inlineUnsupported = isFirefoxProxyApi() && pac.mode === 'inline';
              return (
                <div
                  key={pac.id}
                  className={`proxy-item ${isAct ? 'active' : ''}`}
                  onClick={() => void activatePac(pac.id)}
                >
                  <div className="proxy-main">
                    <div className="proxy-name">📜 {pac.name}</div>
                    <div className="proxy-meta">
                      {pac.mode === 'url'
                        ? pac.url
                        : inlineUnsupported
                          ? 'Inline PAC unsupported on Firefox — use PAC URL or Auto-Switch'
                          : 'Inline PAC script'}
                    </div>
                  </div>
                  <span className={`pill ${inlineUnsupported ? 'pill-amber' : 'pill-blue'}`}>
                    {inlineUnsupported ? 'N/A Firefox' : pac.mode}
                  </span>
                </div>
              );
            })
          )
        ) : filteredProxies.length === 0 ? (
          <div className="empty-state">
            No proxies configured yet. Click <strong>Manage</strong> to add custom proxies, import a
            list, or connect an optional provider.
          </div>
        ) : (
          filteredProxies.map((p) => {
            const isAct = state.active.mode === 'proxy' && state.active.proxyId === p.id;
            const expiry = formatExpiryBadge(p.expiresAt);
            const hasSocksAuth =
              !supportsSocksAuth() &&
              (p.protocol === 'socks5' || p.protocol === 'socks4') &&
              Boolean(p.username);
            return (
              <div
                key={p.id}
                className={`proxy-item ${isAct ? 'active' : ''}`}
                onClick={() => void connectProxy(p)}
              >
                <div className="proxy-main">
                  <div className="proxy-name">
                    {p.color && (
                      <span
                        className="color-dot"
                        style={{ backgroundColor: p.color }}
                      />
                    )}
                    <span>{countryCodeToFlag(p.countryCode)}</span>
                    <span>{p.name}</span>
                    {expiry && expiry.severity !== 'ok' && (
                      <span
                        className={`pill ${expiry.severity === 'expired' ? 'pill-red' : 'pill-amber'}`}
                        style={{ marginLeft: 4 }}
                      >
                        {expiry.label}
                      </span>
                    )}
                    {hasSocksAuth && (
                      <span
                        className="pill pill-amber"
                        style={{ marginLeft: 4 }}
                        title="Chromium does not support username/password auth for SOCKS proxies"
                      >
                        SOCKS Auth
                      </span>
                    )}
                  </div>
                  <div className="proxy-meta">
                    {p.protocol.toUpperCase()} · {p.host}:{p.port}
                    {p.username ? ' · Auth' : ''}
                    {p.proxyType ? ` · ${p.proxyType}` : ''}
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                  <button
                    className="btn-ghost"
                    onClick={(e) => void copyProxyUrl(e, p)}
                    title="Copy proxy URL"
                  >
                    <Copy size={13} color="#64748b" />
                  </button>
                  <button
                    className="btn-ghost"
                    onClick={(e) => void toggleFavorite(e, p.id)}
                    title="Toggle favorite"
                  >
                    <Star
                      size={14}
                      fill={p.favorite ? '#f59e0b' : 'none'}
                      color={p.favorite ? '#f59e0b' : '#64748b'}
                    />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Footer */}
      <div className="popup-footer">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          {state.settings.webrtcProtection ? (
            <>
              <Shield size={12} color="#10b981" /> WebRTC Protected
            </>
          ) : (
            <>
              <ShieldOff size={12} color="#94a3b8" /> WebRTC Default
            </>
          )}
        </span>
        <span>
          Incognito:{' '}
          <strong>
            {incognitoAllowed === false
              ? 'Disabled'
              : state.settings.incognitoOverride === 'direct'
                ? 'Direct'
                : state.settings.incognitoOverride !== 'inherit'
                  ? (state.proxies.find((p) => p.id === state.settings.incognitoOverride)?.name ??
                    'Override')
                  : state.settings.proxyScope === 'regular_only'
                    ? 'Skipped'
                    : 'Synced'}
          </strong>
        </span>
      </div>
    </div>
  );
}
