import { parseRuleList } from '../shared/ruleListParser';
import type { ParsedRuleList, RuleSubscription } from '../shared/types';

export interface RuleSubscriptionFetchResult {
  ok: boolean;
  parsed?: ParsedRuleList;
  ruleCount: number;
  error?: string;
}

export async function fetchRuleSubscription(
  sub: RuleSubscription
): Promise<RuleSubscriptionFetchResult> {
  const url = sub.url.trim();
  if (!url) {
    return { ok: false, ruleCount: sub.ruleCount ?? 0, error: 'Subscription URL is empty' };
  }

  try {
    const parsedUrl = new URL(url);
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return {
        ok: false,
        ruleCount: sub.ruleCount ?? 0,
        error: 'Subscription URL must start with http:// or https://',
      };
    }
  } catch {
    return { ok: false, ruleCount: sub.ruleCount ?? 0, error: 'Subscription URL is invalid' };
  }

  try {
    const headers: Record<string, string> = {
      Accept: 'text/plain, application/octet-stream, */*',
    };
    if (sub.token?.trim()) {
      headers.Authorization = sub.token.trim().startsWith('Bearer ')
        ? sub.token.trim()
        : `Bearer ${sub.token.trim()}`;
    }

    const resp = await fetch(url, {
      method: 'GET',
      headers,
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
    });

    if (resp.status === 401 || resp.status === 403) {
      return {
        ok: false,
        ruleCount: sub.ruleCount ?? 0,
        error: `Authentication failed (HTTP ${resp.status})`,
      };
    }

    if (!resp.ok) {
      return {
        ok: false,
        ruleCount: sub.ruleCount ?? 0,
        error: `HTTP ${resp.status} fetching rule list`,
      };
    }

    const body = await resp.text();
    const parsed = parseRuleList(body, sub.format);
    if (parsed.ruleCount === 0) {
      return {
        ok: false,
        ruleCount: sub.ruleCount ?? 0,
        error: 'No valid rules found in subscription response',
      };
    }

    return {
      ok: true,
      parsed,
      ruleCount: parsed.ruleCount,
    };
  } catch (err) {
    return {
      ok: false,
      ruleCount: sub.ruleCount ?? 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
