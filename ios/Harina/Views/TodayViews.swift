// SPDX-License-Identifier: MPL-2.0
import HarinaKit
import SwiftData
import SwiftUI

// «Para hoy» and «Pagos» (docs/design/ux-journeys.md): everything paid outside Harina or charged by
// itself as one list, and the few things to do today in the summary.

private func saveAndSync(_ context: ModelContext) {
    try? context.save()
    Task {
        await SyncService.shared.sync()
        await Reminders.reschedule()
    }
}

/// A movement to fill in after «Ya pagué».
struct PaymentPrefill: Identifiable {
    let id = UUID()
    let dto: ReminderDTO
    /// The space the movement goes to: the reminder's or the yearly expense's.
    var space: String = ""
}

/// One thing that is coming: a reminder, a card, a yearly expense or a fixed charge.
struct PaymentItem: Identifiable {
    enum Kind {
        case reminder(ReminderItem, MoneyTools.ReminderState)
        case card(AccountItem, PlanTools.CardCycle)
        /// The two days after a card's cut-off (docs/design/ux-journeys.md, phase 3).
        case cardCut(AccountItem, PlanTools.CardCycle)
        case yearly(YearlyItem, PlanTools.YearlyState)
        case fixed(Recurring)
    }
    let id: String
    let days: Int
    let paid: Bool
    /// Charged by itself (a fixed charge): shown, but nothing to do.
    let auto: Bool
    let amounts: [String: Int64]
    let kind: Kind
    /// Its space, for the tag in the merged list (docs/design/one-view.md).
    var space: String = ""
}

enum Payments {
    /// Everything that is coming in every space the person looks at, from soonest, each with its space.
    static func merged(_ spaces: [String], reminders: [ReminderItem], accounts: [AccountItem], yearly: [YearlyItem],
                       movements: [Movement], recurring: [String: [Recurring]] = [:]) -> [PaymentItem] {
        spaces.flatMap { sp in
            all(space: sp, reminders: reminders, accounts: accounts, yearly: yearly, movements: movements, recurring: recurring[sp] ?? [])
        }
        .sorted { $0.days < $1.days }
    }

    /// The movements charged to a space's cards: its own, plus those of other spaces paid with one of
    /// its cards (docs/adr/0009-money-across-spaces.md).
    static func charged(_ space: String, _ movements: [Movement]) -> [TransactionDTO] {
        movements.filter { ($0.accountSpace ?? $0.space) == space }.map(\.dto)
    }

    /// Everything that is coming in a space, from soonest. `movements` is every space's: a card's cycle
    /// counts what it paid in a shared space too.
    static func all(space: String, reminders: [ReminderItem], accounts: [AccountItem], yearly: [YearlyItem],
                    movements: [Movement], recurring: [Recurring]) -> [PaymentItem] {
        var out: [PaymentItem] = []
        for r in reminders.inSpace(space) {
            let st = MoneyTools.reminder(r.dto)
            let amounts: [String: Int64] = r.amountMinor.map { [r.currency ?? AppSettings.defaultCurrency: $0] } ?? [:]
            out.append(PaymentItem(id: "r-" + r.uid, days: st.days, paid: st.status == .paid, auto: false, amounts: amounts, kind: .reminder(r, st)))
        }
        let txs = charged(space, movements)
        for a in accounts.inSpace(space) where a.kind == "card" {
            if let c = PlanTools.cardCycle(a.dto, txs) {
                if CardCut.justCut(c) {
                    out.append(PaymentItem(id: "c-" + a.id, days: 0, paid: false, auto: false, amounts: c.statement ?? c.closed, kind: .cardCut(a, c)))
                } else {
                    out.append(PaymentItem(id: "c-" + a.id, days: c.days, paid: false, auto: false, amounts: c.statement ?? c.spent, kind: .card(a, c)))
                }
            }
        }
        for y in yearly.inSpace(space) {
            let st = PlanTools.yearly(y.dto)
            out.append(PaymentItem(id: "y-" + y.uid, days: st.days, paid: st.status == .paid, auto: false,
                                   amounts: [y.currency: y.amountMinor], kind: .yearly(y, st)))
        }
        for r in recurring {
            out.append(PaymentItem(id: "f-" + r.id, days: r.daysToNext, paid: false, auto: true, amounts: [r.currency: r.amount], kind: .fixed(r)))
        }
        return out.map { item -> PaymentItem in
            var i = item
            i.space = space
            return i
        }
        .sorted { $0.days < $1.days }
    }

    /// «Ya pagué» on a yearly expense: checked off for its year, then the movement to fill in.
    static func payYearly(_ y: YearlyItem, _ st: PlanTools.YearlyState, context: ModelContext) -> PaymentPrefill {
        let year = Int(st.due.prefix(4)) ?? Calendar.current.component(.year, from: Date())
        y.paidYear = max(year, y.paidYear ?? 0)
        y.touch()
        saveAndSync(context)
        return PaymentPrefill(dto: ReminderDTO(id: UUID().uuidString, name: y.name, amount_minor: y.amountMinor, currency: y.currency,
                                               day_of_month: 1, category_id: y.categoryIds.first, updated_at: SyncRules.now()),
                              space: y.space)
    }
}

/// The row of one payment, with «Ya pagué» where it applies.
struct PaymentRow: View {
    let item: PaymentItem
    let brain: Brain?
    let payReminder: (ReminderItem) -> Void
    let payYearly: (YearlyItem, PlanTools.YearlyState) -> Void
    let edit: (PaymentItem) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            SpaceTag(space: item.space)
            row
        }
    }

    @ViewBuilder private var row: some View {
        switch item.kind {
        case let .reminder(r, st):
            ReminderRow(reminder: r, state: st) { payReminder(r) }
        case let .card(a, c):
            CardDueRow(account: a, cycle: c).tapToEdit { edit(item) }
        case let .cardCut(a, c):
            CardCutRow(account: a, cycle: c)
        case let .yearly(y, st):
            YearlyRow(item: y, state: st, pay: { payYearly(y, st) }).tapToEdit { edit(item) }
        case let .fixed(r):
            FixedRow(item: r, category: brain?.category(r.categoryId))
        }
    }
}

/// «Para hoy» in the summary: what to review and what is due in 3 days or less, at most three.
struct TodayCard: View {
    let movements: [Movement]
    let pending: Int
    let openReview: () -> Void
    @Environment(\.modelContext) private var context
    @Query(filter: #Predicate<ReminderItem> { $0.deleted == false }) private var reminders: [ReminderItem]
    @Query(filter: #Predicate<AccountItem> { $0.deleted == false }) private var accounts: [AccountItem]
    @Query(filter: #Predicate<YearlyItem> { $0.deleted == false }) private var yearly: [YearlyItem]
    @Query(filter: #Predicate<Movement> { $0.deleted == false }) private var allMovements: [Movement]
    @Environment(\.harinaSpace) private var space
    @State private var prefill: PaymentPrefill?
    @State private var editingAccount: AccountItem?
    @State private var editingYearly: YearlyItem?

    var body: some View {
        let here = Spaces.valid(space)
        // The personal summary shows what is due in every space, tagged (docs/design/one-view.md).
        let spaces = here.isEmpty ? Spaces.all : [here]
        let due = Payments.merged(spaces, reminders: reminders, accounts: accounts, yearly: yearly, movements: allMovements)
            .filter { !$0.paid && !$0.auto && $0.days <= 3 }
        let count = due.count + (pending > 0 ? 1 : 0)
        let anything = !movements.isEmpty || spaces.contains { !reminders.inSpace($0).isEmpty || !yearly.inSpace($0).isEmpty }
        if count > 0 || anything {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    Text("today.title").font(.headline)
                    Spacer()
                    NavigationLink("payments.title") { PaymentsView() }.font(.subheadline.weight(.semibold))
                }
                if count == 0 {
                    Text("today.nothing").font(.subheadline).foregroundStyle(.secondary)
                }
                if pending > 0 {
                    Button(action: openReview) {
                        HStack(spacing: 12) {
                            IconTile(systemName: "tray.fill", colors: [Color(hex: 0xFFB547), Color(hex: 0xFF7A45)], size: 34)
                            VStack(alignment: .leading, spacing: 2) {
                                Text("month.reviewTitle \(pending)").font(.body.weight(.semibold))
                                Text("month.reviewSub").font(.caption).foregroundStyle(.secondary)
                            }
                            Spacer()
                            Image(systemName: "chevron.right").foregroundStyle(.tertiary)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
                ForEach(Array(due.prefix(pending > 0 ? 2 : 3))) { item in
                    PaymentRow(item: item, brain: nil,
                               payReminder: { r in prefill = PaymentPrefill(dto: r.dto, space: r.space) },
                               payYearly: { y, st in prefill = Payments.payYearly(y, st, context: context) },
                               edit: open)
                }
                if count > 3 {
                    NavigationLink { PaymentsView() } label: { Text("today.more \(count - 3)") }
                        .font(.subheadline.weight(.semibold))
                }
            }
            .card()
            .sheet(item: $prefill) { p in
                NavigationStack { MovementForm(movement: nil, prefill: p.dto) }.environmentObject(SyncService.shared)
                    .environment(\.harinaSpace, p.space)
            }
            .sheet(item: $editingAccount) { a in NavigationStack { AccountForm(account: a) }.environmentObject(SyncService.shared) }
            .sheet(item: $editingYearly) { y in NavigationStack { YearlyForm(item: y) } }
        }
    }

    private func open(_ item: PaymentItem) {
        switch item.kind {
        case let .card(a, _), let .cardCut(a, _): editingAccount = a
        case let .yearly(y, _): editingYearly = y
        default: break
        }
    }
}

/// «Pagos»: reminders, cards, yearly expenses and fixed charges, from soonest, with what is due this week.
struct PaymentsView: View {
    @Environment(\.modelContext) private var context
    @Query(filter: #Predicate<ReminderItem> { $0.deleted == false }) private var reminders: [ReminderItem]
    @Query(filter: #Predicate<AccountItem> { $0.deleted == false }) private var accounts: [AccountItem]
    @Query(filter: #Predicate<YearlyItem> { $0.deleted == false }) private var yearly: [YearlyItem]
    @Query(filter: #Predicate<Movement> { $0.deleted == false }) private var allMovements: [Movement]
    @Query(filter: #Predicate<CategoryItem> { $0.deleted == false }) private var allCategories: [CategoryItem]
    @Query(filter: #Predicate<FixedChoiceItem> { $0.deleted == false }) private var choices: [FixedChoiceItem]
    @Environment(\.harinaSpace) private var space
    @State private var prefill: PaymentPrefill?
    @State private var editingAccount: AccountItem?
    @State private var editingYearly: YearlyItem?
    @State private var adding = false

    var body: some View {
        let here = Spaces.valid(space)
        // Every space in one list, each row tagged; inside a shared space, only that one (docs/design/one-view.md).
        let spaces = here.isEmpty ? Spaces.all : [here]
        let brains = Dictionary(uniqueKeysWithValues: spaces.map { sp in
            (sp, Smart.brain(movements: allMovements.inSpace(sp), categories: allCategories.inSpace(sp)))
        })
        // Only the charges the person confirmed as fixed (docs/design/fixed-charge-confirmation.md).
        let fixed = Dictionary(uniqueKeysWithValues: spaces.map { sp in
            (sp, FixedChoices.answered(brains[sp]?.recurring ?? [], choices, space: sp).filter { $0.choice == "yes" })
        })
        let all = Payments.merged(spaces, reminders: reminders, accounts: accounts, yearly: yearly, movements: allMovements, recurring: fixed)
        let open = all.filter { !$0.paid }
        let soon = open.filter { $0.days <= 7 }
        // The week's total is the space in view only: spaces are never added up.
        var week: [String: Int64] = [:]
        for p in soon where p.space == here { for (c, v) in p.amounts { week[c, default: 0] += v } }
        return List {
            if !week.isEmpty {
                Section {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("payments.thisWeek").font(.caption).foregroundStyle(.secondary)
                        Text(verbatim: PlanText.amounts(week)).font(.title2.weight(.bold)).monospacedDigit()
                    }
                }
            }
            if all.isEmpty {
                Section { Text("payments.empty").foregroundStyle(.secondary) }
            }
            section("payments.soon", soon, brains)
            section("payments.later", open.filter { $0.days > 7 }, brains)
            section("payments.paid", all.filter(\.paid), brains)
            Section {
                Button { adding = true } label: { Label("reminders.create", systemImage: "plus") }
                NavigationLink("reminders.title") { RemindersView() }
                NavigationLink("yearly.title") { YearlyView() }
                NavigationLink("fixed.title") { FixedView() }
                NavigationLink("payments.cards") { CardsView() }
            } footer: {
                Text("payments.hint")
            }
        }
        .navigationTitle("payments.title")
        .sheet(item: $prefill) { p in
            NavigationStack { MovementForm(movement: nil, prefill: p.dto) }.environmentObject(SyncService.shared)
                .environment(\.harinaSpace, p.space)
        }
        .sheet(item: $editingAccount) { a in NavigationStack { AccountForm(account: a) }.environmentObject(SyncService.shared) }
        .sheet(item: $editingYearly) { y in NavigationStack { YearlyForm(item: y) } }
        .sheet(isPresented: $adding) { NavigationStack { ReminderForm() } }
    }

    @ViewBuilder private func section(_ title: LocalizedStringKey, _ list: [PaymentItem], _ brains: [String: Brain]) -> some View {
        if !list.isEmpty {
            Section(title) {
                ForEach(list) { item in
                    PaymentRow(item: item, brain: brains[item.space],
                               payReminder: { r in prefill = PaymentPrefill(dto: r.dto, space: r.space) },
                               payYearly: { y, st in prefill = Payments.payYearly(y, st, context: context) },
                               edit: open)
                }
            }
        }
    }

    private func open(_ item: PaymentItem) {
        switch item.kind {
        case let .card(a, _), let .cardCut(a, _): editingAccount = a
        case let .yearly(y, _): editingYearly = y
        default: break
        }
    }
}
