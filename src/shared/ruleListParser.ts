import type { ParsedRuleList, RuleSubscriptionFormat } from './types';

/**
 * Decodes Base64 text safely if the input looks like a Base64-encoded
 * AutoProxy / GFWList payload (single/multi-line Base64 without rule markers).
 */
export function maybeDecodeBase64RuleList(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';

  // Already plaintext if it starts with AutoProxy/SwitchyOmega headers or comment lines
  if (
    trimmed.startsWith('[AutoProxy') ||
    trimmed.startsWith('[SwitchyOmega') ||
    trimmed.startsWith('!') ||
    trimmed.startsWith('#') ||
    trimmed.startsWith('||') ||
    trimmed.startsWith('@@')
  ) {
    return trimmed;
  }

  // Strip whitespace and test if valid Base64
  const compact = trimmed.replace(/\s+/g, '');
  if (compact.length < 16 || compact.length % 4 !== 0) return trimmed;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) return trimmed;

  try {
    const decoded = atob(compact);
    // Sanity check: decoded text should be mostly printable ASCII/UTF-8 and have newlines or rule syntax
    let printable = 0;
    const sampleLen = Math.min(decoded.length, 512);
    for (let i = 0; i < sampleLen; i++) {
      const code = decoded.charCodeAt(i);
      if (code === 9 || code === 10 || code === 13 || (code >= 32 && code <= 126)) {
        printable++;
      }
    }
    if (sampleLen > 0 && printable / sampleLen >= 0.9) {
      return decoded;
    }
  } catch {
    // Not valid base64; treat as plain text
  }
  return trimmed;
}

/**
 * Parses an AutoProxy / GFWList / SwitchyOmega / plain domain rule list
 * into a compact, deduplicated structure suitable for O(1) PAC compilation
 * and instant TypeScript evaluation.
 */
export function parseRuleList(
  rawText: string,
  format: RuleSubscriptionFormat = 'auto'
): ParsedRuleList {
  const decoded = maybeDecodeBase64RuleList(rawText);
  const lines = decoded.split(/\r?\n/);

  const incDomains = new Set<string>();
  const excDomains = new Set<string>();
  const incWildcards = new Set<string>();
  const excWildcards = new Set<string>();
  const incRegexes = new Set<string>();
  const excRegexes = new Set<string>();

  const isPlainDomainOnly = format === 'domains';

  for (const rawLine of lines) {
    let line = rawLine.trim();
    if (!line) continue;

    // Skip comments and section headers
    if (
      line.startsWith('!') ||
      line.startsWith('#') ||
      line.startsWith(';') ||
      line.startsWith('[')
    ) {
      continue;
    }

    // SwitchyOmega Switch Rules format: ignore "@with result" directives (but keep "@@" AutoProxy exclusions)
    if (line.startsWith('@') && !line.startsWith('@@')) continue;

    if (isPlainDomainOnly) {
      // Plain domain list: accept "example.com", ".example.com", "*.example.com", or hosts-file "0.0.0.0 example.com"
      const parts = line.split(/\s+/);
      let domain = parts.length >= 2 && /^(0\.0\.0\.0|127\.0\.0\.1|::1?)$/.test(parts[0])
        ? parts[1]
        : parts[0];
      domain = domain.toLowerCase().replace(/^\*\./, '').replace(/^\.+|\.+$/g, '');
      if (domain && isValidDomainLike(domain)) {
        incDomains.add(domain);
      }
      continue;
    }

    // AutoProxy / GFWList / SwitchyOmega syntax
    let isExclude = false;
    if (line.startsWith('@@')) {
      isExclude = true;
      line = line.slice(2).trim();
      if (!line) continue;
    }

    // Regex rule: /pattern/
    if (line.length >= 2 && line.startsWith('/') && line.endsWith('/')) {
      const expr = line.slice(1, -1);
      if (expr) {
        try {
          // Validate regex syntax so invalid upstream rules never break PAC
          new RegExp(expr, 'i');
          if (isExclude) excRegexes.add(expr);
          else incRegexes.add(expr);
        } catch {
          // Skip malformed regex
        }
      }
      continue;
    }

    // Domain anchor: ||example.com or ||example.com/path
    if (line.startsWith('||')) {
      const rest = line.slice(2).replace(/^\.+/, '');
      if (!rest) continue;
      if (!rest.includes('/') && !rest.includes('*') && !rest.includes('^')) {
        const domain = rest.toLowerCase().replace(/\.+$/, '');
        if (isValidDomainLike(domain)) {
          if (isExclude) excDomains.add(domain);
          else incDomains.add(domain);
        }
      } else {
        // Contains path or wildcard -> convert to URL wildcard
        const cleanRest = rest.replace(/\^/g, '*');
        const pattern = `*://*.${cleanRest}${cleanRest.endsWith('*') ? '' : '*'}`;
        if (isExclude) excWildcards.add(pattern);
        else incWildcards.add(pattern);
      }
      continue;
    }

    // URL start anchor: |https://example.com/foo or |http://...
    if (line.startsWith('|')) {
      const rest = line.slice(1);
      if (!rest) continue;
      const pattern = rest.endsWith('*') ? rest : `${rest}*`;
      if (isExclude) excWildcards.add(pattern);
      else incWildcards.add(pattern);
      continue;
    }

    // Leading dot domain suffix: .example.com (no slash/wildcard)
    if (line.startsWith('.') && !line.includes('/') && !line.includes('*')) {
      const domain = line.replace(/^\.+|\.+$/g, '').toLowerCase();
      if (isValidDomainLike(domain)) {
        if (isExclude) excDomains.add(domain);
        else incDomains.add(domain);
      }
      continue;
    }

    // Leading *.domain.com (no slash/other wildcards)
    if (line.startsWith('*.') && !line.includes('/') && !line.slice(2).includes('*')) {
      const domain = line.slice(2).replace(/\.+$/, '').toLowerCase();
      if (isValidDomainLike(domain)) {
        if (isExclude) excDomains.add(domain);
        else incDomains.add(domain);
      }
      continue;
    }

    // Plain domain without slash or wildcard: example.com
    if (!line.includes('/') && !line.includes('*') && !line.includes(':') && isValidDomainLike(line.toLowerCase())) {
      const domain = line.toLowerCase().replace(/\.+$/, '');
      if (isExclude) excDomains.add(domain);
      else incDomains.add(domain);
      continue;
    }

    // General substring/wildcard URL rule (AutoProxy keyword/path rule like "twitter.com/foo" or "*keyword*")
    const normalized = line.includes('*')
      ? (line.startsWith('*') || line.includes('://') ? line : `*${line}*`)
      : `*${line}*`;
    if (isExclude) excWildcards.add(normalized);
    else incWildcards.add(normalized);
  }

  const includeDomains = Array.from(incDomains);
  const excludeDomains = Array.from(excDomains);
  const includeWildcards = Array.from(incWildcards);
  const excludeWildcards = Array.from(excWildcards);
  const includeRegexes = Array.from(incRegexes);
  const excludeRegexes = Array.from(excRegexes);

  const ruleCount =
    includeDomains.length +
    excludeDomains.length +
    includeWildcards.length +
    excludeWildcards.length +
    includeRegexes.length +
    excludeRegexes.length;

  return {
    includeDomains,
    excludeDomains,
    includeWildcards,
    excludeWildcards,
    includeRegexes,
    excludeRegexes,
    ruleCount,
  };
}

function isValidDomainLike(s: string): boolean {
  if (!s || s.length > 253 || s.includes(' ')) return false;
  // Allow hostnames with dots or localhost, plus IPv4
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i.test(s);
}
