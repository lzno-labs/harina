// SPDX-License-Identifier: MPL-2.0
import Foundation
import HarinaKit
import SwiftData

/// Local copies of the synced records. `dirty` marks a change not pushed to the server yet.
@Model
final class Movement {
    @Attribute(.unique) var id: String
    var kind: String
    var amountMinor: Int64
    var currency: String
    var categoryId: String?
    var accountId: String?
    var merchant: String?
    var note: String?
    var card: String?
    var source: String
    var rawAmount: String?
    var needsReview: Bool
    /// 0 set by the person, 1 set automatically by the decision model, 2 automatic then corrected.
    var categoryAuto: Int = 0
    var occurredAt: Date
    var updatedAt: Int64
    var deleted: Bool
    var dirty: Bool
    /// Space of the movement; "" is the person's personal space (docs/design/people-and-spaces.md).
    var space: String = ""
    /// Who added it, in a shared space (person id from the server).
    var createdBy: String?
    /// Savings pot: a deposit, a withdrawal, or an expense paid from it.
    var potId: String?
    /// Which of the pot's accounts the money went into or came from (docs/design/pot-accounts.md).
    var potAccountId: String?
    /// The local space of accountId when it is not this one ("" personal): a shared movement paid with
    /// a personal card (docs/adr/0009-money-across-spaces.md). nil is the movement's own space.
    var accountSpace: String?
    /// Likely category from Apple Intelligence or the hosted model when it was not sure enough to
    /// assign it: shown first with ✨ in «Por revisar». Only on this iPhone, never synced.
    var suggestedCategoryId: String?

    init(_ dto: TransactionDTO, dirty: Bool) {
        space = Spaces.local(dto.space_id); createdBy = dto.created_by; potId = dto.pot_id; potAccountId = dto.pot_account_id
        accountSpace = Spaces.accountSpace(dto.account_space_id)
        id = dto.id; kind = dto.kind; amountMinor = dto.amount_minor; currency = dto.currency
        categoryId = dto.category_id; accountId = dto.account_id; merchant = dto.merchant; note = dto.note
        card = dto.card; source = dto.source; rawAmount = dto.raw_amount; needsReview = (dto.needs_review ?? 0) != 0
        categoryAuto = dto.category_auto ?? 0
        occurredAt = ISODate.date(dto.occurred_at) ?? Date(); updatedAt = dto.updated_at
        deleted = (dto.deleted ?? 0) != 0; self.dirty = dirty
    }

    func update(from dto: TransactionDTO) {
        space = Spaces.local(dto.space_id); createdBy = dto.created_by ?? createdBy; potId = dto.pot_id; potAccountId = dto.pot_account_id
        accountSpace = Spaces.accountSpace(dto.account_space_id)
        kind = dto.kind; amountMinor = dto.amount_minor; currency = dto.currency; categoryId = dto.category_id
        accountId = dto.account_id; merchant = dto.merchant; note = dto.note; card = dto.card; source = dto.source
        rawAmount = dto.raw_amount; needsReview = (dto.needs_review ?? 0) != 0
        categoryAuto = dto.category_auto ?? 0
        occurredAt = ISODate.date(dto.occurred_at) ?? occurredAt; updatedAt = dto.updated_at
        deleted = (dto.deleted ?? 0) != 0; dirty = false
    }

    var dto: TransactionDTO {
        TransactionDTO(id: id, kind: kind, amount_minor: amountMinor, currency: currency, category_id: categoryId,
                       account_id: accountId, merchant: merchant, note: note, card: card, source: source,
                       raw_amount: rawAmount, needs_review: needsReview ? 1 : 0, category_auto: categoryAuto,
                       occurred_at: ISODate.string(occurredAt),
                       updated_at: updatedAt, deleted: deleted ? 1 : 0, space_id: Spaces.wire(space), created_by: createdBy,
                       // "" (not nil, which the server reads as "unchanged") clears it.
                       pot_id: potId, pot_account_id: potId == nil ? "" : (potAccountId ?? ""),
                       account_space_id: accountSpace.flatMap { $0 == space ? nil : ($0.isEmpty ? Spaces.personalId : $0) } ?? "")
    }

    /// Marks a local edit: new clock value, waiting to be pushed.
    func touch() {
        updatedAt = max(SyncRules.now(), updatedAt + 1)
        dirty = true
    }

    var isPendingReview: Bool { !deleted && (needsReview || (kind == "expense" && categoryId == nil)) }

    /// Sets the category from a person's choice: a changed automatic category counts as a correction.
    func setCategory(byPerson id: String?) {
        if categoryAuto == 1 { categoryAuto = id == categoryId ? 1 : 2 }
        categoryId = id
    }
}

@Model
final class CategoryItem {
    /// "space:id": suggested categories keep the same id in every space.
    @Attribute(.unique) var uid: String
    var id: String
    var space: String = ""
    var key: String?
    var name: String?
    /// Emoji and #rrggbb color chosen by the person; nil means the suggestion's or a generated look.
    var icon: String?
    var color: String?
    var updatedAt: Int64
    var deleted: Bool
    var dirty: Bool

    init(_ dto: CategoryDTO, dirty: Bool) {
        space = Spaces.local(dto.space_id); uid = Spaces.uid(Spaces.local(dto.space_id), dto.id)
        id = dto.id; key = dto.key; name = dto.name; icon = dto.icon; color = dto.color; updatedAt = dto.updated_at
        deleted = (dto.deleted ?? 0) != 0; self.dirty = dirty
    }

    func update(from dto: CategoryDTO) {
        key = dto.key; name = dto.name; icon = dto.icon; color = dto.color; updatedAt = dto.updated_at
        deleted = (dto.deleted ?? 0) != 0; dirty = false
    }

    var dto: CategoryDTO {
        CategoryDTO(id: id, key: key, name: name, icon: icon, color: color, updated_at: updatedAt, deleted: deleted ? 1 : 0,
                    space_id: Spaces.wire(space))
    }

    /// Marks a local edit: new clock value, waiting to be pushed.
    func touch() {
        updatedAt = max(SyncRules.now(), updatedAt + 1)
        dirty = true
    }

    /// Default categories show their translated name until renamed.
    var displayName: String {
        if let name, !name.isEmpty { return name }
        return L("category." + (key ?? "other"))
    }
}

@Model
final class AccountItem {
    @Attribute(.unique) var id: String
    var name: String
    var card: String?
    var updatedAt: Int64
    var deleted: Bool
    var dirty: Bool
    /// The card's space: its Apple Pay payments land there.
    var space: String = ""
    // Real accounts, card cycles and loans (docs/design/plan-accounts-debts.md).
    var kind: String?
    var owner: String?
    var note: String?
    var currency: String?
    /// JSON map currency to minor units, as the server stores it.
    var balancesJSON: String?
    var balanceOn: String?
    var closingDay: Int?
    var dueDay: Int?
    var rateBp: Int?
    var paymentMinor: Int64?
    var extraMinor: Int64?

    init(_ dto: AccountDTO, dirty: Bool) {
        space = Spaces.local(dto.space_id)
        id = dto.id; name = dto.name; card = dto.card; updatedAt = dto.updated_at
        deleted = (dto.deleted ?? 0) != 0; self.dirty = dirty
        kind = dto.kind; owner = dto.owner; note = dto.note; currency = dto.currency; balancesJSON = dto.balances
        balanceOn = dto.balance_on; closingDay = dto.closing_day; dueDay = dto.due_day; rateBp = dto.rate_bp
        paymentMinor = dto.payment_minor; extraMinor = dto.extra_minor
    }

    func update(from dto: AccountDTO) {
        space = Spaces.local(dto.space_id)
        name = dto.name; card = dto.card; updatedAt = dto.updated_at; deleted = (dto.deleted ?? 0) != 0; dirty = false
        kind = dto.kind; owner = dto.owner; note = dto.note; currency = dto.currency; balancesJSON = dto.balances
        balanceOn = dto.balance_on; closingDay = dto.closing_day; dueDay = dto.due_day; rateBp = dto.rate_bp
        paymentMinor = dto.payment_minor; extraMinor = dto.extra_minor
    }

    var dto: AccountDTO {
        var d = AccountDTO(id: id, name: name, card: card, updated_at: updatedAt, deleted: deleted ? 1 : 0, space_id: Spaces.wire(space),
                           kind: kind, owner: owner, note: note, currency: currency, balance_on: balanceOn, closing_day: closingDay,
                           due_day: dueDay, rate_bp: rateBp, payment_minor: paymentMinor, extra_minor: extraMinor)
        d.balances = balancesJSON
        return d
    }
    var balances: [String: Int64] {
        get { AccountDTO.balances(balancesJSON) }
        set { balancesJSON = AccountDTO.balancesJSON(newValue) }
    }
    func touch() { updatedAt = max(SyncRules.now(), updatedAt + 1); dirty = true }
}

// MARK: - Envelopes, reminders and savings pots (docs/design/budgets-reminders-savings.md)

@Model
final class ReminderItem {
    @Attribute(.unique) var uid: String
    var id: String
    var space: String = ""
    var name: String
    var amountMinor: Int64?
    var currency: String?
    var dayOfMonth: Int
    var categoryId: String?
    var accountId: String?
    var paidMonth: String?
    var note: String?
    var updatedAt: Int64
    var deleted: Bool
    var dirty: Bool

    init(_ dto: ReminderDTO, dirty: Bool) {
        space = Spaces.local(dto.space_id); uid = Spaces.uid(Spaces.local(dto.space_id), dto.id); id = dto.id
        name = dto.name; amountMinor = dto.amount_minor; currency = dto.currency; dayOfMonth = dto.day_of_month
        categoryId = dto.category_id; accountId = dto.account_id; paidMonth = dto.paid_month; note = dto.note
        updatedAt = dto.updated_at; deleted = (dto.deleted ?? 0) != 0; self.dirty = dirty
    }
    func update(from dto: ReminderDTO) {
        name = dto.name; amountMinor = dto.amount_minor; currency = dto.currency; dayOfMonth = dto.day_of_month
        categoryId = dto.category_id; accountId = dto.account_id; paidMonth = dto.paid_month; note = dto.note
        updatedAt = dto.updated_at; deleted = (dto.deleted ?? 0) != 0; dirty = false
    }
    var dto: ReminderDTO {
        ReminderDTO(id: id, name: name, amount_minor: amountMinor, currency: currency, day_of_month: dayOfMonth,
                    category_id: categoryId, account_id: accountId, paid_month: paidMonth, note: note,
                    updated_at: updatedAt, deleted: deleted ? 1 : 0, space_id: Spaces.wire(space))
    }
    func touch() { updatedAt = max(SyncRules.now(), updatedAt + 1); dirty = true }
}

@Model
final class BudgetItem {
    @Attribute(.unique) var uid: String
    var id: String
    var space: String = ""
    var name: String
    var amountMinor: Int64
    var currency: String
    /// JSON list of category ids, as the server stores it.
    var categoryIdsJSON: String
    var updatedAt: Int64
    var deleted: Bool
    var dirty: Bool

    init(_ dto: BudgetDTO, dirty: Bool) {
        space = Spaces.local(dto.space_id); uid = Spaces.uid(Spaces.local(dto.space_id), dto.id); id = dto.id
        name = dto.name; amountMinor = dto.amount_minor; currency = dto.currency; categoryIdsJSON = dto.category_ids
        updatedAt = dto.updated_at; deleted = (dto.deleted ?? 0) != 0; self.dirty = dirty
    }
    func update(from dto: BudgetDTO) {
        name = dto.name; amountMinor = dto.amount_minor; currency = dto.currency; categoryIdsJSON = dto.category_ids
        updatedAt = dto.updated_at; deleted = (dto.deleted ?? 0) != 0; dirty = false
    }
    var dto: BudgetDTO {
        var d = BudgetDTO(id: id, name: name, amount_minor: amountMinor, currency: currency, category_ids: [],
                          updated_at: updatedAt, deleted: deleted ? 1 : 0, space_id: Spaces.wire(space))
        d.category_ids = categoryIdsJSON
        return d
    }
    var categoryIds: [String] { dto.categoryIds }
    func touch() { updatedAt = max(SyncRules.now(), updatedAt + 1); dirty = true }
}

@Model
final class PotItem {
    @Attribute(.unique) var uid: String
    var id: String
    var space: String = ""
    var name: String
    var currency: String
    var goalMinor: Int64?
    var goalDate: String?
    var updatedAt: Int64
    var deleted: Bool
    var dirty: Bool
    /// The first account where the money is, for apps from before `accountIdsJSON`.
    var accountId: String?
    /// Every account where the money is, as a JSON list (docs/design/pot-accounts.md).
    var accountIdsJSON: String?

    init(_ dto: PotDTO, dirty: Bool) {
        space = Spaces.local(dto.space_id); uid = Spaces.uid(Spaces.local(dto.space_id), dto.id); id = dto.id
        name = dto.name; currency = dto.currency; goalMinor = dto.goal_minor; goalDate = dto.goal_date; accountId = dto.account_id
        accountIdsJSON = dto.account_ids
        updatedAt = dto.updated_at; deleted = (dto.deleted ?? 0) != 0; self.dirty = dirty
    }
    func update(from dto: PotDTO) {
        name = dto.name; currency = dto.currency; goalMinor = dto.goal_minor; goalDate = dto.goal_date; accountId = dto.account_id
        accountIdsJSON = dto.account_ids
        updatedAt = dto.updated_at; deleted = (dto.deleted ?? 0) != 0; dirty = false
    }
    var dto: PotDTO {
        // "[]" (not nil, which the server reads as "unchanged") clears the list.
        PotDTO(id: id, name: name, currency: currency, goal_minor: goalMinor, goal_date: goalDate,
               updated_at: updatedAt, deleted: deleted ? 1 : 0, space_id: Spaces.wire(space), account_id: accountId,
               account_ids: accountIdsJSON ?? "[]")
    }
    /// The pot's accounts, in order; setting them also sets `accountId` to the first.
    var accountIds: [String] {
        get { MoneyTools.potAccounts(dto) }
        set { accountIdsJSON = IdList.json(newValue); accountId = newValue.first }
    }
    func touch() { updatedAt = max(SyncRules.now(), updatedAt + 1); dirty = true }
}

// MARK: - Monthly plan and yearly expenses (docs/design/plan-accounts-debts.md)

@Model
final class PlanLineItem {
    @Attribute(.unique) var uid: String
    var id: String
    var space: String = ""
    var month: String
    var kind: String
    var name: String
    var amountMinor: Int64
    var currency: String
    var priority: Int?
    var owner: String?
    var categoryIdsJSON: String?
    var done: Bool
    var note: String?
    var updatedAt: Int64
    var deleted: Bool
    var dirty: Bool
    /// A shared income line that is this member's aporte (docs/adr/0009-money-across-spaces.md).
    var memberId: String?

    init(_ dto: PlanLineDTO, dirty: Bool) {
        memberId = dto.member_id.flatMap { $0.isEmpty ? nil : $0 }
        space = Spaces.local(dto.space_id); uid = Spaces.uid(Spaces.local(dto.space_id), dto.id); id = dto.id
        month = dto.month; kind = dto.kind; name = dto.name; amountMinor = dto.amount_minor; currency = dto.currency
        priority = dto.priority; owner = dto.owner; categoryIdsJSON = dto.category_ids; done = dto.isDone; note = dto.note
        updatedAt = dto.updated_at; deleted = (dto.deleted ?? 0) != 0; self.dirty = dirty
    }
    func update(from dto: PlanLineDTO) {
        memberId = dto.member_id.flatMap { $0.isEmpty ? nil : $0 }
        month = dto.month; kind = dto.kind; name = dto.name; amountMinor = dto.amount_minor; currency = dto.currency
        priority = dto.priority; owner = dto.owner; categoryIdsJSON = dto.category_ids; done = dto.isDone; note = dto.note
        updatedAt = dto.updated_at; deleted = (dto.deleted ?? 0) != 0; dirty = false
    }
    var dto: PlanLineDTO {
        var d = PlanLineDTO(id: id, month: month, kind: kind, name: name, amount_minor: amountMinor, currency: currency, priority: priority,
                            owner: owner, done: done, note: note, updated_at: updatedAt, deleted: deleted ? 1 : 0, space_id: Spaces.wire(space),
                            member_id: memberId ?? "")
        d.category_ids = categoryIdsJSON
        return d
    }
    var categoryIds: [String] {
        get { IdList.ids(categoryIdsJSON) }
        set { categoryIdsJSON = IdList.json(newValue) }
    }
    func touch() { updatedAt = max(SyncRules.now(), updatedAt + 1); dirty = true }
}

@Model
final class YearlyItem {
    @Attribute(.unique) var uid: String
    var id: String
    var space: String = ""
    var name: String
    var amountMinor: Int64
    var currency: String
    var monthOfYear: Int
    var owner: String?
    var categoryIdsJSON: String?
    var paidYear: Int?
    var note: String?
    var updatedAt: Int64
    var deleted: Bool
    var dirty: Bool

    init(_ dto: YearlyExpenseDTO, dirty: Bool) {
        space = Spaces.local(dto.space_id); uid = Spaces.uid(Spaces.local(dto.space_id), dto.id); id = dto.id
        name = dto.name; amountMinor = dto.amount_minor; currency = dto.currency; monthOfYear = dto.month_of_year; owner = dto.owner
        categoryIdsJSON = dto.category_ids; paidYear = dto.paid_year; note = dto.note
        updatedAt = dto.updated_at; deleted = (dto.deleted ?? 0) != 0; self.dirty = dirty
    }
    func update(from dto: YearlyExpenseDTO) {
        name = dto.name; amountMinor = dto.amount_minor; currency = dto.currency; monthOfYear = dto.month_of_year; owner = dto.owner
        categoryIdsJSON = dto.category_ids; paidYear = dto.paid_year; note = dto.note
        updatedAt = dto.updated_at; deleted = (dto.deleted ?? 0) != 0; dirty = false
    }
    var dto: YearlyExpenseDTO {
        var d = YearlyExpenseDTO(id: id, name: name, amount_minor: amountMinor, currency: currency, month_of_year: monthOfYear, owner: owner,
                                 paid_year: paidYear, note: note, updated_at: updatedAt, deleted: deleted ? 1 : 0, space_id: Spaces.wire(space))
        d.category_ids = categoryIdsJSON
        return d
    }
    var categoryIds: [String] {
        get { IdList.ids(categoryIdsJSON) }
        set { categoryIdsJSON = IdList.json(newValue) }
    }
    func touch() { updatedAt = max(SyncRules.now(), updatedAt + 1); dirty = true }
}

/// The person's answer to a detected recurring charge (docs/design/fixed-charge-confirmation.md).
@Model
final class FixedChoiceItem {
    @Attribute(.unique) var uid: String
    var id: String
    var space: String = ""
    var merchant: String?
    var currency: String
    /// "yes" (fixed) or "no".
    var choice: String
    var updatedAt: Int64
    var deleted: Bool
    var dirty: Bool

    init(_ dto: FixedChoiceDTO, dirty: Bool) {
        space = Spaces.local(dto.space_id); uid = Spaces.uid(Spaces.local(dto.space_id), dto.id); id = dto.id
        merchant = dto.merchant; currency = dto.currency; choice = dto.choice
        updatedAt = dto.updated_at; deleted = (dto.deleted ?? 0) != 0; self.dirty = dirty
    }
    func update(from dto: FixedChoiceDTO) {
        merchant = dto.merchant; currency = dto.currency; choice = dto.choice
        updatedAt = dto.updated_at; deleted = (dto.deleted ?? 0) != 0; dirty = false
    }
    var dto: FixedChoiceDTO {
        FixedChoiceDTO(id: id, merchant: merchant, currency: currency, choice: choice, updated_at: updatedAt,
                       deleted: deleted ? 1 : 0, space_id: Spaces.wire(space))
    }
    func touch() { updatedAt = max(SyncRules.now(), updatedAt + 1); dirty = true }
}

enum Store {
    /// One container for the app and its App Intents (they run in the app's process).
    static let container: ModelContainer = {
        do {
            if Demo.on {
                // App Store screenshots: made-up data in memory, never the person's store.
                let demo = try ModelContainer(for: Movement.self, CategoryItem.self, AccountItem.self,
                                              ReminderItem.self, BudgetItem.self, PotItem.self, PlanLineItem.self, YearlyItem.self,
                                              FixedChoiceItem.self, configurations: ModelConfiguration(isStoredInMemoryOnly: true))
                Demo.seed(demo)
                return demo
            }
            // Spaces changed the category key (ADR-0006): a new store file; test data was discarded.
            let url = URL.applicationSupportDirectory.appending(path: "harina-spaces.store")
            return try ModelContainer(for: Movement.self, CategoryItem.self, AccountItem.self,
                                      ReminderItem.self, BudgetItem.self, PotItem.self, PlanLineItem.self, YearlyItem.self,
                                      FixedChoiceItem.self, configurations: ModelConfiguration(url: url))
        } catch {
            fatalError("SwiftData store failed to open: \(error)")
        }
    }()
}

enum AppSettings {
    static let defaults = UserDefaults.standard
    static var serverURL: URL? {
        get { defaults.string(forKey: "serverURL").flatMap(URL.init(string:)) }
        set { defaults.set(newValue?.absoluteString, forKey: "serverURL") }
    }
    static var lastSeq: Int64 {
        get { Int64(defaults.integer(forKey: "lastSeq")) }
        set { defaults.set(Int(newValue), forKey: "lastSeq") }
    }
    /// Currency used when a payment's text has no sign or code.
    static var defaultCurrency: String {
        get { defaults.string(forKey: "defaultCurrency") ?? "CRC" }
        set { defaults.set(newValue, forKey: "defaultCurrency") }
    }
    /// Off until the person turns it on (onboarding or settings).
    static var appLock: Bool {
        get { defaults.object(forKey: "appLock") as? Bool ?? false }
        set { defaults.set(newValue, forKey: "appLock") }
    }
    /// The decision model may categorize Apple Pay payments on its own (docs/design/fijos-y-categoria-automatica.md).
    static var autoCategory: Bool {
        get { defaults.object(forKey: "autoCategory") as? Bool ?? true }
        set { defaults.set(newValue, forKey: "autoCategory") }
    }
    /// Apple Intelligence on the iPhone for merchants harina does not know yet (docs/design/apple-intelligence.md).
    /// Runs on the device only; the person can turn it off in settings.
    static var appleIntelligence: Bool {
        get { defaults.object(forKey: "appleIntelligence") as? Bool ?? true }
        set { defaults.set(newValue, forKey: "appleIntelligence") }
    }
    /// The person agreed to the hosted decision model on a device without Apple Intelligence
    /// (docs/design/hosted-decision-model.md). Mirrors the server, which also enforces it.
    static var hostedDecider: Bool {
        get { defaults.bool(forKey: "hostedDecider") }
        set { defaults.set(newValue, forKey: "hostedDecider") }
    }
    /// From what confidence the hosted model assigns a category on its own (each person sets it on their iPhone).
    static let defaultHostedThreshold = 0.5
    static var hostedThreshold: Double {
        get { (defaults.object(forKey: "hostedThreshold") as? Double).map { min(0.95, max(0.3, $0)) } ?? defaultHostedThreshold }
        set { defaults.set(newValue, forKey: "hostedThreshold") }
    }
    static var onboarded: Bool {
        get { defaults.bool(forKey: "onboarded") }
        set { defaults.set(newValue, forKey: "onboarded") }
    }
    static var onboardedAt: Date? {
        get { defaults.object(forKey: "onboardedAt") as? Date }
        set { defaults.set(newValue, forKey: "onboardedAt") }
    }
    /// Id of the first payment captured with no signal, for the first-week check.
    static var offlineCaptureId: String? {
        get { defaults.string(forKey: "offlineCaptureId") }
        set { defaults.set(newValue, forKey: "offlineCaptureId") }
    }
}

/// Spaces on the iPhone (docs/design/people-and-spaces.md). Locally "" is the personal space, so data
/// captured before linking needs no rewrite; shared spaces use their server id.
enum Spaces {
    /// Read on almost every row of every screen: decoded once, not from UserDefaults on each read.
    static var list: [SpaceInfo] {
        get {
            listLock.lock(); defer { listLock.unlock() }
            if let listCache { return listCache }
            let decoded = AppSettings.defaults.data(forKey: "spaces").flatMap { try? JSONDecoder().decode([SpaceInfo].self, from: $0) } ?? []
            listCache = decoded
            return decoded
        }
        set {
            listLock.lock(); defer { listLock.unlock() }
            listCache = newValue
            AppSettings.defaults.set(try? JSONEncoder().encode(newValue), forKey: "spaces")
        }
    }
    private static let listLock = NSLock()
    nonisolated(unsafe) private static var listCache: [SpaceInfo]?
    static var personalId: String? { list.first(where: \.isPersonal)?.id }

    /// Server space id to local ("" for personal or none).
    static func local(_ wire: String?) -> String {
        guard let wire, wire != personalId else { return "" }
        return wire
    }
    /// Local space to the server's (nil lets the server use the personal space).
    static func wire(_ local: String) -> String? { local.isEmpty ? nil : local }
    static func uid(_ space: String, _ id: String) -> String { "\(space):\(id)" }

    static var shared: [SpaceInfo] { list.filter { !$0.isPersonal } }
    /// Where Siri and other screens without a space write: the personal space. Each screen reads its
    /// space from the environment (docs/design/one-view.md), so there is no global selector.
    static var current: String { "" }
    static func valid(_ space: String) -> String { space.isEmpty || list.contains { $0.id == space } ? space : "" }
    static func info(_ local: String) -> SpaceInfo? { local.isEmpty ? list.first(where: \.isPersonal) : list.first { $0.id == local } }
    static func name(_ local: String) -> String {
        local.isEmpty ? L("spaces.personal") : (info(local)?.name ?? L("spaces.personal"))
    }
    /// The local space of a server account_space_id: nil when empty, "" for the personal space.
    static func accountSpace(_ wire: String?) -> String? {
        guard let wire, !wire.isEmpty else { return nil }
        return local(wire)
    }
    static var multi: Bool { list.count > 1 }
    /// Locals of every space, personal ("") first.
    static var all: [String] { list.isEmpty ? [""] : list.map { local($0.id) } }
    static var me: SpaceInfo.Member? { list.flatMap(\.members).first(where: \.me) }
    /// Who else sees a space: «Lo ve Ana», or «Solo tú» (docs/design/one-view.md).
    static func whoSees(_ local: String) -> String {
        let others = (info(local)?.members ?? []).filter { !$0.me }.map { $0.name ?? L("spaces.someone") }
        return others.isEmpty ? L("spaces.onlyYou") : String(format: L("spaces.seenBy"), others.formatted(.list(type: .and)))
    }
    static func isShared(_ local: String) -> Bool { !local.isEmpty && info(local).map { !$0.isPersonal } == true }
    /// «Tarjeta de Ana» for a shared movement paid with someone else's card.
    static func cardOf(_ m: Movement) -> String? {
        guard let other = m.accountSpace, let wire = other.isEmpty ? personalId : other,
              let owner = info(m.space)?.members.first(where: { $0.personal == wire }) else { return nil }
        return String(format: L("spaces.cardOf"), owner.name ?? L("spaces.someone"))
    }
    /// The server's members of a space.
    static func members(_ local: String) -> [SpaceInfo.Member] { info(local)?.members ?? [] }
    /// «Ana», or «Ana y Luis»: everyone else in a space.
    static func others(_ local: String) -> String {
        members(local).filter { !$0.me }.map { $0.name ?? L("spaces.someone") }.formatted(.list(type: .and))
    }
    /// «Compartidas con Ana», or «Compartidas en Casa» while nobody else is in it (docs/design/shared-by-category.md).
    static func sharedTitle(_ local: String) -> String {
        let names = others(local)
        return names.isEmpty ? String(format: L("categories.sharedIn"), name(local)) : String(format: L("categories.sharedWith"), names)
    }

    /// "Ana" for a movement someone else added in a shared space.
    static func addedBy(_ m: Movement) -> String? {
        guard !m.space.isEmpty, let by = m.createdBy, let member = info(m.space)?.members.first(where: { $0.id == by }), !member.me else { return nil }
        return member.name ?? L("spaces.someone")
    }
}

extension Array where Element == Movement {
    func inSpace(_ space: String) -> [Movement] { filter { $0.space == space } }
}
extension Array where Element == CategoryItem {
    func inSpace(_ space: String) -> [CategoryItem] { filter { $0.space == space } }
}
extension Array where Element == AccountItem {
    func inSpace(_ space: String) -> [AccountItem] { filter { $0.space == space } }
}
extension Array where Element == ReminderItem {
    func inSpace(_ space: String) -> [ReminderItem] { filter { $0.space == space } }
}
extension Array where Element == BudgetItem {
    func inSpace(_ space: String) -> [BudgetItem] { filter { $0.space == space } }
}
extension Array where Element == PotItem {
    func inSpace(_ space: String) -> [PotItem] { filter { $0.space == space } }
}
extension Array where Element == PlanLineItem {
    func inSpace(_ space: String) -> [PlanLineItem] { filter { $0.space == space } }
}
extension Array where Element == YearlyItem {
    func inSpace(_ space: String) -> [YearlyItem] { filter { $0.space == space } }
}
extension Array where Element == FixedChoiceItem {
    func inSpace(_ space: String) -> [FixedChoiceItem] { filter { $0.space == space } }
}
