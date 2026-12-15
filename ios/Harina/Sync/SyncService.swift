// SPDX-License-Identifier: MPL-2.0
import Foundation
import HarinaKit
import SwiftData

enum SyncError: Error, Equatable {
    case notLinked, unauthorized, server(Int), invalidLinkCode, signupClosed, needsConnection
}

/// Offline-first sync (docs/adr/0002-sync.md): push local changes, then pull since the last seq.
@MainActor
final class SyncService: ObservableObject {
    static let shared = SyncService()

    @Published private(set) var syncing = false
    @Published private(set) var lastSync: Date?
    @Published private(set) var lastError: SyncError?
    /// The person's spaces (personal first), refreshed on every sync.
    @Published private(set) var spaces: [SpaceInfo] = Spaces.list
    /// Who this iPhone is signed in as, and whether the account has a passkey to recover it.
    @Published private(set) var me: Me?
    /// Changes the server refused in the last push (docs/adr/0008-partial-push.md). They stay on the
    /// iPhone, marked to send, until they are fixed or deleted.
    @Published private(set) var rejected: [RejectedChange] = []

    struct Me: Decodable, Equatable, Sendable {
        let id: String
        let name: String?
        let hasPasskey: Bool
    }

    /// An account this iPhone was linked to before the app was deleted (its token survives in the Keychain).
    struct Restorable: Sendable {
        let server: URL
        let name: String?
    }

    var isLinked: Bool { AppSettings.serverURL != nil && Keychain.load() != nil }

    private let session: URLSession = {
        let c = URLSessionConfiguration.default
        c.timeoutIntervalForRequest = 20
        c.waitsForConnectivity = false
        return URLSession(configuration: c)
    }()

    // MARK: linking

    func link(server: URL, code: String, deviceName: String) async throws {
        var req = URLRequest(url: server.appending(path: "api/devices/link"))
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONEncoder().encode(["code": code, "name": deviceName])
        let (data, res) = try await session.data(for: req)
        guard let http = res as? HTTPURLResponse else { throw SyncError.server(0) }
        if http.statusCode == 400 { throw SyncError.invalidLinkCode }
        guard http.statusCode == 200 else { throw SyncError.server(http.statusCode) }
        let link = try JSONDecoder().decode(LinkResponse.self, from: data)
        adopt(server: server, token: link.token)
    }

    /// Creates a new account on the server with this iPhone as its first device
    /// (docs/design/people-and-spaces.md). Everything already on the phone goes to it.
    func signUp(server: URL, deviceName: String) async throws {
        var req = URLRequest(url: server.appending(path: "api/auth/signup/device"))
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONEncoder().encode(["deviceName": deviceName])
        let (data, res) = try await session.data(for: req)
        guard let http = res as? HTTPURLResponse else { throw SyncError.server(0) }
        if http.statusCode == 403 || http.statusCode == 429 { throw SyncError.signupClosed }
        guard http.statusCode == 200 else { throw SyncError.server(http.statusCode) }
        let link = try JSONDecoder().decode(LinkResponse.self, from: data)
        adopt(server: server, token: link.token)
    }

    /// A one-time code to open this account on the web (valid 10 minutes).
    func webCode() async throws -> String {
        struct Code: Decodable { let code: String }
        return try JSONDecoder().decode(Code.self, from: try await request("/api/auth/web-code", method: "POST", body: Data("{}".utf8), timeout: 10)).code
    }

    /// Starts syncing with an account: the whole local history goes up, then everything comes down.
    private func adopt(server: URL, token: String) {
        Keychain.save(token)
        Keychain.save(server.absoluteString, for: Keychain.server)
        AppSettings.serverURL = server
        AppSettings.lastSeq = 0
        for m in (try? context.fetch(FetchDescriptor<Movement>())) ?? [] { m.dirty = true }
        for c in (try? context.fetch(FetchDescriptor<CategoryItem>())) ?? [] { c.dirty = true }
        for a in (try? context.fetch(FetchDescriptor<AccountItem>())) ?? [] { a.dirty = true }
        for x in (try? context.fetch(FetchDescriptor<ReminderItem>())) ?? [] { x.dirty = true }
        for x in (try? context.fetch(FetchDescriptor<BudgetItem>())) ?? [] { x.dirty = true }
        for x in (try? context.fetch(FetchDescriptor<PotItem>())) ?? [] { x.dirty = true }
        for x in (try? context.fetch(FetchDescriptor<PlanLineItem>())) ?? [] { x.dirty = true }
        for x in (try? context.fetch(FetchDescriptor<YearlyItem>())) ?? [] { x.dirty = true }
        for x in (try? context.fetch(FetchDescriptor<FixedChoiceItem>())) ?? [] { x.dirty = true }
        try? context.save()
    }

    func unlink() {
        Keychain.delete()
        Keychain.delete(Keychain.server)
        AppSettings.serverURL = nil
        AppSettings.lastSeq = 0
        me = nil
        if !rejected.isEmpty { rejected = [] }
        adoptSpaces([])
    }

    // MARK: after a reinstall (docs/adr/0007-passkeys-in-the-app.md)

    /// The account left in the Keychain by an earlier install, if its token still works.
    func restorable() async -> Restorable? {
        guard !isLinked, let token = Keychain.load(), let text = Keychain.load(Keychain.server),
              let server = URL(string: text), server.host() != nil else { return nil }
        var req = URLRequest(url: server.appending(path: "api/me"))
        req.timeoutInterval = 10
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        guard let (data, res) = try? await session.data(for: req), (res as? HTTPURLResponse)?.statusCode == 200,
              let me = try? JSONDecoder().decode(Me.self, from: data) else { return nil }
        return Restorable(server: server, name: me.name)
    }

    /// Continues with the account found by `restorable()`, without any code.
    func restore(_ account: Restorable) {
        guard let token = Keychain.load() else { return }
        adopt(server: account.server, token: token)
    }

    /// Who this iPhone is signed in as; nil while offline.
    func refreshMe() async {
        guard isLinked, let data = try? await request("/api/me", timeout: 10) else { return }
        let new = try? JSONDecoder().decode(Me.self, from: data)
        if new != me { me = new }
    }

    // MARK: passkeys in the app (docs/adr/0007-passkeys-in-the-app.md)

    struct PasskeyChallenge: Sendable {
        let id: String
        let challenge: Data
        let rpID: String
        /// Registration only: the account's user handle and a label for the passkey.
        let userID: Data?
        let userName: String?
    }

    private struct OptionsResponse: Decodable {
        struct Options: Decodable {
            struct RP: Decodable { let id: String }
            struct User: Decodable { let id: String; let name: String }
            let challenge: String
            let rpId: String?
            let rp: RP?
            let user: User?
        }
        let challengeId: String
        let options: Options
    }

    private func challenge(from data: Data) throws -> PasskeyChallenge {
        let r = try JSONDecoder().decode(OptionsResponse.self, from: data)
        guard let challenge = Data(base64URL: r.options.challenge), let rpID = r.options.rpId ?? r.options.rp?.id else {
            throw SyncError.server(0)
        }
        return PasskeyChallenge(id: r.challengeId, challenge: challenge, rpID: rpID,
                                userID: r.options.user.flatMap { Data(base64URL: $0.id) }, userName: r.options.user?.name)
    }

    /// Anonymous call to a server this iPhone is not linked to yet.
    private func post(_ server: URL, _ path: String, _ body: [String: Any]) async throws -> Data {
        var req = URLRequest(url: server.appending(path: path))
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (data, res) = try await session.data(for: req)
        let status = (res as? HTTPURLResponse)?.statusCode ?? 0
        if status == 400 { throw SyncError.unauthorized }
        guard status == 200 else { throw SyncError.server(status) }
        return data
    }

    func passkeySignInChallenge(server: URL) async throws -> PasskeyChallenge {
        try challenge(from: try await post(server, "api/auth/device/login/options", [:]))
    }

    /// Trades a passkey assertion for a device token of the same person, then syncs everything.
    func signIn(server: URL, challengeId: String, credential: [String: Any], deviceName: String) async throws {
        if isLinked { unlink() }
        let data = try await post(server, "api/auth/device/login/verify",
                                  ["challengeId": challengeId, "response": credential, "deviceName": deviceName])
        adopt(server: server, token: try JSONDecoder().decode(LinkResponse.self, from: data).token)
    }

    func passkeyRegistrationChallenge() async throws -> PasskeyChallenge {
        try challenge(from: try await request("/api/auth/register/options", method: "POST", body: Data("{}".utf8), timeout: 15))
    }

    func registerPasskey(challengeId: String, credential: [String: Any]) async throws {
        let body = try JSONSerialization.data(withJSONObject: ["challengeId": challengeId, "response": credential])
        _ = try await request("/api/auth/register/verify", method: "POST", body: body, timeout: 15)
        await refreshMe()
    }

    // MARK: sync

    /// Safe to call any time; does nothing when not linked or already running.
    func sync() async {
        guard isLinked, !syncing else { return }
        syncing = true
        defer { syncing = false }
        do {
            try await refreshSpaces()
            await refreshMe()
            try await pushDirty()
            try await pullAll()
            await Reminders.reschedule()
            lastSync = Date()
            if lastError != nil { lastError = nil }
        } catch let e as SyncError {
            if lastError != e { lastError = e }
        } catch {
            if lastError != .server(0) { lastError = .server(0) } // offline or timeout: everything stays queued locally
        }
    }

    func request(_ path: String, method: String = "GET", body: Data? = nil, timeout: TimeInterval? = nil) async throws -> Data {
        guard let server = AppSettings.serverURL, let token = Keychain.load() else { throw SyncError.notLinked }
        var req = URLRequest(url: URL(string: path, relativeTo: server)!)
        req.httpMethod = method
        if let timeout { req.timeoutInterval = timeout }
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = body
        }
        let (data, res) = try await session.data(for: req)
        let status = (res as? HTTPURLResponse)?.statusCode ?? 0
        if status == 401 { throw SyncError.unauthorized }
        guard status == 200 else { throw SyncError.server(status) }
        return data
    }

    private var context: ModelContext { Store.container.mainContext }

    private func pushDirty() async throws {
        let movements = try context.fetch(FetchDescriptor<Movement>(predicate: #Predicate { $0.dirty == true }))
        let categories = try context.fetch(FetchDescriptor<CategoryItem>(predicate: #Predicate { $0.dirty == true }))
        let accounts = try context.fetch(FetchDescriptor<AccountItem>(predicate: #Predicate { $0.dirty == true }))
        let reminders = try context.fetch(FetchDescriptor<ReminderItem>(predicate: #Predicate { $0.dirty == true }))
        let budgets = try context.fetch(FetchDescriptor<BudgetItem>(predicate: #Predicate { $0.dirty == true }))
        let pots = try context.fetch(FetchDescriptor<PotItem>(predicate: #Predicate { $0.dirty == true }))
        let plan = try context.fetch(FetchDescriptor<PlanLineItem>(predicate: #Predicate { $0.dirty == true }))
        let yearly = try context.fetch(FetchDescriptor<YearlyItem>(predicate: #Predicate { $0.dirty == true }))
        let choices = try context.fetch(FetchDescriptor<FixedChoiceItem>(predicate: #Predicate { $0.dirty == true }))
        // Text is cut to the server's limits, counted like the server counts (docs/adr/0008-partial-push.md).
        let all = SyncRecords(accounts: accounts.map(\.dto), categories: categories.map(\.dto), transactions: movements.map(\.dto),
                              reminders: reminders.map(\.dto), budgets: budgets.map(\.dto), pots: pots.map(\.dto),
                              plan_lines: plan.map(\.dto), yearly_expenses: yearly.map(\.dto),
                              fixed_choices: choices.map(\.dto)).clipped()
        guard !all.isEmpty else {
            if !rejected.isEmpty { rejected = [] }
            return
        }
        // At most 400 records per push (the server takes 500). `partial`: the server saves what is
        // valid and reports the rest, so one refused record never blocks the others or the pull.
        var refused: [RejectedChange] = []
        for chunk in all.chunked(size: 400) {
            let data = try await request("/api/sync", method: "POST", body: JSONEncoder().encode(PushRequest(changes: chunk, partial: true)))
            let res = try JSONDecoder().decode(PushResponse.self, from: data)
            apply(res.records, pushed: chunk)
            refused += res.rejected ?? []
        }
        try context.save()
        if !(rejected.isEmpty && refused.isEmpty) { rejected = refused }
    }

    private func pullAll() async throws {
        while true {
            let data = try await request("/api/sync?since=\(AppSettings.lastSeq)")
            let res = try JSONDecoder().decode(PullResponse.self, from: data)
            if let spaces = res.spaces { adoptSpaces(spaces) }
            apply(res.records, pushed: nil)
            try context.save()
            AppSettings.lastSeq = res.seq
            if !res.more { break }
        }
    }

    /// Applies server records. After a push, a pushed record edited again meanwhile stays dirty.
    private func apply(_ r: SyncRecords, pushed: SyncRecords?) {
        for dto in r.transactions {
            let id = dto.id
            if let local = try? context.fetch(FetchDescriptor<Movement>(predicate: #Predicate { $0.id == id })).first {
                // A moved movement leaves a tombstone in its old space: the live copy is the one that counts.
                if (dto.deleted ?? 0) != 0 && Spaces.local(dto.space_id) != local.space { continue }
                let sentAt = pushed?.transactions.first { $0.id == id }?.updated_at
                if let sentAt, local.updatedAt > sentAt { continue }
                if pushed != nil || SyncRules.serverWins(localUpdatedAt: local.updatedAt, localDirty: local.dirty, serverUpdatedAt: dto.updated_at) {
                    local.update(from: dto)
                }
            } else {
                context.insert(Movement(dto, dirty: false))
            }
        }
        for dto in r.categories {
            let id = dto.id
            let uid = Spaces.uid(Spaces.local(dto.space_id), id)
            if let local = try? context.fetch(FetchDescriptor<CategoryItem>(predicate: #Predicate { $0.uid == uid })).first {
                let sentAt = pushed?.categories.first { $0.id == id && Spaces.local($0.space_id) == local.space }?.updated_at
                if let sentAt, local.updatedAt > sentAt { continue }
                if pushed != nil || SyncRules.serverWins(localUpdatedAt: local.updatedAt, localDirty: local.dirty, serverUpdatedAt: dto.updated_at) {
                    local.update(from: dto)
                }
            } else {
                context.insert(CategoryItem(dto, dirty: false))
            }
        }
        for dto in r.accounts {
            let id = dto.id
            if let local = try? context.fetch(FetchDescriptor<AccountItem>(predicate: #Predicate { $0.id == id })).first {
                if (dto.deleted ?? 0) != 0 && Spaces.local(dto.space_id) != local.space { continue }
                let sentAt = pushed?.accounts.first { $0.id == id }?.updated_at
                if let sentAt, local.updatedAt > sentAt { continue }
                if pushed != nil || SyncRules.serverWins(localUpdatedAt: local.updatedAt, localDirty: local.dirty, serverUpdatedAt: dto.updated_at) {
                    local.update(from: dto)
                }
            } else {
                context.insert(AccountItem(dto, dirty: false))
            }
        }
        for dto in r.reminders {
            let uid = Spaces.uid(Spaces.local(dto.space_id), dto.id)
            if let local = try? context.fetch(FetchDescriptor<ReminderItem>(predicate: #Predicate { $0.uid == uid })).first {
                if let sentAt = pushed?.reminders.first(where: { $0.id == dto.id })?.updated_at, local.updatedAt > sentAt { continue }
                if pushed != nil || SyncRules.serverWins(localUpdatedAt: local.updatedAt, localDirty: local.dirty, serverUpdatedAt: dto.updated_at) {
                    local.update(from: dto)
                }
            } else {
                context.insert(ReminderItem(dto, dirty: false))
            }
        }
        for dto in r.budgets {
            let uid = Spaces.uid(Spaces.local(dto.space_id), dto.id)
            if let local = try? context.fetch(FetchDescriptor<BudgetItem>(predicate: #Predicate { $0.uid == uid })).first {
                if let sentAt = pushed?.budgets.first(where: { $0.id == dto.id })?.updated_at, local.updatedAt > sentAt { continue }
                if pushed != nil || SyncRules.serverWins(localUpdatedAt: local.updatedAt, localDirty: local.dirty, serverUpdatedAt: dto.updated_at) {
                    local.update(from: dto)
                }
            } else {
                context.insert(BudgetItem(dto, dirty: false))
            }
        }
        for dto in r.pots {
            let uid = Spaces.uid(Spaces.local(dto.space_id), dto.id)
            if let local = try? context.fetch(FetchDescriptor<PotItem>(predicate: #Predicate { $0.uid == uid })).first {
                if let sentAt = pushed?.pots.first(where: { $0.id == dto.id })?.updated_at, local.updatedAt > sentAt { continue }
                if pushed != nil || SyncRules.serverWins(localUpdatedAt: local.updatedAt, localDirty: local.dirty, serverUpdatedAt: dto.updated_at) {
                    local.update(from: dto)
                }
            } else {
                context.insert(PotItem(dto, dirty: false))
            }
        }
        for dto in r.plan_lines {
            let uid = Spaces.uid(Spaces.local(dto.space_id), dto.id)
            if let local = try? context.fetch(FetchDescriptor<PlanLineItem>(predicate: #Predicate { $0.uid == uid })).first {
                if let sentAt = pushed?.plan_lines.first(where: { $0.id == dto.id })?.updated_at, local.updatedAt > sentAt { continue }
                if pushed != nil || SyncRules.serverWins(localUpdatedAt: local.updatedAt, localDirty: local.dirty, serverUpdatedAt: dto.updated_at) {
                    local.update(from: dto)
                }
            } else {
                context.insert(PlanLineItem(dto, dirty: false))
            }
        }
        for dto in r.yearly_expenses {
            let uid = Spaces.uid(Spaces.local(dto.space_id), dto.id)
            if let local = try? context.fetch(FetchDescriptor<YearlyItem>(predicate: #Predicate { $0.uid == uid })).first {
                if let sentAt = pushed?.yearly_expenses.first(where: { $0.id == dto.id })?.updated_at, local.updatedAt > sentAt { continue }
                if pushed != nil || SyncRules.serverWins(localUpdatedAt: local.updatedAt, localDirty: local.dirty, serverUpdatedAt: dto.updated_at) {
                    local.update(from: dto)
                }
            } else {
                context.insert(YearlyItem(dto, dirty: false))
            }
        }
        for dto in r.fixed_choices {
            let uid = Spaces.uid(Spaces.local(dto.space_id), dto.id)
            if let local = try? context.fetch(FetchDescriptor<FixedChoiceItem>(predicate: #Predicate { $0.uid == uid })).first {
                if let sentAt = pushed?.fixed_choices.first(where: { $0.id == dto.id })?.updated_at, local.updatedAt > sentAt { continue }
                if pushed != nil || SyncRules.serverWins(localUpdatedAt: local.updatedAt, localDirty: local.dirty, serverUpdatedAt: dto.updated_at) {
                    local.update(from: dto)
                }
            } else {
                context.insert(FixedChoiceItem(dto, dirty: false))
            }
        }
    }
}

// MARK: - Hosted category decider (docs/design/hosted-decision-model.md)

struct DeciderStatus: Decodable, Sendable {
    let available: Bool
    let consent: Bool
}

extension SyncService {
    /// Whether the linked server offers the hosted decider and the person agreed to use it.
    func deciderStatus() async -> DeciderStatus? {
        guard isLinked, let data = try? await request("/api/decider", timeout: 10) else { return nil }
        let status = try? JSONDecoder().decode(DeciderStatus.self, from: data)
        if let status { AppSettings.hostedDecider = status.available && status.consent }
        return status
    }

    func setDeciderConsent(_ on: Bool) async throws -> DeciderStatus {
        let body = try JSONSerialization.data(withJSONObject: ["on": on])
        let status = try JSONDecoder().decode(DeciderStatus.self, from: try await request("/api/decider/consent", method: "POST", body: body, timeout: 10))
        AppSettings.hostedDecider = status.available && status.consent
        return status
    }

    /// The hosted decider's pick for a payment, or nil (offline, slow, no consent, nothing sure). It
    /// chooses among every category the person has, personal and shared; `space` is the server's id.
    func hostedCategory(merchant: String?, amountMinor: Int64, currency: String) async -> (id: String, space: String?, confidence: Double)? {
        guard isLinked, let merchant = merchant?.trimmingCharacters(in: .whitespacesAndNewlines), !merchant.isEmpty else { return nil }
        struct Body: Encodable { let merchant: String; let amount_minor: Int64; let currency: String }
        struct Answer: Decodable { let category_id: String?; let space_id: String?; let confidence: Double }
        do {
            let data = try await request("/api/categorize", method: "POST",
                                         body: JSONEncoder().encode(Body(merchant: merchant, amount_minor: amountMinor, currency: currency)),
                                         timeout: 5)
            let a = try JSONDecoder().decode(Answer.self, from: data)
            return a.category_id.map { ($0, a.space_id, a.confidence) }
        } catch SyncError.server(let code) where code == 403 || code == 404 {
            AppSettings.hostedDecider = false // consent withdrawn elsewhere, or the server stopped offering it
            return nil
        } catch {
            return nil
        }
    }
}

// MARK: - Spaces (docs/design/people-and-spaces.md)

extension SyncService {
    struct SpacesResponse: Decodable { let spaces: [SpaceInfo] }

    func refreshSpaces() async throws {
        let r = try JSONDecoder().decode(SpacesResponse.self, from: try await request("/api/spaces", timeout: 15))
        adoptSpaces(r.spaces)
    }

    /// New list from the server: a joined space pulls its history; a space that is gone leaves the phone.
    func adoptSpaces(_ new: [SpaceInfo]) {
        let before = Set(Spaces.list.map(\.id))
        let rowsUsedPersonalId = Spaces.personalId == nil && !new.isEmpty
        // Only a real change is published: each publish rebuilds every screen that observes this service.
        if Spaces.list != new { Spaces.list = new }
        if spaces != new { spaces = new }
        let ids = Set(new.filter { !$0.isPersonal }.map(\.id))
        if !before.isEmpty, !Set(new.map(\.id)).subtracting(before).isEmpty { AppSettings.lastSeq = 0 }
        if rowsUsedPersonalId { AppSettings.lastSeq = 0 }
        for m in (try? context.fetch(FetchDescriptor<Movement>(predicate: #Predicate { $0.space != "" }))) ?? [] where !ids.contains(m.space) {
            context.delete(m)
        }
        for c in (try? context.fetch(FetchDescriptor<CategoryItem>(predicate: #Predicate { $0.space != "" }))) ?? [] where !ids.contains(c.space) {
            context.delete(c)
        }
        for a in (try? context.fetch(FetchDescriptor<AccountItem>(predicate: #Predicate { $0.space != "" }))) ?? [] where !ids.contains(a.space) {
            context.delete(a)
        }
        for x in (try? context.fetch(FetchDescriptor<ReminderItem>(predicate: #Predicate { $0.space != "" }))) ?? [] where !ids.contains(x.space) {
            context.delete(x)
        }
        for x in (try? context.fetch(FetchDescriptor<BudgetItem>(predicate: #Predicate { $0.space != "" }))) ?? [] where !ids.contains(x.space) {
            context.delete(x)
        }
        for x in (try? context.fetch(FetchDescriptor<PotItem>(predicate: #Predicate { $0.space != "" }))) ?? [] where !ids.contains(x.space) {
            context.delete(x)
        }
        for x in (try? context.fetch(FetchDescriptor<PlanLineItem>(predicate: #Predicate { $0.space != "" }))) ?? [] where !ids.contains(x.space) {
            context.delete(x)
        }
        for x in (try? context.fetch(FetchDescriptor<YearlyItem>(predicate: #Predicate { $0.space != "" }))) ?? [] where !ids.contains(x.space) {
            context.delete(x)
        }
        for x in (try? context.fetch(FetchDescriptor<FixedChoiceItem>(predicate: #Predicate { $0.space != "" }))) ?? [] where !ids.contains(x.space) {
            context.delete(x)
        }
        try? context.save()
    }

    private func spacesCall(_ path: String, method: String = "POST", body: [String: String] = [:]) async throws -> Data {
        let data = try await request(path, method: method, body: try JSONSerialization.data(withJSONObject: body), timeout: 15)
        if let r = try? JSONDecoder().decode(SpacesResponse.self, from: data) { adoptSpaces(r.spaces) }
        return data
    }

    func createSpace(name: String) async throws -> String {
        struct Created: Decodable { let id: String }
        let id = try JSONDecoder().decode(Created.self, from: try await spacesCall("/api/spaces", body: ["name": name])).id
        await sync()
        return id
    }

    func invite(to space: String) async throws -> String {
        struct Code: Decodable { let code: String }
        return try JSONDecoder().decode(Code.self, from: try await request("/api/spaces/\(space)/invites", method: "POST", body: Data("{}".utf8), timeout: 15)).code
    }

    /// Joins with a one-time invite code; returns the space's id.
    func join(code: String) async throws -> String {
        struct Joined: Decodable { struct S: Decodable { let id: String }; let space: S }
        let id = try JSONDecoder().decode(Joined.self, from: try await spacesCall("/api/invites/accept", body: ["code": code])).space.id
        await sync()
        return id
    }

    func leave(_ space: String) async throws { _ = try await spacesCall("/api/spaces/\(space)/leave") }
    func deleteSpace(_ space: String) async throws { _ = try await spacesCall("/api/spaces/\(space)", method: "DELETE") }
    func renameSpace(_ space: String, name: String) async throws { _ = try await spacesCall("/api/spaces/\(space)", method: "PATCH", body: ["name": name]) }
    func setMyName(_ name: String) async throws {
        _ = try await request("/api/me", method: "PATCH", body: try JSONSerialization.data(withJSONObject: ["name": name]), timeout: 15)
        try await refreshSpaces()
    }

    /// Moves a movement to another space now (online): a tombstone where it was, the same row there.
    func move(_ m: Movement, to space: String) async throws {
        guard isLinked else { throw SyncError.needsConnection }
        let now = max(SyncRules.now(), m.updatedAt + 1)
        var old = m.dto
        old.deleted = 1; old.updated_at = now
        var moved = m.dto
        moved.space_id = Spaces.wire(space); moved.updated_at = now; moved.deleted = 0
        // The category travels: the same one there (by id or name), or a copy made there (docs/design/one-view.md).
        var newCategory: CategoryDTO?
        if let c = m.categoryId {
            let there = ((try? context.fetch(FetchDescriptor<CategoryItem>(predicate: #Predicate { $0.space == space }))) ?? []).filter { !$0.deleted }
            let source = CategoryStore.item(c, space: m.space, context).flatMap { $0.deleted ? nil : $0 }
            if there.contains(where: { $0.id == c }) {
                moved.category_id = c
            } else if let source, let same = there.first(where: { MerchantKey.normalize($0.displayName) == MerchantKey.normalize(source.displayName) }) {
                moved.category_id = same.id
            } else if let source {
                var copy = source.dto
                copy.space_id = Spaces.wire(space); copy.updated_at = now; copy.deleted = 0
                newCategory = copy
            } else {
                moved.category_id = nil
            }
        }
        // The card stays, pointing to the space it belongs to (docs/adr/0009-money-across-spaces.md).
        let from = m.accountSpace ?? m.space
        if let a = m.accountId, (try? context.fetch(FetchDescriptor<AccountItem>(predicate: #Predicate { $0.id == a })).first).map({ !$0.deleted }) == true {
            moved.account_space_id = from == space ? "" : (from.isEmpty ? Spaces.personalId ?? "" : from)
        } else {
            moved.account_id = nil; moved.account_space_id = ""
        }
        // A move succeeds or fails whole (no `partial`): the old space keeps it if the new one refuses it.
        let changes = SyncRecords(categories: newCategory.map { [$0] } ?? [], transactions: [old, moved])
        _ = try await request("/api/sync", method: "POST", body: JSONEncoder().encode(PushRequest(changes: changes.clipped())), timeout: 15)
        if let newCategory { context.insert(CategoryItem(newCategory, dirty: false)) }
        m.update(from: moved)
        try? context.save()
    }

    /// Shares one of the person's categories with a shared space (docs/design/shared-by-category.md): a
    /// new shared one with the same name and look, or this one with its past movements (`history`).
    func shareCategory(_ id: String, to space: String, history: Bool) async throws {
        guard isLinked else { throw SyncError.needsConnection }
        struct Body: Encodable { let to: String; let history: Bool }
        let path = "/api/categories/\(id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id)/share"
        _ = try await request(path, method: "POST", body: JSONEncoder().encode(Body(to: space, history: history)), timeout: 30)
        await sync()
    }

    /// Moves a card to another space: its next Apple Pay payments land there.
    func move(_ a: AccountItem, to space: String) async throws {
        guard isLinked else { throw SyncError.needsConnection }
        let now = max(SyncRules.now(), a.updatedAt + 1)
        var old = a.dto
        old.deleted = 1; old.updated_at = now
        var moved = a.dto
        moved.space_id = Spaces.wire(space); moved.updated_at = now; moved.deleted = 0
        _ = try await request("/api/sync", method: "POST", body: JSONEncoder().encode(PushRequest(changes: SyncRecords(accounts: [old, moved]).clipped())), timeout: 15)
        a.update(from: moved)
        try? context.save()
    }
}

