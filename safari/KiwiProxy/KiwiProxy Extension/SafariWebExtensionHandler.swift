import SafariServices
import os.log

/// Native bridge for KiwiProxy Safari Web Extension.
///
/// Apple's Safari WebExtensions API does not expose `browser.proxy` or `chrome.proxy`.
/// In scaffold mode, this handler receives structured `syncProxyState` payloads from the
/// extension background worker, persists the latest desired proxy/PAC configuration in
/// `UserDefaults`, and returns a status payload back to the extension UI.
///
/// Future App Store / NetworkExtension integration:
/// 1. Enable an App Group (e.g. `group.org.hongkongkiwi.kiwiproxy`) on both the containing
///    app, this extension, and a new `NEAppProxyProvider` / `NETunnelProviderManager` target.
/// 2. Switch `UserDefaults.standard` below to `UserDefaults(suiteName: appGroupId)`.
/// 3. Trigger `NETunnelProviderManager` reload when `syncProxyState` updates the active route.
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

        Self.logger.info("Received Safari WebExtension message: \(action, privacy: .public)")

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
