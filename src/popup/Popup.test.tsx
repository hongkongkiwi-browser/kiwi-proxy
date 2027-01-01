// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_STATE } from '../shared/defaults';
import type { RuntimeResponse } from '../shared/runtime';
import type { AppState, RuntimeMessage } from '../shared/types';
import { Popup } from './Popup';

let root: Root;

async function openPopup({
  incognito = false, allowed = false, url = 'https://iforgot.apple.com/password',
} = {}) {
  const container = document.createElement('div');
  let state: AppState = {
    ...DEFAULT_STATE,
    active: { mode: 'proxy', proxyId: 'test' },
    proxies: [{
      id: 'test', name: 'Test', host: 'proxy.test', port: 8080, protocol: 'http',
      source: 'manual', createdAt: '', updatedAt: '',
    }],
    settings: { ...DEFAULT_STATE.settings, bypassList: [] },
  };
  const sendMessage = vi.fn((msg: RuntimeMessage, reply: (r: RuntimeResponse) => void) => {
    if (msg.type === 'GET_STATE') {
      reply({ ok: true, state, lastProxyError: {
        error: 'net::ERR_TUNNEL_CONNECTION_FAILED', fatal: true, timestamp: new Date().toISOString(),
      } });
      return;
    }
    if (msg.type === 'ADD_BYPASS_HOST' || msg.type === 'REMOVE_BYPASS_HOST') {
      const list = state.settings.bypassList;
      const bypassList = msg.type === 'ADD_BYPASS_HOST'
        ? [...list, msg.host] : list.filter((h) => h !== msg.host);
      state = { ...state, settings: { ...state.settings, bypassList } };
    }
    reply({ ok: true, state });
  });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('chrome', {
    runtime: { sendMessage, getManifest: () => ({ version: '1.11.0' }) },
    tabs: { query: (_: unknown, cb: (tabs: object[]) => void) => cb([{ id: 7, incognito, url }]) },
    extension: {
      inIncognitoContext: false,
      isAllowedIncognitoAccess: (cb: (ok: boolean) => void) => cb(allowed),
    },
    storage: { onChanged: { addListener: vi.fn(), removeListener: vi.fn() } },
  });
  root = createRoot(container);
  await act(async () => root.render(<Popup />));
  const button = (label: string) => [...container.querySelectorAll('button')]
    .find((b) => b.textContent?.includes(label))!;
  return { container, button, list: () => state.settings.bypassList };
}

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe('Popup', () => {
  it('keeps the tunnel diagnostic separate from private access in regular windows', async () => {
    const { container, button } = await openPopup();
    expect(container.textContent).not.toMatch(/incognito/i);
    expect(container.textContent).toContain('ERR_TUNNEL_CONNECTION_FAILED');
    expect(container.textContent).toMatch(/try another proxy/i);
    await act(async () => button('Dismiss').click());
    expect(container.textContent).not.toContain('ERR_TUNNEL_CONNECTION_FAILED');
  });

  it('checks private access for a private tab even in a spanning extension', async () => {
    const { container } = await openPopup({ incognito: true });
    expect(container.textContent).toContain('Allow in Incognito');
  });

  it('shows the private routing status when allowed', async () => {
    const { container } = await openPopup({ incognito: true, allowed: true });
    expect(container.textContent).not.toContain('Allow in Incognito');
    expect(container.textContent).toContain('Synced');
  });

  it('offers independent, reversible host and domain buttons and clears stale errors', async () => {
    const { container, button, list } = await openPopup();
    const exact = button('iforgot.apple.com');
    const wildcard = button('*.apple.com');
    expect(exact.getAttribute('aria-pressed')).toBe('false');
    expect(wildcard.getAttribute('aria-pressed')).toBe('false');
    await act(async () => wildcard.click());
    expect(list()).toEqual(['*.apple.com']);
    expect(wildcard.getAttribute('aria-pressed')).toBe('true');
    expect(exact.getAttribute('aria-pressed')).toBe('false');
    expect(container.textContent).not.toContain('ERR_TUNNEL_CONNECTION_FAILED');
    await act(async () => exact.click());
    await act(async () => wildcard.click());
    expect(list()).toEqual(['iforgot.apple.com']);
    expect(exact.getAttribute('aria-pressed')).toBe('true');
    expect(wildcard.getAttribute('aria-pressed')).toBe('false');
  });

  it('only offers the exact host on an IP address', async () => {
    const { button } = await openPopup({ url: 'http://192.0.2.1/' });
    expect(button('192.0.2.1')).toBeDefined();
    expect(button('*.')).toBeUndefined();
  });
});
