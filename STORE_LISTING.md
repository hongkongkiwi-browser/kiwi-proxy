# KiwiProxy — Store Submission Guide & Ready-to-Paste Listing

Use this guide when submitting KiwiProxy to the **Chrome Web Store**, **Firefox Add-ons (AMO)**, and **Microsoft Edge Add-ons**.

---

## 1. Store Listing Copy

### Extension Name
`KiwiProxy - Open Proxy Manager`

### Short Description (130 chars — fits Chrome Web Store 132-char limit)
`Open-source MV3 proxy manager with Auto-Switch rules, PAC scripts, Incognito overrides, WebRTC protection, and pluggable providers.`

### Detailed Description
```text
KiwiProxy is an open-source, privacy-first, Incognito-proof proxy manager for Chromium and Firefox browsers. Use it completely standalone with your own manual proxies, PAC scripts, and Auto-Switch rules — or optionally connect pluggable proxy providers and URL subscriptions.

KEY FEATURES
• Standalone-First Proxy Management: Add HTTP, HTTPS, SOCKS4, SOCKS5, or QUIC proxies manually, import from cURL, or bulk import (host:port:user:pass, URLs, CSV, JSON).
• Incognito & Private Window Safe: Built with top-level synchronous Manifest V3 proxy authentication (onAuthRequired) and loop protection so Incognito/Private tabs never stall or hang.
• Flexible Incognito/Private Routing: Share your proxy with Incognito/Private windows, limit proxying to Normal windows only, or assign a dedicated Incognito override (DIRECT or a separate proxy).
• Auto-Switch Rules & Remote Subscriptions: Route traffic by domain, wildcard, exact host, regex, or subscribed AutoProxy / GFWList / SwitchyOmega / domain lists.
• Automatic Proxy Failover: Assign a backup failover proxy to any profile for automatic fallback if the primary proxy fails.
• PAC Scripts: Run inline JavaScript PAC scripts or remote PAC URLs.
• Pluggable Providers (Optional): Connect optional provider plugins (such as Proxy-Cheap) or any HTTP/HTTPS proxy list / API subscription URL (Webshare, IPRoyal, Decodo/Smartproxy, or self-hosted) with automatic background sync.
• Per-Proxy Health & Egress IP Check: Measure latency and verify egress IP/country directly from the popup or proxy table.
• WebRTC IP Leak Protection: Optionally disable non-proxied UDP while a proxy is active.
• Backup & Restore: Export and import your full configuration as JSON.
• Zero Telemetry: 100% open-source (MIT) with no analytics, tracking, or remote code.
```

### Category
- **Chrome Web Store**: `Tools` (or `Productivity` / `Privacy & Security`)
- **Firefox AMO**: `Privacy & Security`
- **Edge Add-ons**: `Developer Tools` or `Productivity`

### Privacy Policy URL
`https://github.com/hongkongkiwi-browser/kiwi-proxy/blob/main/PRIVACY.md`

### Homepage / Support URL
- Homepage: `https://github.com/hongkongkiwi-browser/kiwi-proxy`
- Support: `https://github.com/hongkongkiwi-browser/kiwi-proxy/issues`

---

## 2. Chrome Web Store Privacy Practices (Ready to Paste)

### Single Purpose Statement
`Manage, authenticate, and route browser network traffic through user-configured or optionally synced proxy servers, PAC scripts, and Auto-Switch rules.`

### Permission Justifications
- **`proxy`**: Applies the user's selected Fixed Proxy, Auto-Switch, PAC Script, or Failover proxy configuration to browser network requests.
- **`webRequest` & `webRequestAuthProvider`**: Automatically responds to HTTP `407 Proxy Authentication Required` challenges using credentials saved by the user for their configured proxies (including in Incognito windows).
- **`<all_urls>`**: Required so `webRequest.onAuthRequired` can authenticate proxy connections for any navigated domain, to run user-triggered egress IP / proxy health checks, and to fetch user-configured proxy or rule subscription URLs.
- **`cookies`**: Optional; used only if the user explicitly enables a cookie-authenticated provider plugin (such as Proxy-Cheap) to read that provider's session cookie from the default browser profile for proxy list syncing. Not accessed in standalone mode.
- **`privacy`**: Used solely to toggle `webRTCIPHandlingPolicy` (`disable_non_proxied_udp`) when the user enables optional WebRTC IP leak protection.
- **`tabs`**: Reads the active tab's hostname locally to display live Auto-Switch/bypass status in the popup and enable 1-click site bypass or rule creation.
- **`storage` & `unlimitedStorage`**: Stores user proxy profiles, Auto-Switch rules, PAC scripts, and large subscribed rule lists (such as GFWList) locally on the user's device.
- **`alarms`**: Schedules periodic background refreshes for optional proxy providers and rule list subscriptions enabled by the user.
- **`contextMenus`**: Adds right-click context menu shortcuts to toggle the proxy or add the current site to Auto-Switch / bypass lists.

### Remote Code Declaration
- **Are you using remote code?** **No.** All extension JavaScript is bundled at build time via Vite. User-configured PAC scripts are passed natively to the browser's `chrome.proxy` PAC engine, and rule subscriptions are parsed purely as text data.

### Data Usage Disclosures
- **Does this extension collect or transmit user data?** **No.** All data stays locally in `chrome.storage.local`. Zero telemetry, zero analytics, zero third-party data sharing.

---

## 3. Build Packages & Store Visual Assets

Run the following to build all release packages and the clean AMO source archive:

```bash
npm ci
npm run typecheck
npm test
npm run build
npm run pack
npm run pack:source
```

This produces:
- `release/kiwi-proxy.zip` → Upload to **Chrome Web Store** and **Microsoft Edge Add-ons**
- `release/kiwi-proxy-firefox.xpi` → Upload to **Firefox Add-ons (AMO)**
- `release/kiwi-proxy-source.zip` → Upload as **Source Code** on **Firefox Add-ons (AMO)**
- `release/kiwi-proxy.crx` → Self-hosted Chromium / Ungoogled Chromium (Extainium) release

Store visual assets are generated in `store-assets/`:
- `store-assets/screenshot-1-popup.png` (1280×800)
- `store-assets/screenshot-2-proxies.png` (1280×800)
- `store-assets/screenshot-3-autoswitch.png` (1280×800)
- `store-assets/screenshot-4-providers.png` (1280×800)
- `store-assets/promo-tile-small.png` (440×280)

---

## 4. Mozilla AMO Reviewer Build Instructions (Ready to Paste)

```text
KiwiProxy is built with Node.js 22, TypeScript, React, and Vite.

To reproduce release/kiwi-proxy-firefox.xpi from the attached source archive:
1. Ensure Node.js 22.x and npm are installed.
2. Run: npm ci
3. Run: npm run build
4. Run: npm run pack

The Firefox extension package is written to release/kiwi-proxy-firefox.xpi (unpacked contents are built from dist/ with the Firefox manifest transformation in scripts/pack-release.mjs).
```
