import type { AppSettings, AppState, ProviderAccount } from './types';

export const DEFAULT_BYPASS_LIST: string[] = [
  'localhost',
  '*.localhost',
  '127.0.0.1',
  '127.0.0.0/8',
  '::1',
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '169.254.0.0/16',
  '100.64.0.0/10',
  'fe80::/10',
  'fc00::/7',
  '*.local',
  '*.lan',
  '*.home.arpa',
  '*.internal',
  '*.ts.net',
];

export const DEFAULT_SETTINGS: AppSettings = {
  proxyScope: 'regular',
  incognitoOverride: 'inherit',
  webrtcProtection: true,
  autoSyncEnabled: true,
  bypassList: [...DEFAULT_BYPASS_LIST],
  showBadge: true,
};

export const DEFAULT_PROXY_CHEAP_PROVIDER: ProviderAccount = {
  id: 'provider-proxy-cheap',
  type: 'proxy-cheap',
  name: 'Proxy-Cheap',
  enabled: true,
  autoSyncMinutes: 15,
  authenticated: false,
};

export const DEFAULT_STATE: AppState = {
  proxies: [],
  pacScripts: [],
  autoSwitchRules: [],
  ruleSubscriptions: [],
  providers: [DEFAULT_PROXY_CHEAP_PROVIDER],
  active: {
    mode: 'direct',
    autoSwitchFallbackId: 'direct',
  },
  settings: { ...DEFAULT_SETTINGS },
};

export interface RuleSubscriptionPreset {
  name: string;
  url: string;
  format: 'auto' | 'autoproxy' | 'domains';
  description: string;
}

export const RULE_SUBSCRIPTION_PRESETS: RuleSubscriptionPreset[] = [
  {
    name: 'GFWList (Official AutoProxy)',
    url: 'https://raw.githubusercontent.com/gfwlist/gfwlist/master/gfwlist.txt',
    format: 'autoproxy',
    description: 'Community-maintained Base64 AutoProxy rule list (6,000+ domains)',
  },
  {
    name: 'GFWList (jsDelivr CDN)',
    url: 'https://cdn.jsdelivr.net/gh/gfwlist/gfwlist/gfwlist.txt',
    format: 'autoproxy',
    description: 'CDN mirror of GFWList AutoProxy rule list',
  },
];

export const PROFILE_COLORS = [
  '#10b981', // emerald
  '#3b82f6', // blue
  '#8b5cf6', // violet
  '#f59e0b', // amber
  '#ef4444', // red
  '#ec4899', // pink
  '#06b6d4', // cyan
  '#84cc16', // lime
];

export function countryCodeToFlag(code?: string): string {
  if (!code || code.length !== 2) return '🌐';
  const upper = code.toUpperCase();
  if (!/^[A-Z]{2}$/.test(upper)) return '🌐';
  return String.fromCodePoint(
    upper.charCodeAt(0) + 127397,
    upper.charCodeAt(1) + 127397
  );
}

export function generateId(prefix = 'id'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export interface ExpiryBadge {
  label: string;
  severity: 'expired' | 'soon' | 'ok';
}

export function formatExpiryBadge(
  expiresAt?: string,
  nowMs: number = Date.now()
): ExpiryBadge | null {
  if (!expiresAt) return null;
  const ts = Date.parse(expiresAt);
  if (!Number.isFinite(ts)) return null;
  const diffMs = ts - nowMs;
  if (diffMs <= 0) {
    return { label: 'Expired', severity: 'expired' };
  }
  const days = Math.ceil(diffMs / 86_400_000);
  if (days <= 7) {
    return { label: `Exp ${days}d`, severity: 'soon' };
  }
  return { label: `Exp ${days}d`, severity: 'ok' };
}

export function formatProxyUrl(proxy: {
  protocol: string;
  host: string;
  port: number;
  username?: string;
  password?: string;
}): string {
  const host = proxy.host.includes(':') && !proxy.host.startsWith('[')
    ? `[${proxy.host}]`
    : proxy.host;
  const auth = proxy.username
    ? `${encodeURIComponent(proxy.username)}:${encodeURIComponent(proxy.password ?? '')}@`
    : '';
  return `${proxy.protocol}://${auth}${host}:${proxy.port}`;
}

export function formatProxyCurl(proxy: {
  protocol: string;
  host: string;
  port: number;
  username?: string;
  password?: string;
}): string {
  return `curl -x ${JSON.stringify(formatProxyUrl(proxy))} https://api.ipify.org`;
}
