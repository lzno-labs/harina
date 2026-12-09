// SPDX-License-Identifier: MPL-2.0
import Foundation

/// Monthly plan, yearly expenses, card cycles and loans (docs/design/plan-accounts-debts.md).
/// Same rules and test cases as `public/insights.js` on the web.
public enum PlanTools {
    // MARK: dates as the web counts them: local days, "YYYY-MM-DD"

    static func ymd(_ d: Date, _ cal: Calendar) -> String {
        let c = cal.dateComponents([.year, .month, .day], from: d)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }

    /// Day `day` of a month (month may be out of 1...12 and wraps), or its last day when shorter.
    static func clampDay(_ year: Int, _ month: Int, _ day: Int, _ cal: Calendar) -> Date {
        let first = cal.date(from: DateComponents(year: year, month: month, day: 1))!
        let days = cal.range(of: .day, in: .month, for: first)?.count ?? 28
        return cal.date(byAdding: .day, value: min(day, days) - 1, to: first)!
    }

    static func days(_ from: Date, _ to: Date, _ cal: Calendar) -> Int {
        cal.dateComponents([.day], from: cal.startOfDay(for: from), to: cal.startOfDay(for: to)).day ?? 0
    }

    /// "YYYY-MM" moved by `n` months.
    public static func shiftMonth(_ ym: String, _ n: Int) -> String {
        let p = ym.split(separator: "-").compactMap { Int($0) }
        guard p.count == 2 else { return ym }
        let total = p[0] * 12 + (p[1] - 1) + n
        let y = Int((Double(total) / 12).rounded(.down))
        return String(format: "%04d-%02d", y, total - y * 12 + 1)
    }

    // MARK: yearly expenses

    /// Set-aside per month: each amount divided by 12, per currency.
    public static func yearlySetAside(_ items: [YearlyExpenseDTO]) -> [String: Int64] {
        var sum: [String: Int64] = [:]
        for y in items where (y.deleted ?? 0) == 0 { sum[y.currency, default: 0] += y.amount_minor }
        return sum.mapValues { Int64((Double($0) / 12).rounded()) }
    }

    public enum YearlyStatus: String, Sendable { case paid, this_month, late, soon, upcoming }

    public struct YearlyState: Equatable, Sendable {
        /// First day of the due month, "YYYY-MM-DD".
        public var due: String
        public var days: Int
        public var status: YearlyStatus
    }

    /// Next due month and status. Unpaid, it is late during the month after its month; then it rolls
    /// to next year.
    public static func yearly(_ item: YearlyExpenseDTO, now: Date = Date(), calendar cal: Calendar = .current) -> YearlyState {
        let today = cal.startOfDay(for: now)
        let c = cal.dateComponents([.year, .month], from: today)
        let y = c.year ?? 0, m = c.month ?? 1
        let paidYear = item.paid_year ?? 0
        let prevMonth = m == 1 ? 12 : m - 1
        let prevYear = m == 1 ? y - 1 : y
        var dueYear: Int
        var status: YearlyStatus?
        if item.month_of_year == m {
            dueYear = y
            status = paidYear >= y ? .paid : .this_month
        } else if item.month_of_year == prevMonth && paidYear < prevYear {
            dueYear = prevYear
            status = .late
        } else {
            dueYear = item.month_of_year > m ? y : y + 1
            if paidYear >= dueYear { status = .paid }
        }
        let due = cal.date(from: DateComponents(year: dueYear, month: item.month_of_year, day: 1))!
        let d = days(today, due, cal)
        return YearlyState(due: ymd(due, cal), days: d, status: status ?? (d <= 60 ? .soon : .upcoming))
    }

    // MARK: monthly plan

    public struct Priority: Equatable, Sendable {
        public var planned: Int64 = 0
        public var done = 0
        public var lines = 0
    }

    public struct CurrencyPlan: Equatable, Sendable {
        public var currency: String
        public var plannedIncome: Int64
        public var plannedExpense: Int64
        public var setAside: Int64
        public var plannedClose: Int64
        public var actualIncome: Int64
        public var actualSpent: Int64
        public var actualClose: Int64
        public var unplanned: Int64
        /// The planned income, or what came in when that is more.
        public var expectedIncome: Int64 = 0
        /// Every expense line at its plan, or at what it already reached when that is more.
        public var expectedExpense: Int64 = 0
        /// The one close number the app shows (docs/design/ux-journeys.md).
        public var estimatedClose: Int64 = 0
        public var level: PlanLevel = .none
        public var byPriority: [Int: Priority]
    }

    /// Whether the month is on track with its plan: `none` without a plan, `over` when the estimated
    /// close is below zero, `watch` when it is below the planned close.
    public enum PlanLevel: String, Sendable { case none, ok, watch, over }

    public struct PlanState: Equatable, Sendable {
        public var byCurrency: [CurrencyPlan]
        /// Each line's actual; nil for a line without categories (checked off by hand).
        public var actual: [String: Int64?]
        /// Plan lines are the envelopes: each expense line with categories, warn at 80 %, over at 100 %.
        public var lineStatus: [String: MoneyTools.BudgetState] = [:]
        /// The month already ended, so it closes at what happened.
        public var closed = false
    }

    /// A month's plan against what happened, per currency. `extra`: derived lines with their own
    /// actual, like «Aporte a Casa» (CrossSpace.aporteLines).
    public static func plan(_ lines: [PlanLineDTO], yearly: [YearlyExpenseDTO], _ txs: [TransactionDTO], month: String,
                            now: Date = Date(), calendar cal: Calendar = .current, extra: [CrossSpace.DerivedLine] = []) -> PlanState {
        let closed = month < MoneyTools.month(now, calendar: cal)
        let derived = extra.filter { $0.month == month }
        let mine = lines.filter { ($0.deleted ?? 0) == 0 && $0.month == month } + derived.map(\.line)
        let derivedActual = Dictionary(derived.map { ($0.id, $0.actual) }, uniquingKeysWith: { a, _ in a })
        let inMonth = txs.filter { t in
            guard (t.deleted ?? 0) == 0, t.kind == "expense" || t.kind == "income", let d = ISODate.date(t.occurred_at) else { return false }
            return MoneyTools.month(d, calendar: cal) == month
        }
        let aside = yearlySetAside(yearly)
        let currencies = Set(mine.map(\.currency) + inMonth.map(\.currency) + Array(aside.keys))
        var actual: [String: Int64?] = [:]
        for l in mine {
            if let d = derivedActual[l.id] { actual[l.id] = d; continue }
            let ids = Set(l.categoryIds)
            actual[l.id] = ids.isEmpty ? .some(nil)
                : inMonth.filter { $0.kind == l.kind && $0.currency == l.currency && $0.category_id.map(ids.contains) == true }
                    .reduce(0) { $0 + $1.amount_minor }
        }
        let byCurrency = currencies.sorted().map { cur -> CurrencyPlan in
            let ls = mine.filter { $0.currency == cur }
            let income = ls.filter { $0.kind == "income" }.reduce(Int64(0)) { $0 + $1.amount_minor }
            let expense = ls.filter { $0.kind == "expense" }.reduce(Int64(0)) { $0 + $1.amount_minor }
            let a = aside[cur] ?? 0
            let txc = inMonth.filter { $0.currency == cur }
            let actualIncome = txc.filter { $0.kind == "income" }.reduce(Int64(0)) { $0 + $1.amount_minor }
            // What the person paid in a shared space left their pocket too (docs/adr/0009-money-across-spaces.md).
            let actualSpent = txc.filter { $0.kind == "expense" }.reduce(Int64(0)) { $0 + $1.amount_minor }
                + derived.filter { $0.currency == cur }.reduce(Int64(0)) { $0 + $1.actual }
            let covered = Set(ls.filter { $0.kind == "expense" }.flatMap(\.categoryIds))
            let unplanned = txc.filter { $0.kind == "expense" && !($0.category_id.map(covered.contains) ?? false) }
                .reduce(Int64(0)) { $0 + $1.amount_minor }
            // Same rule as public/insights.js planStatus.
            let expectedIncome = closed ? actualIncome : max(income, actualIncome)
            let expectedExpense = ls.filter { $0.kind == "expense" }.reduce(Int64(0)) { acc, l in
                let reached = actual[l.id] ?? nil
                return acc + (closed ? reached ?? l.amount_minor : max(l.amount_minor, reached ?? 0))
            }
            let estimated = expectedIncome - expectedExpense - unplanned - a
            let level: PlanLevel = ls.isEmpty ? .none : estimated < 0 ? .over : estimated < income - expense - a ? .watch : .ok
            var byPriority: [Int: Priority] = [:]
            for l in ls where l.kind == "expense" {
                let p = l.priority ?? 4
                byPriority[p, default: Priority()].planned += l.amount_minor
                byPriority[p]!.lines += 1
                if l.isDone { byPriority[p]!.done += 1 }
            }
            return CurrencyPlan(currency: cur, plannedIncome: income, plannedExpense: expense, setAside: a,
                                plannedClose: income - expense - a, actualIncome: actualIncome, actualSpent: actualSpent,
                                actualClose: actualIncome - actualSpent, unplanned: unplanned,
                                expectedIncome: expectedIncome, expectedExpense: expectedExpense, estimatedClose: estimated, level: level,
                                byPriority: byPriority)
        }
        var lineStatus: [String: MoneyTools.BudgetState] = [:]
        for l in mine where l.kind == "expense" {
            guard let spent = actual[l.id] ?? nil else { continue }
            let ratio = l.amount_minor > 0 ? Double(spent) / Double(l.amount_minor) : spent > 0 ? 1 : 0
            lineStatus[l.id] = MoneyTools.BudgetState(spent: spent, left: l.amount_minor - spent, ratio: ratio,
                                                      level: ratio >= 1 ? .over : ratio >= 0.8 ? .warn : .ok)
        }
        return PlanState(byCurrency: byCurrency, actual: actual, lineStatus: lineStatus, closed: closed)
    }

    /// New lines for `month` with those of the month before, unchecked. With `actual` (the plan of the
    /// month before), an expense line that went over starts at what was really spent.
    public static func copy(_ lines: [PlanLineDTO], to month: String, now: Int64, actual: [String: Int64?]? = nil,
                            newId: () -> String) -> [PlanLineDTO] {
        let prev = shiftMonth(month, -1)
        return lines.filter { ($0.deleted ?? 0) == 0 && $0.month == prev }.map { l in
            var c = l
            if let actual, l.kind == "expense" { c.amount_minor = max(l.amount_minor, (actual[l.id] ?? nil) ?? 0) }
            c.id = newId(); c.month = month; c.done = 0; c.updated_at = now; c.deleted = 0
            return c
        }
    }

    // MARK: card cycle

    public enum DueStatus: String, Sendable { case today, soon, upcoming }

    public struct CardCycle: Equatable, Sendable {
        public var lastClosing: String
        public var nextClosing: String
        public var due: String
        public var days: Int
        public var status: DueStatus
        /// Spending since the last cut-off, per currency.
        public var spent: [String: Int64]
        /// What the cycle that just closed spent, per currency.
        public var closed: [String: Int64] = [:]
        /// The statement's balances when they are from on or after the last cut-off.
        public var statement: [String: Int64]?
    }

    public static func cardCycle(_ account: AccountDTO, _ txs: [TransactionDTO], now: Date = Date(), calendar cal: Calendar = .current) -> CardCycle? {
        guard let c = account.closing_day, let d = account.due_day, c > 0, d > 0 else { return nil }
        let today = cal.startOfDay(for: now)
        let parts = cal.dateComponents([.year, .month], from: today)
        let y = parts.year ?? 0, m = parts.month ?? 1
        let thisClosing = clampDay(y, m, c, cal)
        let last = today >= thisClosing ? thisClosing : clampDay(y, m - 1, c, cal)
        let lp = cal.dateComponents([.year, .month], from: last)
        let next = clampDay(lp.year ?? 0, (lp.month ?? 1) + 1, c, cal)
        func dueAfter(_ closing: Date) -> Date {
            let p = cal.dateComponents([.year, .month], from: closing)
            return clampDay(p.year ?? 0, (p.month ?? 1) + (d > c ? 0 : 1), d, cal)
        }
        var due = dueAfter(last)
        let open = due >= today
        if !open { due = dueAfter(next) }
        let left = days(today, due, cal)
        let lastParts = cal.dateComponents([.year, .month], from: last)
        let prev = clampDay(lastParts.year ?? 0, (lastParts.month ?? 1) - 1, c, cal)
        var spent: [String: Int64] = [:]
        var closed: [String: Int64] = [:]
        for t in txs where (t.deleted ?? 0) == 0 && t.kind == "expense" && t.account_id == account.id {
            guard let at = ISODate.date(t.occurred_at) else { continue }
            let day = cal.startOfDay(for: at)
            if day > last && day <= today { spent[t.currency, default: 0] += t.amount_minor }
            else if day > prev && day <= last { closed[t.currency, default: 0] += t.amount_minor }
        }
        let statement = open && (account.balance_on.map { $0 >= ymd(last, cal) } ?? false) ? account.balanceMap : nil
        return CardCycle(lastClosing: ymd(last, cal), nextClosing: ymd(next, cal), due: ymd(due, cal), days: left,
                         status: left == 0 ? .today : left <= 3 ? .soon : .upcoming, spent: spent, closed: closed, statement: statement)
    }

    // MARK: loans

    public static let maxLoanMonths = 600

    struct Run { var never: Bool; var months: Int; var interest: Int64 }

    static func amortize(_ balance: Int64, _ monthlyRate: Double, _ payment: Int64, lump: Int64 = 0) -> Run {
        var b = balance - lump
        var months = 0
        var interest: Int64 = 0
        while b > 0 {
            if months >= maxLoanMonths { return Run(never: true, months: months, interest: interest) }
            let i = Int64((Double(b) * monthlyRate).rounded())
            if payment <= i { return Run(never: true, months: months, interest: interest) }
            interest += i
            b = b + i - payment
            months += 1
        }
        return Run(never: false, months: months, interest: interest)
    }

    public struct LoanBase: Equatable, Sendable {
        public var months: Int
        public var payoff: String
        public var interest: Int64
    }

    public struct LoanProjection: Equatable, Sendable {
        public var balance: Int64
        public var currency: String
        /// Nil when the payment does not cover the interest (`never`).
        public var months: Int?
        /// "YYYY-MM".
        public var payoff: String?
        public var interest: Int64?
        public var never: Bool
        /// Without the extra and the one-time payment.
        public var base: LoanBase?
        public var savedMonths: Int?
        public var savedInterest: Int64?
    }

    /// Month by month: interest is balance times rate over 12; the payment plus the extra goes against
    /// it. Nil without balance or payment.
    public static func loan(_ a: AccountDTO, extra: Int64? = nil, lump: Int64 = 0, now: Date = Date(), calendar cal: Calendar = .current) -> LoanProjection? {
        guard let cur = a.currency, let balance = a.balanceMap[cur], balance > 0, let payment = a.payment_minor, payment > 0 else { return nil }
        let r = Double(a.rate_bp ?? 0) / 10000 / 12
        let base = amortize(balance, r, payment)
        let plan = amortize(balance, r, payment + (extra ?? a.extra_minor ?? 0), lump: lump)
        let start = a.balance_on.map { String($0.prefix(7)) } ?? MoneyTools.month(now, calendar: cal)
        return LoanProjection(
            balance: balance, currency: cur,
            months: plan.never ? nil : plan.months,
            payoff: plan.never ? nil : shiftMonth(start, plan.months),
            interest: plan.never ? nil : plan.interest,
            never: plan.never,
            base: base.never ? nil : LoanBase(months: base.months, payoff: shiftMonth(start, base.months), interest: base.interest),
            savedMonths: base.never || plan.never ? nil : base.months - plan.months,
            savedInterest: base.never || plan.never ? nil : base.interest - plan.interest)
    }
}
