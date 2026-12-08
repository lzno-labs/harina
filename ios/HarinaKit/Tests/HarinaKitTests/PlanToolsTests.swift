// SPDX-License-Identifier: MPL-2.0
import XCTest
@testable import HarinaKit

/// Same cases as tests/plan-accounts.test.js on the web (docs/design/plan-accounts-debts.md).
final class PlanToolsTests: XCTestCase {
    var utc: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "UTC")!
        return c
    }()

    func at(_ day: String) -> Date { ISODate.date("\(day)T12:00:00Z")! }

    func tx(_ id: String, _ kind: String = "expense", amount: Int64, cat: String? = nil, cur: String = "CRC",
            at: String = "2026-12-10T12:00:00Z", account: String? = nil) -> TransactionDTO {
        TransactionDTO(id: id, kind: kind, amount_minor: amount, currency: cur, category_id: cat, account_id: account,
                       source: "manual", occurred_at: at, updated_at: 1)
    }

    func line(_ id: String, _ kind: String, _ amount: Int64, cur: String = "CRC", month: String = "2026-12", priority: Int? = nil,
              cats: [String] = [], done: Bool = false) -> PlanLineDTO {
        PlanLineDTO(id: id, month: month, kind: kind, name: id, amount_minor: amount, currency: cur, priority: priority,
                    category_ids: cats, done: done, updated_at: 1)
    }

    func yearly(_ month: Int, paid: Int? = nil, amount: Int64 = 1, cur: String = "CRC") -> YearlyExpenseDTO {
        YearlyExpenseDTO(id: "y", name: "y", amount_minor: amount, currency: cur, month_of_year: month, paid_year: paid, updated_at: 1)
    }

    func testPlan() {
        let lines = [
            line("i", "income", 1_000_000),
            line("s", "expense", 300_000, priority: 1, cats: ["sup"]),
            line("c", "expense", 400_000, priority: 1, done: true),
            line("f", "expense", 100_000, priority: 3, cats: ["fun"]),
            line("old", "expense", 999, month: "2026-11"),
            line("u", "expense", 5000, cur: "USD", priority: 2),
        ]
        let ys = [yearly(1, amount: 120_000), yearly(1, amount: 2400, cur: "USD")]
        let txs = [
            tx("1", amount: 250_000, cat: "sup"), tx("2", amount: 150_000, cat: "fun"), tx("3", amount: 70000, cat: "other"),
            tx("4", amount: 30000), tx("5", "income", amount: 1_100_000), tx("6", amount: 1, cat: "sup", at: "2026-11-30T12:00:00Z"),
            tx("7", "saving", amount: 50000),
        ]
        let st = PlanTools.plan(lines, yearly: ys, txs, month: "2026-12", now: at("2026-12-15"), calendar: utc)
        let crc = st.byCurrency.first { $0.currency == "CRC" }!
        XCTAssertEqual(crc.plannedIncome, 1_000_000)
        XCTAssertEqual(crc.plannedExpense, 800_000)
        XCTAssertEqual(crc.setAside, 10000)
        XCTAssertEqual(crc.plannedClose, 190_000)
        XCTAssertEqual(crc.actualIncome, 1_100_000)
        XCTAssertEqual(crc.actualSpent, 500_000, "savings are not spending")
        XCTAssertEqual(crc.actualClose, 600_000)
        XCTAssertEqual(crc.unplanned, 100_000)
        XCTAssertEqual(crc.byPriority[1], PlanTools.Priority(planned: 700_000, done: 1, lines: 2))
        XCTAssertEqual(st.actual["s"], .some(250_000))
        XCTAssertEqual(st.actual["f"], .some(150_000))
        XCTAssertEqual(st.actual["c"], .some(nil))
        XCTAssertEqual(st.actual["i"], .some(nil))
        XCTAssertFalse(st.actual.keys.contains("old"))
        // Same cases as tests/plan-accounts.test.js (docs/design/ux-journeys.md).
        XCTAssertEqual(crc.expectedIncome, 1_100_000)
        XCTAssertEqual(crc.expectedExpense, 850_000)
        XCTAssertEqual(crc.estimatedClose, 140_000)
        XCTAssertEqual(crc.level, .watch)
        XCTAssertEqual(st.byCurrency.first { $0.currency == "USD" }?.plannedClose, -5200)
        XCTAssertEqual(st.byCurrency.first { $0.currency == "USD" }?.level, .over)
        let ok = PlanTools.plan([line("i", "income", 800_000), line("s", "expense", 300_000, cats: ["sup"])], yearly: [], txs, month: "2026-12", now: at("2026-12-15"), calendar: utc)
        XCTAssertEqual(ok.byCurrency[0].estimatedClose, 550_000)
        XCTAssertEqual(ok.byCurrency[0].level, .ok)
        XCTAssertEqual(PlanTools.plan([], yearly: [], txs, month: "2026-12", now: at("2026-12-15"), calendar: utc).byCurrency[0].level, PlanTools.PlanLevel.none)
        // Plan lines are the envelopes.
        XCTAssertEqual(st.lineStatus["s"]?.level, .warn)
        XCTAssertEqual(st.lineStatus["f"]?.left, -50000)
        XCTAssertEqual(st.lineStatus["f"]?.level, .over)
        XCTAssertNil(st.lineStatus["c"])
        XCTAssertFalse(st.closed)
        // Once the month ended it closes at what happened.
        let done = PlanTools.plan(lines, yearly: ys, txs, month: "2026-12", now: at("2027-01-05"), calendar: utc)
        let crcDone = done.byCurrency.first { $0.currency == "CRC" }!
        XCTAssertTrue(done.closed)
        XCTAssertEqual(crcDone.expectedIncome, 1_100_000)
        XCTAssertEqual(crcDone.expectedExpense, 800_000)
        XCTAssertEqual(crcDone.estimatedClose, 190_000)
        XCTAssertEqual(crcDone.level, .ok)
        XCTAssertEqual(PlanTools.yearlySetAside([yearly(1, amount: 70_166_400)]), ["CRC": 5_847_200])
    }

    func testCopy() {
        var n = 0
        let copy = PlanTools.copy([line("a", "expense", 1, month: "2026-11", cats: ["x"], done: true), line("b", "expense", 1, month: "2026-10")],
                                  to: "2026-12", now: 7) { n += 1; return "n\(n)" }
        XCTAssertEqual(copy.map(\.id), ["n1"])
        XCTAssertEqual(copy[0].month, "2026-12")
        XCTAssertFalse(copy[0].isDone)
        XCTAssertEqual(copy[0].categoryIds, ["x"])
        XCTAssertEqual(PlanTools.copy([line("a", "expense", 1, month: "2026-12")], to: "2027-01", now: 7) { "z" }.first?.month, "2027-01")
        let adjusted = PlanTools.copy([line("a", "expense", 100, month: "2026-11"), line("b", "expense", 100, month: "2026-11"),
                                       line("i", "income", 100, month: "2026-11")],
                                      to: "2026-12", now: 7, actual: ["a": 150, "b": 40, "i": 300]) { "z" }
        XCTAssertEqual(adjusted.map(\.amount_minor), [150, 100, 100])
        XCTAssertEqual(PlanTools.shiftMonth("2026-01", -1), "2025-12")
        XCTAssertEqual(PlanTools.shiftMonth("2026-12", 25), "2029-01")
    }

    func testYearly() {
        XCTAssertEqual(PlanTools.yearly(yearly(12), now: at("2026-10-15"), calendar: utc), .init(due: "2026-12-01", days: 47, status: .soon))
        XCTAssertEqual(PlanTools.yearly(yearly(12), now: at("2026-06-15"), calendar: utc).status, .upcoming)
        XCTAssertEqual(PlanTools.yearly(yearly(12), now: at("2026-12-10"), calendar: utc).status, .this_month)
        XCTAssertEqual(PlanTools.yearly(yearly(12, paid: 2026), now: at("2026-12-10"), calendar: utc).status, .paid)
        XCTAssertEqual(PlanTools.yearly(yearly(1, paid: 2026), now: at("2026-12-10"), calendar: utc), .init(due: "2027-01-01", days: 22, status: .soon))
        XCTAssertEqual(PlanTools.yearly(yearly(11), now: at("2026-12-10"), calendar: utc), .init(due: "2026-11-01", days: -39, status: .late))
        XCTAssertEqual(PlanTools.yearly(yearly(12), now: at("2027-01-10"), calendar: utc).status, .late, "late across the year end")
        XCTAssertEqual(PlanTools.yearly(yearly(12, paid: 2026), now: at("2027-01-10"), calendar: utc).status, .upcoming)
        XCTAssertEqual(PlanTools.yearly(yearly(6), now: at("2026-12-10"), calendar: utc), .init(due: "2027-06-01", days: 173, status: .upcoming))
    }

    func testCardCycle() {
        let mc = AccountDTO(id: "mc", name: "MC", updated_at: 1, balances: ["CRC": 6_532_065, "USD": 281_006], balance_on: "2026-12-03",
                            closing_day: 3, due_day: 18)
        let txs = [
            tx("1", amount: 1000, at: "2026-12-03T10:00:00Z", account: "mc"), tx("2", amount: 2000, at: "2026-12-04T10:00:00Z", account: "mc"),
            tx("3", amount: 300, cur: "USD", at: "2026-12-09T10:00:00Z", account: "mc"), tx("4", amount: 9999, at: "2026-12-05T10:00:00Z", account: "other"),
        ]
        let c = PlanTools.cardCycle(mc, txs, now: at("2026-12-10"), calendar: utc)
        XCTAssertEqual(c, PlanTools.CardCycle(lastClosing: "2026-12-03", nextClosing: "2027-01-03", due: "2026-12-18", days: 8, status: .upcoming,
                                spent: ["CRC": 2000, "USD": 300], closed: ["CRC": 1000], statement: ["CRC": 6_532_065, "USD": 281_006]))
        XCTAssertEqual(PlanTools.cardCycle(mc, txs, now: at("2026-12-16"), calendar: utc)?.status, .soon)
        XCTAssertEqual(PlanTools.cardCycle(mc, txs, now: at("2026-12-18"), calendar: utc)?.status, .today)
        let after = PlanTools.cardCycle(mc, txs, now: at("2026-12-20"), calendar: utc)
        XCTAssertEqual(after?.due, "2027-01-18")
        XCTAssertNil(after?.statement)
        XCTAssertEqual(PlanTools.cardCycle(mc, txs, now: at("2026-12-02"), calendar: utc)?.lastClosing, "2026-11-03")
        let late = PlanTools.cardCycle(AccountDTO(id: "z", name: "Z", updated_at: 1, closing_day: 31, due_day: 10), [], now: at("2027-02-15"), calendar: utc)
        XCTAssertEqual([late?.lastClosing, late?.due], ["2027-01-31", "2027-03-10"])
        XCTAssertNil(PlanTools.cardCycle(AccountDTO(id: "n", name: "N", updated_at: 1), [], now: at("2026-12-10"), calendar: utc))
    }

    func testLoan() {
        let casa = AccountDTO(id: "casa", name: "Casa", updated_at: 1, currency: "CRC", balances: ["CRC": 1_200_000], balance_on: "2026-12-01",
                              rate_bp: 1200, payment_minor: 110_000)
        let p = PlanTools.loan(casa, extra: 0)!
        XCTAssertEqual(p.months, 12)
        XCTAssertEqual(p.payoff, "2027-12")
        XCTAssertTrue((p.interest ?? 0) > 0 && (p.interest ?? 0) < 100_000)
        let extra = PlanTools.loan(casa, extra: 50000)!
        XCTAssertLessThan(extra.months!, p.months!)
        XCTAssertEqual(extra.savedMonths, p.months! - extra.months!)
        XCTAssertGreaterThan(extra.savedInterest!, 0)
        XCTAssertLessThanOrEqual(PlanTools.loan(casa, extra: 0, lump: 600_000)!.months!, 6)
        var short = casa
        short.payment_minor = 10000
        XCTAssertEqual(PlanTools.loan(short)?.never, true)
        XCTAssertNil(PlanTools.loan(short)?.months)
        XCTAssertNil(PlanTools.loan(AccountDTO(id: "x", name: "X", updated_at: 1, currency: "CRC", payment_minor: 1)))
        let owner = AccountDTO(id: "o", name: "O", updated_at: 1, currency: "CRC", balances: ["CRC": 3_606_000_000], balance_on: "2026-12-01",
                               rate_bp: 814, payment_minor: 25_000_000)
        XCTAssertGreaterThan(PlanTools.loan(owner, extra: 0)!.months!, 300)
        XCTAssertGreaterThan(PlanTools.loan(owner, extra: 10_000_000)!.savedInterest!, 1_000_000_000)
    }

    /// The 2.3 account fields go out as null when empty, so this app can clear them; older fields stay as before.
    func testAccountWireFormat() throws {
        let json = try JSONSerialization.jsonObject(with: JSONEncoder().encode(AccountDTO(id: "a", name: "A", updated_at: 1))) as! [String: Any]
        XCTAssertTrue(json["balances"] is NSNull)
        XCTAssertTrue(json["kind"] is NSNull)
        XCTAssertNil(json["card"])
        let a = AccountDTO(id: "a", name: "A", updated_at: 1, balances: ["USD": 5, "CRC": 7, "EUR": 0])
        XCTAssertEqual(a.balances, #"{"CRC":7,"USD":5}"#)
        let back = try JSONDecoder().decode(AccountDTO.self, from: Data(#"{"id":"a","name":"A","updated_at":1,"balances":"{\"CRC\":9}"}"#.utf8))
        XCTAssertEqual(back.balanceMap, ["CRC": 9])
        let old = try JSONDecoder().decode(SyncRecords.self, from: Data(#"{"accounts":[]}"#.utf8))
        XCTAssertTrue(old.plan_lines.isEmpty && old.yearly_expenses.isEmpty)
    }

    // docs/design/fixed-charge-confirmation.md: same ids as tests/fixed-choices.test.js.
    func testFixedChoicesMatchTheWeb() throws {
        XCTAssertEqual(Insights.fixedId("eco carwash|CRC"), "eco-carwash_CRC")
        let long = Insights.fixedId(Array(repeating: "a", count: 50).joined(separator: " ") + "|USD")
        XCTAssertTrue(long.count <= 64 && long.hasSuffix("_USD"))
        let now = Date()
        func charge(_ id: String, _ merchant: String, _ amount: Int64, _ daysAgo: Double) -> TransactionDTO {
            TransactionDTO(id: id, kind: "expense", amount_minor: amount, currency: "CRC", merchant: merchant, source: "manual",
                           occurred_at: ISODate.string(now.addingTimeInterval(-daysAgo * 86_400)), updated_at: 1)
        }
        let txs = [charge("a", "Netflix", 5490, 61), charge("b", "Netflix", 5490, 31), charge("c", "Netflix", 5490, 1),
                   charge("d", "Eco Carwash", 7700, 40), charge("e", "Eco Carwash", 7700, 10)]
        let rec = Insights.recurring(txs, now: now)
        XCTAssertEqual(rec.count, 2)
        let out = Insights.withChoices(rec, [
            FixedChoiceDTO(id: "netflix_CRC", merchant: "Netflix", currency: "CRC", choice: "yes", updated_at: 1),
            FixedChoiceDTO(id: "eco-carwash_CRC", merchant: "Eco Carwash", currency: "CRC", choice: "no", updated_at: 1, deleted: 1),
        ])
        XCTAssertEqual(out.first { $0.merchant == "Netflix" }?.choice, "yes")
        XCTAssertNil(out.first { $0.merchant == "Eco Carwash" }?.choice)
        let old = try JSONDecoder().decode(SyncRecords.self, from: Data(#"{"accounts":[]}"#.utf8))
        XCTAssertTrue(old.fixed_choices.isEmpty)
    }
}
