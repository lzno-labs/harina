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

    /// `-HarinaDemoShared YES`: a personal space and a shared «Casa» with two members, months of history
    /// and movements paid with a personal card in Casa, like a real household (made-up data). Used by
    /// ios/scripts/hang-check.sh to find a main thread that never comes back.
    static var shared: Bool { on && AppSettings.defaults.bool(forKey: "HarinaDemoShared") }

    static func seed(_ container: ModelContainer) {
        if shared { return seedShared(container) }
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

    static func seedShared(_ container: ModelContainer) {
        let context = ModelContext(container)
        let cal = Calendar.current
        let now = Date()
        let personal = "demo-personal", casa = "demo-casa"
        let json = """
        [{"id":"\(personal)","kind":"personal","name":null,"role":"owner","members":[{"id":"u1","name":"Luis","role":"owner","me":true,"personal":"\(personal)"}]},
         {"id":"\(casa)","kind":"shared","name":"Casa","role":"owner","members":[{"id":"u1","name":"Luis","role":"owner","me":true,"personal":"\(personal)"},
          {"id":"u2","name":"Ana","role":"member","me":false,"personal":"demo-ana"}]}]
        """
        Spaces.list = (try? JSONDecoder().decode([SpaceInfo].self, from: Data(json.utf8))) ?? []
        for s in CategoryCatalog.all where s.on {
            context.insert(CategoryItem(CategoryDTO(id: s.id, key: s.key, updated_at: 0), dirty: false))
        }
        let mine = ["super": "Súper", "pets": "Mascotas", "health": "Salud", "house": "Casa", "subs": "Suscripciones",
                    "marchamo": "Marchamos", "care": "Cuidado personal", "utilities": "Servicios"]
        for (id, name) in mine {
            context.insert(CategoryItem(CategoryDTO(id: "demo-\(id)", name: name, updated_at: 0), dirty: false))
        }
        for key in ["groceries", "home"] {
            context.insert(CategoryItem(CategoryDTO(id: "default-\(key)", key: key, updated_at: 0, space_id: casa), dirty: false))
        }
        for (id, name) in [("demo-trips", "Viajes"), ("demo-casa-pets", "Mascotas")] {
            context.insert(CategoryItem(CategoryDTO(id: id, name: name, updated_at: 0, space_id: casa), dirty: false))
        }
        // Deleted categories leave tombstones, as after a cleanup.
        for key in ["food", "health", "transport", "entertainment", "other"] {
            context.insert(CategoryItem(CategoryDTO(id: "default-\(key)", key: key, updated_at: 1, deleted: 1, space_id: casa), dirty: false))
        }
        context.insert(AccountItem(AccountDTO(id: "demo-black", name: "Mastercard", card: "Mastercard", updated_at: 0, kind: "card",
                                              closing_day: 3, due_day: 18), dirty: false))
        context.insert(AccountItem(AccountDTO(id: "demo-amex", name: "Amex", card: "Amex", updated_at: 0, kind: "card",
                                              closing_day: 3, due_day: 18), dirty: false))
        context.insert(AccountItem(AccountDTO(id: "demo-debit", name: "Débito", card: "Débito", updated_at: 0, kind: "account"), dirty: false))
        context.insert(AccountItem(AccountDTO(id: "demo-loan", name: "Hipoteca", updated_at: 0, space_id: casa, kind: "loan", currency: "CRC",
                                              balances: ["CRC": 1_780_723_074], balance_on: ISODate.string(now).prefix(10).description,
                                              rate_bp: 814, payment_minor: 25_000_000, extra_minor: 100_000_000), dirty: false))
        let spending: [(String, String, Int64)] = [
            ("Minisuper Sol y Luna", "default-food", 2_100), ("Auto Mercado", "demo-super", 10_885), ("Walmart", "demo-super", 27_877),
            ("Uber", "default-transport", 2_946), ("Estacion Servicios", "default-transport", 32_253), ("Netflix", "demo-subs", 6_000),
            ("Farmacia Fischel", "demo-health", 28_841), ("Pets Market", "demo-pets", 2_920), ("Barberia", "demo-care", 12_000),
            ("Pizza Hut", "default-food", 10_000), ("Oxigen", "default-transport", 800), ("Libreria", "default-other", 12_580),
            ("YouTube Music", "demo-subs", 5_290), ("Ferreteria", "demo-house", 41_750), ("Mis Tradiciones", "default-food", 2_000),
        ]
        var n = 0
        for month in [-2, -1, 0] {
            guard let start = cal.date(byAdding: .month, value: month, to: cal.dateInterval(of: .month, for: now)!.start) else { continue }
            for round in 0..<4 {
                for (i, s) in spending.enumerated() {
                    guard let when = cal.date(byAdding: .hour, value: (round * 7 + i % 7) * 24 + i, to: start), when < now else { continue }
                    n += 1
                    let card = ["demo-black", "demo-amex", "demo-debit"][n % 3]
                    context.insert(Movement(TransactionDTO(id: "demo-s-\(n)", kind: "expense", amount_minor: s.2 * 100, currency: "CRC",
                                                           category_id: s.1, account_id: card, merchant: s.0, card: card,
                                                           source: n % 2 == 0 ? "apple_pay" : "manual", category_auto: n % 5 == 0 ? 1 : 0,
                                                           occurred_at: ISODate.string(when), updated_at: 0, space_id: personal), dirty: false))
                }
            }
        }
        // The trip, in Casa, paid with the personal card.
        for i in 0..<14 {
            guard let when = cal.date(byAdding: .day, value: -i * 2, to: now) else { continue }
            context.insert(Movement(TransactionDTO(id: "demo-trip-\(i)", kind: "expense", amount_minor: Int64(4_56 + i * 10_000), currency: "USD",
                                                   category_id: "demo-trips", account_id: "demo-black", merchant: ["Airbnb", "United", "Budget"][i % 3],
                                                   card: "5569", source: "manual", occurred_at: ISODate.string(when), updated_at: 0,
                                                   space_id: casa, created_by: "u1", account_space_id: personal), dirty: false))
        }
        let ym = MoneyTools.month(now)
        context.insert(PlanLineItem(PlanLineDTO(id: "demo-aporte-1", month: ym, kind: "income", name: "Aporte Luis", amount_minor: 50_000_000,
                                                currency: "CRC", updated_at: 0, space_id: casa, member_id: "u1"), dirty: false))
        context.insert(PlanLineItem(PlanLineDTO(id: "demo-aporte-2", month: ym, kind: "income", name: "Aporte Ana", amount_minor: 50_000_000,
                                                currency: "CRC", updated_at: 0, space_id: casa, member_id: "u2"), dirty: false))
        context.insert(PlanLineItem(PlanLineDTO(id: "demo-plan-super", month: ym, kind: "expense", name: "Súper", amount_minor: 18_000_000,
                                                currency: "CRC", priority: 1, category_ids: ["demo-super"], updated_at: 0), dirty: false))
        // The Apple Pay payment waiting in «Por revisar», with the category the model suggested.
        let pending = Movement(TransactionDTO(id: "demo-review", kind: "expense", amount_minor: 100_000, currency: "CRC",
                                              account_id: "demo-black", merchant: "Cafeteria Baruch", card: "Mastercard", source: "apple_pay",
                                              occurred_at: ISODate.string(now.addingTimeInterval(-600)), updated_at: 0, space_id: personal), dirty: false)
        pending.suggestedCategoryId = Spaces.uid("", "default-food")
        context.insert(pending)
        try? context.save()
        // Like a sync or a tap: one saved change a second, so the check sees what each save costs.
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(4))
            let main = container.mainContext
            for i in 0..<12 {
                if let m = try? main.fetch(FetchDescriptor<Movement>(predicate: #Predicate { $0.id == "demo-s-1" })).first {
                    m.note = "\(i)"
                    m.touch()
                    try? main.save()
                }
                try? await Task.sleep(for: .seconds(1))
            }
        }
    }
}

