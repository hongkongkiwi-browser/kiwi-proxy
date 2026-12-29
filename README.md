# KiwiProxy

Open-source, privacy-first, **Incognito-proof** Manifest V3 proxy manager for **Ungoogled Chromium**, Chrome, Brave, Edge, and Chromium browsers.

Built to fix the Incognito `ERR_TIMED_OUT` / `onAuthRequired` stall found in closed-source proxy extensions, with **zero telemetry** and first-class **Proxy-Cheap auto-login & auto-sync**.

## Features

- **Proxy-Cheap Auto-Login & Auto-Sync**: Log in on `app.proxy-cheap.com` and KiwiProxy automatically populates and refreshes all your active proxies (including credentials, country flags, and proxy types) on startup, cookie login/logout, and scheduled intervals.
- **Pluggable Providers**: Add URL subscriptions / API proxy lists (Webshare, IPRoyal, Smartproxy/Decodo, or custom JSON/text endpoints) with automatic periodic sync.
- **Incognito-Safe Authentication**: Top-level synchronous MV3 `webRequest.onAuthRequired` (`asyncBlocking`) with loop protection and guaranteed `try/finally` callback resolution — never hangs Incognito tabs.
- **Normal vs Incognito Scopes**: Share your proxy with Incognito, restrict to Normal windows only, or configure a dedicated Incognito override (e.g., always DIRECT or a separate proxy).
- **Auto-Switch Rules**: Route domains, wildcards, exact hosts, or regex patterns to different proxies or DIRECT, compiled into a fast local PAC script.
- **Custom Proxies & Importers**: HTTP, HTTPS, SOCKS5, SOCKS4, QUIC + **Import from cURL** + **Bulk Import** (`host:port:user:pass`, URLs, JSON).
- **PAC Scripts**: Inline JavaScript or remote PAC URLs.
- **Bypass List & 1-Click Site Bypass**: Smart local/LAN/Apple/Tailscale defaults + 1-click bypass for the current tab in the popup.
- **WebRTC IP Leak Protection**: Optional `disable_non_proxied_udp` while a proxy is active.
- **Live IP Check & Backup/Restore**: Check egress IP/country/latency from the popup; export/import KiwiProxy or Proxy-Cheap backup JSON files.
- **Zero Telemetry**: No Google Analytics, no Sentry, no external tracking.

## Install via Extainium (Ungoogled Chromium)

1. Open **Extainium** in Ungoogled Chromium.
2. Click **Add** → enter `hongkongkiwi-browser/kiwi-proxy`.
3. Install the latest `kiwi-proxy.crx` release and enable **Allow in Incognito** under `chrome://extensions`.

## Development

```bash
npm install
npm run typecheck
npm test
npm run build
npm run pack:release
```

## License

MIT
