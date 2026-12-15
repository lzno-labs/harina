// SPDX-License-Identifier: MPL-2.0
import Foundation
import Security

/// The device token and its server live in the Keychain, on this device only. They stay readable
/// after the first unlock so a payment captured with the phone locked can still sync. iOS keeps
/// Keychain items when the app is deleted, so a reinstall on the same iPhone can offer to continue
/// with the same account (docs/adr/0007-passkeys-in-the-app.md).
enum Keychain {
    static let token = "harina.device-token"
    static let server = "harina.server"

    /// What was read or written, so views and every request do not ask the Keychain again: each
    /// SecItemCopyMatching is a call to another process, slow enough to stall the main thread.
    private static let lock = NSLock()
    nonisolated(unsafe) private static var cache: [String: String?] = [:]

    private static func cached(_ service: String) -> String?? {
        lock.lock(); defer { lock.unlock() }
        return cache[service]
    }

    private static func remember(_ value: String?, _ service: String) {
        lock.lock(); defer { lock.unlock() }
        cache[service] = .some(value)
    }

    static func save(_ value: String, for service: String = token) {
        delete(service)
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            kSecValueData as String: Data(value.utf8),
        ]
        SecItemAdd(query as CFDictionary, nil)
        remember(value, service)
    }

    static func load(_ service: String = token) -> String? {
        if let known = cached(service) { return known }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var out: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &out)
        let value = status == errSecSuccess ? (out as? Data).flatMap { String(data: $0, encoding: .utf8) } : nil
        // Not found is an answer; any other failure (the device still locked) is asked again next time.
        if status == errSecSuccess || status == errSecItemNotFound { remember(value, service) }
        return value
    }

    static func delete(_ service: String = token) {
        SecItemDelete([kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service] as CFDictionary)
        remember(nil, service)
    }
}
