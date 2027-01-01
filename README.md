# KiwiProxy

Open-source, privacy-first, **Incognito-proof** Manifest V3 proxy manager for **all major Chromium and Firefox/Gecko browsers**.

Built to fix the Incognito `ERR_TIMED_OUT` / `onAuthRequired` stall found in closed-source proxy extensions, with **zero telemetry**, **standalone-first** operation (no provider account required), and a **pluggable provider system** for optional auto-syncing.

## Supported Browsers

| Browser Family | Browsers | Package | Notes |
|---|---|---|---|
| **Chromium** | Chrome, Ungoogled Chromium, Brave, Edge, Opera, Vivaldi, Arc, Dia, Thorium, Helium | `kiwi-proxy.crx` / `kiwi-proxy.zip` | Signed CRX3 (fixed ID) + unpacked/store ZIP. Enable **Allow in Incognito** under `chrome://extensions`. |
| **Firefox / Gecko** | Firefox (115+), LibreWolf, Zen, Floorp, Waterfox, Mullvad, Firefox Android (120+) | `kiwi-proxy-firefox.xpi` | Native `browser.proxy.onRequest` routing, native SOCKS5 username/password auth + remote DNS (`proxyDNS`), and Private Window overrides. |
| **Safari** | Safari (macOS) | `safari/KiwiProxy` *(scaffold)* | Xcode Safari WebExtension scaffold + Swift native bridge (`SafariWebExtensionHandler.swift`) ready for a future Apple `NetworkExtension` (`NEAppProxyProvider` / `NETunnelProviderManager`) target. Apple does not expose `browser.proxy` to Safari WebExtensions. |

## Features

- **Standalone-First & Pluggable Providers**: Works out of the box with zero provider accounts — add manual proxies, PAC scripts, or Auto-Switch rules directly. Optionally enable built-in provider plugins (such as **Proxy-Cheap** auto-login/auto-sync) or add any **URL / API Subscription** (Webshare, IPRoyal, Smartproxy/Decodo, or custom JSON/CSV/text endpoints) with automatic periodic sync.
- **Incognito & Private Window Safe**: Top-level synchronous MV3 `webRequest.onAuthRequired` with loop protection and guaranteed `try/finally` callback resolution — never hangs Incognito/Private tabs.
- **Normal vs Incognito/Private Scopes**: Share your proxy with Incognito/Private windows, restrict to Normal windows only, or configure a dedicated Incognito override (e.g., always DIRECT or a separate proxy).
- **Auto-Switch Rules & Subscriptions**: Route domains, wildcards, exact hosts, regex patterns, and remote AutoProxy / GFWList / SwitchyOmega / domain lists to different proxies or DIRECT.
- **Automatic Proxy Failover**: Configure an optional backup failover proxy per profile (compiled into PAC failover chains on Chromium and `proxy.onRequest` arrays on Firefox).
- **Per-Proxy Health Check**: Test individual proxy latency and egress IP directly from the Options proxy table without losing your active configuration.
- **Custom Proxies & Importers**: HTTP, HTTPS, SOCKS5, SOCKS4, QUIC + **Import from cURL** + **Bulk Import** (`host:port:user:pass`, URLs, JSON).
- **PAC Scripts**: Inline JavaScript or remote PAC URLs.
- **Quick bypass** — In the popup, choose **Exact host** for just `iforgot.apple.com` or **Domain + subdomains** for `*.apple.com`, including `apple.com` itself. Click again to remove a rule. Both choices are also in the right-click menu. **This tab** lasts until the tab closes. Chromium temporarily bypasses the host across tabs, while Firefox limits it to that tab.
- **WebRTC IP Leak Protection**: Optional `disable_non_proxied_udp` while a proxy is active.
- **Live IP Check & Backup/Restore**: Check egress IP/country/latency from the popup; export/import KiwiProxy or Proxy-Cheap backup JSON files.
- **Zero Telemetry**: No Google Analytics, no Sentry, no external tracking.

## Installation

### Ungoogled Chromium (via Extainium)
1. Open **Extainium** in Ungoogled Chromium.
2. Click **Add** → enter `hongkongkiwi-browser/kiwi-proxy`.
3. Install the latest `kiwi-proxy.crx` release. To use it in private windows, enable **Allow in Incognito** under `chrome://extensions`.

### Chrome / Brave / Edge / Opera / Vivaldi / Arc
1. Download `kiwi-proxy.zip` from [GitHub Releases](https://github.com/hongkongkiwi-browser/kiwi-proxy/releases) and unzip it.
2. Open `chrome://extensions` (or `edge://extensions`, `brave://extensions`, `vivaldi://extensions`), enable **Developer mode**, and click **Load unpacked**.
3. To use the extension in private windows, enable **Allow in Incognito** in its details page.

### Firefox / LibreWolf / Zen / Floorp / Waterfox
1. Download `kiwi-proxy-firefox.xpi` from [GitHub Releases](https://github.com/hongkongkiwi-browser/kiwi-proxy/releases).
2. Open `about:addons` → gear icon → **Install Add-on From File…** (or `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…** for unsigned builds).
3. Enable **Run in Private Windows** in the add-on's settings.

### Safari (macOS — Local Xcode Scaffold)
1. Run `npm run build:safari` on macOS (requires Xcode) to regenerate `safari/KiwiProxy/KiwiProxy.xcodeproj`.
2. Open `safari/KiwiProxy/KiwiProxy.xcodeproj` in Xcode and run the **KiwiProxy** macOS target.
3. In Safari, enable **Safari → Settings → Advanced → Show features for web developers**, then **Develop → Allow Unsigned Extensions**, and enable **KiwiProxy** under **Safari → Settings → Extensions**.
4. Note: Because Apple does not expose `browser.proxy` to Safari WebExtensions, the Safari scaffold supports full proxy/provider management, Auto-Switch/PAC configuration, backup/restore, and sends `syncProxyState` payloads to `SafariWebExtensionHandler.swift` (ready to be wired to a future Apple `NetworkExtension` target when shipping to the Mac App Store).

## Development

```bash
npm install
npm run typecheck
npm test
npm run build
npm run pack
npm run pack:source
npm run build:safari   # macOS + Xcode only
```

## Privacy & Store Submission

- Privacy Policy: [PRIVACY.md](./PRIVACY.md)
- Store Submission Checklist & Listing Copy: [STORE_LISTING.md](./STORE_LISTING.md)

## License

MIT
