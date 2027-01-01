import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Cloud,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileCode2,
  ListFilter,
  Plus,
  RefreshCw,
  Server,
  Settings,
  Shield,
  Sliders,
  Terminal,
  Trash2,
  Upload,
} from 'lucide-react';
import { getProviderAdapter, listProviderAdapters } from '../providers/index';
import { isExtensionAllowedIncognito, isFirefoxProxyApi, supportsSocksAuth } from '../shared/browser';
import {
  countryCodeToFlag,
  DEFAULT_BYPASS_LIST,
  formatExpiryBadge,
  formatProxyCurl,
  formatProxyUrl,
  generateId,
  PROFILE_COLORS,
  RULE_SUBSCRIPTION_PRESETS,
} from '../shared/defaults';
import { compileAutoSwitchPac, evaluateAutoSwitchUrl } from '../shared/pac';
import { parseBulkProxies, parseCurlCommand } from '../shared/parsers';
import { exportRulesToAutoProxy, parseBulkAutoSwitchRules } from '../shared/ruleListParser';
import { sendRuntimeMessage } from '../shared/runtime';
import { STORAGE_KEY } from '../shared/storage';
import type {
  AppState,
  AutoSwitchRule,
  PacScript,
  ProviderAccount,
  ProxyControlStatus,
  ProxyProfile,
  ProxyProtocol,
  ProxyTestResult,
  RuleMatchType,
  RuleSubscription,
  RuleSubscriptionFormat,
} from '../shared/types';

type Section = 'proxies' | 'providers' | 'rules' | 'pac' | 'bypass' | 'settings';
const VALID_SECTIONS: Section[] = ['proxies', 'providers', 'rules', 'pac', 'bypass', 'settings'];

function getInitialSection(): Section {
  try {
    const param = new URLSearchParams(window.location.search).get('section') as Section | null;
    if (param && VALID_SECTIONS.includes(param)) return param;
  } catch {
    // Ignore invalid URLSearchParams environments
  }
  return 'proxies';
}

export function Options(): React.ReactElement {
  const [state, setState] = useState<AppState | null>(null);
  const [section, setSection] = useState<Section>(getInitialSection);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const [syncingId, setSyncingId] = useState<string | null>(null);

  // Proxy form state
  const [editingProxy, setEditingProxy] = useState<Partial<ProxyProfile> | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [curlInput, setCurlInput] = useState('');
  const [bulkInput, setBulkInput] = useState('');
  const [proxySearch, setProxySearch] = useState('');
  const [testingProxyId, setTestingProxyId] = useState<string | null>(null);
  const [proxyTestResults, setProxyTestResults] = useState<Record<string, ProxyTestResult>>({});

  // Provider form state (for adding new subscription URL provider)
  const [newSubName, setNewSubName] = useState('');
  const [newSubUrl, setNewSubUrl] = useState('');
  const [newSubToken, setNewSubToken] = useState('');
  const [newSubMinutes, setNewSubMinutes] = useState(30);

  // Auto-Switch new / edit rule state
  const [rulePattern, setRulePattern] = useState('');
  const [ruleType, setRuleType] = useState<RuleMatchType>('domain');
  const [ruleTarget, setRuleTarget] = useState('direct');
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [editRuleType, setEditRuleType] = useState<RuleMatchType>('domain');
  const [editRulePattern, setEditRulePattern] = useState('');
  const [ruleTestUrl, setRuleTestUrl] = useState('');
  const [showPacPreview, setShowPacPreview] = useState(false);

  // Rule Subscription (AutoProxy / GFWList / Domain Lists) form state
  const [editingRuleSubId, setEditingRuleSubId] = useState<string | null>(null);
  const [ruleSubName, setRuleSubName] = useState('');
  const [ruleSubUrl, setRuleSubUrl] = useState('');
  const [ruleSubFormat, setRuleSubFormat] = useState<RuleSubscriptionFormat>('auto');
  const [ruleSubTarget, setRuleSubTarget] = useState('direct');
  const [ruleSubMinutes, setRuleSubMinutes] = useState(360);
  const [ruleSubToken, setRuleSubToken] = useState('');
  const [syncingRuleSubId, setSyncingRuleSubId] = useState<string | null>(null);
  const [syncingAllRuleSubs, setSyncingAllRuleSubs] = useState(false);
  const [bulkRulesInput, setBulkRulesInput] = useState('');
  const [showBulkRulesImport, setShowBulkRulesImport] = useState(false);

  // PAC script form state
  const [editingPacId, setEditingPacId] = useState<string | null>(null);
  const [pacName, setPacName] = useState('');
  const [pacMode, setPacMode] = useState<'inline' | 'url'>('inline');
  const [pacUrl, setPacUrl] = useState('');
  const [pacCode, setPacCode] = useState(
    'function FindProxyForURL(url, host) {\n  return "DIRECT";\n}'
  );

  // Bypass textarea state
  const [bypassText, setBypassText] = useState('');
  const [bypassDirty, setBypassDirty] = useState(false);
  const bypassDirtyRef = useRef(false);
  const [incognitoAllowed, setIncognitoAllowed] = useState<boolean | null>(null);
  const [controlStatus, setControlStatus] = useState<ProxyControlStatus | null>(null);
  const [providerDrafts, setProviderDrafts] = useState<
    Record<string, { autoSyncMinutes: string; token: string }>
  >({});

  const notify = (msg: string) => {
    setToast(msg);
    if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3000);
  };

  useEffect(() => {
    void sendRuntimeMessage({ type: 'GET_STATE' }).then((r) => {
      if (r.state) {
        setState(r.state);
        setBypassText(r.state.settings.bypassList.join('\n'));
        setBypassDirty(false);
        bypassDirtyRef.current = false;
      }
      if (r.controlStatus) setControlStatus(r.controlStatus);
    });
    void isExtensionAllowedIncognito().then((allowed) => {
      setIncognitoAllowed(allowed);
    });
    const handleStorageChange = (
      changes: { [key: string]: chrome.storage.StorageChange },
      areaName: string
    ) => {
      if (areaName === 'local' && changes[STORAGE_KEY]?.newValue) {
        const nextState = changes[STORAGE_KEY].newValue as AppState;
        setState(nextState);
        if (!bypassDirtyRef.current) {
          setBypassText(nextState.settings.bypassList.join('\n'));
        }
      }
    };
    chrome.storage.onChanged.addListener(handleStorageChange);
    return () => {
      chrome.storage.onChanged.removeListener(handleStorageChange);
      if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const ruleTestResult = useMemo(() => {
    if (!state || !ruleTestUrl.trim()) return null;
    return evaluateAutoSwitchUrl(
      ruleTestUrl,
      state.autoSwitchRules,
      state.proxies,
      state.settings.bypassList,
      state.active.autoSwitchFallbackId || 'direct',
      state.ruleSubscriptions
    );
  }, [state, ruleTestUrl]);

  const copyProxyUrl = async (proxy: ProxyProfile) => {
    try {
      await navigator.clipboard.writeText(formatProxyUrl(proxy));
      notify(`Copied ${proxy.name} URL`);
    } catch {
      notify('Clipboard copy failed');
    }
  };

  const copyProxyCurl = async (proxy: ProxyProfile) => {
    try {
      await navigator.clipboard.writeText(formatProxyCurl(proxy));
      notify(`Copied cURL command for ${proxy.name}`);
    } catch {
      notify('Clipboard copy failed');
    }
  };

  const downloadCompiledPac = () => {
    if (!compiledAutoSwitchPac) return;
    const blob = new Blob([compiledAutoSwitchPac], {
      type: 'application/x-ns-proxy-autoconfig',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'kiwi-proxy-autoswitch.pac';
    a.click();
    URL.revokeObjectURL(url);
    notify('Downloaded compiled Auto-Switch PAC');
  };

  const copyFilteredProxies = async () => {
    if (filteredProxies.length === 0) {
      notify('No proxies to copy');
      return;
    }
    try {
      const text = filteredProxies.map((p) => formatProxyUrl(p)).join('\n');
      await navigator.clipboard.writeText(text);
      notify(`Copied ${filteredProxies.length} proxy URL(s) to clipboard`);
    } catch {
      notify('Clipboard copy failed');
    }
  };

  const duplicateProxy = (proxy: ProxyProfile) => {
    setEditingProxy({
      ...proxy,
      id: undefined,
      externalId: undefined,
      providerId: undefined,
      expiresAt: undefined,
      whitelistedIps: undefined,
      source: 'manual',
      name: `${proxy.name} (Copy)`,
    });
  };

  const filteredProxies = useMemo(() => {
    if (!state) return [];
    const q = proxySearch.trim().toLowerCase();
    return state.proxies.filter(
      (p) =>
        !q ||
        p.name.toLowerCase().includes(q) ||
        p.host.toLowerCase().includes(q) ||
        (p.countryCode ?? '').toLowerCase().includes(q) ||
        p.source.toLowerCase().includes(q)
    );
  }, [state, proxySearch]);

  const compiledAutoSwitchPac = useMemo(() => {
    if (!state) return '';
    return compileAutoSwitchPac(
      state.autoSwitchRules,
      state.proxies,
      state.settings.bypassList,
      state.active.autoSwitchFallbackId || 'direct',
      state.ruleSubscriptions
    );
  }, [state]);

  if (!state) {
    return <div className="empty-state">Loading KiwiProxy settings…</div>;
  }

  // --- Proxy Actions ---
  const saveProxy = async () => {
    const cleanHost = editingProxy?.host?.trim().replace(/^\[|\]$/g, '');
    if (!cleanHost || !editingProxy?.port) {
      notify('Host and port are required');
      return;
    }
    const portNum = Number(editingProxy.port);
    if (!Number.isInteger(portNum) || portNum <= 0 || portNum > 65535) {
      notify('Port must be a valid number between 1 and 65535');
      return;
    }
    const now = new Date().toISOString();
    const displayHost = cleanHost.includes(':') ? `[${cleanHost}]` : cleanHost;
    const profile: ProxyProfile = {
      id: editingProxy.id || generateId('proxy'),
      name: editingProxy.name?.trim() || `${displayHost}:${portNum}`,
      protocol: (editingProxy.protocol as ProxyProtocol) || 'http',
      host: cleanHost,
      port: portNum,
      username: editingProxy.username?.trim() || undefined,
      password: editingProxy.password || undefined,
      countryCode: editingProxy.countryCode?.trim().toUpperCase() || undefined,
      proxyType: editingProxy.proxyType,
      whitelistedIps: editingProxy.whitelistedIps,
      expiresAt: editingProxy.expiresAt,
      color: editingProxy.color || PROFILE_COLORS[0],
      note: editingProxy.note?.trim() || undefined,
      source: editingProxy.source || 'manual',
      providerId: editingProxy.providerId,
      externalId: editingProxy.externalId,
      favorite: editingProxy.favorite,
      failoverProxyId: editingProxy.failoverProxyId || undefined,
      createdAt: editingProxy.createdAt || now,
      updatedAt: now,
    };
    const r = await sendRuntimeMessage({ type: 'SAVE_PROXY', proxy: profile });
    if (r.ok && r.state) {
      setState(r.state);
      setEditingProxy(null);
      notify(`Saved proxy ${profile.name}`);
    } else if (r.error) {
      notify(r.error);
    }
  };

  const testProxyHealth = async (id: string) => {
    setTestingProxyId(id);
    const r = await sendRuntimeMessage({ type: 'TEST_PROXY', id });
    setTestingProxyId(null);
    if (r.proxyTestResult) {
      setProxyTestResults((prev) => ({ ...prev, [id]: r.proxyTestResult! }));
      if (r.proxyTestResult.ok) {
        notify(
          `Proxy OK: ${r.proxyTestResult.ip ?? 'reachable'} (${r.proxyTestResult.latencyMs ?? 0}ms)`
        );
      } else {
        notify(`Proxy test failed: ${r.proxyTestResult.error || 'unreachable'}`);
      }
    } else {
      notify(r.error || 'Proxy test failed');
    }
  };

  const handleImportCurl = async () => {
    const parsed = parseCurlCommand(curlInput);
    if (!parsed) {
      notify('Could not parse cURL command. Include -x/--proxy host:port.');
      return;
    }
    const r = await sendRuntimeMessage({ type: 'SAVE_PROXY', proxy: parsed });
    if (r.ok && r.state) {
      setState(r.state);
      setCurlInput('');
      notify(`Imported ${parsed.host}:${parsed.port} from cURL`);
    } else {
      notify(r.error || 'Failed to import proxy from cURL');
    }
  };

  const handleImportBulk = async () => {
    const list = parseBulkProxies(bulkInput, 'manual');
    if (list.length === 0) {
      notify('No valid proxy lines found');
      return;
    }
    const r = await sendRuntimeMessage({ type: 'IMPORT_PROXIES', proxies: list });
    if (r.state) {
      setState(r.state);
      setBulkInput('');
      const imported = r.importedCount ?? list.length;
      const skipped = r.skippedDuplicates ?? 0;
      notify(
        skipped > 0
          ? `Imported ${imported} proxy(ies) (${skipped} duplicate${skipped === 1 ? '' : 's'} skipped)`
          : `Imported ${imported} proxy(ies)`
      );
    }
  };

  const deleteProxy = async (id: string) => {
    const r = await sendRuntimeMessage({ type: 'DELETE_PROXY', id });
    if (r.state) {
      setState(r.state);
      notify('Proxy deleted');
    }
  };

  const connectProxy = async (id: string) => {
    const isAct = state.active.mode === 'proxy' && state.active.proxyId === id;
    const r = await sendRuntimeMessage({
      type: 'SET_ACTIVE',
      active: isAct
        ? { ...state.active, mode: 'direct', proxyId: undefined }
        : { ...state.active, mode: 'proxy', proxyId: id, pacId: undefined },
    });
    if (r.state) setState(r.state);
  };

  // --- Provider Actions ---
  const syncProvider = async (id: string) => {
    setSyncingId(id);
    const r = await sendRuntimeMessage({ type: 'SYNC_PROVIDER', id });
    setSyncingId(null);
    if (r.state) setState(r.state);
    if (r.result?.ok) {
      notify(`Synced ${r.result.total} proxies (+${r.result.added} new, -${r.result.removed} removed)`);
    } else {
      notify(r.result?.error || r.error || 'Sync failed');
    }
  };

  const updateProvider = async (provider: ProviderAccount) => {
    const r = await sendRuntimeMessage({ type: 'SAVE_PROVIDER', provider });
    if (r.state) {
      setState(r.state);
      notify(`Updated ${provider.name}`);
    }
  };

  const addBuiltInProvider = async (adapterType: ProviderAccount['type']) => {
    const adapter = getProviderAdapter(adapterType);
    if (!adapter) return;
    if (adapter.singleton && state?.providers.some((p) => p.type === adapter.type)) {
      notify(`${adapter.displayName} is already configured`);
      return;
    }
    const provider: ProviderAccount = {
      id: adapter.singleton ? `provider-${adapter.type}` : generateId('prov'),
      type: adapter.type,
      name: adapter.displayName,
      enabled: true,
      autoSyncMinutes: adapter.defaultAutoSyncMinutes,
    };
    const r = await sendRuntimeMessage({ type: 'SAVE_PROVIDER', provider });
    if (r.ok && r.state) {
      setState(r.state);
      notify(`Added provider ${provider.name}`);
      void syncProvider(provider.id);
    } else {
      notify(r.error || 'Failed to add provider');
    }
  };

  const addSubscriptionProvider = async () => {
    const name = newSubName.trim();
    const url = newSubUrl.trim();
    if (!name || !url) {
      notify('Name and Subscription URL are required');
      return;
    }
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        notify('Subscription URL must start with http:// or https://');
        return;
      }
    } catch {
      notify('Subscription URL is not a valid URL');
      return;
    }
    const provider: ProviderAccount = {
      id: generateId('sub'),
      type: 'subscription',
      name,
      subscriptionUrl: url,
      token: newSubToken.trim() || undefined,
      enabled: true,
      autoSyncMinutes: Math.max(5, Number(newSubMinutes) || 30),
    };
    const r = await sendRuntimeMessage({ type: 'SAVE_PROVIDER', provider });
    if (r.ok && r.state) {
      setState(r.state);
      setNewSubName('');
      setNewSubUrl('');
      setNewSubToken('');
      notify(`Added provider ${provider.name}`);
      void syncProvider(provider.id);
    } else {
      notify(r.error || 'Failed to add provider');
    }
  };

  const deleteProvider = async (id: string) => {
    const r = await sendRuntimeMessage({ type: 'DELETE_PROVIDER', id });
    if (r.state) {
      setState(r.state);
      notify('Provider removed');
    }
  };

  // --- Auto-Switch Actions ---
  const addRule = async () => {
    const pattern = rulePattern.trim();
    if (!pattern) return;
    if (ruleType === 'regex') {
      try {
        new RegExp(pattern, 'i');
      } catch {
        notify('Invalid regular expression pattern');
        return;
      }
    }
    const rule: AutoSwitchRule = {
      id: generateId('rule'),
      enabled: true,
      pattern,
      matchType: ruleType,
      targetId: ruleTarget,
    };
    const r = await sendRuntimeMessage({ type: 'ADD_RULE', rule });
    if (r.state) {
      setState(r.state);
      setRulePattern('');
      notify('Rule added');
    }
  };

  const updateRules = async (rules: AutoSwitchRule[]) => {
    const r = await sendRuntimeMessage({ type: 'SAVE_RULES', rules });
    if (r.state) setState(r.state);
  };

  const moveRule = (index: number, delta: -1 | 1) => {
    const nextIndex = index + delta;
    if (nextIndex < 0 || nextIndex >= state.autoSwitchRules.length) return;
    const next = [...state.autoSwitchRules];
    const [item] = next.splice(index, 1);
    next.splice(nextIndex, 0, item);
    void updateRules(next);
  };

  // --- PAC Actions ---
  const savePac = async () => {
    if (!pacName.trim()) {
      notify('PAC name is required');
      return;
    }
    if (pacMode === 'url') {
      const trimmedUrl = pacUrl.trim();
      if (!/^https?:\/\/.+/i.test(trimmedUrl)) {
        notify('Valid http:// or https:// PAC URL is required');
        return;
      }
    } else if (!pacCode.trim()) {
      notify('PAC script source code is required');
      return;
    } else if (!/\bfunction\s+FindProxyForURL\s*\(/.test(pacCode)) {
      notify('Inline PAC script must define function FindProxyForURL(url, host)');
      return;
    }
    const pac: PacScript = {
      id: editingPacId || generateId('pac'),
      name: pacName.trim(),
      mode: pacMode,
      url: pacMode === 'url' ? pacUrl.trim() : undefined,
      code: pacMode === 'inline' ? pacCode : '',
      updatedAt: new Date().toISOString(),
    };
    const r = await sendRuntimeMessage({ type: 'SAVE_PAC', pac });
    if (r.ok && r.state) {
      setState(r.state);
      setEditingPacId(null);
      setPacName('');
      setPacUrl('');
      setPacCode('function FindProxyForURL(url, host) {\n  return "DIRECT";\n}');
      notify(`Saved PAC script ${pac.name}`);
    } else {
      notify(r.error || 'Failed to save PAC script');
    }
  };

  const deletePac = async (id: string) => {
    const r = await sendRuntimeMessage({ type: 'DELETE_PAC', id });
    if (r.state) setState(r.state);
  };

  // --- Bypass Actions ---
  const saveBypass = async () => {
    const list = bypassText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    const r = await sendRuntimeMessage({ type: 'SAVE_SETTINGS', settings: { bypassList: list } });
    if (r.state) {
      setState(r.state);
      setBypassText(r.state.settings.bypassList.join('\n'));
      setBypassDirty(false);
      bypassDirtyRef.current = false;
      notify(`Saved ${list.length} bypass entries`);
    }
  };

  const resetBypass = async () => {
    setBypassText(DEFAULT_BYPASS_LIST.join('\n'));
    const r = await sendRuntimeMessage({
      type: 'SAVE_SETTINGS',
      settings: { bypassList: [...DEFAULT_BYPASS_LIST] },
    });
    if (r.state) {
      setState(r.state);
      setBypassDirty(false);
      bypassDirtyRef.current = false;
      notify('Reset bypass list to defaults');
    }
  };

  // --- Backup Actions ---
  const exportBackup = async () => {
    const r = await sendRuntimeMessage({ type: 'EXPORT_BACKUP' });
    if (!r.json) return;
    const blob = new Blob([r.json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `kiwi-proxy-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    notify('Backup exported');
  };

  const importBackupFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const file = input.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      const text = String(reader.result || '');
      const r = await sendRuntimeMessage({ type: 'IMPORT_BACKUP', json: text });
      if (r.ok && r.state) {
        setState(r.state);
        setBypassText(r.state.settings.bypassList.join('\n'));
        setBypassDirty(false);
        bypassDirtyRef.current = false;
        notify('Backup restored successfully');
      } else {
        notify(r.error || 'Invalid backup file');
      }
      input.value = '';
    };
    reader.readAsText(file);
  };

  const navItems: Array<{ id: Section; label: string; icon: React.ReactNode }> = [
    { id: 'proxies', label: `Proxies (${state.proxies.length})`, icon: <Server size={15} /> },
    { id: 'providers', label: `Providers (${state.providers.length})`, icon: <Cloud size={15} /> },
    { id: 'rules', label: `Auto-Switch (${state.autoSwitchRules.length})`, icon: <Sliders size={15} /> },
    { id: 'pac', label: `PAC Scripts (${state.pacScripts.length})`, icon: <FileCode2 size={15} /> },
    { id: 'bypass', label: 'Bypass List', icon: <ListFilter size={15} /> },
    { id: 'settings', label: 'Settings & Backup', icon: <Settings size={15} /> },
  ];

  return (
    <div className="options-shell">
      <aside className="sidebar">
        <div className="sidebar-brand">
          <Shield size={20} color="#10b981" />
          <div>
            <div style={{ fontWeight: 700, fontSize: 15 }}>KiwiProxy</div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Open Proxy Manager</div>
          </div>
        </div>
        {navItems.map((item) => (
          <button
            key={item.id}
            className={`nav-item ${section === item.id ? 'active' : ''}`}
            onClick={() => setSection(item.id)}
          >
            {item.icon}
            {item.label}
          </button>
        ))}
      </aside>

      <main className="main-content">
        {/* PROXIES SECTION */}
        {section === 'proxies' && (
          <>
            <div className="page-header">
              <div>
                <h1 className="page-title">Proxies</h1>
                <p className="page-sub">
                  Manage manual proxies, imported lists, and proxies synced from optional providers.
                </p>
              </div>
              <button
                className="btn btn-primary"
                onClick={() =>
                  setEditingProxy({ protocol: 'http', color: PROFILE_COLORS[0], source: 'manual' })
                }
              >
                <Plus size={14} /> Add Custom Proxy
              </button>
            </div>

            {editingProxy && (
              <div className="card">
                <div className="card-title">
                  <span>{editingProxy.id ? 'Edit Proxy' : 'New Custom Proxy'}</span>
                  <button className="btn btn-sm" onClick={() => setEditingProxy(null)}>
                    Cancel
                  </button>
                </div>
                <div className="grid-3">
                  <div className="field">
                    <label>Name</label>
                    <input
                      className="input"
                      placeholder="My US Proxy"
                      value={editingProxy.name ?? ''}
                      onChange={(e) => setEditingProxy({ ...editingProxy, name: e.target.value })}
                    />
                  </div>
                  <div className="field">
                    <label>Protocol</label>
                    <select
                      className="select"
                      value={editingProxy.protocol ?? 'http'}
                      onChange={(e) =>
                        setEditingProxy({
                          ...editingProxy,
                          protocol: e.target.value as ProxyProtocol,
                        })
                      }
                    >
                      <option value="http">HTTP</option>
                      <option value="https">HTTPS</option>
                      <option value="socks5">SOCKS5</option>
                      <option value="socks4">SOCKS4</option>
                      <option value="quic">QUIC</option>
                    </select>
                  </div>
                  <div className="field">
                    <label>Country Code (2-letter)</label>
                    <input
                      className="input"
                      placeholder="US, HK, SG…"
                      maxLength={2}
                      value={editingProxy.countryCode ?? ''}
                      onChange={(e) =>
                        setEditingProxy({ ...editingProxy, countryCode: e.target.value })
                      }
                    />
                  </div>
                </div>
                <div className="grid-2">
                  <div className="field">
                    <label>Host / IP</label>
                    <input
                      className="input"
                      placeholder="1.2.3.4 or proxy.example.com"
                      value={editingProxy.host ?? ''}
                      onChange={(e) => setEditingProxy({ ...editingProxy, host: e.target.value })}
                    />
                  </div>
                  <div className="field">
                    <label>Port</label>
                    <input
                      className="input"
                      type="number"
                      placeholder="8080"
                      value={editingProxy.port ?? ''}
                      onChange={(e) =>
                        setEditingProxy({ ...editingProxy, port: Number(e.target.value) })
                      }
                    />
                  </div>
                </div>
                <div className="grid-2">
                  <div className="field">
                    <label>Username (optional)</label>
                    <input
                      className="input"
                      value={editingProxy.username ?? ''}
                      onChange={(e) =>
                        setEditingProxy({ ...editingProxy, username: e.target.value })
                      }
                    />
                  </div>
                  <div className="field">
                    <label>Password (optional)</label>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        className="input"
                        type={showPassword ? 'text' : 'password'}
                        value={editingProxy.password ?? ''}
                        onChange={(e) =>
                          setEditingProxy({ ...editingProxy, password: e.target.value })
                        }
                      />
                      <button
                        type="button"
                        className="btn btn-sm"
                        title={showPassword ? 'Hide password' : 'Show password'}
                        onClick={() => setShowPassword((v) => !v)}
                      >
                        {showPassword ? <EyeOff size={13} /> : <Eye size={13} />}
                      </button>
                    </div>
                  </div>
                </div>
                {!supportsSocksAuth() &&
                  (editingProxy.protocol === 'socks5' || editingProxy.protocol === 'socks4') &&
                  Boolean(editingProxy.username?.trim()) && (
                    <div
                      style={{
                        fontSize: 12,
                        color: '#fbbf24',
                        marginBottom: 10,
                        lineHeight: 1.4,
                      }}
                    >
                      Note: Chromium does not support username/password authentication for SOCKS
                      proxies via <code>webRequest.onAuthRequired</code>. Use HTTP/HTTPS,
                      IP-whitelisted SOCKS5, or Firefox instead.
                    </div>
                  )}
                <div className="grid-2">
                  <div className="field">
                    <label>Failover Backup Proxy (optional)</label>
                    <select
                      className="select"
                      value={editingProxy.failoverProxyId ?? ''}
                      onChange={(e) =>
                        setEditingProxy({
                          ...editingProxy,
                          failoverProxyId: e.target.value || undefined,
                        })
                      }
                    >
                      <option value="">None (no automatic failover)</option>
                      {state.proxies
                        .filter((p) => p.id !== editingProxy.id)
                        .map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} ({p.protocol}://{p.host}:{p.port})
                          </option>
                        ))}
                    </select>
                  </div>
                  <div className="field">
                    <label>Note (optional)</label>
                    <input
                      className="input"
                      placeholder="e.g. Residential US East, Work VPN"
                      value={editingProxy.note ?? ''}
                      onChange={(e) => setEditingProxy({ ...editingProxy, note: e.target.value })}
                    />
                  </div>
                </div>
                <div className="field">
                  <label>Badge Color</label>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', paddingTop: 4 }}>
                    {PROFILE_COLORS.map((c) => {
                      const selected = (editingProxy.color || PROFILE_COLORS[0]) === c;
                      return (
                        <button
                          key={c}
                          type="button"
                          className={`color-swatch ${selected ? 'selected' : ''}`}
                          style={{ backgroundColor: c }}
                          title={c}
                          onClick={() => setEditingProxy({ ...editingProxy, color: c })}
                        />
                      );
                    })}
                  </div>
                </div>
                <button className="btn btn-primary" onClick={() => void saveProxy()}>
                  Save Proxy
                </button>
              </div>
            )}

            <div className="card">
              <div style={{ display: 'flex', gap: 10, marginBottom: 12 }}>
                <input
                  className="input"
                  placeholder="Filter by name, IP, country, or source…"
                  value={proxySearch}
                  onChange={(e) => setProxySearch(e.target.value)}
                />
                {filteredProxies.length > 0 && (
                  <button
                    className="btn"
                    onClick={() => void copyFilteredProxies()}
                    title="Copy all filtered proxies as protocol://user:pass@host:port lines"
                  >
                    <Copy size={13} /> Copy List ({filteredProxies.length})
                  </button>
                )}
              </div>

              {filteredProxies.length === 0 ? (
                <div className="empty-state">
                  No proxies yet. Add a custom proxy above, import a list/cURL below, or connect an
                  optional provider in <strong>Providers</strong>.
                </div>
              ) : (
                <table className="table">
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Endpoint</th>
                      <th>Auth</th>
                      <th>Source</th>
                      <th style={{ textAlign: 'right' }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredProxies.map((p) => {
                      const isAct = state.active.mode === 'proxy' && state.active.proxyId === p.id;
                      const expiry = formatExpiryBadge(p.expiresAt);
                      const hasSocksAuth =
                        !supportsSocksAuth() &&
                        (p.protocol === 'socks5' || p.protocol === 'socks4') &&
                        Boolean(p.username);
                      const testRes = proxyTestResults[p.id];
                      const failoverTarget = p.failoverProxyId
                        ? state.proxies.find((f) => f.id === p.failoverProxyId)
                        : null;
                      return (
                        <tr key={p.id}>
                          <td>
                            {p.color && (
                              <span
                                className="color-dot"
                                style={{ backgroundColor: p.color, marginRight: 6 }}
                              />
                            )}
                            <strong>
                              {countryCodeToFlag(p.countryCode)} {p.name}
                            </strong>
                            {expiry && (
                              <span
                                className={`pill ${
                                  expiry.severity === 'expired'
                                    ? 'pill-red'
                                    : expiry.severity === 'soon'
                                      ? 'pill-amber'
                                      : 'pill-green'
                                }`}
                                style={{ marginLeft: 6 }}
                              >
                                {expiry.label}
                              </span>
                            )}
                            {failoverTarget && (
                              <span
                                className="pill pill-blue"
                                style={{ marginLeft: 6 }}
                                title={`Automatic failover to ${failoverTarget.name}`}
                              >
                                Failover: {failoverTarget.name}
                              </span>
                            )}
                            {testRes && (
                              <span
                                className={`pill ${testRes.ok ? 'pill-green' : 'pill-red'}`}
                                style={{ marginLeft: 6 }}
                                title={
                                  testRes.ok
                                    ? `${testRes.ip ?? ''} (${testRes.latencyMs ?? 0}ms)`
                                    : testRes.error
                                }
                              >
                                {testRes.ok
                                  ? `${testRes.latencyMs ?? 0}ms${testRes.countryCode ? ` · ${testRes.countryCode}` : ''}`
                                  : 'Failed'}
                              </span>
                            )}
                          </td>
                          <td>
                            <code>
                              {p.protocol}://{p.host}:{p.port}
                            </code>
                          </td>
                          <td>
                            {p.username ? 'User/Pass' : 'None / IP'}
                            {hasSocksAuth && (
                              <span
                                className="pill pill-amber"
                                style={{ marginLeft: 6 }}
                                title="Chromium does not support username/password auth for SOCKS proxies"
                              >
                                SOCKS N/A
                              </span>
                            )}
                          </td>
                          <td>
                            <span
                              className={`pill ${p.source !== 'manual' ? 'pill-green' : 'pill-blue'}`}
                            >
                              {p.source === 'manual'
                                ? 'Manual'
                                : getProviderAdapter(p.source)?.displayName ?? p.source}
                            </span>
                          </td>
                          <td>
                            <div className="row-actions">
                              <button
                                className={`btn btn-sm ${isAct ? 'btn-danger' : 'btn-primary'}`}
                                onClick={() => void connectProxy(p.id)}
                              >
                                {isAct ? 'Disconnect' : 'Connect'}
                              </button>
                              <button
                                className="btn btn-sm"
                                title="Test proxy latency and egress IP"
                                disabled={testingProxyId === p.id}
                                onClick={() => void testProxyHealth(p.id)}
                              >
                                {testingProxyId === p.id ? 'Testing…' : 'Test'}
                              </button>
                              <button
                                className="btn btn-sm"
                                title="Copy proxy URL"
                                onClick={() => void copyProxyUrl(p)}
                              >
                                <Copy size={12} />
                              </button>
                              <button
                                className="btn btn-sm"
                                title="Copy as cURL command"
                                onClick={() => void copyProxyCurl(p)}
                              >
                                <Terminal size={12} />
                              </button>
                              <button
                                className="btn btn-sm"
                                onClick={() => {
                                  setShowPassword(false);
                                  setEditingProxy(p);
                                }}
                              >
                                Edit
                              </button>
                              <button
                                className="btn btn-sm"
                                title="Duplicate as custom proxy"
                                onClick={() => duplicateProxy(p)}
                              >
                                Clone
                              </button>
                              <button
                                className="btn btn-sm btn-danger"
                                onClick={() => void deleteProxy(p.id)}
                              >
                                <Trash2 size={12} />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>

            <div className="grid-2">
              <div className="card">
                <div className="card-title">Import from cURL</div>
                <textarea
                  className="textarea"
                  rows={3}
                  placeholder="curl -x http://user:pass@1.2.3.4:8080 https://example.com"
                  value={curlInput}
                  onChange={(e) => setCurlInput(e.target.value)}
                />
                <div style={{ marginTop: 8 }}>
                  <button className="btn" onClick={() => void handleImportCurl()}>
                    Parse &amp; Import cURL
                  </button>
                </div>
              </div>

              <div className="card">
                <div className="card-title">Bulk Import (Lines or JSON)</div>
                <textarea
                  className="textarea"
                  rows={3}
                  placeholder={'host:port:user:pass\nhttp://user:pass@host:port\nsocks5://host:port'}
                  value={bulkInput}
                  onChange={(e) => setBulkInput(e.target.value)}
                />
                <div style={{ marginTop: 8 }}>
                  <button className="btn" onClick={() => void handleImportBulk()}>
                    Import Bulk List
                  </button>
                </div>
              </div>
            </div>
          </>
        )}

        {/* PROVIDERS SECTION */}
        {section === 'providers' && (
          <>
            <div className="page-header">
              <div>
                <h1 className="page-title">Proxy Providers</h1>
                <p className="page-sub">
                  Optional: connect pluggable proxy providers or URL/API subscriptions to auto-sync
                  proxies. KiwiProxy works standalone with manual proxies, PAC scripts, and
                  Auto-Switch rules even with no providers configured.
                </p>
              </div>
            </div>

            {state.providers.length === 0 && (
              <div className="card">
                <div className="empty-state" style={{ padding: '14px 8px' }}>
                  No providers configured — running in standalone mode. Add an optional provider
                  plugin or URL subscription below whenever you want automatic proxy syncing.
                </div>
              </div>
            )}

            {state.providers.map((prov) => {
              const adapter = getProviderAdapter(prov.type);
              return (
                <div className="card" key={prov.id}>
                  <div className="card-title">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span>{prov.name}</span>
                      <span className={`pill ${prov.authenticated ? 'pill-green' : 'pill-amber'}`}>
                        {prov.authenticated ? 'Connected' : 'Not Connected'}
                      </span>
                      <span className="pill">{prov.proxyCount ?? 0} proxies</span>
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      {adapter?.loginUrl && (
                        <button
                          className="btn btn-sm"
                          onClick={() => chrome.tabs.create({ url: adapter.loginUrl! })}
                        >
                          Login on {adapter.displayName} <ExternalLink size={12} />
                        </button>
                      )}
                      <button
                        className="btn btn-sm btn-primary"
                        disabled={syncingId === prov.id}
                        onClick={() => void syncProvider(prov.id)}
                      >
                        <RefreshCw size={12} className={syncingId === prov.id ? 'spin' : ''} />
                        Sync Now
                      </button>
                      <button
                        className="btn btn-sm btn-danger"
                        onClick={() => void deleteProvider(prov.id)}
                        title="Remove provider and its synced proxies"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>

                  <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 10 }}>
                    {prov.type === 'subscription'
                      ? `URL: ${prov.subscriptionUrl}`
                      : adapter?.description ?? 'Configured proxy provider.'}
                    {prov.lastSyncedAt && (
                      <div>Last synced: {new Date(prov.lastSyncedAt).toLocaleString()}</div>
                    )}
                    {prov.lastError && (
                      <div style={{ color: '#fca5a5', marginTop: 4 }}>{prov.lastError}</div>
                    )}
                  </div>

                  <div className="grid-2">
                    <div className="field">
                      <label>Auto-sync Interval (minutes)</label>
                      <input
                        className="input"
                        type="number"
                        min={5}
                        value={
                          providerDrafts[prov.id]?.autoSyncMinutes ?? String(prov.autoSyncMinutes)
                        }
                        onChange={(e) =>
                          setProviderDrafts((prev) => ({
                            ...prev,
                            [prov.id]: {
                              autoSyncMinutes: e.target.value,
                              token: prev[prov.id]?.token ?? prov.token ?? '',
                            },
                          }))
                        }
                        onBlur={() => {
                          const draft = providerDrafts[prov.id];
                          if (!draft) return;
                          const nextMinutes = Math.max(
                            5,
                            Math.floor(Number(draft.autoSyncMinutes)) || 15
                          );
                          setProviderDrafts((prev) => ({
                            ...prev,
                            [prov.id]: { ...draft, autoSyncMinutes: String(nextMinutes) },
                          }));
                          if (nextMinutes !== prov.autoSyncMinutes) {
                            void updateProvider({ ...prov, autoSyncMinutes: nextMinutes });
                          }
                        }}
                      />
                    </div>
                    <div className="field">
                      <label>
                        {adapter?.authKind === 'cookie-or-token'
                          ? 'Optional Bearer Token Override'
                          : 'Optional Authorization Token'}
                      </label>
                      <input
                        className="input"
                        type="password"
                        placeholder={
                          adapter?.authKind === 'cookie-or-token'
                            ? 'Leave blank to use browser session cookie'
                            : 'Optional Bearer / API token'
                        }
                        value={providerDrafts[prov.id]?.token ?? prov.token ?? ''}
                        onChange={(e) =>
                          setProviderDrafts((prev) => ({
                            ...prev,
                            [prov.id]: {
                              autoSyncMinutes:
                                prev[prov.id]?.autoSyncMinutes ?? String(prov.autoSyncMinutes),
                              token: e.target.value,
                            },
                          }))
                        }
                        onBlur={() => {
                          const draft = providerDrafts[prov.id];
                          if (!draft) return;
                          const nextToken = draft.token.trim() || undefined;
                          if (nextToken !== (prov.token || undefined)) {
                            void updateProvider({ ...prov, token: nextToken });
                          }
                        }}
                      />
                    </div>
                  </div>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4 }}>
                    <input
                      type="checkbox"
                      checked={prov.enabled}
                      onChange={(e) =>
                        void updateProvider({ ...prov, enabled: e.target.checked })
                      }
                    />
                    <span>Enable automatic background sync for this provider</span>
                  </label>
                </div>
              );
            })}

            {listProviderAdapters().some((a) => a.type !== 'subscription') && (
              <div className="card">
                <div className="card-title">Available Provider Plugins</div>
                <p style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 12 }}>
                  Enable any built-in provider plugin below, or add any third-party provider via
                  URL Subscription.
                </p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {listProviderAdapters()
                    .filter((adapter) => adapter.type !== 'subscription')
                    .map((adapter) => {
                      const alreadyAdded =
                        Boolean(adapter.singleton) &&
                        state.providers.some((p) => p.type === adapter.type);
                      return (
                        <div
                          key={adapter.type}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 12,
                            padding: '10px 12px',
                            border: '1px solid var(--border)',
                            borderRadius: 'var(--radius)',
                          }}
                        >
                          <div>
                            <div style={{ fontWeight: 600, fontSize: 13 }}>
                              {adapter.displayName}
                            </div>
                            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
                              {adapter.description}
                            </div>
                          </div>
                          <button
                            className={`btn btn-sm ${alreadyAdded ? '' : 'btn-primary'}`}
                            disabled={alreadyAdded}
                            onClick={() => void addBuiltInProvider(adapter.type)}
                          >
                            {alreadyAdded ? (
                              'Added'
                            ) : (
                              <>
                                <Plus size={13} /> Add {adapter.displayName}
                              </>
                            )}
                          </button>
                        </div>
                      );
                    })}
                </div>
              </div>
            )}

            <div className="card">
              <div className="card-title">Add URL Subscription / External Proxy API</div>
              <p style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 12 }}>
                Works with Webshare download URLs, IPRoyal, Smartproxy/Decodo, or any plain-text /
                JSON proxy list endpoint.
              </p>
              <div className="grid-2">
                <div className="field">
                  <label>Provider Name</label>
                  <input
                    className="input"
                    placeholder="e.g. Webshare, Work Proxies"
                    value={newSubName}
                    onChange={(e) => setNewSubName(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label>Auto-sync Minutes</label>
                  <input
                    className="input"
                    type="number"
                    min={5}
                    value={newSubMinutes}
                    onChange={(e) => setNewSubMinutes(Number(e.target.value))}
                  />
                </div>
              </div>
              <div className="field">
                <label>Subscription URL</label>
                <input
                  className="input"
                  placeholder="https://proxy.webshare.io/api/v2/proxy/list/download/..."
                  value={newSubUrl}
                  onChange={(e) => setNewSubUrl(e.target.value)}
                />
              </div>
              <div className="field">
                <label>Authorization Token (optional)</label>
                <input
                  className="input"
                  type="password"
                  placeholder="Optional Bearer token"
                  value={newSubToken}
                  onChange={(e) => setNewSubToken(e.target.value)}
                />
              </div>
              <button className="btn btn-primary" onClick={() => void addSubscriptionProvider()}>
                <Plus size={14} /> Add &amp; Sync Provider
              </button>
            </div>
          </>
        )}

        {/* AUTO-SWITCH SECTION */}
        {section === 'rules' && (
          <>
            <div className="page-header">
              <div>
                <h1 className="page-title">Auto-Switch Rules</h1>
                <p className="page-sub">
                  Route specific domains or URL patterns through chosen proxies or DIRECT.
                </p>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="btn" onClick={() => setShowPacPreview(!showPacPreview)}>
                  {showPacPreview ? 'Hide' : 'Preview'} Generated PAC
                </button>
                <button
                  className="btn"
                  onClick={downloadCompiledPac}
                  title="Download compiled Auto-Switch PAC file"
                >
                  <Download size={14} /> .pac
                </button>
                <button
                  className="btn btn-primary"
                  onClick={async () => {
                    const r = await sendRuntimeMessage({
                      type: 'SET_ACTIVE',
                      active: {
                        ...state.active,
                        mode: 'auto-switch',
                        proxyId: undefined,
                        pacId: undefined,
                        autoSwitchFallbackId: state.active.autoSwitchFallbackId || 'direct',
                      },
                    });
                    if (r.state) {
                      setState(r.state);
                      notify('Auto-Switch activated');
                    }
                  }}
                >
                  {state.active.mode === 'auto-switch' ? 'Active' : 'Activate Auto-Switch'}
                </button>
              </div>
            </div>

            <div className="card">
              <div className="grid-3">
                <div className="field">
                  <label>Match Type</label>
                  <select
                    className="select"
                    value={ruleType}
                    onChange={(e) => setRuleType(e.target.value as RuleMatchType)}
                  >
                    <option value="domain">Domain (+ subdomains)</option>
                    <option value="wildcard">Wildcard (*)</option>
                    <option value="exact">Exact Host</option>
                    <option value="regex">Regex (URL)</option>
                  </select>
                </div>
                <div className="field">
                  <label>Pattern</label>
                  <input
                    className="input"
                    placeholder="example.com or *.internal.net"
                    value={rulePattern}
                    onChange={(e) => setRulePattern(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label>Route Via</label>
                  <select
                    className="select"
                    value={ruleTarget}
                    onChange={(e) => setRuleTarget(e.target.value)}
                  >
                    <option value="direct">DIRECT (No Proxy)</option>
                    {state.proxies.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.host}:{p.port})
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <button className="btn btn-primary" onClick={() => void addRule()}>
                  <Plus size={14} /> Add Rule
                </button>
                <button
                  className="btn"
                  onClick={() => setShowBulkRulesImport((v) => !v)}
                >
                  <Upload size={14} /> {showBulkRulesImport ? 'Hide Bulk Import' : 'Import AutoProxy / Domain List'}
                </button>
                {state.autoSwitchRules.length > 0 && (
                  <button
                    className="btn"
                    onClick={() => {
                      const text = exportRulesToAutoProxy(state.autoSwitchRules);
                      const blob = new Blob([text], { type: 'text/plain' });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = 'kiwi-proxy-rules.txt';
                      a.click();
                      URL.revokeObjectURL(url);
                      notify('Exported AutoProxy rule list');
                    }}
                  >
                    <Download size={14} /> Export AutoProxy (.txt)
                  </button>
                )}
              </div>

              {showBulkRulesImport && (
                <div style={{ marginTop: 12 }}>
                  <textarea
                    className="textarea"
                    rows={4}
                    placeholder={'Paste AutoProxy / SwitchyOmega / domain list (one per line, e.g. ||example.com, @@||direct.example.com, *.internal.net)'}
                    value={bulkRulesInput}
                    onChange={(e) => setBulkRulesInput(e.target.value)}
                  />
                  <div style={{ marginTop: 8 }}>
                    <button
                      className="btn btn-primary"
                      onClick={async () => {
                        const imported = parseBulkAutoSwitchRules(bulkRulesInput, ruleTarget);
                        if (imported.length === 0) {
                          notify('No valid rules found to import');
                          return;
                        }
                        const existingKeys = new Set(
                          state.autoSwitchRules.map(
                            (r) => `${r.matchType}:${r.pattern.toLowerCase()}:${r.targetId}`
                          )
                        );
                        const unique = imported.filter(
                          (r) => !existingKeys.has(`${r.matchType}:${r.pattern.toLowerCase()}:${r.targetId}`)
                        );
                        if (unique.length === 0) {
                          notify('All parsed rules already exist');
                          return;
                        }
                        await updateRules([...unique, ...state.autoSwitchRules]);
                        setBulkRulesInput('');
                        setShowBulkRulesImport(false);
                        notify(`Imported ${unique.length} rules`);
                      }}
                    >
                      <Plus size={14} /> Import Rules Using Selected Target
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="card">
              <div className="field" style={{ maxWidth: 340 }}>
                <label>Default Fallback (when no rule matches)</label>
                <select
                  className="select"
                  value={state.active.autoSwitchFallbackId || 'direct'}
                  onChange={async (e) => {
                    const r = await sendRuntimeMessage({
                      type: 'SET_ACTIVE',
                      active: { ...state.active, autoSwitchFallbackId: e.target.value },
                    });
                    if (r.state) setState(r.state);
                  }}
                >
                  <option value="direct">DIRECT</option>
                  {state.proxies.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.host}:{p.port})
                    </option>
                  ))}
                </select>
              </div>

              {state.autoSwitchRules.length === 0 ? (
                <div className="empty-state">No Auto-Switch rules yet.</div>
              ) : (
                <table className="table">
                  <thead>
                    <tr>
                      <th>On</th>
                      <th>Type</th>
                      <th>Pattern</th>
                      <th>Target</th>
                      <th style={{ textAlign: 'right' }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {state.autoSwitchRules.map((rule, idx) => {
                      const targetProxy = state.proxies.find((p) => p.id === rule.targetId);
                      return (
                        <tr key={rule.id}>
                          <td>
                            <input
                              type="checkbox"
                              checked={rule.enabled}
                              onChange={() =>
                                void updateRules(
                                  state.autoSwitchRules.map((r) =>
                                    r.id === rule.id ? { ...r, enabled: !r.enabled } : r
                                  )
                                )
                              }
                            />
                          </td>
                          <td>
                            {editingRuleId === rule.id ? (
                              <select
                                className="select"
                                style={{ padding: '4px 8px', fontSize: 12 }}
                                value={editRuleType}
                                onChange={(e) => setEditRuleType(e.target.value as RuleMatchType)}
                              >
                                <option value="domain">domain</option>
                                <option value="wildcard">wildcard</option>
                                <option value="exact">exact</option>
                                <option value="regex">regex</option>
                              </select>
                            ) : (
                              <span className="pill">{rule.matchType}</span>
                            )}
                          </td>
                          <td>
                            {editingRuleId === rule.id ? (
                              <input
                                className="input"
                                style={{ padding: '4px 8px', fontSize: 12 }}
                                value={editRulePattern}
                                onChange={(e) => setEditRulePattern(e.target.value)}
                              />
                            ) : (
                              <code>{rule.pattern}</code>
                            )}
                          </td>
                          <td>
                            <select
                              className="select"
                              style={{ padding: '4px 8px', fontSize: 12 }}
                              value={
                                rule.targetId === 'direct' || targetProxy
                                  ? rule.targetId
                                  : '__missing__'
                              }
                              onChange={(e) => {
                                if (e.target.value === '__missing__') return;
                                void updateRules(
                                  state.autoSwitchRules.map((r) =>
                                    r.id === rule.id ? { ...r, targetId: e.target.value } : r
                                  )
                                );
                              }}
                            >
                              <option value="direct">DIRECT</option>
                              {!targetProxy && rule.targetId !== 'direct' && (
                                <option value="__missing__">Missing proxy</option>
                              )}
                              {state.proxies.map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.name} ({p.host}:{p.port})
                                </option>
                              ))}
                            </select>
                          </td>
                          <td>
                            <div className="row-actions">
                              {editingRuleId === rule.id ? (
                                <>
                                  <button
                                    className="btn btn-sm btn-primary"
                                    onClick={() => {
                                      const pat = editRulePattern.trim();
                                      if (!pat) {
                                        notify('Pattern cannot be empty');
                                        return;
                                      }
                                      if (editRuleType === 'regex') {
                                        try {
                                          new RegExp(pat, 'i');
                                        } catch {
                                          notify('Invalid regular expression pattern');
                                          return;
                                        }
                                      }
                                      void updateRules(
                                        state.autoSwitchRules.map((r) =>
                                          r.id === rule.id
                                            ? { ...r, matchType: editRuleType, pattern: pat }
                                            : r
                                        )
                                      );
                                      setEditingRuleId(null);
                                      notify('Rule updated');
                                    }}
                                  >
                                    Save
                                  </button>
                                  <button
                                    className="btn btn-sm"
                                    onClick={() => setEditingRuleId(null)}
                                  >
                                    Cancel
                                  </button>
                                </>
                              ) : (
                                <>
                                  <button
                                    className="btn btn-sm"
                                    title="Edit rule pattern or match type"
                                    onClick={() => {
                                      setEditingRuleId(rule.id);
                                      setEditRuleType(rule.matchType);
                                      setEditRulePattern(rule.pattern);
                                    }}
                                  >
                                    Edit
                                  </button>
                                  <button
                                    className="btn btn-sm"
                                    disabled={idx === 0}
                                    title="Move rule up"
                                    onClick={() => moveRule(idx, -1)}
                                  >
                                    <ArrowUp size={12} />
                                  </button>
                                  <button
                                    className="btn btn-sm"
                                    disabled={idx === state.autoSwitchRules.length - 1}
                                    title="Move rule down"
                                    onClick={() => moveRule(idx, 1)}
                                  >
                                    <ArrowDown size={12} />
                                  </button>
                                  <button
                                    className="btn btn-sm btn-danger"
                                    onClick={() => {
                                      if (editingRuleId === rule.id) setEditingRuleId(null);
                                      void updateRules(
                                        state.autoSwitchRules.filter((r) => r.id !== rule.id)
                                      );
                                    }}
                                  >
                                    <Trash2 size={12} />
                                  </button>
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>

            {/* Rule Subscriptions (AutoProxy / GFWList / Domain Lists) */}
            <div className="card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                <div className="card-title" style={{ marginBottom: 0 }}>
                  Rule List Subscriptions (AutoProxy / GFWList / Domain Lists)
                </div>
                {state.ruleSubscriptions.length > 0 && (
                  <button
                    className="btn btn-sm"
                    disabled={syncingAllRuleSubs}
                    onClick={async () => {
                      setSyncingAllRuleSubs(true);
                      const r = await sendRuntimeMessage({ type: 'SYNC_ALL_RULE_SUBSCRIPTIONS' });
                      setSyncingAllRuleSubs(false);
                      if (r.state) setState(r.state);
                      const results = r.ruleSubscriptionResults ?? [];
                      const okCount = results.filter((x) => x.ok).length;
                      notify(
                        results.length > 0
                          ? `Synced ${okCount}/${results.length} rule lists`
                          : 'No enabled rule lists to sync'
                      );
                    }}
                  >
                    <RefreshCw size={12} className={syncingAllRuleSubs ? 'spin' : ''} /> Sync All Lists
                  </button>
                )}
              </div>
              <p style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 12 }}>
                Subscribe to remote AutoProxy, SwitchyOmega, Base64 GFWList, or plain domain lists and route matching sites automatically.
              </p>

              {/* 1-click Presets */}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 12, alignItems: 'center' }}>
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Quick Presets:</span>
                {RULE_SUBSCRIPTION_PRESETS.map((preset) => (
                  <button
                    key={preset.url}
                    className="btn btn-sm"
                    title={preset.description}
                    onClick={async () => {
                      const existing = state.ruleSubscriptions.find(
                        (s) => s.url.trim().toLowerCase() === preset.url.toLowerCase()
                      );
                      if (existing) {
                        setSyncingRuleSubId(existing.id);
                        const synced = await sendRuntimeMessage({
                          type: 'SYNC_RULE_SUBSCRIPTION',
                          id: existing.id,
                        });
                        setSyncingRuleSubId(null);
                        if (synced.state) setState(synced.state);
                        notify(
                          synced.ok
                            ? `Refreshed ${existing.name} (${synced.ruleSubscriptionResult?.ruleCount ?? 0} rules)`
                            : synced.error || 'Sync failed'
                        );
                        return;
                      }
                      const defaultTarget =
                        ruleSubTarget !== 'direct'
                          ? ruleSubTarget
                          : state.proxies[0]?.id ?? 'direct';
                      const sub: RuleSubscription = {
                        id: generateId('rsub'),
                        name: preset.name,
                        url: preset.url,
                        format: preset.format,
                        targetId: defaultTarget,
                        enabled: true,
                        autoSyncMinutes: 360,
                        ruleCount: 0,
                      };
                      const saved = await sendRuntimeMessage({
                        type: 'SAVE_RULE_SUBSCRIPTION',
                        subscription: sub,
                      });
                      if (saved.state) setState(saved.state);
                      setSyncingRuleSubId(sub.id);
                      const synced = await sendRuntimeMessage({
                        type: 'SYNC_RULE_SUBSCRIPTION',
                        id: sub.id,
                      });
                      setSyncingRuleSubId(null);
                      if (synced.state) setState(synced.state);
                      if (synced.ok) {
                        notify(
                          `Added ${preset.name} (${synced.ruleSubscriptionResult?.ruleCount ?? 0} rules)`
                        );
                      } else {
                        notify(synced.error || `Saved ${preset.name}, sync failed`);
                      }
                    }}
                  >
                    <Plus size={12} /> {preset.name}
                  </button>
                ))}
              </div>

              <div className="grid-3">
                <div className="field">
                  <label>List Name</label>
                  <input
                    className="input"
                    placeholder="e.g. GFWList or Work Domains"
                    value={ruleSubName}
                    onChange={(e) => setRuleSubName(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label>Subscription URL</label>
                  <input
                    className="input"
                    placeholder="https://raw.githubusercontent.com/.../gfwlist.txt"
                    value={ruleSubUrl}
                    onChange={(e) => setRuleSubUrl(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label>Route Matching Sites Via</label>
                  <select
                    className="select"
                    value={ruleSubTarget}
                    onChange={(e) => setRuleSubTarget(e.target.value)}
                  >
                    <option value="direct">DIRECT (No Proxy)</option>
                    {state.proxies.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.host}:{p.port})
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid-3">
                <div className="field">
                  <label>List Format</label>
                  <select
                    className="select"
                    value={ruleSubFormat}
                    onChange={(e) => setRuleSubFormat(e.target.value as RuleSubscriptionFormat)}
                  >
                    <option value="auto">Auto-Detect (AutoProxy / Base64 / Domains)</option>
                    <option value="autoproxy">AutoProxy / GFWList / SwitchyOmega</option>
                    <option value="domains">Plain Domain / Hosts List</option>
                  </select>
                </div>
                <div className="field">
                  <label>Auto-Sync Interval (minutes)</label>
                  <input
                    className="input"
                    type="number"
                    min={15}
                    value={ruleSubMinutes}
                    onChange={(e) => setRuleSubMinutes(Number(e.target.value))}
                  />
                </div>
                <div className="field">
                  <label>Bearer Token (optional)</label>
                  <input
                    className="input"
                    type="password"
                    placeholder="Optional Authorization token"
                    value={ruleSubToken}
                    onChange={(e) => setRuleSubToken(e.target.value)}
                  />
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  className="btn btn-primary"
                  onClick={async () => {
                    const name = ruleSubName.trim();
                    const url = ruleSubUrl.trim();
                    if (!name || !url) {
                      notify('List Name and Subscription URL are required');
                      return;
                    }
                    try {
                      const parsed = new URL(url);
                      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
                        notify('Subscription URL must start with http:// or https://');
                        return;
                      }
                    } catch {
                      notify('Invalid Subscription URL');
                      return;
                    }
                    const existing = editingRuleSubId
                      ? state.ruleSubscriptions.find((s) => s.id === editingRuleSubId)
                      : undefined;
                    const sub: RuleSubscription = {
                      ...(existing ?? {}),
                      id: existing?.id ?? generateId('rsub'),
                      name,
                      url,
                      format: ruleSubFormat,
                      targetId: ruleSubTarget,
                      enabled: existing?.enabled ?? true,
                      autoSyncMinutes: Math.max(15, Number(ruleSubMinutes) || 360),
                      token: ruleSubToken.trim() || undefined,
                      ruleCount: existing?.ruleCount ?? 0,
                    };
                    const saved = await sendRuntimeMessage({
                      type: 'SAVE_RULE_SUBSCRIPTION',
                      subscription: sub,
                    });
                    if (!saved.ok) {
                      notify(saved.error || 'Failed to save rule list');
                      return;
                    }
                    if (saved.state) {
                      setState(saved.state);
                      setEditingRuleSubId(null);
                      setRuleSubName('');
                      setRuleSubUrl('');
                      setRuleSubToken('');
                      setRuleSubFormat('auto');
                      setRuleSubMinutes(360);
                    }
                    setSyncingRuleSubId(sub.id);
                    const synced = await sendRuntimeMessage({
                      type: 'SYNC_RULE_SUBSCRIPTION',
                      id: sub.id,
                    });
                    setSyncingRuleSubId(null);
                    if (synced.state) setState(synced.state);
                    if (synced.ok) {
                      notify(`Synced ${name} (${synced.ruleSubscriptionResult?.ruleCount ?? 0} rules)`);
                    } else {
                      notify(synced.error || 'Saved list, but sync failed');
                    }
                  }}
                >
                  <Plus size={14} /> {editingRuleSubId ? 'Update & Sync Rule List' : 'Add & Sync Rule List'}
                </button>
                {editingRuleSubId && (
                  <button
                    className="btn"
                    onClick={() => {
                      setEditingRuleSubId(null);
                      setRuleSubName('');
                      setRuleSubUrl('');
                      setRuleSubToken('');
                      setRuleSubFormat('auto');
                      setRuleSubTarget('direct');
                      setRuleSubMinutes(360);
                    }}
                  >
                    Cancel Edit
                  </button>
                )}
              </div>

              {state.ruleSubscriptions.length > 0 && (
                <table className="table" style={{ marginTop: 14 }}>
                  <thead>
                    <tr>
                      <th>On</th>
                      <th>Rule List</th>
                      <th>Rules</th>
                      <th>Target</th>
                      <th style={{ textAlign: 'right' }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {state.ruleSubscriptions.map((sub) => {
                      const targetProxy = state.proxies.find((p) => p.id === sub.targetId);
                      return (
                        <tr key={sub.id}>
                          <td>
                            <input
                              type="checkbox"
                              checked={sub.enabled}
                              onChange={async () => {
                                const r = await sendRuntimeMessage({
                                  type: 'SAVE_RULE_SUBSCRIPTION',
                                  subscription: { ...sub, enabled: !sub.enabled },
                                });
                                if (r.state) setState(r.state);
                              }}
                            />
                          </td>
                          <td>
                            <div>
                              <strong>{sub.name}</strong>{' '}
                              <span className="pill">{sub.format}</span>
                            </div>
                            <div
                              style={{
                                fontSize: 11,
                                color: 'var(--text-muted)',
                                maxWidth: 280,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                              title={sub.url}
                            >
                              {sub.url}
                            </div>
                            {sub.lastSyncedAt && (
                              <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                                Synced: {new Date(sub.lastSyncedAt).toLocaleString()}
                              </div>
                            )}
                            {sub.lastError && (
                              <div style={{ fontSize: 11, color: '#fca5a5' }}>{sub.lastError}</div>
                            )}
                          </td>
                          <td>
                            <span className={`pill ${sub.ruleCount > 0 ? 'pill-green' : 'pill-amber'}`}>
                              {sub.ruleCount}
                            </span>
                          </td>
                          <td>
                            <select
                              className="select"
                              style={{ padding: '4px 8px', fontSize: 12 }}
                              value={
                                sub.targetId === 'direct' || targetProxy
                                  ? sub.targetId
                                  : '__missing__'
                              }
                              onChange={async (e) => {
                                if (e.target.value === '__missing__') return;
                                const r = await sendRuntimeMessage({
                                  type: 'SAVE_RULE_SUBSCRIPTION',
                                  subscription: { ...sub, targetId: e.target.value },
                                });
                                if (r.state) setState(r.state);
                              }}
                            >
                              <option value="direct">DIRECT</option>
                              {!targetProxy && sub.targetId !== 'direct' && (
                                <option value="__missing__">Missing proxy</option>
                              )}
                              {state.proxies.map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.name} ({p.host}:{p.port})
                                </option>
                              ))}
                            </select>
                          </td>
                          <td>
                            <div className="row-actions">
                              <button
                                className="btn btn-sm"
                                title="Edit rule list"
                                onClick={() => {
                                  setEditingRuleSubId(sub.id);
                                  setRuleSubName(sub.name);
                                  setRuleSubUrl(sub.url);
                                  setRuleSubFormat(sub.format);
                                  setRuleSubTarget(sub.targetId);
                                  setRuleSubMinutes(sub.autoSyncMinutes);
                                  setRuleSubToken(sub.token ?? '');
                                }}
                              >
                                Edit
                              </button>
                              <button
                                className="btn btn-sm"
                                disabled={syncingRuleSubId === sub.id}
                                title="Sync rule list now"
                                onClick={async () => {
                                  setSyncingRuleSubId(sub.id);
                                  const r = await sendRuntimeMessage({
                                    type: 'SYNC_RULE_SUBSCRIPTION',
                                    id: sub.id,
                                  });
                                  setSyncingRuleSubId(null);
                                  if (r.state) setState(r.state);
                                  if (r.ok) {
                                    notify(
                                      `Synced ${sub.name} (${r.ruleSubscriptionResult?.ruleCount ?? 0} rules)`
                                    );
                                  } else {
                                    notify(r.error || 'Sync failed');
                                  }
                                }}
                              >
                                <RefreshCw
                                  size={12}
                                  className={syncingRuleSubId === sub.id ? 'spin' : ''}
                                />
                              </button>
                              <button
                                className="btn btn-sm btn-danger"
                                title="Delete rule list"
                                onClick={async () => {
                                  const r = await sendRuntimeMessage({
                                    type: 'DELETE_RULE_SUBSCRIPTION',
                                    id: sub.id,
                                  });
                                  if (r.state) {
                                    setState(r.state);
                                    notify(`Deleted ${sub.name}`);
                                  }
                                }}
                              >
                                <Trash2 size={12} />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>

            <div className="card">
              <div className="card-title">Test URL Against Rules</div>
              <div className="field" style={{ marginBottom: 8 }}>
                <input
                  className="input"
                  placeholder="Enter a URL or hostname, e.g. https://api.example.com/v1 or 192.168.1.5"
                  value={ruleTestUrl}
                  onChange={(e) => setRuleTestUrl(e.target.value)}
                />
              </div>
              {ruleTestUrl.trim() && (
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  {!ruleTestResult ? (
                    <span style={{ color: '#fca5a5' }}>Invalid URL or hostname</span>
                  ) : (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                      <span
                        className={`pill ${
                          ruleTestResult.pacDirective === 'DIRECT' ? 'pill-blue' : 'pill-green'
                        }`}
                      >
                        {ruleTestResult.targetLabel}
                      </span>
                      <code>{ruleTestResult.pacDirective}</code>
                      <span>
                        {ruleTestResult.matchedBy === 'rule' && ruleTestResult.rule
                          ? `Matched ${ruleTestResult.rule.matchType} rule: ${ruleTestResult.rule.pattern}`
                          : ruleTestResult.matchedBy === 'subscription' && ruleTestResult.subscription
                            ? `Matched rule list: ${ruleTestResult.subscription.name}`
                            : ruleTestResult.matchedBy === 'bypass'
                              ? `Matched bypass entry: ${ruleTestResult.bypassEntry}`
                              : ruleTestResult.matchedBy === 'plain-host'
                                ? 'Matched local plain hostname'
                                : 'No rule matched — using default fallback'}
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>

            {showPacPreview && (
              <div className="card">
                <div className="card-title">Compiled Auto-Switch PAC Script</div>
                <textarea className="textarea" rows={12} readOnly value={compiledAutoSwitchPac} />
              </div>
            )}
          </>
        )}

        {/* PAC SCRIPTS SECTION */}
        {section === 'pac' && (
          <>
            <div className="page-header">
              <div>
                <h1 className="page-title">PAC Scripts</h1>
                <p className="page-sub">Add inline FindProxyForURL scripts or remote PAC URLs.</p>
              </div>
            </div>

            <div className="card">
              <div className="grid-2">
                <div className="field">
                  <label>Script Name</label>
                  <input
                    className="input"
                    placeholder="Corporate PAC"
                    value={pacName}
                    onChange={(e) => setPacName(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label>Source Type</label>
                  <select
                    className="select"
                    value={pacMode}
                    onChange={(e) => setPacMode(e.target.value as 'inline' | 'url')}
                  >
                    <option value="inline">Inline JavaScript</option>
                    <option value="url">Remote PAC URL</option>
                  </select>
                </div>
              </div>
              {pacMode === 'url' ? (
                <div className="field">
                  <label>PAC URL</label>
                  <input
                    className="input"
                    placeholder="https://example.com/proxy.pac"
                    value={pacUrl}
                    onChange={(e) => setPacUrl(e.target.value)}
                  />
                </div>
              ) : (
                <div className="field">
                  <label>PAC Source Code</label>
                  {isFirefoxProxyApi() && (
                    <div
                      style={{
                        fontSize: 12,
                        color: '#fbbf24',
                        marginBottom: 8,
                        lineHeight: 1.4,
                      }}
                    >
                      Note: Firefox does not support inline PAC JavaScript strings via{' '}
                      <code>browser.proxy.settings</code>. Use a Remote PAC URL or Auto-Switch rules
                      instead.
                    </div>
                  )}
                  <textarea
                    className="textarea"
                    rows={6}
                    value={pacCode}
                    onChange={(e) => setPacCode(e.target.value)}
                  />
                </div>
              )}
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="btn btn-primary" onClick={() => void savePac()}>
                  <Plus size={14} /> {editingPacId ? 'Update PAC Script' : 'Save PAC Script'}
                </button>
                {editingPacId && (
                  <button
                    className="btn"
                    onClick={() => {
                      setEditingPacId(null);
                      setPacName('');
                      setPacMode('inline');
                      setPacUrl('');
                      setPacCode('function FindProxyForURL(url, host) {\n  return "DIRECT";\n}');
                    }}
                  >
                    Cancel Edit
                  </button>
                )}
              </div>
            </div>

            <div className="card">
              {state.pacScripts.length === 0 ? (
                <div className="empty-state">No PAC scripts saved yet.</div>
              ) : (
                <table className="table">
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Type</th>
                      <th style={{ textAlign: 'right' }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {state.pacScripts.map((pac) => {
                      const isAct = state.active.mode === 'pac' && state.active.pacId === pac.id;
                      return (
                        <tr key={pac.id}>
                          <td>
                            <strong>{pac.name}</strong>
                          </td>
                          <td>{pac.mode === 'url' ? pac.url : 'Inline script'}</td>
                          <td>
                            <div className="row-actions">
                              <button
                                className={`btn btn-sm ${isAct ? 'btn-danger' : 'btn-primary'}`}
                                onClick={async () => {
                                  const r = await sendRuntimeMessage({
                                    type: 'SET_ACTIVE',
                                    active: isAct
                                      ? {
                                          ...state.active,
                                          mode: 'direct',
                                          proxyId: undefined,
                                          pacId: undefined,
                                        }
                                      : {
                                          ...state.active,
                                          mode: 'pac',
                                          proxyId: undefined,
                                          pacId: pac.id,
                                        },
                                  });
                                  if (r.state) setState(r.state);
                                }}
                              >
                                {isAct ? 'Deactivate' : 'Activate'}
                              </button>
                              <button
                                className="btn btn-sm"
                                onClick={() => {
                                  setEditingPacId(pac.id);
                                  setPacName(pac.name);
                                  setPacMode(pac.mode);
                                  setPacUrl(pac.url ?? '');
                                  setPacCode(pac.code ?? '');
                                }}
                              >
                                Edit
                              </button>
                              <button
                                className="btn btn-sm btn-danger"
                                onClick={() => void deletePac(pac.id)}
                              >
                                <Trash2 size={12} />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </>
        )}

        {/* BYPASS LIST SECTION */}
        {section === 'bypass' && (
          <>
            <div className="page-header">
              <div>
                <h1 className="page-title">Bypass List</h1>
                <p className="page-sub">
                  Enter one rule per line. <code>iforgot.apple.com</code> bypasses only that host.
                  {' '}<code>*.apple.com</code> includes apple.com and all subdomains. CIDR ranges are also supported.
                </p>
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                {bypassDirty && <span className="pill pill-amber">Unsaved changes</span>}
                <button className="btn" onClick={() => void resetBypass()}>
                  Reset Defaults
                </button>
                <button className="btn btn-primary" onClick={() => void saveBypass()}>
                  Save Bypass List
                </button>
              </div>
            </div>
            <div className="card">
              <textarea
                className="textarea"
                rows={16}
                value={bypassText}
                onChange={(e) => {
                  setBypassText(e.target.value);
                  setBypassDirty(true);
                  bypassDirtyRef.current = true;
                }}
              />
            </div>
          </>
        )}

        {/* SETTINGS & BACKUP SECTION */}
        {section === 'settings' && (
          <>
            <div className="page-header">
              <div>
                <h1 className="page-title">Settings &amp; Backup</h1>
                <p className="page-sub">
                  Incognito behavior, WebRTC protection, and JSON backup/restore.
                </p>
              </div>
            </div>

            <div className="card">
              <div className="card-title">Incognito &amp; Privacy</div>
              <div className="grid-2">
                <div className="field">
                  <label>Default Proxy Scope</label>
                  <select
                    className="select"
                    value={state.settings.proxyScope}
                    onChange={async (e) => {
                      const r = await sendRuntimeMessage({
                        type: 'SAVE_SETTINGS',
                        settings: { proxyScope: e.target.value as 'regular' | 'regular_only' },
                      });
                      if (r.state) {
                        setState(r.state);
                        notify('Proxy scope updated');
                      }
                    }}
                  >
                    <option value="regular">Normal + Incognito (Recommended)</option>
                    <option value="regular_only">Normal Windows Only (Skip Incognito)</option>
                  </select>
                </div>

                <div className="field">
                  <label>Incognito Window Override</label>
                  <select
                    className="select"
                    value={state.settings.incognitoOverride}
                    onChange={async (e) => {
                      const r = await sendRuntimeMessage({
                        type: 'SAVE_SETTINGS',
                        settings: { incognitoOverride: e.target.value },
                      });
                      if (r.state) {
                        setState(r.state);
                        notify('Incognito override updated');
                      }
                    }}
                  >
                    <option value="inherit">Inherit from Default Scope</option>
                    <option value="direct">Always DIRECT in Incognito</option>
                    {state.proxies.map((p) => (
                      <option key={p.id} value={p.id}>
                        Always use {p.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {(controlStatus === 'controlled_by_other_extensions' ||
                controlStatus === 'not_controllable') && (
                <div
                  style={{
                    fontSize: 12,
                    color: '#fca5a5',
                    marginBottom: 8,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <AlertTriangle size={14} style={{ flexShrink: 0 }} />
                  <span>
                    {controlStatus === 'controlled_by_other_extensions'
                      ? 'Another browser extension currently controls proxy settings. Disable conflicting proxy extensions in chrome://extensions.'
                      : 'Proxy settings are locked by browser enterprise policy and cannot be modified.'}
                  </span>
                </div>
              )}

              {incognitoAllowed === false && (
                <div style={{ fontSize: 12, color: '#fbbf24', marginBottom: 8 }}>
                  Incognito access is currently disabled in Chrome. Enable &ldquo;Allow in
                  Incognito&rdquo; on <code>chrome://extensions</code> for Incognito proxy settings
                  and overrides to take effect.
                </div>
              )}

              <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 }}>
                <input
                  type="checkbox"
                  checked={state.settings.webrtcProtection}
                  onChange={async (e) => {
                    const r = await sendRuntimeMessage({
                      type: 'SAVE_SETTINGS',
                      settings: { webrtcProtection: e.target.checked },
                    });
                    if (r.state) setState(r.state);
                  }}
                />
                <span>
                  Enable WebRTC IP leak protection (<code>disable_non_proxied_udp</code> while proxy
                  is active)
                </span>
              </label>

              <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 }}>
                <input
                  type="checkbox"
                  checked={state.settings.showBadge}
                  onChange={async (e) => {
                    const r = await sendRuntimeMessage({
                      type: 'SAVE_SETTINGS',
                      settings: { showBadge: e.target.checked },
                    });
                    if (r.state) setState(r.state);
                  }}
                />
                <span>Show active proxy badge on toolbar icon</span>
              </label>

              <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 }}>
                <input
                  type="checkbox"
                  checked={state.settings.autoSyncEnabled}
                  onChange={async (e) => {
                    const r = await sendRuntimeMessage({
                      type: 'SAVE_SETTINGS',
                      settings: { autoSyncEnabled: e.target.checked },
                    });
                    if (r.state) {
                      setState(r.state);
                      notify(
                        e.target.checked
                          ? 'Background auto-sync enabled'
                          : 'Background auto-sync paused'
                      );
                    }
                  }}
                />
                <span>Enable periodic background auto-sync for proxy providers</span>
              </label>
              <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 12 }}>
                Keyboard shortcuts: <code>Alt+Shift+P</code> toggles proxy on/off,{' '}
                <code>Alt+Shift+R</code> rotates to the next proxy (customizable in{' '}
                <code>chrome://extensions/shortcuts</code>).
              </div>
            </div>

            <div className="card">
              <div className="card-title">Backup &amp; Restore</div>
              <p style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 12 }}>
                Export all custom proxies, Auto-Switch rules, PAC scripts, bypass list, and
                settings. Restore also supports importing existing Proxy-Cheap backup JSON files.
              </p>
              <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                <button className="btn btn-primary" onClick={() => void exportBackup()}>
                  <Download size={14} /> Export Backup JSON
                </button>
                <label className="btn" style={{ cursor: 'pointer' }}>
                  <Upload size={14} /> Import Backup JSON
                  <input
                    type="file"
                    accept="application/json,.json"
                    style={{ display: 'none' }}
                    onChange={importBackupFile}
                  />
                </label>
              </div>
            </div>
          </>
        )}
      </main>

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
