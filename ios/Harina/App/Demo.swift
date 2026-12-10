// SPDX-License-Identifier: MPL-2.0
import Foundation
import HarinaKit
import SwiftData

/// Sample data for the App Store screenshots (`.github/workflows/screenshots.yml`). Only with the launch
/// argument `-HarinaDemo YES`: the store lives in memory, nothing is saved or synced, and the person's
/// own data is never opened. Names and amounts are made up.
enum Demo {
    static var on: Bool { AppSettings.defaults.bool(forKey: "HarinaDemo") }
    /// The tab to open, from `-HarinaTab N`.
    static var tab: Int { on ? AppSettings.defaults.integer(forKey: "HarinaTab") : 0 }

    static func seed(_ container: ModelContainer) {
        let context = ModelContext(container)
        let cal = Calendar.current
        let now = Date()
        let crc: (Int64) -> Int64 = { $0 * 100 }
        for s in CategoryCatalog.all where s.on || ["coffee", "subscriptions", "salary"].contains(s.key) {
            context.insert(CategoryItem(CategoryDTO(id: s.id, key: s.key, updated_at: 0), dirty: false))
        }
        context.insert(AccountItem(AccountDTO(id: "demo-card", name: "Visa", card: "Visa", updated_at: 0, kind: "card",
                                              closing_day: 18, due_day: 3), dirty: false))
        // This month and last month, so the pace and the comparison have something to say.
        let spending: [(day: Int, merchant: String, category: String, amount: Int64, applePay: Bool)] = [
            (1, "Automercado", "groceries", 48_350, true), (2, "Café Britt", "coffee", 3_900, true),
            (3, "Uber", "transport", 4_200, true), (4, "Farmacia Fischel", "health", 12_800, true),
            (5, "Soda La Esquina", "food", 5_500, false), (6, "Netflix", "subscriptions", 5_500, false),
            (7, "Gasolinera", "transport", 25_000, true), (8, "Cine", "entertainment", 9_000, true),
            (9, "Feria", "groceries", 18_700, false), (10, "Restaurante", "food", 21_400, true),
            (11, "Panadería", "food", 2_650, true), (12, "Mascotas", "other", 14_900, true),
            (13, "Automercado", "groceries", 36_120, true), (14, "Café Britt", "coffee", 4_300, true),
        ]
        for month in [-1, 0] {
            guard let start = cal.date(byAdding: .month, value: month, to: cal.dateInterval(of: .month, for: now)!.start) else { continue }
            for (i, s) in spending.enumerated() {
                guard let day = cal.date(byAdding: .day, value: s.day - 1, to: start),
                      let when = cal.date(bySettingHour: 8 + i % 10, minute: (i * 7) % 60, second: 0, of: day), when <= now else { continue }
                let amount = month == 0 ? s.amount : s.amount * 11 / 10
                context.insert(Movement(TransactionDTO(id: "demo-\(month)-\(i)", kind: "expense", amount_minor: crc(amount), currency: "CRC",
                                                       category_id: "default-\(s.category)", account_id: s.applePay ? "demo-card" : nil,
                                                       merchant: s.merchant, card: s.applePay ? "Visa" : nil,
                                                       source: s.applePay ? "apple_pay" : "manual", occurred_at: ISODate.string(when),
                                                       updated_at: 0), dirty: false))
            }
            if let payday = cal.date(byAdding: .day, value: 0, to: start), payday <= now {
                context.insert(Movement(TransactionDTO(id: "demo-\(month)-salary", kind: "income", amount_minor: crc(1_150_000), currency: "CRC",
                                                       category_id: "default-salary", merchant: "Salario", source: "manual",
                                                       occurred_at: ISODate.string(payday), updated_at: 0), dirty: false))
            }
        }
        // One payment still waiting for its category, to show «Por revisar».
        context.insert(Movement(TransactionDTO(id: "demo-review", kind: "expense", amount_minor: crc(7_800), currency: "CRC",
                                               account_id: "demo-card", merchant: "Super Express", card: "Visa", source: "apple_pay",
                                               occurred_at: ISODate.string(now.addingTimeInterval(-3600)), updated_at: 0), dirty: false))
        let month = MoneyTools.month(now)
        let plan: [(String, String, Int64, Int?, [String])] = [
            ("income", "Salario", 1_150_000, nil, ["salary"]),
            ("expense", "Alquiler", 350_000, 1, ["home"]),
            ("expense", "Súper", 180_000, 1, ["groceries"]),
            ("expense", "Transporte", 60_000, 1, ["transport"]),
            ("expense", "Salud", 30_000, 2, ["health"]),
            ("expense", "Comer afuera", 50_000, 3, ["food", "coffee"]),
            ("expense", "Entretenimiento", 30_000, 3, ["entertainment", "subscriptions"]),
        ]
        for (i, p) in plan.enumerated() {
            context.insert(PlanLineItem(PlanLineDTO(id: "demo-plan-\(i)", month: month, kind: p.0, name: p.1, amount_minor: crc(p.2),
                                                    currency: "CRC", priority: p.3, category_ids: p.4.map { "default-\($0)" },
                                                    updated_at: 0), dirty: false))
        }
        context.insert(ReminderItem(ReminderDTO(id: "demo-internet", name: "Internet", amount_minor: crc(25_000), currency: "CRC",
                                                day_of_month: min(28, cal.component(.day, from: now) + 2), category_id: "default-home",
                                                updated_at: 0), dirty: false))
        try? context.save()
    }
}
