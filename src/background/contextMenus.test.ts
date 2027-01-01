import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_STATE } from '../shared/defaults';
import { STORAGE_KEY } from '../shared/storage';

afterEach(() => vi.unstubAllGlobals());

it('adds distinct host and site bypasses from the context menu, using the clicked link', async () => {
  const installed = vi.fn();
  const clicked = vi.fn();
  const create = vi.fn();
  const save = vi.fn();
  const set = vi.fn();
  const state = {
    ...DEFAULT_STATE,
    active: { mode: 'proxy', proxyId: 'demo' },
    proxies: [{ id: 'demo', name: 'Test', protocol: 'http', host: 'proxy.test', port: 8080 }],
    settings: { ...DEFAULT_STATE.settings, autoSyncEnabled: false, bypassList: [] },
  };
  vi.stubGlobal('chrome', {
    runtime: {
      onInstalled: { addListener: installed },
      onStartup: { addListener: vi.fn() },
      onMessage: { addListener: vi.fn() },
    },
    storage: { local: { get: async () => ({ [STORAGE_KEY]: state }), set: save } },
    proxy: { settings: { set, clear: vi.fn() } },
    action: { setIcon: vi.fn(), setBadgeText: vi.fn(), setBadgeBackgroundColor: vi.fn(), setTitle: vi.fn() },
    contextMenus: {
      removeAll: (done: () => void) => done(),
      create,
      onClicked: { addListener: clicked },
    },
  });
  await import('./index');
  installed.mock.calls[0][0]();
  const menus = create.mock.calls.map(([menu]) => menu);
  const click = (title: string, linkUrl: string) => {
    const menuItemId = menus.find((menu) => menu.title.includes(title)).id;
    clicked.mock.calls[0][0]({ menuItemId, linkUrl, pageUrl: 'https://other.example/' });
  };

  const link = 'https://iforgot.apple.com/password';
  click('host only', link);
  click('all subdomains', link);
  click('all subdomains', link);
  click('all subdomains', 'http://192.0.2.1/');
  // A final valid click also waits for all earlier menu operations in the state queue.
  click('host only', 'https://example.org/');
  await vi.waitFor(() => expect(set).toHaveBeenCalledTimes(4));
  expect(save).toHaveBeenCalledTimes(3);
  expect(save.mock.calls[0][0][STORAGE_KEY].settings.bypassList).toEqual(['iforgot.apple.com']);
  expect(save.mock.calls[2][0][STORAGE_KEY].settings.bypassList).toEqual([
    'iforgot.apple.com', '*.apple.com', 'example.org',
  ]);
  expect(set.mock.calls[3][0].value.rules.bypassList).toEqual([
    'iforgot.apple.com', '*.apple.com', 'apple.com', 'example.org',
  ]);
});
