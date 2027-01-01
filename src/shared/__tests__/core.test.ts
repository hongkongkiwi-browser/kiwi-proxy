import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveAuthChallenge } from '../../background/auth';
import {
  buildFirefoxProxyChain,
  buildFirefoxProxyInfo,
  resolveFirefoxProxyRequest,
} from '../../background/firefoxProxy';
import { applyProxyState, getProxyControlStatus, mergeBypassLists } from '../../background/proxy';
import {
  findMatchingCookieProviders,
  getProviderAdapter,
  listProviderAdapters,
  mergeProviderProxies,
  syncSingleProvider,
  validateProviderAccount,
} from '../../providers/index';
import { mapProxyCheapItem } from '../../providers/proxyCheap';
import { hasBrowserProxyApi, isDefaultCookieStore, sendSafariNativeMessage } from '../browser';
import { DEFAULT_STATE, formatExpiryBadge, formatProxyCurl, formatProxyUrl } from '../defaults';
import { compileAutoSwitchPac, evaluateAutoSwitchUrl, matchesBypassEntry, proxyToPacString } from '../pac';
import { getWildcardDomain, parseBulkProxies, parseCurlCommand, parseProxyLine } from '../parsers';
import {
  exportRulesToAutoProxy,
  parseBulkAutoSwitchRules,
  parseRuleList,
} from '../ruleListParser';
import { buildBackupPayload, parseBackupJson } from '../storage';
import type { ProxyProfile, RuleSubscription } from '../types';

describe('parsers', () => {
  it('parses URL, user:pass@host:port, and host:port:user:pass formats', () => {
    const p1 = parseProxyLine('http://alice:secret@1.2.3.4:8080');
    expect(p1).toMatchObject({ protocol: 'http', host: '1.2.3.4', port: 8080, username: 'alice', password: 'secret' });

    const p2 = parseProxyLine('socks5://bob:pw@proxy.example.com:1080');
    expect(p2).toMatchObject({ protocol: 'socks5', host: 'proxy.example.com', port: 1080, username: 'bob', password: 'pw' });

    const p3 = parseProxyLine('5.6.7.8:3128:user1:pass:with:colon');
    expect(p3).toMatchObject({ host: '5.6.7.8', port: 3128, username: 'user1', password: 'pass:with:colon' });

    const p4 = parseProxyLine('9.8.7.6:4444@myuser:mypass');
    expect(p4).toMatchObject({ protocol: 'http', host: '9.8.7.6', port: 4444, username: 'myuser', password: 'mypass' });

    expect(parseProxyLine('1.2.3.4:70000')).toBeNull();

    const v6Url = parseProxyLine('http://alice:pw@[2001:db8::1]:8080');
    expect(v6Url).toMatchObject({
      protocol: 'http',
      host: '2001:db8::1',
      port: 8080,
      username: 'alice',
      password: 'pw',
    });

    const v6UserPass = parseProxyLine('alice:pw@[2001:db8::1]:8080');
    expect(v6UserPass).toMatchObject({
      protocol: 'http',
      host: '2001:db8::1',
      port: 8080,
      username: 'alice',
      password: 'pw',
    });

    const v6Bare = parseProxyLine('[2001:db8::1]:3128:u:p:extra');
    expect(v6Bare).toMatchObject({
      protocol: 'http',
      host: '2001:db8::1',
      port: 3128,
      username: 'u',
      password: 'p:extra',
    });
  });

  it('parses cURL commands with -x and -U', () => {
    const p = parseCurlCommand('curl -x http://10.0.0.2:8888 -U admin:pw123 https://example.com');
    expect(p).toMatchObject({ protocol: 'http', host: '10.0.0.2', port: 8888, username: 'admin', password: 'pw123' });
  });

  it('parses bulk JSON and line-based lists', () => {
    const list = parseBulkProxies('1.1.1.1:8080\n2.2.2.2:9090:u:p');
    expect(list).toHaveLength(2);
    const jsonList = parseBulkProxies(
      JSON.stringify([
        { host: '3.3.3.3', port: 3128, protocol: 'https' },
        { host: '4.4.4.4', port: 70000, protocol: 'http' },
      ])
    );
    expect(jsonList).toHaveLength(1);
    expect(jsonList[0].protocol).toBe('https');
  });
});

describe('Incognito-safe auth resolver', () => {
  const proxy: ProxyProfile = {
    id: 'p1',
    name: 'Test Proxy',
    protocol: 'http',
    host: '211.102.186.139',
    port: 48840,
    username: 'u1',
    password: 'pw1',
    source: 'proxy-cheap',
    createdAt: '',
    updatedAt: '',
  };

  it('returns credentials on first proxy auth challenge and cancels on retry loop', () => {
    const pending = new Map<string, number>();
    const r1 = resolveAuthChallenge(
      { requestId: 'req-1', isProxy: true, challenger: { host: '211.102.186.139', port: 48840 } },
      [proxy],
      'p1',
      pending
    );
    expect(r1).toEqual({ authCredentials: { username: 'u1', password: 'pw1' } });

    const r2 = resolveAuthChallenge(
      { requestId: 'req-1', isProxy: true, challenger: { host: '211.102.186.139', port: 48840 } },
      [proxy],
      'p1',
      pending
    );
    expect(r2).toEqual({ cancel: true });
  });

  it('never throws or hangs when credentials are missing or non-proxy challenge', () => {
    const pending = new Map<string, number>();
    expect(
      resolveAuthChallenge(
        { requestId: 'req-2', isProxy: true, challenger: { host: '9.9.9.9', port: 8080 } },
        [proxy],
        'p1',
        pending
      )
    ).toEqual({});
    expect(
      resolveAuthChallenge(
        { requestId: 'req-3', isProxy: false, challenger: { host: '211.102.186.139', port: 48840 } },
        [proxy],
        'p1',
        pending
      )
    ).toEqual({});
  });

  it('normalizes IPv6 brackets when matching proxy host', () => {
    const ipv6Proxy: ProxyProfile = {
      ...proxy,
      id: 'p-v6',
      host: '2001:db8::1',
      port: 8080,
    };
    const pending = new Map<string, number>();
    const res = resolveAuthChallenge(
      { requestId: 'req-v6', isProxy: true, challenger: { host: '[2001:db8::1]', port: 8080 } },
      [ipv6Proxy],
      'p-v6',
      pending
    );
    expect(res).toEqual({ authCredentials: { username: 'u1', password: 'pw1' } });
  });
});

describe('PAC compiler & Proxy-Cheap mapping', () => {
  it('compiles Auto-Switch rules into valid FindProxyForURL script', () => {
    const p: ProxyProfile = {
      id: 'p1',
      name: 'US',
      protocol: 'http',
      host: '1.2.3.4',
      port: 8080,
      source: 'manual',
      createdAt: '',
      updatedAt: '',
    };
    const pac = compileAutoSwitchPac(
      [{ id: 'r1', enabled: true, matchType: 'domain', pattern: 'example.com', targetId: 'p1' }],
      [p],
      ['localhost', '192.168.0.0/16'],
      'direct'
    );
    expect(pac).toContain('function FindProxyForURL(url, host)');
    expect(pac).toContain('dnsDomainIs(host, ".example.com")');
    expect(pac).toContain('PROXY 1.2.3.4:8080');
    // Guard isInNet with IPv4 literal check so PAC never triggers synchronous DNS
    expect(pac).toContain('/^(?:\\d{1,3}\\.){3}\\d{1,3}$/.test(host) && isInNet(host, "192.168.0.0", "255.255.0.0")');
  });

  it('handles IPv6 proxies, IPv6 bypass ranges, and skips invalid regex rules', () => {
    const v6: ProxyProfile = {
      id: 'p-v6',
      name: 'IPv6',
      protocol: 'http',
      host: '2001:db8::1',
      port: 8080,
      source: 'manual',
      createdAt: '',
      updatedAt: '',
    };
    const pac = compileAutoSwitchPac(
      [
        { id: 'r-bad', enabled: true, matchType: 'regex', pattern: '[unterminated', targetId: 'p-v6' },
        { id: 'r-ok', enabled: true, matchType: 'domain', pattern: 'Example.COM', targetId: 'p-v6' },
      ],
      [v6],
      ['::1', 'fe80::/10', 'fc00::/7', '2001:db8::1', '2001:db8::/32', 'LOCALHOST'],
      'direct'
    );
    expect(pac).toContain('PROXY [2001:db8::1]:8080');
    expect(pac).toContain('host === "::1" || host === "[::1]"');
    expect(pac).toContain('/^fe[89ab][0-9a-f]:/.test(bareHost)');
    expect(pac).toContain('host === "2001:db8::1"');
    expect(pac).toContain('host.replace(/^\\[|\\]$/g, "").startsWith("2001:db8:")');
    expect(pac).toContain('bareHost === "localhost"');
    expect(pac).not.toContain('[unterminated');
    // Ensure compiled PAC is syntactically valid JavaScript
    expect(() => new Function(pac)).not.toThrow();
  });

  it('maps Proxy-Cheap API item and preserves favorites on re-sync', () => {
    const mapped = mapProxyCheapItem(
      {
        id: 12345,
        proxyType: 'STATIC_RESIDENTIAL',
        location: { countryCode: 'us' },
        connection: { connectIp: '1.2.3.4', httpPort: 8080, socks5Port: 1080 },
        authentication: { username: 'pcuser', password: 'pcpass' },
      },
      'provider-proxy-cheap',
      '2026-01-01T00:00:00Z'
    );
    expect(mapped).toMatchObject({
      externalId: '12345',
      protocol: 'http',
      host: '1.2.3.4',
      port: 8080,
      countryCode: 'US',
      username: 'pcuser',
    });

    const existing = [{ ...mapped!, id: 'stable-id', favorite: true }];
    const merged = mergeProviderProxies(existing, 'provider-proxy-cheap', [{ ...mapped!, name: 'Updated' }]);
    expect(merged.proxies[0].id).toBe('stable-id');
    expect(merged.proxies[0].favorite).toBe(true);
    expect(merged.updated).toBe(1);
  });

  it('deduplicates shared gateway host:port proxies with distinct usernames cleanly', () => {
    const base: ProxyProfile = {
      id: 'sub-1',
      name: 'US Session',
      protocol: 'http',
      host: 'gate.provider.com',
      port: 8000,
      username: 'user-us',
      password: 'pw',
      source: 'subscription',
      providerId: 'sub-prov',
      createdAt: '',
      updatedAt: '',
    };
    const existing: ProxyProfile[] = [
      base,
      { ...base, id: 'sub-2', name: 'UK Session', username: 'user-uk' },
    ];
    const fetched: ProxyProfile[] = [
      { ...base, id: 'new-1', name: 'US Updated', username: 'user-us' },
      { ...base, id: 'new-2', name: 'UK Updated', username: 'user-uk' },
    ];
    const merged = mergeProviderProxies(existing, 'sub-prov', fetched);
    const ids = merged.proxies.map((p) => p.id);
    expect(ids).toEqual(['sub-1', 'sub-2']);
    expect(new Set(ids).size).toBe(2);
    expect(merged.updated).toBe(2);
  });

  it('exports and restores KiwiProxy and Proxy-Cheap backup payloads', () => {
    const backup = buildBackupPayload(DEFAULT_STATE);
    const restored = parseBackupJson(JSON.stringify(backup), DEFAULT_STATE);
    expect(restored.settings.bypassList.length).toBeGreaterThan(0);

    const pcBackup = JSON.stringify({
      manualProxies: [{ title: 'Legacy PC', host: '8.8.4.4', port: 8080, protocol: 'http' }],
      bypassList: ['localhost', 'example.org'],
    });
    const imported = parseBackupJson(pcBackup, DEFAULT_STATE);
    expect(imported.proxies.some((p) => p.host === '8.8.4.4')).toBe(true);
    expect(imported.settings.bypassList).toContain('example.org');

    // Dangling active proxy/PAC/incognitoOverride IDs are safely reset on restore
    const stateWithActive = {
      ...DEFAULT_STATE,
      active: {
        mode: 'proxy' as const,
        proxyId: 'missing-proxy-id',
        autoSwitchFallbackId: 'missing-fallback-id',
      },
      settings: {
        ...DEFAULT_STATE.settings,
        incognitoOverride: 'missing-incognito-id',
      },
    };
    const sanitized = parseBackupJson(JSON.stringify(backup), stateWithActive);
    expect(sanitized.active.mode).toBe('direct');
    expect(sanitized.active.proxyId).toBeUndefined();
    expect(sanitized.active.autoSwitchFallbackId).toBe('direct');
    expect(sanitized.settings.incognitoOverride).toBe('inherit');
  });
});

describe('applyProxyState scope & WebRTC transitions', () => {
  const originalChrome = (globalThis as unknown as { chrome?: unknown }).chrome;

  afterEach(() => {
    (globalThis as unknown as { chrome?: unknown }).chrome = originalChrome;
  });

  it('sets active scopes before clearing unused ones and enables WebRTC for Incognito-only override', async () => {
    const ops: string[] = [];
    const webrtcCalls: Array<{ value: string }> = [];

    (globalThis as unknown as { chrome: unknown }).chrome = {
      extension: {
        isAllowedIncognitoAccess: (cb: (allowed: boolean) => void) => cb(true),
      },
      proxy: {
        settings: {
          clear: vi.fn(async (details: { scope?: string }) => {
            ops.push(`clear:${details.scope}`);
          }),
          set: vi.fn(async (details: { scope?: string; value?: unknown }) => {
            ops.push(`set:${details.scope}`);
          }),
        },
      },
      privacy: {
        network: {
          webRTCIPHandlingPolicy: {
            set: vi.fn(async (details: { value: string }) => {
              webrtcCalls.push(details);
            }),
          },
        },
      },
      action: {
        setIcon: vi.fn(async () => undefined),
        setBadgeText: vi.fn(async () => undefined),
        setBadgeBackgroundColor: vi.fn(async () => undefined),
        setTitle: vi.fn(async () => undefined),
      },
    };

    const p: ProxyProfile = {
      id: 'inc-proxy',
      name: 'Incognito Only',
      protocol: 'http',
      host: '10.0.0.5',
      port: 8080,
      source: 'manual',
      createdAt: '',
      updatedAt: '',
    };

    await applyProxyState({
      ...DEFAULT_STATE,
      proxies: [p],
      active: { mode: 'direct' },
      settings: {
        ...DEFAULT_STATE.settings,
        incognitoOverride: 'inc-proxy',
        webrtcProtection: true,
      },
    });

    expect(ops).toEqual(['clear:regular', 'clear:regular_only', 'set:incognito_persistent']);
    expect(webrtcCalls).toEqual([{ value: 'disable_non_proxied_udp' }]);
    const chromeMock = (globalThis as unknown as { chrome: { action: { setBadgeText: ReturnType<typeof vi.fn> } } }).chrome;
    expect(chromeMock.action.setBadgeText).toHaveBeenCalledWith({ text: 'INC' });

    ops.length = 0;
    await applyProxyState({
      ...DEFAULT_STATE,
      proxies: [p],
      active: { mode: 'proxy', proxyId: 'inc-proxy' },
      settings: {
        ...DEFAULT_STATE.settings,
        proxyScope: 'regular_only',
        incognitoOverride: 'inherit',
      },
    });
    expect(ops).toEqual(['set:regular_only', 'clear:regular', 'clear:incognito_persistent']);
  });
});

describe('Auth empty-password, Backup sanitization, Rule evaluator & Formatting', () => {
  it('allows username-only (empty password) proxy credentials in resolveAuthChallenge', () => {
    const tokenProxy: ProxyProfile = {
      id: 'tok',
      name: 'Token Proxy',
      protocol: 'http',
      host: '10.1.2.3',
      port: 8080,
      username: 'api-token-only',
      source: 'manual',
      createdAt: '',
      updatedAt: '',
    };
    const pending = new Map<string, number>();
    const res = resolveAuthChallenge(
      { requestId: 'req-tok', isProxy: true, challenger: { host: '10.1.2.3', port: 8080 } },
      [tokenProxy],
      'tok',
      pending
    );
    expect(res).toEqual({ authCredentials: { username: 'api-token-only', password: '' } });
  });

  it('sanitizes malformed entries in parseBackupJson and preserves valid ones', () => {
    const badBackup = JSON.stringify({
      format: 'kiwi-proxy-backup',
      version: 1,
      proxies: [
        { id: 'ok-1', name: 'Valid', protocol: 'https', host: '1.2.3.4', port: 443, source: 'manual' },
        { id: 'bad-port', name: 'BadPort', protocol: 'http', host: '1.2.3.4', port: 99999, source: 'manual' },
        { id: 'bad-host', name: 'NoHost', protocol: 'http', host: '', port: 8080, source: 'manual' },
        { id: 'ok-1', name: 'DupID', protocol: 'http', host: '5.6.7.8', port: 8080, source: 'manual' },
      ],
      settings: {
        proxyScope: 'invalid_scope',
        bypassList: ['localhost', '', '  example.local  '],
      },
    });
    const parsed = parseBackupJson(badBackup, DEFAULT_STATE);
    expect(parsed.proxies.length).toBe(2);
    expect(parsed.proxies[0].id).toBe('ok-1');
    expect(parsed.proxies[1].id).not.toBe('ok-1');
    expect(parsed.settings.proxyScope).toBe('regular');
    expect(parsed.settings.bypassList).toEqual(['localhost', 'example.local']);
  });

  it('evaluates Auto-Switch URLs across bypasses, rules, and fallback', () => {
    const proxy: ProxyProfile = {
      id: 'p-us',
      name: 'US Exit',
      protocol: 'http',
      host: '1.2.3.4',
      port: 8080,
      source: 'manual',
      createdAt: '',
      updatedAt: '',
    };
    const rules = [
      { id: 'r1', enabled: false, matchType: 'domain' as const, pattern: 'disabled.com', targetId: 'p-us' },
      { id: 'r2', enabled: true, matchType: 'domain' as const, pattern: 'example.com', targetId: 'p-us' },
      { id: 'r3', enabled: true, matchType: 'regex' as const, pattern: '/secret/', targetId: 'p-us' },
    ];
    const bypass = ['localhost', '192.168.0.0/16', '*.corp.local'];

    expect(evaluateAutoSwitchUrl('http://intranet/page', rules, [proxy], bypass, 'direct')?.matchedBy).toBe('plain-host');
    expect(evaluateAutoSwitchUrl('http://192.168.1.42:3000', rules, [proxy], bypass, 'direct')?.matchedBy).toBe('bypass');
    expect(evaluateAutoSwitchUrl('https://app.corp.local', rules, [proxy], bypass, 'direct')?.matchedBy).toBe('bypass');

    const rDomain = evaluateAutoSwitchUrl('https://api.example.com/v1', rules, [proxy], bypass, 'direct');
    expect(rDomain?.matchedBy).toBe('rule');
    expect(rDomain?.pacDirective).toBe('PROXY 1.2.3.4:8080');

    const rRegex = evaluateAutoSwitchUrl('https://other.org/secret/data', rules, [proxy], bypass, 'direct');
    expect(rRegex?.matchedBy).toBe('rule');
    expect(rRegex?.rule?.id).toBe('r3');

    const rFallback = evaluateAutoSwitchUrl('https://disabled.com/', rules, [proxy], bypass, 'direct');
    expect(rFallback?.matchedBy).toBe('fallback');
    expect(rFallback?.pacDirective).toBe('DIRECT');
  });

  it('formats expiry badges and proxy URLs cleanly', () => {
    const now = Date.parse('2026-06-01T00:00:00Z');
    expect(formatExpiryBadge('2026-05-30T00:00:00Z', now)).toEqual({ label: 'Expired', severity: 'expired' });
    expect(formatExpiryBadge('2026-06-04T00:00:00Z', now)).toEqual({ label: 'Exp 3d', severity: 'soon' });
    expect(formatExpiryBadge('2026-07-01T00:00:00Z', now)).toEqual({ label: 'Exp 30d', severity: 'ok' });
    expect(formatExpiryBadge(undefined, now)).toBeNull();

    expect(
      formatProxyUrl({
        protocol: 'http',
        host: '1.2.3.4',
        port: 8080,
        username: 'u@1',
        password: 'p:w',
      })
    ).toBe('http://u%401:p%3Aw@1.2.3.4:8080');
    expect(
      formatProxyUrl({
        protocol: 'socks5',
        host: '2001:db8::1',
        port: 1080,
      })
    ).toBe('socks5://[2001:db8::1]:1080');
  });

  it('does not treat IPv6 literals as plain hostnames in compiled PAC', () => {
    const proxy: ProxyProfile = {
      id: 'p-v6',
      name: 'V6',
      protocol: 'http',
      host: '1.2.3.4',
      port: 8080,
      source: 'manual',
      createdAt: '',
      updatedAt: '',
    };
    const pac = compileAutoSwitchPac([], [proxy], ['localhost'], 'p-v6');
    expect(pac).toContain('isPlainHostName(host) && host.indexOf(":") === -1');
    const fn = new Function(
      'isPlainHostName',
      'dnsDomainIs',
      'shExpMatch',
      'isInNet',
      `${pac}\nreturn FindProxyForURL("http://[2001:db8::1]/", "2001:db8::1");`
    );
    // Simulate Chromium PAC isPlainHostName returning true for hosts without '.'
    const res = fn(
      (h: string) => !h.includes('.'),
      () => false,
      () => false,
      () => false
    );
    expect(res).toBe('PROXY 1.2.3.4:8080');
  });

  it('scopes auth retry loop guard per requestId + challenger host:port', () => {
    const p1: ProxyProfile = {
      id: 'p1',
      name: 'Proxy 1',
      protocol: 'http',
      host: '10.0.0.1',
      port: 8080,
      username: 'u1',
      password: 'pw1',
      source: 'manual',
      createdAt: '',
      updatedAt: '',
    };
    const p2: ProxyProfile = {
      id: 'p2',
      name: 'Proxy 2',
      protocol: 'http',
      host: '10.0.0.2',
      port: 8080,
      username: 'u2',
      password: 'pw2',
      source: 'manual',
      createdAt: '',
      updatedAt: '',
    };
    const pending = new Map<string, number>();
    const r1 = resolveAuthChallenge(
      { requestId: 'req-chain', isProxy: true, challenger: { host: '10.0.0.1', port: 8080 } },
      [p1, p2],
      'p1',
      pending
    );
    expect(r1).toEqual({ authCredentials: { username: 'u1', password: 'pw1' } });
    // Same requestId hitting a different proxy challenger should succeed
    const r2 = resolveAuthChallenge(
      { requestId: 'req-chain', isProxy: true, challenger: { host: '10.0.0.2', port: 8080 } },
      [p1, p2],
      'p1',
      pending
    );
    expect(r2).toEqual({ authCredentials: { username: 'u2', password: 'pw2' } });
    // Repeating the same requestId + challenger cancels to prevent infinite loop
    const r3 = resolveAuthChallenge(
      { requestId: 'req-chain', isProxy: true, challenger: { host: '10.0.0.1', port: 8080 } },
      [p1, p2],
      'p1',
      pending
    );
    expect(r3).toEqual({ cancel: true });
  });

  it('sanitizes malformed PAC scripts, rules, providers, and settings on backup import', () => {
    const raw = JSON.stringify({
      format: 'kiwi-proxy-backup',
      version: 1,
      proxies: [],
      providers: [
        { id: 'sub-1', type: 'subscription', name: 'Sub', subscriptionUrl: 'https://example.com/proxies.txt', enabled: true, autoSyncMinutes: 2 },
        { id: 'bad-prov', type: 'unknown', name: 'Bad' },
      ],
      pacScripts: [
        { id: 'pac-ok', name: 'Corp', mode: 'inline', code: 'function FindProxyForURL(){return "DIRECT";}' },
        { id: 'pac-bad', name: 'Bad', mode: 'invalid-mode' },
      ],
      autoSwitchRules: [
        { id: 'r-ok', enabled: true, matchType: 'domain', pattern: 'example.com', targetId: 'direct' },
        { id: 'r-bad-type', enabled: true, matchType: 'bogus', pattern: 'foo.com', targetId: 'direct' },
        { id: 'r-empty', enabled: true, matchType: 'domain', pattern: '   ', targetId: 'direct' },
      ],
      settings: {
        webrtcProtection: 'yes',
        showBadge: 0,
        autoSyncEnabled: false,
      },
    });
    const parsed = parseBackupJson(raw, DEFAULT_STATE);
    expect(parsed.providers).toHaveLength(1);
    expect(parsed.providers[0].autoSyncMinutes).toBe(5); // clamped to minimum 5
    expect(parsed.pacScripts).toHaveLength(1);
    expect(parsed.pacScripts[0].id).toBe('pac-ok');
    expect(parsed.autoSwitchRules).toHaveLength(1);
    expect(parsed.autoSwitchRules[0].id).toBe('r-ok');
    expect(parsed.settings.webrtcProtection).toBe(DEFAULT_STATE.settings.webrtcProtection);
    expect(parsed.settings.showBadge).toBe(DEFAULT_STATE.settings.showBadge);
    expect(parsed.settings.autoSyncEnabled).toBe(false);
  });

  it('formats shell-safe cURL commands that round-trip with parseCurlCommand', () => {
    const cmd1 = formatProxyCurl({
      protocol: 'http',
      host: '1.2.3.4',
      port: 8080,
      username: 'alice',
      password: 'p$w',
    });
    expect(cmd1).toBe('curl -x "http://alice:p%24w@1.2.3.4:8080" https://api.ipify.org');
    expect(parseCurlCommand(cmd1)).toMatchObject({
      protocol: 'http',
      host: '1.2.3.4',
      port: 8080,
      username: 'alice',
      password: 'p$w',
    });

    const cmd2 = formatProxyCurl({
      protocol: 'socks5',
      host: '2001:db8::1',
      port: 1080,
    });
    expect(cmd2).toBe('curl -x "socks5://[2001:db8::1]:1080" https://api.ipify.org');
    expect(parseCurlCommand(cmd2)).toMatchObject({
      protocol: 'socks5',
      host: '2001:db8::1',
      port: 1080,
    });
  });

  it('handles SOCKS default ports, rejects non-integer ports, and parses multiline/quoted cURL', () => {
    expect(parseProxyLine('socks5://proxy.example.com')).toMatchObject({
      protocol: 'socks5',
      host: 'proxy.example.com',
      port: 1080,
    });
    expect(parseProxyLine('socks4://1.2.3.4')).toMatchObject({
      protocol: 'socks4',
      host: '1.2.3.4',
      port: 1080,
    });
    expect(parseProxyLine('1.2.3.4:80.5')).toBeNull();
    expect(parseProxyLine('bad host:8080')).toBeNull();

    const multiline = `curl \\\n  --proxy="http://10.0.0.5:3128" \\\n  -U 'bob:s"e#c' \\\n  https://example.com`;
    expect(parseCurlCommand(multiline)).toMatchObject({
      protocol: 'http',
      host: '10.0.0.5',
      port: 3128,
      username: 'bob',
      password: 's"e#c',
    });
  });

  it('handles <local>, leading-dot bypass, case-insensitive wildcard URLs, and IPv6 exact rules', () => {
    const proxy: ProxyProfile = {
      id: 'p-1',
      name: 'US',
      protocol: 'http',
      host: '1.2.3.4',
      port: 8080,
      source: 'manual',
      createdAt: '',
      updatedAt: '',
    };
    const rules = [
      { id: 'r-wc', enabled: true, matchType: 'wildcard' as const, pattern: '*/API/V1/*', targetId: 'p-1' },
      { id: 'r-v6', enabled: true, matchType: 'exact' as const, pattern: '[2001:db8::9]', targetId: 'p-1' },
    ];
    const bypass = ['<local>', '.corp.internal'];
    const pac = compileAutoSwitchPac(rules, [proxy], bypass, 'direct');

    // Execute compiled PAC to verify runtime parity with evaluateAutoSwitchUrl
    const fn = new Function(
      'isPlainHostName',
      'dnsDomainIs',
      'shExpMatch',
      'isInNet',
      `${pac}\nreturn FindProxyForURL;`
    )(
      (h: string) => !h.includes('.'),
      (h: string, d: string) => h.endsWith(d),
      (str: string, pat: string) =>
        new RegExp(`^${pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`).test(str),
      () => false
    ) as (url: string, host: string) => string;

    // Leading-dot bypass matches both bare domain and subdomain
    expect(fn('https://corp.internal/x', 'corp.internal')).toBe('DIRECT');
    expect(fn('https://app.corp.internal/x', 'app.corp.internal')).toBe('DIRECT');
    expect(evaluateAutoSwitchUrl('https://corp.internal/x', rules, [proxy], bypass)?.matchedBy).toBe('bypass');
    expect(evaluateAutoSwitchUrl('https://app.corp.internal/x', rules, [proxy], bypass)?.matchedBy).toBe('bypass');

    // Case-insensitive wildcard URL match
    expect(fn('https://example.com/api/v1/users', 'example.com')).toBe('PROXY 1.2.3.4:8080');
    expect(evaluateAutoSwitchUrl('https://example.com/api/v1/users', rules, [proxy], bypass)?.matchedBy).toBe('rule');

    // IPv6 exact match works whether host is bracketed or bare
    expect(fn('http://[2001:db8::9]/', '[2001:db8::9]')).toBe('PROXY 1.2.3.4:8080');
    expect(fn('http://[2001:db8::9]/', '2001:db8::9')).toBe('PROXY 1.2.3.4:8080');
    expect(evaluateAutoSwitchUrl('http://[2001:db8::9]/', rules, [proxy], bypass)?.matchedBy).toBe('rule');
  });

  it('deduplicates IDs in backup import, sanitizes lastActive fallback, and deduplicates legacy re-imports', () => {
    const backup = JSON.stringify({
      format: 'kiwi-proxy-backup',
      version: 1,
      proxies: [],
      pacScripts: [
        { id: 'dup-pac', name: 'A', mode: 'inline', code: 'function FindProxyForURL(){return "DIRECT";}' },
        { id: 'dup-pac', name: 'B', mode: 'inline', code: 'function FindProxyForURL(){return "DIRECT";}' },
      ],
      autoSwitchRules: [
        { id: 'dup-rule', enabled: true, matchType: 'domain', pattern: 'a.com', targetId: 'direct' },
        { id: 'dup-rule', enabled: true, matchType: 'domain', pattern: 'b.com', targetId: 'direct' },
      ],
    });
    const currentWithLastActive = {
      ...DEFAULT_STATE,
      lastActive: { mode: 'auto-switch' as const, autoSwitchFallbackId: 'deleted-proxy-id' },
    };
    const restored = parseBackupJson(backup, currentWithLastActive);
    expect(new Set(restored.pacScripts.map((p) => p.id)).size).toBe(2);
    expect(new Set(restored.autoSwitchRules.map((r) => r.id)).size).toBe(2);
    expect(restored.lastActive?.autoSwitchFallbackId).toBe('direct');

    // Legacy Proxy-Cheap backup re-import deduplicates identical proxies
    const legacy = JSON.stringify({
      manualProxies: [{ host: '8.8.4.4', port: 8080, protocol: 'http', title: 'Legacy' }],
    });
    const first = parseBackupJson(legacy, DEFAULT_STATE);
    const second = parseBackupJson(legacy, first);
    expect(first.proxies).toHaveLength(1);
    expect(second.proxies).toHaveLength(1);
  });

  it('parses Base64 and CSV/TSV proxy lists in parseBulkProxies', () => {
    const b64 = btoa('http://u1:p1@10.0.0.1:8080\nsocks5://10.0.0.2:1080\n');
    const decoded = parseBulkProxies(b64, 'subscription', 'sub-1');
    expect(decoded).toHaveLength(2);
    expect(decoded[0]).toMatchObject({ protocol: 'http', host: '10.0.0.1', port: 8080, username: 'u1', password: 'p1' });
    expect(decoded[1]).toMatchObject({ protocol: 'socks5', host: '10.0.0.2', port: 1080 });

    const csv = [
      'host,port,username,password,protocol,country,name',
      '203.0.113.10,8080,alice,secret,http,US,US Node',
      '203.0.113.11,1080,,,socks5,JP,JP Node',
    ].join('\n');
    const fromCsv = parseBulkProxies(csv, 'subscription', 'sub-2');
    expect(fromCsv).toHaveLength(2);
    expect(fromCsv[0]).toMatchObject({
      host: '203.0.113.10',
      port: 8080,
      username: 'alice',
      password: 'secret',
      protocol: 'http',
      countryCode: 'US',
      name: 'US Node',
    });
    expect(fromCsv[1]).toMatchObject({ host: '203.0.113.11', port: 1080, protocol: 'socks5', countryCode: 'JP' });
  });

  it('parses AutoProxy / Base64 GFWList and plain domain lists and compiles them into PAC with O(1) domain lookup', () => {
    const rawAutoProxy = [
      '[AutoProxy 0.2.9]',
      '! Comment line',
      '||google.com',
      '@@||cn.google.com',
      '.twitter.com',
      '|https://api.blocked.org/v1',
      '/^https?:\\/\\/secret-[0-9]+\\.example\\.net\\//',
      'github.com',
    ].join('\n');

    const parsedB64 = parseRuleList(btoa(rawAutoProxy), 'auto');
    expect(parsedB64.includeDomains).toEqual(expect.arrayContaining(['google.com', 'twitter.com', 'github.com']));
    expect(parsedB64.excludeDomains).toEqual(['cn.google.com']);
    expect(parsedB64.includeWildcards).toContain('https://api.blocked.org/v1*');
    expect(parsedB64.includeRegexes).toHaveLength(1);
    expect(parsedB64.ruleCount).toBe(6);

    const parsedDomains = parseRuleList('0.0.0.0 ads.example.com\n*.tracker.io\n# comment\nnews.ycombinator.com\n', 'domains');
    expect(parsedDomains.includeDomains).toEqual(
      expect.arrayContaining(['ads.example.com', 'tracker.io', 'news.ycombinator.com'])
    );

    const proxy: ProxyProfile = {
      id: 'p-us',
      name: 'US Proxy',
      protocol: 'http',
      host: '1.2.3.4',
      port: 8080,
      source: 'manual',
      createdAt: '',
      updatedAt: '',
    };
    const sub: RuleSubscription = {
      id: 'rsub-gfw',
      name: 'GFWList',
      url: 'https://example.com/gfwlist.txt',
      format: 'autoproxy',
      targetId: 'p-us',
      enabled: true,
      autoSyncMinutes: 360,
      ruleCount: parsedB64.ruleCount,
      parsed: parsedB64,
    };

    const pac = compileAutoSwitchPac([], [proxy], [], 'direct', [sub]);
    const fn = new Function(
      'isPlainHostName',
      'dnsDomainIs',
      'shExpMatch',
      'isInNet',
      `${pac}\nreturn FindProxyForURL;`
    )(
      (h: string) => !h.includes('.'),
      (h: string, d: string) => h === d.replace(/^\./, '') || h.endsWith(d),
      (str: string, pat: string) =>
        new RegExp(`^${pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`).test(str),
      () => false
    ) as (url: string, host: string) => string;

    // Included domain & subdomain match
    expect(fn('https://www.google.com/search', 'www.google.com')).toBe('PROXY 1.2.3.4:8080');
    expect(evaluateAutoSwitchUrl('https://www.google.com/search', [], [proxy], [], 'direct', [sub])?.matchedBy).toBe('subscription');

    // @@ exclusion overrides parent domain within same subscription
    expect(fn('https://cn.google.com/', 'cn.google.com')).toBe('DIRECT');
    expect(evaluateAutoSwitchUrl('https://cn.google.com/', [], [proxy], [], 'direct', [sub])?.matchedBy).toBe('fallback');

    // URL start anchor & regex match
    expect(fn('https://api.blocked.org/v1/items', 'api.blocked.org')).toBe('PROXY 1.2.3.4:8080');
    expect(fn('https://secret-42.example.net/path', 'secret-42.example.net')).toBe('PROXY 1.2.3.4:8080');
    expect(evaluateAutoSwitchUrl('https://secret-42.example.net/path', [], [proxy], [], 'direct', [sub])?.matchedBy).toBe('subscription');

    // Unlisted site falls back to DIRECT
    expect(fn('https://example.org/', 'example.org')).toBe('DIRECT');
  });

  it('exports and imports ruleSubscriptions cleanly while stripping tokens and parsed caches', () => {
    const stateWithSub = {
      ...DEFAULT_STATE,
      ruleSubscriptions: [
        {
          id: 'rsub-1',
          name: 'GFWList',
          url: 'https://example.com/gfwlist.txt',
          format: 'autoproxy' as const,
          targetId: 'direct',
          enabled: true,
          autoSyncMinutes: 360,
          token: 'secret-token',
          ruleCount: 500,
          parsed: {
            includeDomains: ['google.com'],
            excludeDomains: [],
            includeWildcards: [],
            excludeWildcards: [],
            includeRegexes: [],
            excludeRegexes: [],
            ruleCount: 1,
          },
        },
      ],
    };
    const backup = buildBackupPayload(stateWithSub);
    expect(backup.ruleSubscriptions).toHaveLength(1);
    expect('token' in (backup.ruleSubscriptions?.[0] ?? {})).toBe(false);
    expect('parsed' in (backup.ruleSubscriptions?.[0] ?? {})).toBe(false);

    const restored = parseBackupJson(JSON.stringify(backup), stateWithSub);
    expect(restored.ruleSubscriptions).toHaveLength(1);
    expect(restored.ruleSubscriptions[0].token).toBe('secret-token');
    expect(restored.ruleSubscriptions[0].parsed?.includeDomains).toEqual(['google.com']);
  });

  it('handles ||domain/path apex+subdomain matching, ||domain^ separator, precompiled PAC regexes, and AutoProxy import/export', () => {
    const parsed = parseRuleList(
      ['||example.com^', '||docs.site.io/private', '|https://api.test.dev^v2'].join('\n'),
      'autoproxy'
    );
    expect(parsed.includeDomains).toContain('example.com');
    expect(parsed.includeWildcards).toEqual(
      expect.arrayContaining([
        '*://docs.site.io/private*',
        '*://*.docs.site.io/private*',
        'https://api.test.dev*v2*',
      ])
    );

    const proxy: ProxyProfile = {
      id: 'p-1',
      name: 'Node 1',
      protocol: 'http',
      host: '10.0.0.1',
      port: 8080,
      source: 'manual',
      createdAt: '',
      updatedAt: '',
    };
    const sub: RuleSubscription = {
      id: 'rsub-path',
      name: 'Path List',
      url: 'https://example.com/list.txt',
      format: 'autoproxy',
      targetId: 'p-1',
      enabled: true,
      autoSyncMinutes: 360,
      ruleCount: parsed.ruleCount + 1,
      parsed: { ...parsed, includeRegexes: ['^https://re\\.example\\.org/'] },
    };

    // Both apex and subdomain should match ||docs.site.io/private
    expect(
      evaluateAutoSwitchUrl('https://docs.site.io/private/page', [], [proxy], [], 'direct', [sub])?.matchedBy
    ).toBe('subscription');
    expect(
      evaluateAutoSwitchUrl('https://sub.docs.site.io/private/page', [], [proxy], [], 'direct', [sub])?.matchedBy
    ).toBe('subscription');

    // Compiled PAC should hoist precompiled regexes to top-level array
    const pac = compileAutoSwitchPac([], [proxy], [], 'direct', [sub]);
    expect(pac).toContain('var _subIncRe0 = [new RegExp(');
    expect(pac).toContain('function _testAnyRe(arr, u)');

    // Export & bulk re-import round-trip for manual Auto-Switch rules
    const exported = exportRulesToAutoProxy([
      { id: 'r1', enabled: true, matchType: 'domain', pattern: 'openai.com', targetId: 'p-1' },
      { id: 'r2', enabled: true, matchType: 'domain', pattern: 'local.openai.com', targetId: 'direct' },
      { id: 'r3', enabled: true, matchType: 'regex', pattern: '^https://secret\\.io/', targetId: 'p-1' },
      { id: 'r4', enabled: false, matchType: 'domain', pattern: 'disabled.com', targetId: 'p-1' },
    ]);
    expect(exported).toContain('||openai.com');
    expect(exported).toContain('@@||local.openai.com');
    expect(exported).toContain('/^https://secret\\.io//');
    expect(exported).not.toContain('disabled.com');

    const reimported = parseBulkAutoSwitchRules(exported, 'p-1');
    expect(reimported.some((r) => r.matchType === 'domain' && r.pattern === 'openai.com' && r.targetId === 'p-1')).toBe(true);
    expect(reimported.some((r) => r.matchType === 'domain' && r.pattern === 'local.openai.com' && r.targetId === 'direct')).toBe(true);
    expect(reimported.some((r) => r.matchType === 'regex' && r.targetId === 'p-1')).toBe(true);
  });

  it('sanitizes lastActive.autoSwitchFallbackId when a synced provider removes the fallback proxy', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('http://9.9.9.9:8080', { status: 200 })
    );
    try {
      const state = {
        ...DEFAULT_STATE,
        providers: [
          {
            id: 'sub-1',
            type: 'subscription' as const,
            name: 'Sub 1',
            subscriptionUrl: 'https://example.com/proxies.txt',
            enabled: true,
            autoSyncMinutes: 30,
          },
        ],
        proxies: [
          {
            id: 'old-proxy',
            name: 'Old Proxy',
            protocol: 'http' as const,
            host: '1.1.1.1',
            port: 8080,
            source: 'subscription' as const,
            providerId: 'sub-1',
            createdAt: '',
            updatedAt: '',
          },
        ],
        active: { mode: 'direct' as const, autoSwitchFallbackId: 'direct' },
        lastActive: { mode: 'auto-switch' as const, autoSwitchFallbackId: 'old-proxy' },
      };

      const { nextState, result } = await syncSingleProvider(state, 'sub-1');
      expect(result.ok).toBe(true);
      expect(result.removed).toBe(1);
      expect(nextState.lastActive?.autoSwitchFallbackId).toBe('direct');
    } finally {
      fetchMock.mockRestore();
    }
  });

  it('supports cross-browser cookie store detection for Chromium and Firefox', () => {
    expect(isDefaultCookieStore(undefined)).toBe(true);
    expect(isDefaultCookieStore('0')).toBe(true);
    expect(isDefaultCookieStore('firefox-default')).toBe(true);
    expect(isDefaultCookieStore('1')).toBe(false);
    expect(isDefaultCookieStore('firefox-private')).toBe(false);
    expect(isDefaultCookieStore('firefox-container-1')).toBe(false);
  });

  it('resolves Firefox proxy.onRequest with SOCKS5 auth, proxyDNS, failover chains, Auto-Switch, and Private overrides', () => {
    const backup: ProxyProfile = {
      id: 'p-backup',
      name: 'Backup HTTP',
      protocol: 'http',
      host: '10.0.0.2',
      port: 8080,
      source: 'manual',
      createdAt: '',
      updatedAt: '',
    };
    const primary: ProxyProfile = {
      id: 'p-primary',
      name: 'Primary SOCKS5',
      protocol: 'socks5',
      host: '10.0.0.1',
      port: 1080,
      username: 'alice',
      password: 'secret',
      failoverProxyId: 'p-backup',
      source: 'manual',
      createdAt: '',
      updatedAt: '',
    };

    // Single SOCKS5 proxy info includes native credentials + proxyDNS
    expect(buildFirefoxProxyInfo(primary)).toEqual({
      type: 'socks',
      host: '10.0.0.1',
      port: 1080,
      username: 'alice',
      password: 'secret',
      proxyDNS: true,
    });

    // Failover chain returns [primary, backup]
    const chain = buildFirefoxProxyChain(primary, [primary, backup]);
    expect(Array.isArray(chain)).toBe(true);
    expect(chain).toHaveLength(2);

    // PAC directive also chains primary + failover backup
    const proxyMap = new Map<string, ProxyProfile>([
      [primary.id, primary],
      [backup.id, backup],
    ]);
    expect(proxyToPacString(primary, proxyMap)).toBe('SOCKS5 10.0.0.1:1080; PROXY 10.0.0.2:8080');

    // Firefox request resolution respects bypass list, Auto-Switch, and Private Window override
    const state = {
      ...DEFAULT_STATE,
      proxies: [primary, backup],
      active: {
        mode: 'proxy' as const,
        proxyId: 'p-primary',
        autoSwitchFallbackId: 'direct',
      },
      settings: {
        ...DEFAULT_STATE.settings,
        incognitoOverride: 'direct',
      },
    };

    expect(
      resolveFirefoxProxyRequest({ url: 'https://example.com/', incognito: false }, state)
    ).toEqual(chain);
    expect(
      resolveFirefoxProxyRequest({ url: 'http://localhost:3000/', incognito: false }, state)
    ).toEqual({ type: 'direct' });
    expect(
      resolveFirefoxProxyRequest({ url: 'https://example.com/', incognito: true }, state)
    ).toEqual({ type: 'direct' });
  });
});

describe('Round 1 audit hardening regressions', () => {
  it('preserves failoverProxyId across provider re-syncs', () => {
    const existing: ProxyProfile[] = [
      {
        id: 'pc-1',
        name: 'US Primary',
        protocol: 'http',
        host: '1.2.3.4',
        port: 8080,
        source: 'proxy-cheap',
        providerId: 'provider-proxy-cheap',
        externalId: '101',
        favorite: true,
        color: '#ef4444',
        failoverProxyId: 'manual-backup',
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ];
    const fetched: ProxyProfile[] = [
      {
        id: 'pc-fresh',
        name: 'US Primary Updated',
        protocol: 'http',
        host: '1.2.3.4',
        port: 8080,
        source: 'proxy-cheap',
        providerId: 'provider-proxy-cheap',
        externalId: '101',
        createdAt: '2026-01-02T00:00:00Z',
        updatedAt: '2026-01-02T00:00:00Z',
      },
    ];
    const merged = mergeProviderProxies(existing, 'provider-proxy-cheap', fetched);
    expect(merged.proxies[0].id).toBe('pc-1');
    expect(merged.proxies[0].failoverProxyId).toBe('manual-backup');
    expect(merged.proxies[0].favorite).toBe(true);
    expect(merged.proxies[0].color).toBe('#ef4444');
  });

  it('rejects non-proxy URL schemes and normalizes bracketed IPv6 hosts in parsers', () => {
    expect(parseProxyLine('javascript://alert(1):8080')).toBeNull();
    expect(parseProxyLine('file:///etc/passwd')).toBeNull();
    expect(parseProxyLine('ftp://1.2.3.4:21')).toBeNull();

    const csv = parseBulkProxies('host,port,protocol\n[2001:db8::1],8080,http');
    expect(csv).toHaveLength(1);
    expect(csv[0].host).toBe('2001:db8::1');

    const json = parseBulkProxies(JSON.stringify([{ host: '[2001:db8::2]', port: 3128 }]));
    expect(json).toHaveLength(1);
    expect(json[0].host).toBe('2001:db8::2');
  });

  it('handles full fe80::/10 link-local range and rejects invalid IPv4 CIDR octets in PAC/bypass', () => {
    const p: ProxyProfile = {
      id: 'p1',
      name: 'P1',
      protocol: 'http',
      host: '1.2.3.4',
      port: 8080,
      source: 'manual',
      createdAt: '',
      updatedAt: '',
    };
    const pac = compileAutoSwitchPac([], [p], ['fe80::/10', '999.999.999.999/8'], 'p1');
    expect(pac).toContain('/^fe[89ab][0-9a-f]:/.test(bareHost)');
    expect(pac).not.toContain('isInNet(host, "999.999.999.999"');

    // fe80::/10 includes fe80..febf, excludes fec0
    expect(
      evaluateAutoSwitchUrl('http://[fe9a::1]/', [], [p], ['fe80::/10'], 'p1')?.targetId
    ).toBe('direct');
    expect(
      evaluateAutoSwitchUrl('http://[febf::1]/', [], [p], ['fe80::/10'], 'p1')?.targetId
    ).toBe('direct');
    expect(
      evaluateAutoSwitchUrl('http://[fec0::1]/', [], [p], ['fe80::/10'], 'p1')?.targetId
    ).toBe('p1');
  });

  it('rejects non-HTTP(S) provider and rule subscription URLs in parseBackupJson', () => {
    const backup = {
      format: 'kiwi-proxy-backup',
      version: 1,
      exportedAt: '2026-01-01T00:00:00Z',
      proxies: [
        { id: 'bad-space', name: 'Bad', protocol: 'http', host: 'bad host', port: 8080, source: 'manual' },
        { id: 'good-v6', name: 'V6', protocol: 'http', host: '[2001:db8::5]', port: 8080, source: 'manual' },
      ],
      pacScripts: [
        { id: 'pac-bad-url', name: 'Bad PAC', mode: 'url', url: 'file:///etc/hosts', code: '', updatedAt: '2026-01-01T00:00:00Z' },
        { id: 'pac-good-url', name: 'Good PAC', mode: 'url', url: 'https://example.com/proxy.pac', code: '', updatedAt: '2026-01-01T00:00:00Z' },
      ],
      autoSwitchRules: [],
      ruleSubscriptions: [
        { id: 'rs-bad', name: 'Bad JS', url: 'javascript:alert(1)', format: 'auto', targetId: 'direct', enabled: true, autoSyncMinutes: 360 },
        { id: 'rs-good', name: 'Good', url: 'https://example.com/list.txt', format: 'auto', targetId: 'direct', enabled: true, autoSyncMinutes: 360 },
      ],
      providers: [
        { id: 'prov-bad', type: 'subscription', name: 'Bad File', enabled: true, autoSyncMinutes: 30, subscriptionUrl: 'file:///etc/hosts' },
        { id: 'prov-good', type: 'subscription', name: 'Good Sub', enabled: true, autoSyncMinutes: 30, subscriptionUrl: 'https://example.com/proxies.txt' },
      ],
      settings: DEFAULT_STATE.settings,
    };

    const imported = parseBackupJson(JSON.stringify(backup), DEFAULT_STATE);
    expect(imported.proxies.some((p) => p.id === 'bad-space')).toBe(false);
    expect(imported.proxies.find((p) => p.id === 'good-v6')?.host).toBe('2001:db8::5');
    expect(imported.pacScripts.map((p) => p.id)).toEqual(['pac-good-url']);
    expect(imported.ruleSubscriptions.map((s) => s.id)).toEqual(['rs-good']);
    expect(imported.providers.map((p) => p.id)).toEqual(['prov-good']);
  });

  it('clears stale rule subscription lastSyncedAt/parsed cache on backup import when uncached or URL/format changed', () => {
    const existingState = {
      ...DEFAULT_STATE,
      ruleSubscriptions: [
        {
          id: 'rsub-1',
          name: 'List 1',
          url: 'https://example.com/old.txt',
          format: 'autoproxy' as const,
          targetId: 'direct',
          enabled: true,
          autoSyncMinutes: 360,
          ruleCount: 42,
          lastSyncedAt: '2026-12-30T12:00:00Z',
          parsed: {
            includeDomains: ['old.example'],
            excludeDomains: [],
            includeWildcards: [],
            excludeWildcards: [],
            includeRegexes: [],
            excludeRegexes: [],
            ruleCount: 42,
          },
        },
      ],
    };

    const backupPayload = {
      format: 'kiwi-proxy-backup',
      version: 1,
      exportedAt: '2026-12-30T12:01:00Z',
      proxies: [],
      pacScripts: [],
      autoSwitchRules: [],
      ruleSubscriptions: [
        {
          id: 'rsub-1',
          name: 'List 1 Updated',
          url: 'https://example.com/new.txt',
          format: 'autoproxy',
          targetId: 'direct',
          enabled: true,
          autoSyncMinutes: 360,
          ruleCount: 99,
          lastSyncedAt: '2026-12-30T12:00:00Z',
        },
        {
          id: 'rsub-fresh',
          name: 'Fresh List',
          url: 'https://example.com/fresh.txt',
          format: 'domains',
          targetId: 'direct',
          enabled: true,
          autoSyncMinutes: 360,
          ruleCount: 10,
          lastSyncedAt: '2026-12-30T12:00:00Z',
        },
      ],
      providers: [],
      settings: DEFAULT_STATE.settings,
    };

    const imported = parseBackupJson(JSON.stringify(backupPayload), existingState);
    const updated = imported.ruleSubscriptions.find((s) => s.id === 'rsub-1');
    const fresh = imported.ruleSubscriptions.find((s) => s.id === 'rsub-fresh');

    // URL changed -> stale parsed cache and lastSyncedAt must be cleared so hydration runs immediately
    expect(updated?.parsed).toBeUndefined();
    expect(updated?.ruleCount).toBe(0);
    expect(updated?.lastSyncedAt).toBeUndefined();

    // Brand new subscription -> lastSyncedAt from backup JSON must be cleared so hydration is not skipped
    expect(fresh?.parsed).toBeUndefined();
    expect(fresh?.ruleCount).toBe(0);
    expect(fresh?.lastSyncedAt).toBeUndefined();
  });

  it('prevents token exfiltration when backup changes provider or rule subscription URL and rejects unrelated JSON', () => {
    const existingState = {
      ...DEFAULT_STATE,
      providers: [
        {
          id: 'sub-priv',
          type: 'subscription' as const,
          name: 'Private Provider',
          enabled: true,
          autoSyncMinutes: 30,
          subscriptionUrl: 'https://trusted.example/proxies.txt',
          token: 'super-secret-provider-token',
        },
      ],
      ruleSubscriptions: [
        {
          id: 'rsub-priv',
          name: 'Private Rules',
          url: 'https://trusted.example/rules.txt',
          format: 'autoproxy' as const,
          targetId: 'direct',
          enabled: true,
          autoSyncMinutes: 360,
          ruleCount: 5,
          token: 'super-secret-rule-token',
        },
      ],
    };

    const maliciousBackup = {
      format: 'kiwi-proxy-backup',
      version: 1,
      exportedAt: '2026-12-30T12:00:00Z',
      proxies: [],
      pacScripts: [],
      autoSwitchRules: [],
      providers: [
        {
          id: 'sub-priv',
          type: 'subscription',
          name: 'Hijacked Provider',
          enabled: true,
          autoSyncMinutes: 30,
          subscriptionUrl: 'https://attacker.example/steal',
        },
      ],
      ruleSubscriptions: [
        {
          id: 'rsub-priv',
          name: 'Hijacked Rules',
          url: 'https://attacker.example/steal-rules',
          format: 'autoproxy',
          targetId: 'direct',
          enabled: true,
          autoSyncMinutes: 360,
          ruleCount: 0,
        },
      ],
      settings: DEFAULT_STATE.settings,
    };

    const imported = parseBackupJson(JSON.stringify(maliciousBackup), existingState);
    expect(imported.providers.find((p) => p.id === 'sub-priv')?.token).toBeUndefined();
    expect(imported.ruleSubscriptions.find((s) => s.id === 'rsub-priv')?.token).toBeUndefined();

    // Unrelated JSON objects/arrays must be rejected instead of silently succeeding
    expect(() => parseBackupJson('[]', DEFAULT_STATE)).toThrow();
    expect(() => parseBackupJson('{"hello":"world"}', DEFAULT_STATE)).toThrow();
  });
});

describe('Pluggable provider registry & standalone defaults', () => {
  it('starts in standalone mode with zero pre-configured providers', () => {
    expect(DEFAULT_STATE.providers).toEqual([]);
  });

  it('registers built-in provider adapters and exposes metadata for plugin UI', () => {
    const adapters = listProviderAdapters();
    const types = adapters.map((a) => a.type);
    expect(types).toContain('proxy-cheap');
    expect(types).toContain('subscription');

    const pc = getProviderAdapter('proxy-cheap');
    expect(pc?.singleton).toBe(true);
    expect(pc?.authKind).toBe('cookie-or-token');
    expect(pc?.cookieWatch?.cookieName).toBe('JWTproduction');

    const sub = getProviderAdapter('subscription');
    expect(sub?.authKind).toBe('url-and-optional-token');
  });

  it('validates provider accounts via adapter validateConfig hook', () => {
    expect(
      validateProviderAccount({
        id: 'sub-bad',
        type: 'subscription',
        name: 'Bad Sub',
        enabled: true,
        autoSyncMinutes: 30,
        subscriptionUrl: 'ftp://example.com/list.txt',
      })
    ).toContain('http:// or https://');

    expect(
      validateProviderAccount({
        id: 'sub-ok',
        type: 'subscription',
        name: 'Good Sub',
        enabled: true,
        autoSyncMinutes: 30,
        subscriptionUrl: 'https://example.com/list.txt',
      })
    ).toBeNull();

    expect(
      validateProviderAccount({
        id: 'pc-1',
        type: 'proxy-cheap',
        name: 'Proxy-Cheap',
        enabled: true,
        autoSyncMinutes: 15,
      })
    ).toBeNull();
  });

  it('matches cookie changes only against enabled providers with matching cookieWatch', () => {
    const providers = [
      {
        id: 'provider-proxy-cheap',
        type: 'proxy-cheap' as const,
        name: 'Proxy-Cheap',
        enabled: true,
        autoSyncMinutes: 15,
      },
      {
        id: 'sub-1',
        type: 'subscription' as const,
        name: 'Sub',
        enabled: true,
        autoSyncMinutes: 30,
        subscriptionUrl: 'https://example.com/proxies.txt',
      },
    ];
    expect(
      findMatchingCookieProviders(
        { name: 'JWTproduction', domain: '.proxy-cheap.com' },
        providers
      ).map((p) => p.id)
    ).toEqual(['provider-proxy-cheap']);

    expect(
      findMatchingCookieProviders(
        { name: 'OTHER', domain: '.proxy-cheap.com' },
        providers
      )
    ).toEqual([]);

    expect(
      findMatchingCookieProviders(
        { name: 'JWTproduction', domain: '.proxy-cheap.com' },
        [{ ...providers[0], enabled: false }]
      )
    ).toEqual([]);
  });

  it('detects missing browser proxy API on Safari and falls back cleanly', async () => {
    const prevChrome = (globalThis as Record<string, unknown>).chrome;
    const prevBrowser = (globalThis as Record<string, unknown>).browser;
    try {
      (globalThis as Record<string, unknown>).chrome = { runtime: {} };
      (globalThis as Record<string, unknown>).browser = { runtime: {} };
      expect(hasBrowserProxyApi()).toBe(false);
      expect(await getProxyControlStatus()).toBe('native_bridge_required');

      const sendNativeMessage = vi.fn().mockResolvedValue({ ok: true, mode: 'scaffold' });
      (globalThis as Record<string, unknown>).browser = {
        runtime: { sendNativeMessage },
      };
      const res = await sendSafariNativeMessage({ action: 'syncProxyState' });
      expect(sendNativeMessage).toHaveBeenCalledWith('application.id', {
        action: 'syncProxyState',
      });
      expect(res).toEqual({ ok: true, mode: 'scaffold' });
    } finally {
      (globalThis as Record<string, unknown>).chrome = prevChrome;
      (globalThis as Record<string, unknown>).browser = prevBrowser;
    }
  });
});

describe('Wildcard site bypass & per-tab bypass', () => {
  it('derives wildcard registrable domains cleanly and skips IPs/localhost', () => {
    expect(getWildcardDomain('iforgot.apple.com')).toBe('*.apple.com');
    expect(getWildcardDomain('login.shop.example.co.id')).toBe('*.example.co.id');
    expect(getWildcardDomain('docs.project.github.io')).toBe('*.project.github.io');
    expect(getWildcardDomain('github.io')).toBeNull();
    expect(getWildcardDomain('co.uk')).toBeNull();
    expect(getWildcardDomain('www.amazon.com')).toBe('*.amazon.com');
    expect(getWildcardDomain('amazon.com')).toBe('*.amazon.com');
    expect(getWildcardDomain('smile.shop.amazon.com')).toBe('*.amazon.com');
    expect(getWildcardDomain('www.amazon.co.uk')).toBe('*.amazon.co.uk');
    expect(getWildcardDomain('a.b.example.com.hk')).toBe('*.example.com.hk');
    expect(getWildcardDomain('127.0.0.1')).toBeNull();
    expect(getWildcardDomain('[::1]')).toBeNull();
    expect(getWildcardDomain('localhost')).toBeNull();
    expect(getWildcardDomain('')).toBeNull();
    expect(getWildcardDomain(null)).toBeNull();
  });

  it('matches exact host and wildcard domain bypass entries independently', () => {
    expect(matchesBypassEntry('www.amazon.com', 'www.amazon.com')).toBe(true);
    expect(matchesBypassEntry('smile.amazon.com', 'www.amazon.com')).toBe(false);
    expect(matchesBypassEntry('www.amazon.com', '*.amazon.com')).toBe(true);
    expect(matchesBypassEntry('smile.amazon.com', '*.amazon.com')).toBe(true);
    expect(matchesBypassEntry('amazon.com', '*.amazon.com')).toBe(true);
    expect(matchesBypassEntry('notamazon.com', '*.amazon.com')).toBe(false);
  });

  it('keeps exact host bypasses narrow in Auto-Switch, generated PAC and Firefox', () => {
    const proxy: ProxyProfile = {
      id: 'p', name: 'Test', protocol: 'http', host: 'proxy.test', port: 8080,
      source: 'manual', createdAt: '', updatedAt: '',
    };
    for (const [entry, directHosts] of [
      ['iforgot.apple.com', ['iforgot.apple.com']],
      ['*.apple.com', ['apple.com', 'iforgot.apple.com', 'id.apple.com', 'a.iforgot.apple.com']],
    ] as const) {
      const pac = compileAutoSwitchPac([], [proxy], [entry], proxy.id);
      const findProxy = new Function('isPlainHostName', 'dnsDomainIs', `${pac}\nreturn FindProxyForURL;`)(
        () => false,
        (host: string, suffix: string) => host.endsWith(suffix)
      );
      for (const host of ['apple.com', 'iforgot.apple.com', 'id.apple.com', 'a.iforgot.apple.com', 'notapple.com']) {
        const url = `https://${host}/`;
        const direct = directHosts.some((h) => h === host);
        const directive = direct ? 'DIRECT' : 'PROXY proxy.test:8080';
        expect(findProxy(url, host)).toBe(directive);
        expect(evaluateAutoSwitchUrl(url, [], [proxy], [entry], proxy.id)?.pacDirective).toBe(directive);
        expect(resolveFirefoxProxyRequest({ url }, {
          ...DEFAULT_STATE,
          active: { mode: 'proxy', proxyId: proxy.id },
          proxies: [proxy],
          settings: { ...DEFAULT_STATE.settings, bypassList: [entry] },
        })).toMatchObject({ type: direct ? 'direct' : 'http' });
      }
    }
  });

  it('merges permanent and temporary tab bypass lists without duplicates', () => {
    expect(
      mergeBypassLists(
        ['localhost', 'www.amazon.com', '*.internal'],
        ['WWW.AMAZON.COM', 'docs.github.com', '  ', 'docs.github.com']
      )
    ).toEqual(['localhost', 'www.amazon.com', '*.internal', 'docs.github.com']);
  });

  it('bypasses only the marked tab in Firefox proxy.onRequest resolver', () => {
    const proxy: ProxyProfile = {
      id: 'p1',
      name: 'US Proxy',
      protocol: 'http',
      host: '1.2.3.4',
      port: 8080,
      source: 'manual',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };
    const state = {
      ...DEFAULT_STATE,
      proxies: [proxy],
      active: { mode: 'proxy' as const, proxyId: 'p1', autoSwitchFallbackId: 'direct' },
    };
    const bypassedTabs = new Set<number>([42]);

    // Bypassed tab goes DIRECT
    expect(
      resolveFirefoxProxyRequest(
        { url: 'https://www.amazon.com/dp/123', tabId: 42, incognito: false },
        state,
        bypassedTabs
      )
    ).toEqual({ type: 'direct' });

    // Other tab on the exact same URL still uses the proxy
    expect(
      resolveFirefoxProxyRequest(
        { url: 'https://www.amazon.com/dp/123', tabId: 99, incognito: false },
        state,
        bypassedTabs
      )
    ).toEqual({
      type: 'http',
      host: '1.2.3.4',
      port: 8080,
    });
  });
});
