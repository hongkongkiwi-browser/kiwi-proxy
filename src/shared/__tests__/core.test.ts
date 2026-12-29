import { describe, expect, it } from 'vitest';
import { resolveAuthChallenge } from '../../background/auth';
import { mergeProviderProxies } from '../../providers/index';
import { mapProxyCheapItem } from '../../providers/proxyCheap';
import { DEFAULT_STATE } from '../defaults';
import { compileAutoSwitchPac } from '../pac';
import { parseBulkProxies, parseCurlCommand, parseProxyLine } from '../parsers';
import { buildBackupPayload, parseBackupJson } from '../storage';
import type { ProxyProfile } from '../types';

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
      ['::1', 'fe80::/10', 'fc00::/7', 'LOCALHOST'],
      'direct'
    );
    expect(pac).toContain('PROXY [2001:db8::1]:8080');
    expect(pac).toContain('host === "::1" || host === "[::1]"');
    expect(pac).toContain('host.startsWith("fe80:")');
    expect(pac).toContain('host === "localhost"');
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
  });
});
