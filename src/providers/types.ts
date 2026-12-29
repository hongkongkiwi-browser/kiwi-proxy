import type { ProviderAccount, ProxyProfile } from '../shared/types';

export interface ProviderFetchResult {
  authenticated: boolean;
  proxies: ProxyProfile[];
  error?: string;
}

export interface ProxyProviderAdapter {
  readonly type: ProviderAccount['type'];
  readonly displayName: string;
  readonly loginUrl?: string;
  fetchProxies(account: ProviderAccount): Promise<ProviderFetchResult>;
}
