// SPDX-License-Identifier: MPL-2.0
import XCTest
@testable import HarinaKit

/// Same cases as tests/insights.test.js on the web (docs/adr/0009-money-across-spaces.md).
final class CrossSpaceTests: XCTestCase {
    var utc: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "UTC")!
        return c
    }()
    let members = [SpaceInfo.Member(id: "u-ana", name: "Ana", role: "owner", me: false, personal: "p-ana"),
                   SpaceInfo.Member(id: "u-luis", name: "Luis", role: "member", me: true, personal: "p-luis")]

    func casa(_ id: String, kind: String = "expense", amount: Int64 = 1000, by: String = "u-ana", account: String? = nil,
              accountSpace: String? = nil, at: String = "2026-12-05T12:00:00Z", merchant: String? = nil) -> TransactionDTO {
        var t = TransactionDTO(id: id, kind: kind, amount_minor: amount, currency: "CRC", account_id: account, merchant: merchant,
                               source: "manual", occurred_at: at, updated_at: 1, space_id: "casa", created_by: by, account_space_id: accountSpace)
        t.space_id = "casa"
        return t
    }

    func testPaidBy() {
        XCTAssertEqual(CrossSpace.paidBy(casa("a", account: "visa", accountSpace: "p-luis"), members: members), "u-luis")
        XCTAssertEqual(CrossSpace.paidBy(casa("b"), members: members), "u-ana")
        XCTAssertNil(CrossSpace.paidBy(casa("c", account: "cuenta-casa"), members: members))
    }

    func testAporteLineInThePersonalPlan() {
        let lines = [
            PlanLineDTO(id: "l1", month: "2026-12", kind: "income", name: "Aporte Luis", amount_minor: 5000, currency: "CRC", updated_at: 1, member_id: "u-luis"),
            PlanLineDTO(id: "l2", month: "2026-12", kind: "income", name: "Aporte Ana", amount_minor: 7000, currency: "CRC", updated_at: 1, member_id: "u-ana"),
            PlanLineDTO(id: "l3", month: "2026-11", kind: "income", name: "Aporte Luis", amount_minor: 9999, currency: "CRC", updated_at: 1, member_id: "u-luis"),
        ]
        let txs = [
            casa("a", amount: 1500, account: "visa", accountSpace: "p-luis"),
            casa("b", kind: "saving", amount: 500, by: "u-luis"),
            casa("c", amount: 4000),
            casa("d", by: "u-luis", at: "2026-11-30T12:00:00Z"),
        ]
        let shared = CrossSpace.Shared(id: "casa", name: "Casa", members: members, lines: lines, txs: txs)
        let derived = CrossSpace.aporteLines([shared], me: "u-luis", month: "2026-12", name: { "Aporte a \($0)" }, calendar: utc)
        XCTAssertEqual(derived.count, 1)
        XCTAssertEqual(derived[0].amount, 5000)
        XCTAssertEqual(derived[0].actual, 2000)
        XCTAssertEqual(derived[0].sourceIds, ["l1"])
        XCTAssertEqual(derived[0].name, "Aporte a Casa")
        XCTAssertEqual(CrossSpace.contributions(lines, txs, members: members, month: "2026-12", calendar: utc).map { [$0.member, String($0.paid)] },
                       [["u-luis", "2000"], ["u-ana", "4000"]])
        let salary = PlanLineDTO(id: "sal", month: "2026-12", kind: "income", name: "Salario", amount_minor: 10000, currency: "CRC", updated_at: 1)
        let st = PlanTools.plan([salary], yearly: [], [], month: "2026-12", now: ISODate.date("2026-12-10T12:00:00Z")!, calendar: utc, extra: derived)
        XCTAssertEqual(st.byCurrency[0].estimatedClose, 5000)
        XCTAssertEqual(st.byCurrency[0].actualSpent, 2000)
        XCTAssertEqual(st.actual[derived[0].id] ?? nil, 2000)
    }

    func testMovementSpace() {
        let shared: (String) -> Bool = { $0 == "casa" }
        XCTAssertEqual(CrossSpace.movementSpace(pot: "casa", account: "", category: "", current: "", isShared: shared), "casa")
        XCTAssertEqual(CrossSpace.movementSpace(pot: "", category: "casa", current: "", isShared: shared), "")
        XCTAssertEqual(CrossSpace.movementSpace(account: "casa", category: "", current: "", isShared: shared), "casa")
        XCTAssertEqual(CrossSpace.movementSpace(account: "", category: "casa", current: "", isShared: shared), "casa")
        XCTAssertEqual(CrossSpace.movementSpace(account: "", current: "casa", isShared: shared), "")
        XCTAssertEqual(CrossSpace.movementSpace(current: "casa", isShared: shared), "casa")
    }

    func testKeyedBySpace() {
        var t = casa("1", at: "2026-12-03T10:00:00Z", merchant: "Súper")
        t.category_id = "groceries"
        XCTAssertEqual(CrossSpace.keyedBySpace([t]).first?.category_id, "casa:groceries")
    }
}
