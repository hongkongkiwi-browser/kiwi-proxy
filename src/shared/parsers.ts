import { generateId } from './defaults';
import type { ProxyProfile, ProxyProtocol, ProxySource } from './types';

function normalizeProtocol(raw?: string): ProxyProtocol {
  const v = (raw ?? 'http').toLowerCase().replace(/:$/, '');
  if (v === 'https') return 'https';
  if (v === 'socks4' || v === 'socks4a') return 'socks4';
  if (v === 'socks5' || v === 'socks5h' || v === 'socks') return 'socks5';
  if (v === 'quic') return 'quic';
  return 'http';
}

/**
 * Parse a single proxy line in any common format:
 * - http://user:pass@host:port
 * - socks5://host:port
 * - host:port:user:pass
 * - host:port@user:pass
 * - user:pass@host:port
 * - host:port
 */
export function parseProxyLine(
  line: string,
  source: ProxySource = 'manual',
  providerId?: string
): ProxyProfile | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) return null;

  const now = new Date().toISOString();

  // Format 1: URL with scheme (http://, https://, socks5://, socks4://, quic://)
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      const proto = normalizeProtocol(u.protocol);
      const defaultPort =
        proto === 'socks5' || proto === 'socks4'
          ? 1080
          : proto === 'https' || proto === 'quic'
            ? 443
            : 80;
      const port = Number(u.port || defaultPort);
      const host = u.hostname.replace(/^\[|\]$/g, '');
      if (!host || !Number.isInteger(port) || port <= 0 || port > 65535) return null;
      const displayHost = host.includes(':') ? `[${host}]` : host;
      return {
        id: generateId('proxy'),
        name: `${displayHost}:${port}`,
        protocol: normalizeProtocol(u.protocol),
        host,
        port,
        username: u.username ? decodeURIComponent(u.username) : undefined,
        password: u.password ? decodeURIComponent(u.password) : undefined,
        source,
        providerId,
        createdAt: now,
        updatedAt: now,
      };
    } catch {
      return null;
    }
  }

  const hostPortRe = /^(\[[0-9a-fA-F:]+\]|[^:\s]+):(\d{1,5})$/;

  // Format 2: user:pass@host:port or host:port@user:pass (supports bracketed IPv6 [addr]:port)
  if (trimmed.includes('@')) {
    const atIdx = trimmed.lastIndexOf('@');
    const left = trimmed.slice(0, atIdx);
    const right = trimmed.slice(atIdx + 1);

    // Check if right is host:port (user:pass@host:port)
    const rightMatch = right.match(hostPortRe);
    if (rightMatch) {
      const port = Number(rightMatch[2]);
      if (port > 0 && port <= 65535) {
        const host = rightMatch[1].replace(/^\[|\]$/g, '');
        const displayHost = host.includes(':') ? `[${host}]` : host;
        const colonIdx = left.indexOf(':');
        const username = colonIdx >= 0 ? left.slice(0, colonIdx) : left;
        const password = colonIdx >= 0 ? left.slice(colonIdx + 1) : undefined;
        return {
          id: generateId('proxy'),
          name: `${displayHost}:${port}`,
          protocol: 'http',
          host,
          port,
          username: username || undefined,
          password: password || undefined,
          source,
          providerId,
          createdAt: now,
          updatedAt: now,
        };
      }
    }

    // Check if left is host:port (host:port@user:pass)
    const leftMatch = left.match(hostPortRe);
    if (leftMatch) {
      const port = Number(leftMatch[2]);
      if (port > 0 && port <= 65535) {
        const host = leftMatch[1].replace(/^\[|\]$/g, '');
        const displayHost = host.includes(':') ? `[${host}]` : host;
        const colonIdx = right.indexOf(':');
        const username = colonIdx >= 0 ? right.slice(0, colonIdx) : right;
        const password = colonIdx >= 0 ? right.slice(colonIdx + 1) : undefined;
        return {
          id: generateId('proxy'),
          name: `${displayHost}:${port}`,
          protocol: 'http',
          host,
          port,
          username: username || undefined,
          password: password || undefined,
          source,
          providerId,
          createdAt: now,
          updatedAt: now,
        };
      }
    }
  }

  // Format 3a: Bracketed IPv6 [host]:port or [host]:port:user:pass
  const ipv6Match = trimmed.match(/^\[([0-9a-fA-F:]+)\]:(\d{1,5})(?::([^:]*):(.*))?$/);
  if (ipv6Match) {
    const host = ipv6Match[1];
    const port = Number(ipv6Match[2]);
    if (!host || !Number.isFinite(port) || port <= 0 || port > 65535) return null;
    const username = ipv6Match[3] || undefined;
    const password = ipv6Match[4] || undefined;
    return {
      id: generateId('proxy'),
      name: `[${host}]:${port}`,
      protocol: 'http',
      host,
      port,
      username,
      password,
      source,
      providerId,
      createdAt: now,
      updatedAt: now,
    };
  }

  // Format 3b: host:port:user:pass or host:port
  const parts = trimmed.split(':');
  if (parts.length === 2 || parts.length >= 4) {
    const host = parts[0].trim();
    const port = Number(parts[1]);
    if (!host || /\s/.test(host) || !Number.isInteger(port) || port <= 0 || port > 65535) return null;
    const username = parts.length >= 4 ? parts[2] : undefined;
    const password = parts.length >= 4 ? parts.slice(3).join(':') : undefined;
    return {
      id: generateId('proxy'),
      name: `${host}:${port}`,
      protocol: 'http',
      host,
      port,
      username: username || undefined,
      password: password || undefined,
      source,
      providerId,
      createdAt: now,
      updatedAt: now,
    };
  }

  return null;
}

/**
 * Parse a cURL command containing -x / --proxy and optionally -U / --proxy-user.
 * Example: curl -x http://user:pass@1.2.3.4:8080 https://example.com
 * Example: curl --proxy socks5://1.2.3.4:1080 -U user:pass https://example.com
 */
export function parseCurlCommand(cmd: string): ProxyProfile | null {
  const normalized = cmd.replace(/\\\r?\n/g, ' ');
  const proxyFlag = normalized.match(
    /(?:^|\s)(?:-x|--proxy)(?:\s+|=)(?:'([^']+)'|"([^"]+)"|([^\s'"]+))/
  );
  if (!proxyFlag) return null;

  let rawProxy = proxyFlag[1] ?? proxyFlag[2] ?? proxyFlag[3] ?? '';
  if (!rawProxy) return null;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(rawProxy)) {
    rawProxy = `http://${rawProxy}`;
  }
  const parsed = parseProxyLine(rawProxy, 'manual');
  if (!parsed) return null;

  const userFlag = normalized.match(
    /(?:^|\s)(?:-U|--proxy-user)(?:\s+|=)(?:'([^']+)'|"([^"]+)"|([^\s'"]+))/
  );
  if (userFlag) {
    const cred = userFlag[1] ?? userFlag[2] ?? userFlag[3] ?? '';
    const colon = cred.indexOf(':');
    parsed.username = colon >= 0 ? cred.slice(0, colon) : cred;
    parsed.password = colon >= 0 ? cred.slice(colon + 1) : '';
  }

  return parsed;
}

/**
 * Parse bulk proxy text (either JSON array or newline-separated proxy lines).
 */
export function parseBulkProxies(
  text: string,
  source: ProxySource = 'manual',
  providerId?: string
): ProxyProfile[] {
  const trimmed = text.trim();
  if (!trimmed) return [];

  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const json = JSON.parse(trimmed) as unknown;
      const arr = Array.isArray(json)
        ? json
        : Array.isArray((json as Record<string, unknown>).proxies)
          ? ((json as Record<string, unknown>).proxies as unknown[])
          : Array.isArray((json as Record<string, unknown>).results)
            ? ((json as Record<string, unknown>).results as unknown[])
            : [];
      const now = new Date().toISOString();
      const out: ProxyProfile[] = [];
      for (const item of arr) {
        if (typeof item === 'string') {
          const p = parseProxyLine(item, source, providerId);
          if (p) out.push(p);
          continue;
        }
        if (!item || typeof item !== 'object') continue;
        const obj = item as Record<string, unknown>;
        const host = String(obj.host ?? obj.ip ?? obj.proxy_address ?? '').trim();
        const port = Number(obj.port ?? obj.httpPort ?? obj.ports);
        if (!host || /\s/.test(host) || !Number.isInteger(port) || port <= 0 || port > 65535) continue;
        out.push({
          id: generateId('proxy'),
          name: String(obj.name ?? obj.title ?? obj.label ?? `${host}:${port}`),
          protocol: normalizeProtocol(String(obj.protocol ?? obj.type ?? 'http')),
          host,
          port,
          username: obj.username ? String(obj.username) : undefined,
          password: obj.password ? String(obj.password) : undefined,
          countryCode: obj.countryCode
            ? String(obj.countryCode).toUpperCase()
            : obj.country_code
              ? String(obj.country_code).toUpperCase()
              : undefined,
          note: obj.note ? String(obj.note) : undefined,
          source,
          providerId,
          externalId: obj.id ? String(obj.id) : undefined,
          createdAt: now,
          updatedAt: now,
        });
      }
      return out;
    } catch {
      // Fall through to line-based parser
    }
  }

  return trimmed
    .split(/\r?\n/)
    .map((line) => parseProxyLine(line, source, providerId))
    .filter((p): p is ProxyProfile => p !== null);
}

export function extractHostname(url?: string): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.hostname;
  } catch {
    return null;
  }
}
