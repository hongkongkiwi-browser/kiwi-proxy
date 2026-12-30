import type { ProviderAccount, ProviderType, ProxyProfile } from '../shared/types';

export interface ProviderFetchResult {
  authenticated: boolean;
  proxies: ProxyProfile[];
  error?: string;
}

export interface ProviderCookieWatch {
  /** Cookie name to watch for login/logout changes */
  cookieName: string;
  /** Domain substring/suffix matched against cookie.domain */
  domainIncludes: string;
}

export type ProviderAuthKind = 'cookie-or-token' | 'url-and-optional-token' | 'api-key';

export interface ProxyProviderAdapter {
  readonly type: ProviderType;
  readonly displayName: string;
  readonly description: string;
  readonly authKind: ProviderAuthKind;
  readonly defaultAutoSyncMinutes: number;
  /** Optional browser login / dashboard URL for cookie-based providers */
  readonly loginUrl?: string;
  /** If true, only one instance of this provider can be configured at a time */
  readonly singleton?: boolean;
  /** Optional cookie watch descriptor so login/logout triggers automatic re-sync */
  readonly cookieWatch?: ProviderCookieWatch;
  /** Optional validation hook run before saving or importing a provider config */
  validateConfig?(account: ProviderAccount): string | null;
  fetchProxies(account: ProviderAccount): Promise<ProviderFetchResult>;
}
