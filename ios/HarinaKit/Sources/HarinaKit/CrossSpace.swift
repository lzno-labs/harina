// SPDX-License-Identifier: MPL-2.0
import Foundation

/// Money that crosses spaces (docs/adr/0009-money-across-spaces.md), the same rules as
/// public/insights.js: who paid a shared movement, each member's aporte, and the space a merchant
/// lives (docs/design/shared-by-category.md). Space ids here are the server's.
public enum CrossSpace {
    /// The member who paid a shared movement: the owner of the personal account it was charged to
    /// or, with no account, whoever added it. Paid with the space's own account: nobody.
    public static func paidBy(_ t: TransactionDTO, members: [SpaceInfo.Member]) -> String? {
        if let s = t.account_space_id, !s.isEmpty { return members.first { $0.personal == s }?.id }
        if t.account_id != nil { return nil }
        return t.created_by
    }

    /// What one member put into a shared space in a month, per currency: expenses and savings they paid.
    public static func paidIn(_ txs: [TransactionDTO], members: [SpaceInfo.Member], member: String, month: String,
                              calendar cal: Calendar = .current) -> [String: Int64] {
        var out: [String: Int64] = [:]
        for t in txs where (t.deleted ?? 0) == 0 && (t.kind == "expense" || t.kind == "saving") {
            guard let d = ISODate.date(t.occurred_at), MoneyTools.month(d, calendar: cal) == month, paidBy(t, members: members) == member else { continue }
            out[t.currency, default: 0] += t.amount_minor
        }
        return out
    }

    public struct Contribution: Equatable, Sendable {
        public var lineId: String
        public var member: String
        public var paid: Int64
    }

    /// The members' aporte lines of a shared space, with what each one really paid that month.
    public static func contributions(_ lines: [PlanLineDTO], _ txs: [TransactionDTO], members: [SpaceInfo.Member], month: String,
                                     calendar cal: Calendar = .current) -> [Contribution] {
        var paid: [String: [String: Int64]] = [:]
        return lines.filter { ($0.deleted ?? 0) == 0 && $0.month == month && $0.kind == "income" && !($0.member_id ?? "").isEmpty }.map { l in
            let m = l.member_id ?? ""
            if paid[m] == nil { paid[m] = paidIn(txs, members: members, member: m, month: month, calendar: cal) }
            return Contribution(lineId: l.id, member: m, paid: paid[m]?[l.currency] ?? 0)
        }
    }

    /// «Aporte a Casa» in a personal plan: the person's aporte lines of one shared space in one currency.
    public struct DerivedLine: Equatable, Sendable, Identifiable {
        public var id: String
        /// The shared space's server id.
        public var space: String
        public var sourceIds: [String]
        public var month: String
        public var name: String
        public var amount: Int64
        public var currency: String
        /// What was really paid.
        public var actual: Int64
        public var line: PlanLineDTO {
            PlanLineDTO(id: id, month: month, kind: "expense", name: name, amount_minor: amount, currency: currency, priority: 1, updated_at: 0)
        }
    }

    public struct Shared: Sendable {
        public var id: String
        public var name: String
        public var members: [SpaceInfo.Member]
        public var lines: [PlanLineDTO]
        public var txs: [TransactionDTO]
        public init(id: String, name: String, members: [SpaceInfo.Member], lines: [PlanLineDTO], txs: [TransactionDTO]) {
            self.id = id; self.name = name; self.members = members; self.lines = lines; self.txs = txs
        }
    }

    /// The derived aporte lines of a personal plan: one per shared space and currency where the person
    /// has an aporte line. `name` makes each line's name from the space's.
    public static func aporteLines(_ spaces: [Shared], me: String, month: String, name: (String) -> String = { $0 },
                                   calendar cal: Calendar = .current) -> [DerivedLine] {
        var out: [DerivedLine] = []
        for sp in spaces {
            let mine = sp.lines.filter { ($0.deleted ?? 0) == 0 && $0.month == month && $0.kind == "income" && $0.member_id == me }
            let paid = paidIn(sp.txs, members: sp.members, member: me, month: month, calendar: cal)
            for cur in Set(mine.map(\.currency)).sorted() {
                let of = mine.filter { $0.currency == cur }
                out.append(DerivedLine(id: "aporte-\(sp.id)-\(cur)", space: sp.id, sourceIds: of.map(\.id), month: month, name: name(sp.name),
                                       amount: of.reduce(0) { $0 + $1.amount_minor }, currency: cur, actual: paid[cur] ?? 0))
            }
        }
        return out
    }

    /// The space a movement lives in (docs/design/shared-by-category.md): the pot's, else a shared
    /// card's, else the category's, else the card's, else where it already is. Each value is a space
    /// id or nil; `isShared` says whether a space is shared. Same rule as public/insights.js.
    public static func movementSpace(pot: String? = nil, account: String? = nil, category: String? = nil, current: String,
                                     isShared: (String) -> Bool) -> String {
        if let pot { return pot }
        if let account, isShared(account) { return account }
        if let category { return category }
        return account ?? current
    }

    /// A category across spaces: "<space>:<id>", as the decision model keys it.
    public static func uid(_ space: String, _ id: String) -> String { "\(space):\(id)" }

    /// The movements with their category keyed by space, so the same id in two spaces is two categories.
    public static func keyedBySpace(_ txs: [TransactionDTO]) -> [TransactionDTO] {
        txs.map { t in
            guard let c = t.category_id else { return t }
            var k = t
            k.category_id = uid(t.space_id ?? "", c)
            return k
        }
    }
}
