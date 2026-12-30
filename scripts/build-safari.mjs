import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const distDir = path.join(root, 'dist');
const stagingDir = path.join(root, 'dist-safari');
const safariRoot = path.join(root, 'safari');

if (!fs.existsSync(path.join(distDir, 'manifest.json'))) {
  console.error('dist/manifest.json not found. Run "npm run build" first.');
  process.exit(1);
}

// 1. Prepare a Safari-clean staging directory from dist/
fs.rmSync(stagingDir, { recursive: true, force: true });
fs.cpSync(distDir, stagingDir, { recursive: true });

const manifestPath = path.join(stagingDir, 'manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

// Strip Chromium-only keys/permissions that Safari rejects or ignores
delete manifest.minimum_chrome_version;
delete manifest.incognito;
if (manifest.options_ui && typeof manifest.options_ui === 'object') {
  delete manifest.options_ui.open_in_tab;
}
const UNSUPPORTED_SAFARI_PERMISSIONS = new Set([
  'proxy',
  'webRequest',
  'webRequestAuthProvider',
  'privacy',
]);
if (Array.isArray(manifest.permissions)) {
  const filtered = manifest.permissions.filter((p) => !UNSUPPORTED_SAFARI_PERMISSIONS.has(p));
  if (!filtered.includes('nativeMessaging')) {
    filtered.push('nativeMessaging');
  }
  manifest.permissions = filtered;
}
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

// 2. Convert into a clean macOS Safari Web Extension Xcode project
fs.rmSync(safariRoot, { recursive: true, force: true });
fs.mkdirSync(safariRoot, { recursive: true });

execFileSync(
  'xcrun',
  [
    'safari-web-extension-converter',
    stagingDir,
    '--project-location',
    safariRoot,
    '--app-name',
    'KiwiProxy',
    '--bundle-identifier',
    'org.hongkongkiwi.KiwiProxy',
    '--swift',
    '--macos-only',
    '--copy-resources',
    '--no-open',
    '--no-prompt',
    '--force',
  ],
  { stdio: 'inherit' }
);

// 3. Install the structured Swift native-messaging bridge stub (NetworkExtension-ready)
const handlerPath = path.join(
  safariRoot,
  'KiwiProxy',
  'KiwiProxy Extension',
  'SafariWebExtensionHandler.swift'
);

const swiftHandler = `import SafariServices
import os.log

/// Native bridge for KiwiProxy Safari Web Extension.
///
/// Apple's Safari WebExtensions API does not expose \`browser.proxy\` or \`chrome.proxy\`.
/// In scaffold mode, this handler receives structured \`syncProxyState\` payloads from the
/// extension background worker, persists the latest desired proxy/PAC configuration in
/// \`UserDefaults\`, and returns a status payload back to the extension UI.
///
/// Future App Store / NetworkExtension integration:
/// 1. Enable an App Group (e.g. \`group.org.hongkongkiwi.kiwiproxy\`) on both the containing
///    app, this extension, and a new \`NEAppProxyProvider\` / \`NETunnelProviderManager\` target.
/// 2. Switch \`UserDefaults.standard\` below to \`UserDefaults(suiteName: appGroupId)\`.
/// 3. Trigger \`NETunnelProviderManager\` reload when \`syncProxyState\` updates the active route.
class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {

    private static let logger = Logger(
        subsystem: "org.hongkongkiwi.KiwiProxy.Extension",
        category: "NativeBridge"
    )
    private static let lastStateKey = "KiwiProxy.LastSyncedStateJSON"

    func beginRequest(with context: NSExtensionContext) {
        let request = context.inputItems.first as? NSExtensionItem

        let message: Any?
        if #available(macOS 11.0, *) {
            message = request?.userInfo?[SFExtensionMessageKey]
        } else {
            message = request?.userInfo?["message"]
        }

        let payload = message as? [String: Any] ?? [:]
        let action = payload["action"] as? String ?? "unknown"

        Self.logger.info("Received Safari WebExtension message: \\(action, privacy: .public)")

        var responseBody: [String: Any] = [
            "ok": true,
            "mode": "scaffold",
            "nativeRoutingAvailable": false,
            "receivedAction": action,
        ]

        if action == "syncProxyState" {
            if JSONSerialization.isValidJSONObject(payload),
               let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
               let jsonString = String(data: data, encoding: .utf8) {
                UserDefaults.standard.set(jsonString, forKey: Self.lastStateKey)
                responseBody["persistedBytes"] = data.count
            }
        }

        let response = NSExtensionItem()
        if #available(macOS 11.0, *) {
            response.userInfo = [SFExtensionMessageKey: responseBody]
        } else {
            response.userInfo = ["message": responseBody]
        }

        context.completeRequest(returningItems: [response], completionHandler: nil)
    }
}
`;

if (fs.existsSync(handlerPath)) {
  fs.writeFileSync(handlerPath, swiftHandler, 'utf8');
  console.log(`Updated native bridge stub: ${path.relative(root, handlerPath)}`);
} else {
  console.warn(`Expected handler not found at ${handlerPath}`);
}

// 4. Remove temporary staging directory
fs.rmSync(stagingDir, { recursive: true, force: true });

console.log(`Safari Xcode project generated at: ${path.relative(root, path.join(safariRoot, 'KiwiProxy'))}`);
