# KiwiProxy Privacy Policy

**Last Updated:** December 30, 2026

KiwiProxy is an open-source browser extension designed with a strict **zero-telemetry, local-first** privacy model. We do not collect, store, sell, or transmit your personal data, browsing history, or proxy credentials to any developer-controlled server.

## 1. Data Stored Locally

All extension configuration is stored exclusively in your browser's local extension storage (`chrome.storage.local` / `browser.storage.local`) on your device:

- Proxy profiles you manually add, import, or sync from optional providers (host, port, protocol, optional username/password, tags, and failover targets)
- Auto-Switch rules, PAC scripts, bypass lists, and subscribed rule lists
- Optional provider configurations (such as URL subscriptions or optional third-party provider tokens)
- UI preferences (Incognito/Private window routing scope, WebRTC protection toggle, badge visibility)

No configuration data is synced to external servers by KiwiProxy.

## 2. Network Requests Made by KiwiProxy

KiwiProxy only initiates network requests when explicitly triggered by you or by an automatic sync schedule you enable:

- **Proxy Routing**: When you activate a proxy, PAC script, or Auto-Switch rule, your browser routes matching traffic through the proxy server you configured.
- **Optional IP / Latency Check**: When you click the **IP** button in the popup or **Test** on a proxy in Options, KiwiProxy queries `https://ipwho.is/` (with fallback to `https://api.ipify.org?format=json`) to display your current egress IP, country, ISP, and latency. No cookies or credentials are sent.
- **Optional Proxy Providers**: KiwiProxy works completely standalone with zero providers configured. If you choose to enable an optional provider plugin (such as Proxy-Cheap) or add a custom URL subscription, KiwiProxy connects only to that provider's endpoint to fetch your proxy list. For cookie-authenticated providers (such as Proxy-Cheap), KiwiProxy reads only that provider's session cookie from your default browser profile when you explicitly add and sync the provider.
- **Optional Rule List Subscriptions**: If you subscribe to a remote rule list (e.g., GFWList or a custom AutoProxy/domain list URL), KiwiProxy fetches that URL to parse routing rules locally.

## 3. Permissions Usage

- **`proxy`**: Apply your configured Fixed Proxy, PAC Script, Auto-Switch, or Failover proxy settings.
- **`webRequest` & `webRequestAuthProvider` (`webRequestBlocking` on Firefox)**: Automatically answer HTTP `407 Proxy Authentication Required` challenges using the credentials you saved for your proxy servers, including in Incognito/Private windows.
- **`<all_urls>`**: Required by browser proxy and `onAuthRequired` APIs so proxy authentication and routing work across any domain you visit, and to allow fetching user-configured proxy/rule subscription URLs.
- **`cookies`**: Optional; used only if you enable a cookie-authenticated provider plugin (such as Proxy-Cheap) to detect login/logout and sync your proxy list using your existing browser session. Not used when running standalone.
- **`privacy`**: Used only when you enable the optional **WebRTC IP Leak Protection** setting (`disable_non_proxied_udp`).
- **`tabs`**: Reads the active tab's hostname locally so the popup can show whether the current site is bypassed or matched by an Auto-Switch rule, and to let you add a 1-click rule/bypass. Tab URLs are never transmitted externally.
- **`storage` & `unlimitedStorage`**: Persist your proxy profiles, Auto-Switch rules, and large subscribed rule lists locally on your device.
- **`alarms`**: Run scheduled background syncs for optional providers and rule subscriptions you enable.
- **`contextMenus`**: Provide right-click menu shortcuts to toggle the proxy or add the current domain to Auto-Switch / bypass rules.

## 4. Zero Telemetry & Zero Third-Party Analytics

KiwiProxy contains **no** analytics, **no** crash reporting, **no** ads, **no** remote code execution, and **no** tracking scripts of any kind.

## 5. Source Code & Contact

KiwiProxy is 100% open source under the MIT License:
- Repository: https://github.com/hongkongkiwi-browser/kiwi-proxy
- Issues & privacy inquiries: https://github.com/hongkongkiwi-browser/kiwi-proxy/issues
