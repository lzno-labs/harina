// SPDX-License-Identifier: MPL-2.0
import Foundation

/// Wire format of the sync API (snake_case JSON). Same fields as the server tables.
public struct TransactionDTO: Codable, Equatable, Sendable {
    public var id: String
    public var kind: String
    public var amount_minor: Int64
    public var currency: String
    public var category_id: String?
    public var account_id: String?
    /// Savings pot (docs/design/budgets-reminders-savings.md): kind saving/withdrawal, or an expense paid from it.
    public var pot_id: String?
    /// Which of the pot's accounts the money went into or came from (docs/design/pot-accounts.md).
    public var pot_account_id: String?
    public var merchant: String?
    public var note: String?
    public var card: String?
    public var source: String
    public var raw_amount: String?
    public var needs_review: Int?
    /// 0 set by the person, 1 set automatically, 2 automatic then corrected.
    public var category_auto: Int?
    public var occurred_at: String
    public var updated_at: Int64
    public var deleted: Int?
    /// Space of the row (docs/adr/0006-people-and-spaces.md); nil means the person's personal space.
    public var space_id: String?
    /// Who added it (set by the server).
    public var created_by: String?
    /// The space of account_id when it is not this one: a shared movement paid with a personal card
    /// (docs/adr/0009-money-across-spaces.md). "" clears it; nil leaves it as stored.
    public var account_space_id: String?

    public init(id: String, kind: String, amount_minor: Int64, currency: String, category_id: String? = nil,
                account_id: String? = nil, merchant: String? = nil, note: String? = nil, card: String? = nil,
                source: String, raw_amount: String? = nil, needs_review: Int? = 0, category_auto: Int? = 0,
                occurred_at: String, updated_at: Int64, deleted: Int? = 0, space_id: String? = nil, created_by: String? = nil,
                pot_id: String? = nil, pot_account_id: String? = nil, account_space_id: String? = nil) {
        self.account_space_id = account_space_id
        self.id = id; self.kind = kind; self.amount_minor = amount_minor; self.currency = currency
        self.category_id = category_id; self.account_id = account_id; self.merchant = merchant; self.note = note
        self.card = card; self.source = source; self.raw_amount = raw_amount; self.needs_review = needs_review
        self.category_auto = category_auto
        self.occurred_at = occurred_at; self.updated_at = updated_at; self.deleted = deleted
        self.space_id = space_id; self.created_by = created_by; self.pot_id = pot_id; self.pot_account_id = pot_account_id
    }
}

public struct CategoryDTO: Codable, Equatable, Sendable {
    public var id: String
    public var key: String?
    public var name: String?
    public var icon: String?
    public var color: String?
    public var updated_at: Int64
    public var deleted: Int?
    public var space_id: String?
    public init(id: String, key: String? = nil, name: String? = nil, icon: String? = nil, color: String? = nil,
                updated_at: Int64, deleted: Int? = 0, space_id: String? = nil) {
        self.id = id; self.key = key; self.name = name; self.icon = icon; self.color = color
        self.updated_at = updated_at; self.deleted = deleted; self.space_id = space_id
    }
}

public struct AccountDTO: Codable, Equatable, Sendable {
    public var id: String
    public var name: String
    public var card: String?
    public var updated_at: Int64
    public var deleted: Int?
    public var space_id: String?
    // Real accounts, card cycles and loans (docs/design/plan-accounts-debts.md).
    /// "account", "card", "cash" or "loan"; nil for accounts made before 2.3.
    public var kind: String?
    public var owner: String?
    public var note: String?
    /// Main currency; required for a loan.
    public var currency: String?
    /// JSON map currency to minor units, as the server stores it: {"CRC":45066271,"USD":58463}.
    public var balances: String?
    /// "YYYY-MM-DD" of that balance.
    public var balance_on: String?
    public var closing_day: Int?
    public var due_day: Int?
    /// Yearly rate in basis points (8.14 % is 814).
    public var rate_bp: Int?
    public var payment_minor: Int64?
    public var extra_minor: Int64?

    public init(id: String, name: String, card: String? = nil, updated_at: Int64, deleted: Int? = 0, space_id: String? = nil,
                kind: String? = nil, owner: String? = nil, note: String? = nil, currency: String? = nil, balances: [String: Int64]? = nil,
                balance_on: String? = nil, closing_day: Int? = nil, due_day: Int? = nil, rate_bp: Int? = nil,
                payment_minor: Int64? = nil, extra_minor: Int64? = nil) {
        self.id = id; self.name = name; self.card = card; self.updated_at = updated_at; self.deleted = deleted; self.space_id = space_id
        self.kind = kind; self.owner = owner; self.note = note; self.currency = currency
        self.balances = AccountDTO.balancesJSON(balances)
        self.balance_on = balance_on; self.closing_day = closing_day; self.due_day = due_day; self.rate_bp = rate_bp
        self.payment_minor = payment_minor; self.extra_minor = extra_minor
    }

    enum CodingKeys: String, CodingKey {
        case id, name, card, updated_at, deleted, space_id, kind, owner, note, currency, balances, balance_on,
             closing_day, due_day, rate_bp, payment_minor, extra_minor
    }

    /// The 2.3 fields go out even when empty (as null): on the server an absent field keeps its
    /// value, so older apps never erase them, and null is how this app clears one.
    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id); try c.encode(name, forKey: .name); try c.encodeIfPresent(card, forKey: .card)
        try c.encode(updated_at, forKey: .updated_at); try c.encodeIfPresent(deleted, forKey: .deleted)
        try c.encodeIfPresent(space_id, forKey: .space_id)
        try c.encode(kind, forKey: .kind); try c.encode(owner, forKey: .owner); try c.encode(note, forKey: .note)
        try c.encode(currency, forKey: .currency); try c.encode(balances, forKey: .balances); try c.encode(balance_on, forKey: .balance_on)
        try c.encode(closing_day, forKey: .closing_day); try c.encode(due_day, forKey: .due_day); try c.encode(rate_bp, forKey: .rate_bp)
        try c.encode(payment_minor, forKey: .payment_minor); try c.encode(extra_minor, forKey: .extra_minor)
    }

    public var balanceMap: [String: Int64] { AccountDTO.balances(balances) }

    public static func balances(_ json: String?) -> [String: Int64] {
        guard let json, let map = try? JSONDecoder().decode([String: Int64].self, from: Data(json.utf8)) else { return [:] }
        return map
    }

    /// Sorted keys, no empty amounts; nil when nothing is left (the server stores it the same way).
    public static func balancesJSON(_ map: [String: Int64]?) -> String? {
        let kept = (map ?? [:]).filter { $0.value != 0 }
        guard !kept.isEmpty else { return nil }
        let e = JSONEncoder()
        e.outputFormatting = .sortedKeys
        return (try? e.encode(kept)).flatMap { String(data: $0, encoding: .utf8) }
    }
}

/// A monthly payment Harina cannot see (card, electricity): day of the month, amount optional.
public struct ReminderDTO: Codable, Equatable, Sendable {
    public var id: String
    public var name: String
    public var amount_minor: Int64?
    public var currency: String?
    public var day_of_month: Int
    public var category_id: String?
    public var account_id: String?
    /// "YYYY-MM" of the last payment.
    public var paid_month: String?
    public var note: String?
    public var updated_at: Int64
    public var deleted: Int?
    public var space_id: String?
    public init(id: String, name: String, amount_minor: Int64? = nil, currency: String? = nil, day_of_month: Int,
                category_id: String? = nil, account_id: String? = nil, paid_month: String? = nil, note: String? = nil,
                updated_at: Int64, deleted: Int? = 0, space_id: String? = nil) {
        self.id = id; self.name = name; self.amount_minor = amount_minor; self.currency = currency; self.day_of_month = day_of_month
        self.category_id = category_id; self.account_id = account_id; self.paid_month = paid_month; self.note = note
        self.updated_at = updated_at; self.deleted = deleted; self.space_id = space_id
    }
}

/// An envelope: a monthly limit for some categories. `category_ids` is the JSON list the server stores.
public struct BudgetDTO: Codable, Equatable, Sendable {
    public var id: String
    public var name: String
    public var amount_minor: Int64
    public var currency: String
    public var category_ids: String
    public var updated_at: Int64
    public var deleted: Int?
    public var space_id: String?
    public init(id: String, name: String, amount_minor: Int64, currency: String, category_ids: [String],
                updated_at: Int64, deleted: Int? = 0, space_id: String? = nil) {
        self.id = id; self.name = name; self.amount_minor = amount_minor; self.currency = currency
        self.category_ids = (try? String(data: JSONEncoder().encode(category_ids), encoding: .utf8)) ?? "[]"
        self.updated_at = updated_at; self.deleted = deleted; self.space_id = space_id
    }
    public var categoryIds: [String] { (try? JSONDecoder().decode([String].self, from: Data(category_ids.utf8))) ?? [] }
}

/// A savings pot with an optional goal.
public struct PotDTO: Codable, Equatable, Sendable {
    public var id: String
    public var name: String
    public var currency: String
    public var goal_minor: Int64?
    public var goal_date: String?
    public var updated_at: Int64
    public var deleted: Int?
    public var space_id: String?
    /// The pot's first account, for apps from before `account_ids`.
    public var account_id: String?
    /// Every account where the pot's money is, as a JSON list (docs/design/pot-accounts.md).
    public var account_ids: String?
    public init(id: String, name: String, currency: String, goal_minor: Int64? = nil, goal_date: String? = nil,
                updated_at: Int64, deleted: Int? = 0, space_id: String? = nil, account_id: String? = nil,
                account_ids: String? = nil) {
        self.id = id; self.name = name; self.currency = currency; self.goal_minor = goal_minor; self.goal_date = goal_date
        self.updated_at = updated_at; self.deleted = deleted; self.space_id = space_id; self.account_id = account_id
        self.account_ids = account_ids
    }
}

/// JSON list of ids as text, the way the server stores `category_ids`.
public enum IdList {
    public static func json(_ ids: [String]) -> String? {
        ids.isEmpty ? nil : (try? JSONEncoder().encode(ids)).flatMap { String(data: $0, encoding: .utf8) }
    }
    public static func ids(_ json: String?) -> [String] {
        guard let json else { return [] }
        return (try? JSONDecoder().decode([String].self, from: Data(json.utf8))) ?? []
    }
}

/// A line of a month's plan (docs/design/plan-accounts-debts.md).
public struct PlanLineDTO: Codable, Equatable, Sendable {
    public var id: String
    /// "YYYY-MM".
    public var month: String
    /// "income" or "expense".
    public var kind: String
    public var name: String
    public var amount_minor: Int64
    public var currency: String
    /// 1 essential, 2 family, 3 treats, 4 other; expenses only.
    public var priority: Int?
    public var owner: String?
    public var category_ids: String?
    public var done: Int?
    public var note: String?
    public var updated_at: Int64
    public var deleted: Int?
    public var space_id: String?
    /// A shared income line that is this member's aporte (docs/adr/0009-money-across-spaces.md). "" clears it.
    public var member_id: String?
    public init(id: String, month: String, kind: String, name: String, amount_minor: Int64, currency: String, priority: Int? = nil,
                owner: String? = nil, category_ids: [String] = [], done: Bool = false, note: String? = nil,
                updated_at: Int64, deleted: Int? = 0, space_id: String? = nil, member_id: String? = nil) {
        self.member_id = member_id
        self.id = id; self.month = month; self.kind = kind; self.name = name; self.amount_minor = amount_minor; self.currency = currency
        self.priority = priority; self.owner = owner; self.category_ids = IdList.json(category_ids); self.done = done ? 1 : 0
        self.note = note; self.updated_at = updated_at; self.deleted = deleted; self.space_id = space_id
    }
    public var categoryIds: [String] { IdList.ids(category_ids) }
    public var isDone: Bool { (done ?? 0) != 0 }
}

/// A once-a-year payment (vehicle tax, insurance).
public struct YearlyExpenseDTO: Codable, Equatable, Sendable {
    public var id: String
    public var name: String
    public var amount_minor: Int64
    public var currency: String
    /// 1 to 12.
    public var month_of_year: Int
    public var owner: String?
    public var category_ids: String?
    /// Year of the last payment checked off.
    public var paid_year: Int?
    public var note: String?
    public var updated_at: Int64
    public var deleted: Int?
    public var space_id: String?
    public init(id: String, name: String, amount_minor: Int64, currency: String, month_of_year: Int, owner: String? = nil,
                category_ids: [String] = [], paid_year: Int? = nil, note: String? = nil,
                updated_at: Int64, deleted: Int? = 0, space_id: String? = nil) {
        self.id = id; self.name = name; self.amount_minor = amount_minor; self.currency = currency; self.month_of_year = month_of_year
        self.owner = owner; self.category_ids = IdList.json(category_ids); self.paid_year = paid_year; self.note = note
        self.updated_at = updated_at; self.deleted = deleted; self.space_id = space_id
    }
    public var categoryIds: [String] { IdList.ids(category_ids) }
}

/// The person's answer to a detected recurring charge (docs/design/fixed-charge-confirmation.md).
/// The id comes from the detection key: `Insights.fixedId`.
public struct FixedChoiceDTO: Codable, Equatable, Sendable {
    public var id: String
    public var merchant: String?
    public var currency: String
    /// "yes" (fixed) or "no".
    public var choice: String
    public var updated_at: Int64
    public var deleted: Int?
    public var space_id: String?
    public init(id: String, merchant: String?, currency: String, choice: String, updated_at: Int64, deleted: Int? = 0, space_id: String? = nil) {
        self.id = id; self.merchant = merchant; self.currency = currency; self.choice = choice
        self.updated_at = updated_at; self.deleted = deleted; self.space_id = space_id
    }
}

public struct SyncRecords: Codable, Equatable, Sendable {
    public var accounts: [AccountDTO]
    public var categories: [CategoryDTO]
    public var transactions: [TransactionDTO]
    public var reminders: [ReminderDTO]
    public var budgets: [BudgetDTO]
    public var pots: [PotDTO]
    public var plan_lines: [PlanLineDTO]
    public var yearly_expenses: [YearlyExpenseDTO]
    public var fixed_choices: [FixedChoiceDTO]
    public init(accounts: [AccountDTO] = [], categories: [CategoryDTO] = [], transactions: [TransactionDTO] = [],
                reminders: [ReminderDTO] = [], budgets: [BudgetDTO] = [], pots: [PotDTO] = [],
                plan_lines: [PlanLineDTO] = [], yearly_expenses: [YearlyExpenseDTO] = [], fixed_choices: [FixedChoiceDTO] = []) {
        self.accounts = accounts; self.categories = categories; self.transactions = transactions
        self.reminders = reminders; self.budgets = budgets; self.pots = pots
        self.plan_lines = plan_lines; self.yearly_expenses = yearly_expenses; self.fixed_choices = fixed_choices
    }
    /// Older servers send only the first three lists.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        accounts = try c.decodeIfPresent([AccountDTO].self, forKey: .accounts) ?? []
        categories = try c.decodeIfPresent([CategoryDTO].self, forKey: .categories) ?? []
        transactions = try c.decodeIfPresent([TransactionDTO].self, forKey: .transactions) ?? []
        reminders = try c.decodeIfPresent([ReminderDTO].self, forKey: .reminders) ?? []
        budgets = try c.decodeIfPresent([BudgetDTO].self, forKey: .budgets) ?? []
        pots = try c.decodeIfPresent([PotDTO].self, forKey: .pots) ?? []
        plan_lines = try c.decodeIfPresent([PlanLineDTO].self, forKey: .plan_lines) ?? []
        yearly_expenses = try c.decodeIfPresent([YearlyExpenseDTO].self, forKey: .yearly_expenses) ?? []
        fixed_choices = try c.decodeIfPresent([FixedChoiceDTO].self, forKey: .fixed_choices) ?? []
    }
    public var isEmpty: Bool {
        accounts.isEmpty && categories.isEmpty && transactions.isEmpty && reminders.isEmpty && budgets.isEmpty && pots.isEmpty
            && plan_lines.isEmpty && yearly_expenses.isEmpty && fixed_choices.isEmpty
    }
}

public struct PullResponse: Codable, Sendable {
    public var seq: Int64
    public var more: Bool
    public var records: SyncRecords
    /// The person's spaces, with members (docs/design/people-and-spaces.md).
    public var spaces: [SpaceInfo]?
}

public struct PushRequest: Codable, Sendable {
    public var changes: SyncRecords
    /// Save what is valid and report the rest, instead of refusing the whole push
    /// (docs/adr/0008-partial-push.md). Moves leave it out: they must succeed or fail whole.
    public var partial: Bool?
    public init(changes: SyncRecords, partial: Bool? = nil) { self.changes = changes; self.partial = partial }
}

public struct PushResponse: Codable, Sendable {
    public var seq: Int64
    public var records: SyncRecords
    /// Only with `partial`; older servers never send it.
    public var rejected: [RejectedChange]?
}

public struct LinkResponse: Codable, Sendable {
    public var deviceId: String
    public var token: String
}

public enum ISODate {
    nonisolated(unsafe) static let withFraction: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
    nonisolated(unsafe) static let plain = ISO8601DateFormatter()

    public static func string(_ date: Date) -> String { withFraction.string(from: date) }
    /// Every screen reads every movement's date: the two shapes harina writes ("…T12:00:00.000Z" and
    /// "…T12:00:00Z") are read by hand, many times faster than ISO8601DateFormatter; others go to it.
    public static func date(_ text: String) -> Date? {
        utc(text) ?? withFraction.date(from: text) ?? plain.date(from: text)
    }

    static func utc(_ text: String) -> Date? {
        var u = text.utf8.makeIterator()
        var b = [UInt8](); b.reserveCapacity(24)
        while let c = u.next() { b.append(c); if b.count > 24 { return nil } }
        guard b.count == 20 || b.count == 24, b[b.count - 1] == UInt8(ascii: "Z"), b[4] == UInt8(ascii: "-"),
              b[7] == UInt8(ascii: "-"), b[10] == UInt8(ascii: "T"), b[13] == UInt8(ascii: ":"), b[16] == UInt8(ascii: ":"),
              b.count == 20 || b[19] == UInt8(ascii: ".") else { return nil }
        func num(_ from: Int, _ to: Int) -> Int? {
            var n = 0
            for i in from..<to {
                let d = Int(b[i]) - 48
                guard d >= 0 && d <= 9 else { return nil }
                n = n * 10 + d
            }
            return n
        }
        guard let y = num(0, 4), let mo = num(5, 7), let d = num(8, 10), let h = num(11, 13), let mi = num(14, 16), let s = num(17, 19),
              (1...12).contains(mo), (1...31).contains(d), h < 24, mi < 60, s < 60 else { return nil }
        let ms = b.count == 24 ? num(20, 23) : 0
        guard let ms else { return nil }
        // Days since 1970-01-01 of a proleptic Gregorian date (H. Hinnant's days_from_civil).
        let yy = mo <= 2 ? y - 1 : y
        let era = (yy >= 0 ? yy : yy - 399) / 400
        let yoe = yy - era * 400
        let doy = (153 * (mo + (mo > 2 ? -3 : 9)) + 2) / 5 + d - 1
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
        let days = era * 146_097 + doe - 719_468
        let millis = ((days * 24 + h) * 60 + mi) * 60_000 + s * 1000 + ms
        return Date(timeIntervalSince1970: Double(millis) / 1000)
    }

    /// The calendar day where the person is ("2026-11-20"), for goal dates. Not the UTC day: a date
    /// picked in the evening in Costa Rica is already the next day in UTC.
    public static func day(_ date: Date, calendar: Calendar = .current) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }

    /// Noon of a "yyyy-MM-dd" day in the calendar's time zone, so no time zone moves it to another day.
    public static func day(from text: String, calendar: Calendar = .current) -> Date? {
        let parts = text.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        return calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2], hour: 12))
    }
}

/// A space as the server lists it, with its members' names (docs/design/people-and-spaces.md).
public struct SpaceInfo: Codable, Equatable, Sendable, Identifiable {
    public struct Member: Codable, Equatable, Sendable, Identifiable {
        public var id: String
        public var name: String?
        public var role: String
        public var me: Bool
        /// The member's personal space, an opaque id: «Tarjeta de Ana» (docs/adr/0009-money-across-spaces.md).
        public var personal: String?
        public init(id: String, name: String?, role: String, me: Bool, personal: String? = nil) {
            self.id = id; self.name = name; self.role = role; self.me = me; self.personal = personal
        }
    }
    public var id: String
    public var kind: String
    public var name: String?
    public var role: String
    public var members: [Member]
    public var isPersonal: Bool { kind == "personal" }
}

