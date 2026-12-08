// SPDX-License-Identifier: MPL-2.0
import HarinaKit
import SwiftData
import SwiftUI

// Monthly plan, yearly expenses, card cycles and debts (docs/design/plan-accounts-debts.md).
// Same rules and texts as the web.

private func saveAndSync(_ context: ModelContext) {
    try? context.save()
    Task {
        await SyncService.shared.sync()
        await Reminders.reschedule()
    }
}

private func cleaned(_ text: String) -> String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
private func trimmedOrNil(_ text: String, _ max: Int) -> String? {
    let c = cleaned(text)
    return c.isEmpty ? nil : String(c.prefix(max))
}

/// A positive amount, or nil when the text is not one.
func planAmount(_ text: String, _ currency: String) -> Int64? {
    guard let minor = AmountParser.parse(text, defaultCurrency: currency)?.minor, minor > 0 else { return nil }
    return minor
}

enum PlanText {
    static let priorities = [1, 2, 3, 4]

    /// "noviembre" from "2026-11".
    static func monthName(_ ym: String) -> String {
        guard let d = date(ym) else { return ym }
        return Formatting.monthName(d)
    }

    /// "noviembre 2026" from "2026-11".
    static func month(_ ym: String) -> String {
        guard let d = date(ym) else { return ym }
        return Formatting.month(d)
    }

    static func date(_ ym: String) -> Date? { ISODate.day(from: ym + "-01") }

    static func amounts(_ map: [String: Int64]) -> String {
        map.filter { $0.value != 0 }.sorted { $0.key < $1.key }.map { Formatting.money($0.value, $0.key) }.joined(separator: " + ")
    }

    static func kind(_ kind: String?) -> String? { kind.map { L("accounts.kinds." + $0) } }

    static func priority(_ p: Int) -> String { L("plan.priority." + String(p)) }

    static func when(_ st: PlanTools.YearlyState) -> String {
        switch st.status {
        case .paid: return L("yearly.paid")
        case .this_month: return L("yearly.thisMonth")
        case .late: return L("yearly.late")
        default: return String(localized: "yearly.inMonth \(monthName(String(st.due.prefix(7))))")
        }
    }

    static func loan(_ p: PlanTools.LoanProjection?) -> String {
        guard let p else { return L("loans.needData") }
        guard !p.never, let months = p.months, let payoff = p.payoff else { return L("loans.never") }
        return String(localized: "loans.payoff \(month(payoff)) \(months)")
    }
}

// MARK: - Summary cards

/// «Deudas»: each loan with its balance and payoff month.
struct DebtsCard: View {
    @Query(filter: #Predicate<AccountItem> { $0.deleted == false }, sort: \AccountItem.name) private var accounts: [AccountItem]
    @AppStorage("space") private var space = ""
    @State private var editing: AccountItem?

    var body: some View {
        let loans = accounts.inSpace(Spaces.valid(space)).filter { $0.kind == "loan" }
        if !loans.isEmpty {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    Text("loans.title").font(.headline)
                    Spacer()
                    NavigationLink("month.seeAll") { DebtsView() }.font(.subheadline.weight(.semibold))
                }
                ForEach(loans) { a in
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Text(verbatim: a.name).font(.body.weight(.semibold))
                            Spacer()
                            if let cur = a.currency, let b = a.balances[cur] {
                                Text(verbatim: Formatting.money(b, cur)).font(.body.weight(.bold)).monospacedDigit()
                            }
                        }
                        Text(verbatim: PlanText.loan(PlanTools.loan(a.dto))).font(.caption).foregroundStyle(.secondary)
                    }
                    .tapToEdit { editing = a }
                }
            }
            .card()
            .sheet(item: $editing) { a in NavigationStack { AccountForm(account: a) }.environmentObject(SyncService.shared) }
        }
    }
}

/// Loans with their balance and when they end (the Plan tab's «Deudas»).
struct DebtsView: View {
    @Query(filter: #Predicate<AccountItem> { $0.deleted == false }, sort: \AccountItem.name) private var accounts: [AccountItem]
    @AppStorage("space") private var space = ""
    @State private var editing: AccountItem?
    @State private var adding = false

    var body: some View {
        let loans = accounts.inSpace(Spaces.valid(space)).filter { $0.kind == "loan" }
        List {
            Section {
                if loans.isEmpty { Text("loans.empty").foregroundStyle(.secondary) }
                ForEach(loans) { a in
                    VStack(alignment: .leading, spacing: 6) {
                        HStack {
                            Text(verbatim: a.name).font(.body.weight(.semibold))
                            Spacer()
                            if let cur = a.currency, let b = a.balances[cur] {
                                Text(verbatim: Formatting.money(b, cur)).font(.body.weight(.bold)).monospacedDigit()
                            }
                        }
                        LoanSummary(projection: PlanTools.loan(a.dto))
                    }
                    .tapToEdit { editing = a }
                }
                Button { adding = true } label: { Label("loans.add", systemImage: "plus") }
            } footer: {
                Text("loans.hint")
            }
        }
        .navigationTitle("loans.title")
        .sheet(item: $editing) { a in NavigationStack { AccountForm(account: a) }.environmentObject(SyncService.shared) }
        .sheet(isPresented: $adding) { NavigationStack { AccountForm() }.environmentObject(SyncService.shared) }
    }
}

/// A card's next payment, for «Para hoy» and «Pagos».
struct CardDueRow: View {
    let account: AccountItem
    let cycle: PlanTools.CardCycle

    var body: some View {
        let when = cycle.status == .today ? L("reminders.today")
            : cycle.days == 1 ? L("reminders.tomorrow") : String(localized: "reminders.inDays \(cycle.days)")
        let amount: String? = cycle.statement.map { String(localized: "cards.statement \(PlanText.amounts($0))") }
            ?? (cycle.spent.isEmpty ? nil : String(localized: "cards.spent \(PlanText.amounts(cycle.spent))"))
        HStack(spacing: 12) {
            IconTile(systemName: "creditcard.fill", colors: [Color(hex: 0x4C8DFF), Color(hex: 0x6A5CFF)], size: 34)
            VStack(alignment: .leading, spacing: 2) {
                Text("cards.pay \(account.name)").font(.body.weight(.semibold)).lineLimit(1)
                Text(verbatim: [when, amount].compactMap { $0 }.joined(separator: " · "))
                    .font(.caption).monospacedDigit()
                    .foregroundStyle(cycle.status == .upcoming ? Color.secondary : Theme.warn)
            }
            Spacer(minLength: 0)
        }
    }
}

struct YearlyRow: View {
    let item: YearlyItem
    let state: PlanTools.YearlyState
    /// «Ya pagué», for one due this month or late (docs/design/ux-journeys.md).
    var pay: (() -> Void)? = nil

    var body: some View {
        HStack(spacing: 12) {
            IconTile(systemName: "calendar", colors: [Color(hex: 0x22C58B), Color(hex: 0x0EA5A4)], size: 34)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: item.name).font(.body.weight(.semibold)).lineLimit(1)
                Text(verbatim: [PlanText.when(state), Formatting.money(item.amountMinor, item.currency), item.owner].compactMap { $0 }.joined(separator: " · "))
                    .font(.caption).monospacedDigit()
                    .foregroundStyle(state.status == .late ? Theme.spend : state.status == .this_month ? Theme.warn : .secondary)
            }
            Spacer(minLength: 0)
            if let pay, state.status == .this_month || state.status == .late {
                Button(action: pay) { Label("reminders.payNow", systemImage: "checkmark") }
                    .buttonStyle(.bordered)
                    .font(.caption.weight(.semibold))
            }
        }
    }
}

// MARK: - Plan of the month

struct PlanView: View {
    @State var month: String
    @Environment(\.modelContext) private var context
    @Query(filter: #Predicate<PlanLineItem> { $0.deleted == false }) private var allLines: [PlanLineItem]
    @Query(filter: #Predicate<YearlyItem> { $0.deleted == false }) private var allYearly: [YearlyItem]
    @Query(filter: #Predicate<Movement> { $0.deleted == false }) private var allMovements: [Movement]
    @AppStorage("space") private var space = ""
    @State private var editing: PlanLineItem?
    @State private var adding: String?
    @State private var share: SpaceInfo?

    private var current: String { Spaces.valid(space) }

    var body: some View {
        let lines = allLines.inSpace(current)
        let mine = lines.filter { $0.month == month }
        let yearly = allYearly.inSpace(current)
        let st = PlanTools.plan(mine.map(\.dto), yearly: yearly.map(\.dto), allMovements.inSpace(current).map(\.dto), month: month)
        let prev = PlanTools.shiftMonth(month, -1)
        let canCopy = mine.isEmpty && lines.contains { $0.month == prev }
        List {
            // The Plan tab's other pages (docs/design/ux-journeys.md, phase 2).
            Section {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        planLink("payments.title", "bell.fill") { PaymentsView() }
                        planLink("budgets.title", "tray.full.fill") { BudgetsView() }
                        planLink("pots.title", "banknote.fill") { PotsView() }
                        planLink("loans.title", "house.fill") { DebtsView() }
                        planLink("yearly.title", "calendar") { YearlyView() }
                    }
                    .padding(.vertical, 2)
                }
                .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 4, trailing: 16))
                .listRowBackground(Color.clear)
            }
            Section {
                HStack {
                    Button { month = PlanTools.shiftMonth(month, -1) } label: { Image(systemName: "chevron.left") }
                        .accessibilityLabel(Text("month.previous"))
                    Spacer()
                    Text(verbatim: PlanText.month(month)).font(.headline)
                    Spacer()
                    Button { month = PlanTools.shiftMonth(month, 1) } label: { Image(systemName: "chevron.right") }
                        .accessibilityLabel(Text("month.next"))
                }
                .buttonStyle(.borderless)
                ForEach(st.byCurrency, id: \.currency) { c in
                    // docs/design/ux-journeys.md: the estimated close is the number; planned and «so far» explain it.
                    VStack(alignment: .leading, spacing: 4) {
                        if month < MoneyTools.month(Date()) {
                            Text("plan.closedIn \(c.currency)").font(.caption).foregroundStyle(.secondary)
                        } else {
                            Text("plan.closeIn \(c.currency)").font(.caption).foregroundStyle(.secondary)
                        }
                        Text(verbatim: Formatting.money(c.estimatedClose, c.currency)).font(.title2.weight(.bold)).monospacedDigit()
                            .foregroundStyle(c.level == .over ? Theme.spend : c.level == .watch ? Theme.warn : Color.primary)
                        Text("plan.plannedDetail \(Formatting.money(c.plannedClose, c.currency)) \(Formatting.money(c.plannedIncome, c.currency)) \(Formatting.money(c.plannedExpense, c.currency)) \(Formatting.money(c.setAside, c.currency))")
                            .font(.caption).foregroundStyle(.secondary)
                        Text("plan.soFarDetail \(Formatting.money(c.actualIncome, c.currency)) \(Formatting.money(c.actualSpent, c.currency)) \(Formatting.money(c.unplanned, c.currency))")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
            if canCopy {
                Section {
                    Button { copy(lines, from: prev) } label: { Label("plan.copy \(PlanText.monthName(prev))", systemImage: "doc.on.doc") }
                } footer: {
                    Text("plan.emptyCopy \(PlanText.monthName(prev))")
                }
            } else if mine.isEmpty {
                Section { Text("plan.empty").foregroundStyle(.secondary) }
            }
            section(L("plan.income"), mine.filter { $0.kind == "income" }, st)
            ForEach(PlanText.priorities, id: \.self) { p in
                section(PlanText.priority(p), mine.filter { $0.kind == "expense" && ($0.priority ?? 4) == p }, st)
            }
            if !yearly.isEmpty {
                Section("yearly.title") {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("plan.setAside").font(.body.weight(.semibold))
                            Text("plan.setAsideHint").font(.caption).foregroundStyle(.secondary)
                        }
                        Spacer()
                        Text(verbatim: PlanText.amounts(PlanTools.yearlySetAside(yearly.map(\.dto)))).monospacedDigit()
                    }
                }
            }
            Section {
                Button { adding = "expense" } label: { Label("plan.addExpense", systemImage: "plus") }
                Button { adding = "income" } label: { Label("plan.addIncome", systemImage: "plus") }
                // Phase 3: each person's plan includes their share of a shared space.
                if current.isEmpty {
                    ForEach(Spaces.shared, id: \.id) { sp in
                        Button { share = sp } label: { Label("plan.addShare \(sp.name ?? "")", systemImage: "person.2.fill") }
                    }
                }
            } footer: {
                Text("plan.hint")
            }
        }
        .navigationTitle("plan.title")
        .sheet(item: $editing) { l in NavigationStack { PlanLineForm(line: l, month: l.month, kind: l.kind) } }
        .sheet(isPresented: Binding(get: { adding != nil }, set: { if !$0 { adding = nil } })) {
            NavigationStack { PlanLineForm(line: nil, month: month, kind: adding ?? "expense") }
        }
        .sheet(item: $share) { sp in
            NavigationStack { PlanLineForm(line: nil, month: month, kind: "expense", name: String(localized: "plan.shareName \(sp.name ?? "")")) }
        }
    }

    private func planLink<Destination: View>(_ title: LocalizedStringKey, _ symbol: String,
                                             @ViewBuilder destination: @escaping () -> Destination) -> some View {
        NavigationLink(destination: destination) {
            Label(title, systemImage: symbol)
                .font(.subheadline.weight(.semibold))
                .padding(.horizontal, 14).padding(.vertical, 9)
                .background(Capsule().fill(Color(.secondarySystemGroupedBackground)))
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder
    private func section(_ title: String, _ list: [PlanLineItem], _ st: PlanTools.PlanState) -> some View {
        if !list.isEmpty {
            Section(header: Text(verbatim: title)) {
                ForEach(list, id: \.uid) { l in
                    let actual = st.actual[l.id] ?? nil
                    HStack(spacing: 12) {
                        Button {
                            l.done.toggle()
                            l.touch()
                            saveAndSync(context)
                        } label: {
                            Image(systemName: l.done ? "checkmark.circle.fill" : "circle")
                                .font(.title3).foregroundStyle(l.done ? Theme.earn : Color.secondary)
                        }
                        .buttonStyle(.borderless)
                        .accessibilityLabel(Text("plan.done"))
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: l.name).font(.body.weight(.semibold)).strikethrough(l.done).lineLimit(1)
                            let sub = [l.owner, actual.map { String(localized: "plan.actual \(Formatting.money($0, l.currency))") }].compactMap { $0 }
                            if !sub.isEmpty { Text(verbatim: sub.joined(separator: " · ")).font(.caption).foregroundStyle(.secondary) }
                        }
                        Spacer(minLength: 8)
                        Text(verbatim: Formatting.money(l.amountMinor, l.currency)).monospacedDigit()
                            .foregroundStyle(l.kind == "expense" && (actual ?? 0) > l.amountMinor ? Theme.spend : .primary)
                    }
                    .tapToEdit { editing = l }
                }
                .onDelete { idx in
                    for i in idx { list[i].deleted = true; list[i].touch() }
                    saveAndSync(context)
                }
            }
        }
    }

    private func copy(_ lines: [PlanLineItem], from prev: String) {
        // A line that went over starts at what was really spent (docs/design/ux-journeys.md, phase 3).
        let before = PlanTools.plan(lines.filter { $0.month == prev }.map(\.dto), yearly: [], allMovements.inSpace(current).map(\.dto), month: prev)
        for dto in PlanTools.copy(lines.map(\.dto), to: month, now: SyncRules.now(), actual: before.actual, newId: { UUID().uuidString }) {
            context.insert(PlanLineItem(dto, dirty: true))
        }
        saveAndSync(context)
    }
}

/// Category checkboxes shared by plan lines and yearly expenses.
private struct CategoryPicks: View {
    let space: String
    @Binding var picked: Set<String>
    @Query(filter: #Predicate<CategoryItem> { $0.deleted == false }) private var allCategories: [CategoryItem]

    var body: some View {
        ForEach(allCategories.inSpace(space).sorted { $0.displayName < $1.displayName }, id: \.uid) { c in
            Button {
                if picked.contains(c.id) { picked.remove(c.id) } else { picked.insert(c.id) }
            } label: {
                HStack {
                    Tile(look: Looks.of(c))
                    Text(verbatim: c.displayName).foregroundStyle(.primary)
                    Spacer()
                    if picked.contains(c.id) { Image(systemName: "checkmark").foregroundStyle(Theme.earn) }
                }
            }
        }
    }
}

/// New or existing plan line: income or expense, amount, priority, whose and categories.
struct PlanLineForm: View {
    let line: PlanLineItem?
    let month: String
    @Environment(\.modelContext) private var context
    @Environment(\.dismiss) private var dismiss
    @AppStorage("space") private var space = ""
    @State private var kind: String
    @State private var name: String
    @State private var amount: String
    @State private var currency: String
    @State private var priority: Int
    @State private var owner: String
    @State private var picked: Set<String>

    init(line: PlanLineItem?, month: String, kind: String, name: String = "", priority: Int = 1) {
        self.line = line
        self.month = month
        _kind = State(initialValue: line?.kind ?? kind)
        _name = State(initialValue: line?.name ?? name)
        _amount = State(initialValue: line.map { Formatting.editable($0.amountMinor, $0.currency) } ?? "")
        _currency = State(initialValue: line?.currency ?? AppSettings.defaultCurrency)
        _priority = State(initialValue: line?.priority ?? priority)
        _owner = State(initialValue: line?.owner ?? "")
        _picked = State(initialValue: Set(line?.categoryIds ?? []))
    }

    private var spaceId: String { line?.space ?? Spaces.valid(space) }

    private var missing: LocalizedStringKey? {
        if cleaned(name).isEmpty { return "plan.needName" }
        if planAmount(amount, currency) == nil { return "form.invalidAmount" }
        return nil
    }

    var body: some View {
        Form {
            Section {
                Picker("plan.kind", selection: $kind) {
                    Text("form.expense").tag("expense")
                    Text("form.income").tag("income")
                }
                .pickerStyle(.segmented)
                TextField("plan.name", text: $name)
                HStack {
                    TextField("form.amount", text: $amount).keyboardType(.decimalPad)
                    CurrencyPicker(currency: $currency).labelsHidden().fixedSize()
                }
                if kind == "expense" {
                    Picker("plan.priorityLabel", selection: $priority) {
                        ForEach(PlanText.priorities, id: \.self) { p in Text(verbatim: PlanText.priority(p)).tag(p) }
                    }
                }
                TextField("accounts.owner", text: $owner)
            } footer: {
                if let missing { Text(missing).foregroundStyle(Theme.warn) }
            }
            Section {
                CategoryPicks(space: spaceId, picked: $picked)
            } header: {
                Text("plan.categories")
            } footer: {
                Text("plan.categoriesHint")
            }
            if let line {
                Section {
                    Button("form.delete", role: .destructive) {
                        line.deleted = true
                        line.touch()
                        saveAndSync(context)
                        dismiss()
                    }
                }
            }
        }
        .navigationTitle(line == nil ? "plan.new" : "plan.edit")
        .navigationBarTitleDisplayMode(.inline)
        .keyboardDoneButton()
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("app.cancel") { dismiss() } }
            ToolbarItem(placement: .confirmationAction) { Button("form.save", action: save).disabled(missing != nil) }
        }
    }

    private func save() {
        guard missing == nil, let minor = planAmount(amount, currency) else { return }
        let ids = Array(picked).sorted().prefix(20)
        let n = String(cleaned(name).prefix(100))
        let p = kind == "expense" ? priority : nil
        if let l = line {
            l.kind = kind; l.name = n; l.amountMinor = minor; l.currency = currency; l.priority = p
            l.owner = trimmedOrNil(owner, 60); l.categoryIds = Array(ids)
            l.touch()
        } else {
            context.insert(PlanLineItem(PlanLineDTO(id: UUID().uuidString, month: month, kind: kind, name: n, amount_minor: minor,
                                                    currency: currency, priority: p, owner: trimmedOrNil(owner, 60), category_ids: Array(ids),
                                                    updated_at: SyncRules.now(), space_id: Spaces.wire(spaceId)), dirty: true))
        }
        saveAndSync(context)
        dismiss()
    }
}

// MARK: - Yearly expenses

struct YearlyView: View {
    @Environment(\.modelContext) private var context
    @Query(filter: #Predicate<YearlyItem> { $0.deleted == false }) private var all: [YearlyItem]
    @AppStorage("space") private var space = ""
    @State private var adding = false
    @State private var editing: YearlyItem?

    var body: some View {
        let list = all.inSpace(Spaces.valid(space)).map { ($0, PlanTools.yearly($0.dto)) }.sorted { $0.1.days < $1.1.days }
        List {
            if !list.isEmpty {
                Section {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("plan.setAside").font(.caption).foregroundStyle(.secondary)
                        Text(verbatim: PlanText.amounts(PlanTools.yearlySetAside(list.map { $0.0.dto }))).font(.title2.weight(.bold)).monospacedDigit()
                        Text("plan.setAsideHint").font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
            Section {
                if list.isEmpty { Text("yearly.empty").foregroundStyle(.secondary) }
                ForEach(list, id: \.0.uid) { item in
                    YearlyRow(item: item.0, state: item.1).tapToEdit { editing = item.0 }
                }
                .onDelete { idx in
                    for i in idx { list[i].0.deleted = true; list[i].0.touch() }
                    saveAndSync(context)
                }
            } footer: {
                Text("yearly.hint")
            }
        }
        .navigationTitle("yearly.title")
        .toolbar { ToolbarItem(placement: .topBarTrailing) { Button { adding = true } label: { Label("yearly.create", systemImage: "plus") } } }
        .sheet(isPresented: $adding) { NavigationStack { YearlyForm(item: nil) } }
        .sheet(item: $editing) { y in NavigationStack { YearlyForm(item: y) } }
    }
}

/// New or existing yearly expense. «Ya lo pagué» is for the nearest one: this month's, the late one
/// or the next one.
struct YearlyForm: View {
    let item: YearlyItem?
    @Environment(\.modelContext) private var context
    @Environment(\.dismiss) private var dismiss
    @AppStorage("space") private var space = ""
    @State private var name: String
    @State private var amount: String
    @State private var currency: String
    @State private var monthOfYear: Int
    @State private var owner: String
    @State private var picked: Set<String>
    @State private var paid: Bool

    init(item: YearlyItem?) {
        self.item = item
        _name = State(initialValue: item?.name ?? "")
        _amount = State(initialValue: item.map { Formatting.editable($0.amountMinor, $0.currency) } ?? "")
        _currency = State(initialValue: item?.currency ?? AppSettings.defaultCurrency)
        _monthOfYear = State(initialValue: item?.monthOfYear ?? Calendar.current.component(.month, from: Date()))
        _owner = State(initialValue: item?.owner ?? "")
        _picked = State(initialValue: Set(item?.categoryIds ?? []))
        _paid = State(initialValue: item.map { ($0.paidYear ?? 0) >= YearlyForm.dueYear($0.monthOfYear) } ?? false)
    }

    static func dueYear(_ month: Int) -> Int {
        let probe = YearlyExpenseDTO(id: "", name: "", amount_minor: 1, currency: "CRC", month_of_year: month, updated_at: 0)
        return Int(PlanTools.yearly(probe).due.prefix(4)) ?? Calendar.current.component(.year, from: Date())
    }

    private var spaceId: String { item?.space ?? Spaces.valid(space) }

    private var missing: LocalizedStringKey? {
        if cleaned(name).isEmpty { return "yearly.needName" }
        if planAmount(amount, currency) == nil { return "form.invalidAmount" }
        return nil
    }

    var body: some View {
        Form {
            Section {
                TextField("yearly.name", text: $name)
                HStack {
                    TextField("form.amount", text: $amount).keyboardType(.decimalPad)
                    CurrencyPicker(currency: $currency).labelsHidden().fixedSize()
                }
                Picker("yearly.month", selection: $monthOfYear) {
                    ForEach(1...12, id: \.self) { m in
                        Text(verbatim: PlanText.monthName(String(format: "2026-%02d", m))).tag(m)
                    }
                }
                TextField("accounts.owner", text: $owner)
                Toggle("yearly.paidThisYear", isOn: $paid)
            } footer: {
                if let missing { Text(missing).foregroundStyle(Theme.warn) } else { Text("yearly.paidHint") }
            }
            Section("plan.categories") {
                CategoryPicks(space: spaceId, picked: $picked)
            }
            if let item {
                Section {
                    Button("form.delete", role: .destructive) {
                        item.deleted = true
                        item.touch()
                        saveAndSync(context)
                        dismiss()
                    }
                }
            }
        }
        .navigationTitle(item == nil ? "yearly.new" : "yearly.edit")
        .navigationBarTitleDisplayMode(.inline)
        .keyboardDoneButton()
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("app.cancel") { dismiss() } }
            ToolbarItem(placement: .confirmationAction) { Button("form.save", action: save).disabled(missing != nil) }
        }
    }

    private func save() {
        guard missing == nil, let minor = planAmount(amount, currency) else { return }
        let due = YearlyForm.dueYear(monthOfYear)
        let before = item?.paidYear
        let paidYear: Int? = paid ? max(due, before ?? 0) : (before ?? 0) >= due ? due - 1 : before
        let ids = Array(Array(picked).sorted().prefix(20))
        let n = String(cleaned(name).prefix(100))
        if let y = item {
            y.name = n; y.amountMinor = minor; y.currency = currency; y.monthOfYear = monthOfYear
            y.owner = trimmedOrNil(owner, 60); y.categoryIds = ids; y.paidYear = paidYear
            y.touch()
        } else {
            context.insert(YearlyItem(YearlyExpenseDTO(id: UUID().uuidString, name: n, amount_minor: minor, currency: currency,
                                                       month_of_year: monthOfYear, owner: trimmedOrNil(owner, 60), category_ids: ids,
                                                       paid_year: paidYear, updated_at: SyncRules.now(), space_id: Spaces.wire(spaceId)),
                                      dirty: true))
        }
        saveAndSync(context)
        dismiss()
    }
}
