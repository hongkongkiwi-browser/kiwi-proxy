import type {
  AppState,
  IpCheckResult,
  ProxyControlStatus,
  ProxyErrorInfo,
  ProxyTestResult,
  RuleSubscriptionSyncResult,
  RuntimeMessage,
  SyncResult,
} from './types';

export interface RuntimeResponse {
  ok: boolean;
  state?: AppState;
  controlStatus?: ProxyControlStatus;
  lastProxyError?: ProxyErrorInfo | null;
  bypassedTabIds?: number[];
  result?: SyncResult;
  results?: SyncResult[];
  ruleSubscriptionResult?: RuleSubscriptionSyncResult;
  ruleSubscriptionResults?: RuleSubscriptionSyncResult[];
  ipResult?: IpCheckResult;
  proxyTestResult?: ProxyTestResult;
  json?: string;
  importedCount?: number;
  skippedDuplicates?: number;
  error?: string;
}

export async function sendRuntimeMessage(msg: RuntimeMessage): Promise<RuntimeResponse> {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(msg, (resp: RuntimeResponse | undefined) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      resolve(resp ?? { ok: false, error: 'Empty response' });
    });
  });
}
