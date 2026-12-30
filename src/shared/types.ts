export type ProxyProtocol = 'http' | 'https' | 'socks4' | 'socks5' | 'quic';

export type ProxySource = 'manual' | 'proxy-cheap' | 'subscription';

export interface ProxyProfile {
  id: string;
  name: string;
  protocol: ProxyProtocol;
  host: string;
  port: number;
  username?: string;
  password?: string;
  source: ProxySource;
  providerId?: string;
  externalId?: string;
  countryCode?: string;
  proxyType?: string; // e.g. 'Residential', 'Datacenter', 'Mobile', 'ISP'
  color?: string;
  note?: string;
  favorite?: boolean;
  failoverProxyId?: string;
  whitelistedIps?: string[];
  expiresAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PacScript {
  id: string;
  name: string;
  mode: 'inline' | 'url';
  url?: string;
  code: string;
  color?: string;
  updatedAt: string;
}

export type RuleMatchType = 'wildcard' | 'domain' | 'exact' | 'regex';

export interface AutoSwitchRule {
  id: string;
  enabled: boolean;
  pattern: string;
  matchType: RuleMatchType;
  /** 'direct' | proxy profile id */
  targetId: string;
  note?: string;
}

export type RuleSubscriptionFormat = 'auto' | 'autoproxy' | 'domains';

export interface ParsedRuleList {
  includeDomains: string[];
  excludeDomains: string[];
  includeWildcards: string[];
  excludeWildcards: string[];
  includeRegexes: string[];
  excludeRegexes: string[];
  ruleCount: number;
}

export interface RuleSubscription {
  id: string;
  name: string;
  url: string;
  format: RuleSubscriptionFormat;
  /** 'direct' | proxy profile id */
  targetId: string;
  enabled: boolean;
  autoSyncMinutes: number;
  /** Optional Bearer token for private rule lists */
  token?: string;
  lastSyncedAt?: string;
  lastError?: string;
  ruleCount: number;
  parsed?: ParsedRuleList;
}

export type ConnectionMode = 'direct' | 'proxy' | 'pac' | 'auto-switch';

export type ProxyScopeMode = 'regular' | 'regular_only';

export interface ActiveConnection {
  mode: ConnectionMode;
  proxyId?: string;
  pacId?: string;
  /** Default fallback target when mode === 'auto-switch': 'direct' or a proxyId */
  autoSwitchFallbackId?: string;
}

export type ProviderType = 'proxy-cheap' | 'subscription';

export interface ProviderAccount {
  id: string;
  type: ProviderType;
  name: string;
  enabled: boolean;
  autoSyncMinutes: number;
  /** Optional for Proxy-Cheap (uses browser session cookie by default) or Subscription URL */
  token?: string;
  /** For 'subscription' provider */
  subscriptionUrl?: string;
  subscriptionHeaders?: Record<string, string>;
  /** Sync status metadata */
  authenticated?: boolean;
  lastSyncedAt?: string;
  lastError?: string;
  proxyCount?: number;
}

export interface AppSettings {
  /** 'regular' applies to both Normal & Incognito; 'regular_only' skips Incognito */
  proxyScope: ProxyScopeMode;
  /** Separate optional Incognito override: 'inherit' | 'direct' | proxyId */
  incognitoOverride: string;
  webrtcProtection: boolean;
  autoSyncEnabled: boolean;
  bypassList: string[];
  showBadge: boolean;
}

export type ProxyControlStatus =
  | 'controlled_by_this_extension'
  | 'controllable_by_this_extension'
  | 'controlled_by_other_extensions'
  | 'not_controllable'
  | 'native_bridge_required';

export interface AppState {
  proxies: ProxyProfile[];
  pacScripts: PacScript[];
  autoSwitchRules: AutoSwitchRule[];
  ruleSubscriptions: RuleSubscription[];
  providers: ProviderAccount[];
  active: ActiveConnection;
  /** Last non-direct connection, used by quick reconnect & keyboard toggle */
  lastActive?: ActiveConnection;
  settings: AppSettings;
}

export interface BackupPayload {
  format: 'kiwi-proxy-backup';
  version: 1;
  exportedAt: string;
  proxies: ProxyProfile[];
  pacScripts: PacScript[];
  autoSwitchRules: AutoSwitchRule[];
  ruleSubscriptions?: Array<Omit<RuleSubscription, 'token' | 'parsed'>>;
  providers: Array<Omit<ProviderAccount, 'token'>>;
  settings: AppSettings;
}

export interface RuleSubscriptionSyncResult {
  subscriptionId: string;
  ok: boolean;
  ruleCount: number;
  error?: string;
}

export interface SyncResult {
  providerId: string;
  ok: boolean;
  authenticated: boolean;
  added: number;
  updated: number;
  removed: number;
  total: number;
  error?: string;
}

export interface ProxyTestResult {
  proxyId: string;
  ok: boolean;
  latencyMs?: number;
  status?: number;
  mode?: 'egress' | 'endpoint';
  ip?: string;
  countryCode?: string;
  error?: string;
}

export interface ProxyErrorInfo {
  error: string;
  details?: string;
  fatal: boolean;
  timestamp: string;
}

export interface IpCheckResult {
  ok: boolean;
  ip?: string;
  country?: string;
  countryCode?: string;
  isp?: string;
  latencyMs?: number;
  error?: string;
}

export type RuntimeMessage =
  | { type: 'GET_STATE' }
  | { type: 'SET_ACTIVE'; active: ActiveConnection }
  | { type: 'TOGGLE_LAST_ACTIVE' }
  | { type: 'ROTATE_PROXY'; candidateIds?: string[] }
  | { type: 'SAVE_PROXY'; proxy: ProxyProfile }
  | { type: 'DELETE_PROXY'; id: string }
  | { type: 'TOGGLE_FAVORITE'; id: string }
  | { type: 'IMPORT_PROXIES'; proxies: ProxyProfile[] }
  | { type: 'SAVE_PAC'; pac: PacScript }
  | { type: 'DELETE_PAC'; id: string }
  | { type: 'SAVE_RULES'; rules: AutoSwitchRule[] }
  | { type: 'ADD_RULE'; rule: AutoSwitchRule }
  | { type: 'SAVE_RULE_SUBSCRIPTION'; subscription: RuleSubscription }
  | { type: 'DELETE_RULE_SUBSCRIPTION'; id: string }
  | { type: 'SYNC_RULE_SUBSCRIPTION'; id: string }
  | { type: 'SYNC_ALL_RULE_SUBSCRIPTIONS' }
  | { type: 'CLEAR_PROXY_ERROR' }
  | { type: 'SAVE_SETTINGS'; settings: Partial<AppSettings> }
  | { type: 'ADD_BYPASS_HOST'; host: string }
  | { type: 'REMOVE_BYPASS_HOST'; host: string }
  | { type: 'TOGGLE_BYPASS_TAB'; tabId: number; host?: string }
  | { type: 'SAVE_PROVIDER'; provider: ProviderAccount }
  | { type: 'DELETE_PROVIDER'; id: string }
  | { type: 'SYNC_PROVIDER'; id: string }
  | { type: 'SYNC_ALL_PROVIDERS' }
  | { type: 'CHECK_IP' }
  | { type: 'TEST_PROXY'; id: string }
  | { type: 'EXPORT_BACKUP' }
  | { type: 'IMPORT_BACKUP'; json: string };
