import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const distDir = path.join(root, 'dist');
const outDir = path.join(root, 'store-assets');
fs.mkdirSync(outDir, { recursive: true });

const chromiumCandidates = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
];
const chromiumBin = chromiumCandidates.find((c) => c.startsWith('/') ? fs.existsSync(c) : false);
if (!chromiumBin) {
  console.error('No Chromium/Chrome binary found for generating store screenshots.');
  process.exit(1);
}

const mockState = {
  proxies: [
    {
      id: 'p-us',
      name: 'US New York — Residential',
      protocol: 'http',
      host: 'us-ny.example-proxy.net',
      port: 8080,
      username: 'kiwi_user',
      password: 'demo_password',
      countryCode: 'US',
      proxyType: 'Residential',
      source: 'manual',
      favorite: true,
      color: '#22c55e',
      failoverProxyId: 'p-de',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-30T00:00:00Z',
    },
    {
      id: 'p-de',
      name: 'DE Frankfurt — Datacenter',
      protocol: 'http',
      host: 'de-fra.example-proxy.net',
      port: 3128,
      username: 'kiwi_user',
      password: 'demo_password',
      countryCode: 'DE',
      proxyType: 'Datacenter',
      source: 'subscription',
      providerId: 'sub-work',
      favorite: true,
      color: '#3b82f6',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-30T00:00:00Z',
    },
    {
      id: 'p-jp',
      name: 'JP Tokyo — Mobile',
      protocol: 'socks5',
      host: 'jp-tyo.example-proxy.net',
      port: 1080,
      countryCode: 'JP',
      proxyType: 'Mobile',
      source: 'manual',
      favorite: false,
      color: '#f59e0b',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-30T00:00:00Z',
    },
    {
      id: 'p-gb',
      name: 'UK London — ISP',
      protocol: 'https',
      host: 'uk-lon.example-proxy.net',
      port: 8443,
      username: 'kiwi_user',
      password: 'demo_password',
      countryCode: 'GB',
      proxyType: 'ISP',
      source: 'subscription',
      providerId: 'sub-work',
      favorite: false,
      color: '#8b5cf6',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-30T00:00:00Z',
    },
  ],
  pacScripts: [
    {
      id: 'pac-corp',
      name: 'Split-Tunnel Dev PAC',
      mode: 'inline',
      code: 'function FindProxyForURL(url, host) {\n  if (dnsDomainIs(host, ".staging.internal")) return "PROXY de-fra.example-proxy.net:3128";\n  return "DIRECT";\n}',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-30T00:00:00Z',
    },
  ],
  autoSwitchRules: [
    {
      id: 'r-1',
      enabled: true,
      matchType: 'domain',
      pattern: 'internal.company.dev',
      targetId: 'p-de',
      note: 'Route staging traffic via Frankfurt',
    },
    {
      id: 'r-2',
      enabled: true,
      matchType: 'wildcard',
      pattern: '*.jp-region.example.com',
      targetId: 'p-jp',
      note: 'Japan QA environment',
    },
    {
      id: 'r-3',
      enabled: true,
      matchType: 'domain',
      pattern: 'localhost.localdomain',
      targetId: 'direct',
      note: 'Always bypass local dev services',
    },
  ],
  ruleSubscriptions: [
    {
      id: 'rsub-1',
      name: 'GFWList (jsDelivr CDN)',
      url: 'https://cdn.jsdelivr.net/gh/gfwlist/gfwlist@master/gfwlist.txt',
      format: 'autoproxy',
      targetId: 'p-us',
      enabled: true,
      autoSyncMinutes: 360,
      ruleCount: 6412,
      lastSyncedAt: '2026-12-30T04:00:00Z',
    },
  ],
  providers: [
    {
      id: 'sub-work',
      type: 'subscription',
      name: 'Team Proxy Pool (URL Subscription)',
      enabled: true,
      autoSyncMinutes: 30,
      subscriptionUrl: 'https://proxies.example.org/api/v1/list?format=json',
      authenticated: true,
      lastSyncedAt: '2026-12-30T04:15:00Z',
      proxyCount: 2,
    },
  ],
  active: {
    mode: 'proxy',
    proxyId: 'p-us',
    autoSwitchFallbackId: 'direct',
  },
  lastActive: {
    mode: 'proxy',
    proxyId: 'p-us',
    autoSwitchFallbackId: 'direct',
  },
  settings: {
    proxyScope: 'regular',
    incognitoOverride: 'inherit',
    webrtcProtection: true,
    autoSyncEnabled: true,
    bypassList: ['localhost', '*.localhost', '127.0.0.1', '10.0.0.0/8', '192.168.0.0/16', '*.local'],
    showBadge: true,
  },
};

function buildMockChromeScript(initialTab) {
  return `<script>
    window.__KIWI_MOCK_STATE__ = ${JSON.stringify(mockState)};
    window.chrome = {
      runtime: {
        lastError: null,
        sendMessage: (msg, cb) => {
          const res = msg && msg.type === 'GET_STATE'
            ? { ok: true, state: window.__KIWI_MOCK_STATE__, controlStatus: 'controlled_by_this_extension', lastProxyError: null }
            : { ok: true, state: window.__KIWI_MOCK_STATE__ };
          if (cb) setTimeout(() => cb(res), 0);
          return Promise.resolve(res);
        },
        openOptionsPage: () => {},
      },
      storage: {
        local: {
          get: (_keys, cb) => {
            const val = { kiwi_proxy_state_v1: window.__KIWI_MOCK_STATE__ };
            if (cb) cb(val);
            return Promise.resolve(val);
          },
          set: (_val, cb) => { if (cb) cb(); return Promise.resolve(); },
        },
        onChanged: { addListener: () => {}, removeListener: () => {} },
      },
      tabs: {
        query: (_q, cb) => {
          const tabs = [{ id: 1, url: 'https://internal.company.dev/dashboard', active: true }];
          if (cb) cb(tabs);
          return Promise.resolve(tabs);
        },
        create: () => Promise.resolve({}),
      },
      extension: {
        isAllowedIncognitoAccess: (cb) => { if (cb) cb(true); return Promise.resolve(true); },
      },
    };
    ${initialTab ? `window.addEventListener('DOMContentLoaded', () => {
      setTimeout(() => {
        const buttons = Array.from(document.querySelectorAll('.nav-item'));
        const target = buttons.find((b) => b.textContent && b.textContent.includes(${JSON.stringify(initialTab)}));
        if (target) target.click();
      }, 250);
    });` : ''}
  </script>`;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};

const iconBase64 = fs.readFileSync(path.join(root, 'public', 'icons', 'icon128.png')).toString('base64');

const server = http.createServer((req, res) => {
  const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
  if (urlObj.pathname === '/frame-popup') {
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body {
        width: 1280px; height: 800px; overflow: hidden;
        background: radial-gradient(circle at 20% 20%, #172554 0%, #0b1120 55%, #070b14 100%);
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        color: #f8fafc; display: flex; align-items: center; justify-content: center; gap: 64px; padding: 48px;
      }
      .copy { max-width: 560px; }
      .badge { display: inline-flex; align-items: center; gap: 8px; padding: 6px 14px; border-radius: 999px;
        background: rgba(34, 197, 94, 0.14); border: 1px solid rgba(34, 197, 94, 0.35); color: #86efac;
        font-size: 13px; font-weight: 600; margin-bottom: 20px; }
      h1 { font-size: 46px; line-height: 1.12; letter-spacing: -0.02em; margin-bottom: 18px; }
      p { font-size: 19px; line-height: 1.55; color: #94a3b8; margin-bottom: 28px; }
      ul { list-style: none; display: grid; gap: 12px; font-size: 16px; color: #cbd5e1; }
      li::before { content: "✓"; color: #22c55e; font-weight: 700; margin-right: 10px; }
      .popup-shell {
        width: 410px; height: 610px; border-radius: 16px; overflow: hidden;
        border: 1px solid rgba(148, 163, 184, 0.22);
        box-shadow: 0 30px 80px rgba(0, 0, 0, 0.65);
        background: #0f172a;
      }
      iframe { width: 100%; height: 100%; border: 0; }
    </style></head><body>
      <div class="copy">
        <div class="badge"><img src="data:image/png;base64,${iconBase64}" width="18" height="18" style="border-radius:4px"/> Open-Source • Zero Telemetry • MV3</div>
        <h1>KiwiProxy</h1>
        <p>Incognito-proof proxy manager for Chromium &amp; Firefox. Works standalone out of the box — or connect pluggable proxy providers.</p>
        <ul>
          <li>Instant 1-click proxy switch, rotation &amp; live egress IP check</li>
          <li>Incognito &amp; Private Window auth without hangs or stalls</li>
          <li>Auto-Switch rules, PAC scripts, Failover &amp; WebRTC protection</li>
          <li>Standalone manual proxies + optional pluggable providers</li>
        </ul>
      </div>
      <div class="popup-shell"><iframe src="/popup-mock.html"></iframe></div>
    </body></html>`;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
    return;
  }

  if (urlObj.pathname === '/promo-tile') {
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body {
        width: 440px; height: 280px; overflow: hidden;
        background: radial-gradient(circle at 80% 20%, #14532d 0%, #0f172a 55%, #070b14 100%);
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        color: #f8fafc; display: flex; flex-direction: column; justify-content: center; padding: 28px 30px;
      }
      .top { display: flex; align-items: center; gap: 16px; margin-bottom: 16px; }
      img { width: 58px; height: 58px; border-radius: 14px; box-shadow: 0 8px 24px rgba(0,0,0,0.45); }
      h1 { font-size: 28px; letter-spacing: -0.02em; }
      .sub { font-size: 13px; color: #86efac; font-weight: 600; margin-top: 2px; }
      p { font-size: 14px; line-height: 1.45; color: #cbd5e1; margin-bottom: 16px; }
      .pills { display: flex; flex-wrap: wrap; gap: 6px; }
      .pill { font-size: 11px; font-weight: 600; padding: 4px 9px; border-radius: 999px;
        background: rgba(148, 163, 184, 0.14); border: 1px solid rgba(148, 163, 184, 0.25); color: #e2e8f0; }
    </style></head><body>
      <div class="top">
        <img src="data:image/png;base64,${iconBase64}" />
        <div><h1>KiwiProxy</h1><div class="sub">Open-Source Proxy Manager</div></div>
      </div>
      <p>Incognito-proof MV3 proxy switcher with Auto-Switch rules, PAC scripts, Failover &amp; pluggable providers.</p>
      <div class="pills">
        <span class="pill">Zero Telemetry</span>
        <span class="pill">Incognito Safe</span>
        <span class="pill">Auto-Switch</span>
        <span class="pill">WebRTC Shield</span>
      </div>
    </body></html>`;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
    return;
  }

  if (urlObj.pathname === '/popup-mock.html') {
    const raw = fs.readFileSync(path.join(distDir, 'popup.html'), 'utf8');
    const injected = raw.replace('<head>', `<head>${buildMockChromeScript(null)}`);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(injected);
    return;
  }

  if (urlObj.pathname === '/options-mock.html') {
    const tab = urlObj.searchParams.get('tab');
    const raw = fs.readFileSync(path.join(distDir, 'options.html'), 'utf8');
    const injected = raw.replace('<head>', `<head>${buildMockChromeScript(tab)}`);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(injected);
    return;
  }

  const filePath = path.join(distDir, urlObj.pathname.replace(/^\/+/, ''));
  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    const ext = path.extname(filePath);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
    return;
  }
  res.writeHead(404);
  res.end('Not found');
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;

const shots = [
  { name: 'screenshot-1-popup.png', url: `http://127.0.0.1:${port}/frame-popup`, w: 1280, h: 800 },
  { name: 'screenshot-2-proxies.png', url: `http://127.0.0.1:${port}/options-mock.html`, w: 1280, h: 800 },
  { name: 'screenshot-3-autoswitch.png', url: `http://127.0.0.1:${port}/options-mock.html?section=rules`, w: 1280, h: 800 },
  { name: 'screenshot-4-providers.png', url: `http://127.0.0.1:${port}/options-mock.html?section=providers`, w: 1280, h: 800 },
  { name: 'promo-tile-small.png', url: `http://127.0.0.1:${port}/promo-tile`, w: 440, h: 280 },
];

async function captureShot(shot) {
  const dest = path.join(outDir, shot.name);
  if (fs.existsSync(dest)) fs.unlinkSync(dest);

  await new Promise((resolve, reject) => {
    const child = spawn(
      chromiumBin,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-sandbox',
        '--hide-scrollbars',
        `--window-size=${shot.w},${shot.h}`,
        `--screenshot=${dest}`,
        shot.url,
      ],
      { stdio: 'pipe' }
    );

    let done = false;
    const finish = (err) => {
      if (done) return;
      done = true;
      clearInterval(poll);
      clearTimeout(timer);
      try { child.kill('SIGKILL'); } catch {}
      if (err) reject(err);
      else resolve();
    };

    const poll = setInterval(() => {
      if (fs.existsSync(dest) && fs.statSync(dest).size > 1000) {
        setTimeout(() => finish(), 150);
      }
    }, 200);

    const timer = setTimeout(() => {
      if (fs.existsSync(dest) && fs.statSync(dest).size > 1000) finish();
      else finish(new Error(`Timed out capturing ${shot.name}`));
    }, 15000);

    child.on('exit', () => {
      if (fs.existsSync(dest) && fs.statSync(dest).size > 1000) finish();
      else finish(new Error(`Browser exited before writing ${shot.name}`));
    });
  });

  console.log(`Generated ${path.relative(root, dest)} (${shot.w}x${shot.h}, ${fs.statSync(dest).size} bytes)`);
}

for (const shot of shots) {
  await captureShot(shot);
}

server.close();
