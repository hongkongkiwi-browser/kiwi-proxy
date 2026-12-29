import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const distDir = path.join(root, 'dist');
const chromiumBin = '/Applications/Chromium.app/Contents/MacOS/Chromium';

if (!fs.existsSync(chromiumBin)) {
  console.log('Chromium not found at', chromiumBin, '— skipping E2E.');
  process.exit(0);
}

// 1. Start a local HTTP target server & authenticating HTTP proxy
const targetServer = http.createServer((req, res) => {
  if (req.url === '/warmup') {
    setTimeout(() => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('WARMUP_DONE');
    }, 1000);
    return;
  }
  if (req.url === '/go') {
    setTimeout(() => {
      res.writeHead(302, { Location: 'https://example.com/' });
      res.end();
    }, 2500);
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end('<html><body><h1>KIWI_PROXY_E2E_OK</h1></body></html>');
});

await new Promise((resolve) => targetServer.listen(0, '127.0.0.1', resolve));
const targetPort = targetServer.address().port;

const proxyEvents = [];
const EXPECTED_AUTH = 'Basic ' + Buffer.from('testuser:testpass').toString('base64');

const proxyServer = http.createServer((req, res) => {
  const auth = req.headers['proxy-authorization'];
  proxyEvents.push({ type: 'http', url: req.url, authed: auth === EXPECTED_AUTH });
  if (auth !== EXPECTED_AUTH) {
    res.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="KiwiTest"' });
    res.end('Proxy Auth Required');
    return;
  }
  const upstream = http.request(
    { hostname: '127.0.0.1', port: targetPort, path: '/', method: 'GET' },
    (upRes) => {
      res.writeHead(upRes.statusCode || 200, upRes.headers);
      upRes.pipe(res);
    }
  );
  upstream.end();
});

proxyServer.on('connect', (req, clientSocket) => {
  const auth = req.headers['proxy-authorization'];
  proxyEvents.push({ type: 'connect', url: req.url, authed: auth === EXPECTED_AUTH });
  if (auth !== EXPECTED_AUTH) {
    clientSocket.write('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="KiwiTest"\r\nContent-Length: 0\r\n\r\n');
    clientSocket.end();
    return;
  }
  const [host, port] = req.url.split(':');
  const upstream = net.connect(Number(port) || 443, host, () => {
    clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    upstream.pipe(clientSocket);
    clientSocket.pipe(upstream);
  });
  upstream.on('error', () => clientSocket.end());
  clientSocket.on('error', () => upstream.destroy());
});

await new Promise((resolve) => proxyServer.listen(0, '127.0.0.1', resolve));
const proxyPort = proxyServer.address().port;

// 2. Copy dist/ to temp dir and append a tiny E2E bootstrapper that seeds our local proxy via storage + applyProxyState
const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'kiwi-e2e-'));
const extDir = path.join(tmpBase, 'ext');
fs.cpSync(distDir, extDir, { recursive: true });

const bgPath = path.join(extDir, 'background.js');
const bgOrig = fs.readFileSync(bgPath, 'utf8');
const seedSnippet = `
;(async () => {
  const state = {
    proxies: [{
      id: 'e2e-proxy',
      name: 'Local E2E Auth Proxy',
      protocol: 'http',
      host: '127.0.0.1',
      port: ${proxyPort},
      username: 'testuser',
      password: 'testpass',
      source: 'manual',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    }],
    pacScripts: [],
    autoSwitchRules: [],
    providers: [],
    active: { mode: 'proxy', proxyId: 'e2e-proxy' },
    settings: {
      proxyScope: 'regular',
      incognitoOverride: 'inherit',
      webrtcProtection: false,
      autoSyncEnabled: false,
      bypassList: [],
      showBadge: true
    }
  };
  await chrome.storage.local.set({ kiwi_proxy_state_v1: state });
  await chrome.proxy.settings.set({
    value: {
      mode: 'fixed_servers',
      rules: { singleProxy: { scheme: 'http', host: '127.0.0.1', port: ${proxyPort} }, bypassList: [] }
    },
    scope: 'regular'
  });
  console.log('KIWI_E2E_SEEDED');
})();
`;
fs.writeFileSync(bgPath, bgOrig + seedSnippet);

function spawnAsync(cmd, args, timeoutMs = 20000) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let stdout = '';
    let stderr = '';
    let doneTimer = null;
    const killGroup = () => {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
    };
    child.stdout.on('data', (d) => {
      stdout += d.toString();
      if (!doneTimer && stdout.includes('</html>')) {
        doneTimer = setTimeout(killGroup, 300);
      }
    });
    child.stderr.on('data', (d) => (stderr += d.toString()));
    const timer = setTimeout(killGroup, timeoutMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      if (doneTimer) clearTimeout(doneTimer);
      resolve({ status: code, stdout, stderr });
    });
  });
}

async function runMode(modeName, extraArgs, targetUrl) {
  proxyEvents.length = 0;
  const modeProfDir = path.join(tmpBase, `profile-${modeName.toLowerCase()}`);
  fs.mkdirSync(modeProfDir, { recursive: true });
  const args = [
    `--user-data-dir=${modeProfDir}`,
    `--load-extension=${extDir}`,
    '--headless=new',
    '--enable-logging=stderr',
    '--v=0',
    '--dump-dom',
    ...extraArgs,
    targetUrl,
  ];
  const res = await spawnAsync(chromiumBin, args, 15000);
  const ok =
    res.stdout.includes('Example Domain') &&
    proxyEvents.some((e) => e.authed === false) &&
    proxyEvents.some((e) => e.authed === true);
  console.log(`[E2E ${modeName}] exit=${res.status} ok=${ok} events=${JSON.stringify(proxyEvents)}`);
  if (!ok) {
    console.error('STDOUT:', res.stdout.slice(0, 400));
    console.error('STDERR:', res.stderr.slice(-600));
    process.exitCode = 1;
  }
}

try {
  await runMode('NORMAL', [], `http://127.0.0.1:${targetPort}/go`);
  await runMode('INCOGNITO', ['--incognito'], `http://127.0.0.1:${targetPort}/go`);
} finally {
  proxyServer.closeAllConnections?.();
  targetServer.closeAllConnections?.();
  proxyServer.close();
  targetServer.close();
  fs.rmSync(tmpBase, { recursive: true, force: true });
}
