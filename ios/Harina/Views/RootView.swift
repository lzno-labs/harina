// SPDX-License-Identifier: MPL-2.0
import Charts
import HarinaKit
import SwiftData
import SwiftUI

struct RootView: View {
    @Query(filter: #Predicate<Movement> { $0.deleted == false }) private var allMovements: [Movement]
    /// Every space: the badge and the first capture count them all (docs/design/one-view.md).
    private var movements: [Movement] { allMovements }
    @State private var tab = Demo.tab
    /// The tab to go back to after saving from «Anotar».
    @State private var lastTab = 0
    /// The movement just saved from «Anotar», confirmed with a banner that can undo it.
    @State private var justSaved: Movement?
    @Environment(\.modelContext) private var context
    @State private var celebrate: Movement?
    @AppStorage("firstCaptureSeen") private var firstCaptureSeen = false
    /// Set by a notification ("Otra…" or a tap) to open "Por revisar".
    @AppStorage("openReview") private var openReview = false
    @State private var showReview = false

    private var applePayCount: Int { movements.filter { $0.source == "apple_pay" }.count }

    /// The first automatic payment gets its moment (once).
    private func checkFirstCapture() {
        guard !firstCaptureSeen, let first = movements.filter({ $0.source == "apple_pay" }).min(by: { $0.occurredAt < $1.occurredAt }) else { return }
        firstCaptureSeen = true
        celebrate = first
    }

    var body: some View {
        TabView(selection: $tab) {
            NavigationStack { MonthView(tab: $tab) }
                .tabItem { Label("tab.month", systemImage: "house.fill") }
                .tag(0)
            // docs/design/ux-journeys.md, phase 2: the review queue lives in Movements and «Para hoy».
            NavigationStack { MovementsView() }
                .tabItem { Label("tab.movements", systemImage: "list.bullet") }
                .badge(movements.filter(\.isPendingReview).count)
                .tag(1)
            NavigationStack {
                MovementForm(movement: nil) { m in
                    withAnimation(.snappy) {
                        justSaved = m
                        tab = lastTab
                    }
                }
            }
                .tabItem { Label("tab.add", systemImage: "plus.circle.fill") }
                .tag(2)
            NavigationStack { PlanView(month: MoneyTools.month(Date())) }
                .tabItem { Label("tab.plan", systemImage: "calendar") }
                .tag(3)
            NavigationStack { SettingsView() }
                .tabItem { Label("tab.settings", systemImage: "slider.horizontal.3") }
                .tag(4)
        }
        .tint(Color(hex: 0xFF4F6D))
        .overlay(alignment: .bottom) {
            if let m = justSaved {
                SavedBanner(movement: m) {
                    m.deleted = true
                    m.touch()
                    try? context.save()
                    Task { await SyncService.shared.sync() }
                    withAnimation(.snappy) { justSaved = nil }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 62)
                .transition(.move(edge: .bottom).combined(with: .opacity))
                .task(id: m.id) {
                    try? await Task.sleep(for: .seconds(4))
                    withAnimation(.snappy) { if justSaved?.id == m.id { justSaved = nil } }
                }
            }
        }
        .onChange(of: tab) { _, new in if new != 2 { lastTab = new } }
        .onAppear {
            checkFirstCapture()
            if openReview { showReview = true; openReview = false }
        }
        .onChange(of: openReview) { _, new in
            if new { showReview = true; openReview = false }
        }
        .sheet(isPresented: $showReview) { NavigationStack { ReviewView() }.environmentObject(SyncService.shared) }
        .onChange(of: applePayCount) { _, _ in checkFirstCapture() }
        .sheet(item: $celebrate) { FirstCaptureView(movement: $0).environmentObject(SyncService.shared) }
    }
}

/// Confirms a movement saved from «Anotar», with a way to undo it.
struct SavedBanner: View {
    let movement: Movement
    let undo: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: "checkmark.circle.fill").font(.title3).foregroundStyle(Theme.earn)
            VStack(alignment: .leading, spacing: 2) {
                let amount = Formatting.money(movement.amountMinor, movement.currency)
                Group {
                    if movement.kind == "income" { Text("form.savedIncome \(amount)") } else { Text("form.savedExpense \(amount)") }
                }
                .font(.subheadline.weight(.semibold))
                if let merchant = movement.merchant { Text(verbatim: merchant).font(.caption).foregroundStyle(.secondary).lineLimit(1) }
            }
            Spacer(minLength: 8)
            Button("form.undo", action: undo).font(.subheadline.weight(.bold))
        }
        .padding(14)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .shadow(color: .black.opacity(0.12), radius: 12, y: 4)
    }
}

struct LockedView: View {
    let unlock: () -> Void
    var body: some View {
        ZStack {
            Theme.brand.ignoresSafeArea()
            VStack(spacing: 22) {
                Image(systemName: "lock.fill").font(.system(size: 44, weight: .bold)).foregroundStyle(.white)
                Button(action: unlock) {
                    Label("lock.unlock", systemImage: "faceid").font(.headline).padding(.horizontal, 22).padding(.vertical, 12)
                }
                .buttonStyle(.plain)
                .foregroundStyle(Color(hex: 0x1A1030))
                .background(.white, in: Capsule())
            }
        }
    }
}

// MARK: - Summary

struct MonthView: View {
    @Binding var tab: Int
    @Query(filter: #Predicate<Movement> { $0.deleted == false }, sort: \Movement.occurredAt, order: .reverse)
    private var allMovements: [Movement]
    @Environment(\.harinaSpace) private var spaceM
    private var movements: [Movement] { allMovements.inSpace(Spaces.valid(spaceM)) }
    @Query(filter: #Predicate<CategoryItem> { $0.deleted == false }) private var allCategories: [CategoryItem]
    @Environment(\.harinaSpace) private var spaceC
    private var categories: [CategoryItem] { allCategories.inSpace(Spaces.valid(spaceC)) }
    /// Only to call sync(): observing SyncService would rebuild this view on every sync step.
    private var sync: SyncService { SyncService.shared }
    @Query(filter: #Predicate<PlanLineItem> { $0.deleted == false }) private var allLines: [PlanLineItem]
    @Query(filter: #Predicate<YearlyItem> { $0.deleted == false }) private var allYearly: [YearlyItem]
    @Query(filter: #Predicate<FixedChoiceItem> { $0.deleted == false }) private var allChoices: [FixedChoiceItem]
    @State private var month = Calendar.current.dateInterval(of: .month, for: Date())!
    @State private var currency: String?
    @State private var showPlan = false
    @State private var showReview = false
    /// A shared space opened from its block (docs/design/one-view.md).
    @State private var openSpace: String?

    private var inMonth: [Movement] { movements.filter { month.contains($0.occurredAt) } }
    private var currencies: [String] {
        let used = Set(movements.map(\.currency))
        return ["CRC", "USD"].filter(used.contains) + used.subtracting(["CRC", "USD"]).sorted()
    }
    private var cur: String {
        if let currency { return currency }
        let counts = Dictionary(grouping: inMonth.filter { $0.kind == "expense" }, by: \.currency).mapValues(\.count)
        return counts.max { $0.value < $1.value }?.key ?? currencies.first ?? AppSettings.defaultCurrency
    }

    private func total(_ kind: String, in list: [Movement]) -> Int64 {
        list.filter { $0.kind == kind && $0.currency == cur }.reduce(0) { $0 + $1.amountMinor }
    }

    private func category(_ id: String?) -> CategoryItem? { categories.first { $0.id == id } }

    private func shift(_ months: Int) {
        let d = Calendar.current.date(byAdding: .month, value: months, to: month.start)!
        withAnimation(.snappy) { month = Calendar.current.dateInterval(of: .month, for: d)! }
    }

    var body: some View {
        let spent = total("expense", in: inMonth)
        let earned = total("income", in: inMonth)
        // «Por revisar» counts every space from the personal summary; the review list is merged too.
        let pending = (Spaces.valid(spaceM).isEmpty ? allMovements : movements).filter(\.isPendingReview).count
        let brain = Smart.brain(movements: movements, categories: categories)
        // With the person's answers: «no» stays out of the estimate (docs/design/fixed-charge-confirmation.md).
        let recurring = FixedChoices.answered(brain.recurring, allChoices, space: Spaces.valid(spaceM))
        let projection = month.contains(Date())
            ? Insights.projectMonth(movements.map(\.dto), recurring: recurring.filter { $0.choice != "no" }, currency: cur) : nil
        let ym = MoneyTools.month(month.start)
        let here = Spaces.valid(spaceM)
        // The personal plan includes what the person puts into each shared space (docs/adr/0009-money-across-spaces.md).
        let plan = PlanTools.plan(allLines.inSpace(here).filter { $0.month == ym }.map(\.dto), yearly: allYearly.inSpace(here).map(\.dto),
                                  movements.map(\.dto), month: ym,
                                  extra: here.isEmpty ? Aporte.lines(ym, lines: allLines, movements: allMovements) : [])
            .byCurrency.first { $0.currency == cur }
        let prevStart = Calendar.current.date(byAdding: .month, value: -1, to: month.start)!
        let hadLastMonth = movements.contains { $0.kind == "expense" && $0.currency == cur && $0.occurredAt >= prevStart && $0.occurredAt < month.start }
        // The order follows the questions (docs/design/ux-journeys.md): how am I doing, what do I have
        // to do, where does the money go; the rest only when it has something to say.
        ScrollView {
            VStack(spacing: 16) {
                header
                if here.isEmpty {
                    TabsNotice(movements: movements)
                    FirstWeekCard()
                }
                CloseCard(movements: movements)
                NudgeCard(movements: movements, recurring: recurring, currency: cur)
                hero(spent: spent, earned: earned, projection: projection, plan: plan)
                TodayCard(movements: movements, pending: pending) { showReview = true }
                HomeCard(month: ym) { openSpace = $0 }
                BudgetsCard(currency: cur, movements: movements)
                if spent > 0 || hadLastMonth { PaceCard(month: month, currency: cur, movements: movements) }
                categoriesCard(spent: spent)
                PotsCard(movements: movements)
                DebtsCard()
                recentCard
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .background(Theme.background)
        // Inside a shared space the bar brings the way back to «Tu mes».
        .toolbar(here.isEmpty ? .hidden : .automatic, for: .navigationBar)
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await sync.sync() }
        .navigationDestination(isPresented: $showPlan) { PlanView(month: MoneyTools.month(month.start)).environment(\.harinaSpace, here) }
        .navigationDestination(isPresented: $showReview) { ReviewView().environment(\.harinaSpace, here) }
        .navigationDestination(item: $openSpace) { sp in MonthView(tab: $tab).environment(\.harinaSpace, sp) }
    }

    private func headline(_ plan: PlanTools.CurrencyPlan, past: Bool) -> String {
        let gap = Formatting.money(max(0, plan.plannedClose - plan.estimatedClose), cur)
        switch (past, plan.level) {
        case (false, .ok): return L("month.status.now.ok")
        case (false, .watch): return String(localized: "month.status.now.watch \(gap)")
        case (false, _): return L("month.status.now.over")
        case (true, .ok): return L("month.status.past.ok")
        case (true, .watch): return String(localized: "month.status.past.watch \(gap)")
        case (true, _): return L("month.status.past.over")
        }
    }

    private var header: some View {
        HStack(alignment: .bottom) {
            VStack(alignment: .leading, spacing: 2) {
                Text(Greeting.key).font(.subheadline.weight(.semibold)).foregroundStyle(.secondary)
                let here = Spaces.valid(spaceM)
                Group {
                    if !here.isEmpty { Text(verbatim: Spaces.name(here)) } else if Spaces.multi { Text("month.titleYours") } else { Text("month.title") }
                }
                .font(.largeTitle.weight(.heavy)).tracking(-0.8)
                if !here.isEmpty {
                    Label(Spaces.whoSees(here), systemImage: "person.2.fill").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                }
            }
            Spacer()
            HStack(spacing: 2) {
                Button { shift(-1) } label: { Image(systemName: "chevron.left").frame(width: 32, height: 32) }
                    .accessibilityLabel("month.previous")
                Text(Formatting.shortMonth(month.start)).font(.subheadline.weight(.bold)).frame(minWidth: 70)
                Button { shift(1) } label: { Image(systemName: "chevron.right").frame(width: 32, height: 32) }
                    .accessibilityLabel("month.next")
            }
            .buttonStyle(.plain)
            .padding(4)
            .background(Theme.card, in: Capsule())
        }
        .padding(.top, 8)
    }

    /// «How am I doing?»: one sentence against the plan, what was spent of what was planned, and the
    /// estimated close the plan page and the assistant also show (docs/design/ux-journeys.md).
    private func hero(spent: Int64, earned: Int64, projection: MonthProjection?, plan: PlanTools.CurrencyPlan?) -> some View {
        let planned = plan.map { $0.level != .none } ?? false
        let past = MoneyTools.month(month.start) < MoneyTools.month(Date())
        let close: Int64? = planned ? plan?.estimatedClose
            : (projection != nil && earned > 0 ? earned - (projection?.projected ?? 0) - (plan?.setAside ?? 0) : nil)
        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("month.spentIn \(Formatting.monthName(month.start))").font(.subheadline.weight(.semibold)).opacity(0.9)
                Spacer()
                if currencies.count > 1 {
                    HStack(spacing: 0) {
                        ForEach(currencies, id: \.self) { c in
                            Button { withAnimation(.snappy) { currency = c } } label: {
                                Text(verbatim: c).font(.caption.weight(.bold)).padding(.horizontal, 10).padding(.vertical, 5)
                                    .foregroundStyle(c == cur ? Color(hex: 0x1A1030) : .white)
                                    .background(c == cur ? Color.white : Color.clear, in: Capsule())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(3)
                    .background(.black.opacity(0.16), in: Capsule())
                }
            }
            if let plan, planned {
                Text(verbatim: headline(plan, past: past)).font(.headline)
            }
            Text(Formatting.money(spent, cur))
                .font(.system(size: 46, weight: .heavy, design: .default))
                .monospacedDigit()
                .tracking(-1.5)
                .minimumScaleFactor(0.5)
                .lineLimit(1)
                .contentTransition(.numericText())
            if let plan, planned {
                if plan.plannedExpense > 0 {
                    VStack(alignment: .leading, spacing: 6) {
                        GeometryReader { geo in
                            ZStack(alignment: .leading) {
                                Capsule().fill(.white.opacity(0.25))
                                Capsule().fill(.white)
                                    .frame(width: geo.size.width * min(1, Double(spent) / Double(max(plan.plannedExpense, 1))))
                            }
                        }
                        .frame(height: 8)
                        Text("month.ofPlanned \(Formatting.money(plan.plannedExpense, cur))").font(.footnote.weight(.semibold)).opacity(0.9)
                    }
                }
            } else {
                ComparisonPill(month: month, currency: cur, spent: spent, movements: movements)
                if let projection, spent > 0 {
                    Text("month.projection \(Formatting.money(projection.projected, cur))")
                        .font(.footnote.weight(.semibold)).opacity(0.92)
                }
            }
            HStack(spacing: 10) {
                if let close {
                    heroStat(past ? "month.closed" : "month.close", Formatting.money(close, cur))
                }
                heroStat("month.income", Formatting.money(earned, cur))
            }
            .padding(.top, 6)
        }
        .contentShape(Rectangle())
        .onTapGesture { if planned { showPlan = true } }
        .foregroundStyle(.white)
        .padding(20)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background {
            ZStack {
                Theme.brand
                Circle().fill(.white.opacity(0.22)).blur(radius: 50).frame(width: 260).offset(x: 140, y: -120)
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: 26, style: .continuous))
        .shadow(color: Color(hex: 0xFF4F6D).opacity(0.3), radius: 24, y: 12)
    }

    private func heroStat(_ title: LocalizedStringKey, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).font(.caption.weight(.semibold)).opacity(0.85)
            Text(value).font(.headline).monospacedDigit().lineLimit(1).minimumScaleFactor(0.6)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(.white.opacity(0.16), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    }

    private func categoriesCard(spent: Int64) -> some View {
        let groups = Dictionary(grouping: inMonth.filter { $0.kind == "expense" && $0.currency == cur }) { $0.categoryId ?? "" }
            .map { CategoryTotal(id: $0.key, total: $0.value.reduce(Int64(0)) { $0 + $1.amountMinor }) }
            .sorted { $0.total > $1.total }
        return VStack(alignment: .leading, spacing: 14) {
            Text("month.byCategory").font(.headline)
            if groups.isEmpty {
                EmptyState(emoji: "🌾", title: "month.emptyTitle", text: "month.empty")
            } else {
                HStack(spacing: 18) {
                    Chart(groups) { g in
                        SectorMark(angle: .value("chart.amount", g.total), innerRadius: .ratio(0.7), angularInset: 1.5)
                            .cornerRadius(3)
                            .foregroundStyle(Looks.of(category(g.id)).from)
                    }
                    .frame(width: 120, height: 120)
                    VStack(alignment: .leading, spacing: 4) {
                        Text("month.spentIn \(Formatting.monthName(month.start))").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                        Text(Formatting.money(spent, cur)).font(.title3.weight(.heavy)).monospacedDigit().minimumScaleFactor(0.6)
                    }
                }
                ForEach(groups) { g in
                    let c = category(g.id)
                    let look = Looks.of(c)
                    HStack(spacing: 12) {
                        Tile(look: look, size: 34)
                        VStack(alignment: .leading, spacing: 6) {
                            HStack {
                                Text(c?.displayName ?? String(localized: "category.none")).font(.subheadline.weight(.semibold))
                                Spacer()
                                Text(Formatting.money(g.total, cur)).font(.subheadline.weight(.semibold)).monospacedDigit()
                            }
                            GeometryReader { geo in
                                ZStack(alignment: .leading) {
                                    Capsule().fill(Theme.fill)
                                    Capsule().fill(look.gradient)
                                        .frame(width: max(4, geo.size.width * CGFloat(g.total) / CGFloat(max(spent, 1))))
                                }
                            }
                            .frame(height: 6)
                        }
                    }
                }
            }
        }
        .card()
    }

    @ViewBuilder private var recentCard: some View {
        let recent = Array(inMonth.prefix(8))
        if !recent.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text("month.recent").font(.headline)
                    Spacer()
                    Button("month.seeAll") { tab = 1 }.font(.subheadline.weight(.semibold))
                }
                DayGroups(movements: recent, categories: categories)
            }
            .card()
        }
    }
}

struct CategoryTotal: Identifiable {
    let id: String
    let total: Int64
}

enum Greeting {
    static var key: LocalizedStringKey {
        let h = Calendar.current.component(.hour, from: Date())
        return h < 12 ? "greeting.morning" : h < 19 ? "greeting.afternoon" : "greeting.evening"
    }
}

/// "12 % less than October at this point": spending so far against the same day last month.
struct ComparisonPill: View {
    let month: DateInterval
    let currency: String
    let spent: Int64
    let movements: [Movement]

    var body: some View {
        let cal = Calendar.current
        let prevStart = cal.date(byAdding: .month, value: -1, to: month.start)!
        let isThis = month.contains(Date())
        let day = cal.component(.day, from: Date())
        let prev = movements.filter {
            $0.kind == "expense" && $0.currency == currency && $0.occurredAt >= prevStart && $0.occurredAt < month.start
                && (!isThis || cal.component(.day, from: $0.occurredAt) <= day)
        }.reduce(Int64(0)) { $0 + $1.amountMinor }
        let name = Formatting.monthName(prevStart)
        HStack(spacing: 5) {
            if prev == 0 {
                Image(systemName: "sparkles")
                Text("month.vsNone")
            } else {
                let diff = Double(spent - prev) / Double(prev)
                let pct = abs(diff).formatted(.percent.precision(.fractionLength(0)))
                Image(systemName: diff < 0 ? Symbol.down : Symbol.up)
                if diff < 0 { Text("month.vsLess \(pct) \(name)") } else { Text("month.vsMore \(pct) \(name)") }
            }
        }
        .font(.caption.weight(.bold))
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(.white.opacity(0.2), in: Capsule())
    }
}

/// Cumulative spending this month against last month.
struct PaceCard: View {
    let month: DateInterval
    let currency: String
    let movements: [Movement]

    struct Point: Identifiable {
        let id: String
        let day: Int
        let value: Double
        let series: String
    }

    private func cumulative(_ interval: DateInterval, upTo limit: Int?) -> [Point] {
        let cal = Calendar.current
        let days = cal.range(of: .day, in: .month, for: interval.start)?.count ?? 30
        var perDay = Array(repeating: Int64(0), count: days + 1)
        for m in movements where m.kind == "expense" && m.currency == currency && interval.contains(m.occurredAt) {
            perDay[cal.component(.day, from: m.occurredAt)] += m.amountMinor
        }
        var acc: Int64 = 0
        let series = interval == month ? "cur" : "prev"
        return (1...min(days, limit ?? days)).map { d in
            acc += perDay[d]
            return Point(id: "\(series)-\(d)", day: d, value: Double(acc), series: series)
        }
    }

    var body: some View {
        let prevStart = Calendar.current.date(byAdding: .month, value: -1, to: month.start)!
        let prev = Calendar.current.dateInterval(of: .month, for: prevStart)!
        let today = month.contains(Date()) ? Calendar.current.component(.day, from: Date()) : nil
        let cur = cumulative(month, upTo: today)
        let last = cumulative(prev, upTo: nil)
        VStack(alignment: .leading, spacing: 12) {
            Text("month.pace").font(.headline)
            Chart {
                ForEach(last) { p in
                    LineMark(x: .value("chart.day", p.day), y: .value("chart.amount", p.value), series: .value("chart.series", p.series))
                        .foregroundStyle(Color.secondary.opacity(0.6))
                        .lineStyle(StrokeStyle(lineWidth: 2, dash: [4, 5]))
                        .interpolationMethod(.monotone)
                }
                ForEach(cur) { p in
                    AreaMark(x: .value("chart.day", p.day), y: .value("chart.amount", p.value))
                        .foregroundStyle(LinearGradient(colors: [Color(hex: 0xFF4F6D).opacity(0.3), .clear], startPoint: .top, endPoint: .bottom))
                        .interpolationMethod(.monotone)
                    LineMark(x: .value("chart.day", p.day), y: .value("chart.amount", p.value), series: .value("chart.series", p.series))
                        .foregroundStyle(Theme.brandHorizontal)
                        .lineStyle(StrokeStyle(lineWidth: 3, lineCap: .round, lineJoin: .round))
                        .interpolationMethod(.monotone)
                }
                if let lastPoint = cur.last {
                    PointMark(x: .value("chart.day", lastPoint.day), y: .value("chart.amount", lastPoint.value))
                        .symbolSize(90)
                        .foregroundStyle(Color(hex: 0xFF4F6D))
                }
            }
            .chartYAxis(.hidden)
            .chartXScale(domain: 1...31)
            .chartXAxis { AxisMarks(values: [1, 15, 31]) }
            .frame(height: 150)
            HStack(spacing: 16) {
                Label { Text("month.thisMonth") } icon: { Capsule().fill(Theme.brandHorizontal).frame(width: 14, height: 3) }
                Label { Text("month.lastMonth") } icon: { Capsule().fill(Color.secondary).frame(width: 14, height: 3) }
            }
            .font(.caption.weight(.semibold))
            .foregroundStyle(.secondary)
        }
        .card()
    }
}

struct EmptyState: View {
    let emoji: String
    let title: LocalizedStringKey
    let text: LocalizedStringKey
    var body: some View {
        VStack(spacing: 6) {
            Text(verbatim: emoji).font(.system(size: 44))
            Text(title).font(.headline)
            Text(text).font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 24)
    }
}

// MARK: - Movements

struct MovementRow: View {
    let movement: Movement
    let category: CategoryItem?

    var body: some View {
        HStack(spacing: 12) {
            Tile(look: (movement.kind == "income" || movement.kind == "saving" || movement.kind == "withdrawal") && category == nil ? Looks.income : Looks.of(category))
            VStack(alignment: .leading, spacing: 2) {
                Text(movement.merchant ?? movement.note ?? (movement.kind == "saving" ? L("pots.saving") : movement.kind == "withdrawal" ? L("pots.withdrawal") : category?.displayName ?? String(localized: "category.none")))
                    .font(.body.weight(.semibold)).lineLimit(1)
                HStack(spacing: 4) {
                    SpaceTag(space: movement.space)
                    if movement.source == "apple_pay" { Image(systemName: "bolt.fill").foregroundStyle(Theme.warn).font(.caption2) }
                    if movement.categoryAuto == 1 {
                        Image(systemName: "sparkles").foregroundStyle(Color(hex: 0xFF4F6D)).font(.caption2).accessibilityLabel("auto.mark")
                    }
                    // Income needs no category, so it does not say «Sin categoría».
                    // «Tarjeta de Ana» when someone else's card paid it (docs/adr/0009-money-across-spaces.md).
                    Text(verbatim: [category?.displayName ?? (movement.kind == "income" ? L("form.income") : String(localized: "category.none")),
                                    Spaces.cardOf(movement), Spaces.cardOf(movement) == nil ? Spaces.addedBy(movement) : nil]
                        .compactMap { $0 }.joined(separator: " · ")).lineLimit(1)
                }
                .font(.caption)
                .foregroundStyle(.secondary)
            }
            Spacer(minLength: 8)
            VStack(alignment: .trailing, spacing: 2) {
                if movement.needsReview && movement.amountMinor == 0, let raw = movement.rawAmount {
                    Text("review.fixAmount").font(.caption2.weight(.bold)).foregroundStyle(Theme.warn)
                    Text(verbatim: raw).font(.body.weight(.bold))
                } else {
                    Text((movement.kind == "income" ? "+" : "") + Formatting.money(movement.amountMinor, movement.currency))
                        .font(.body.weight(.bold)).monospacedDigit()
                        .foregroundStyle(movement.kind == "income" ? Theme.earn : Color.primary)
                }
                if movement.dirty {
                    Image(systemName: "icloud.slash").font(.caption2).foregroundStyle(.tertiary).accessibilityLabel("sync.pending")
                }
            }
        }
        .contentShape(Rectangle())
    }
}

struct DayGroup: Identifiable {
    let day: Date
    let list: [Movement]
    var id: Date { day }
}

/// Movements grouped by day, with the day's spending. Tap to edit; hold for Editar and Borrar.
struct DayGroups: View {
    let movements: [Movement]
    let categories: [CategoryItem]
    @State private var editing: Movement?
    @State private var deleting: Movement?

    var body: some View {
        let days = Dictionary(grouping: movements) { Calendar.current.startOfDay(for: $0.occurredAt) }
            .map { DayGroup(day: $0.key, list: $0.value) }
            .sorted { $0.day > $1.day }
        VStack(alignment: .leading, spacing: 4) {
            ForEach(days) { group in
                HStack {
                    Text(Formatting.dayHeader(group.day)).textCase(.uppercase)
                    Spacer()
                    // Spaces are never added up (docs/design/one-view.md).
                    if Set(group.list.map(\.space)).count == 1 { Text(Formatting.dayTotals(group.list)).monospacedDigit() }
                }
                .font(.caption.weight(.bold))
                .foregroundStyle(.secondary)
                .padding(.top, 10)
                ForEach(group.list.sorted { $0.occurredAt > $1.occurredAt }) { m in
                    Button { editing = m } label: {
                        MovementRow(movement: m, category: categories.first { $0.space == m.space && $0.id == m.categoryId })
                    }
                    .buttonStyle(.plain)
                    .padding(.vertical, 5)
                    .movementRowActions(m, editing: $editing, deleting: $deleting)
                }
            }
        }
        .movementEditing(editing: $editing, deleting: $deleting)
    }
}

/// Hold a movement: Editar, Borrar.
private struct MovementRowActions: ViewModifier {
    let movement: Movement
    @Binding var editing: Movement?
    @Binding var deleting: Movement?

    func body(content: Content) -> some View {
        content.contextMenu {
            Button { editing = movement } label: { Label("form.edit", systemImage: "pencil") }
            Button(role: .destructive) { deleting = movement } label: { Label("form.delete", systemImage: "trash") }
        }
    }
}

/// Opens the editor for `editing` and confirms before deleting `deleting` (a tombstone that syncs).
private struct MovementEditing: ViewModifier {
    @Binding var editing: Movement?
    @Binding var deleting: Movement?
    @Environment(\.modelContext) private var context
    /// Only to call sync(): observing SyncService would rebuild this view on every sync step.
    private var sync: SyncService { SyncService.shared }

    func body(content: Content) -> some View {
        content
            .navigationDestination(item: $editing) { MovementForm(movement: $0) }
            .confirmationDialog("form.confirmDelete",
                                isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
                                titleVisibility: .visible) {
                Button("form.delete", role: .destructive) {
                    if let m = deleting { MovementActions.delete(m, context) }
                    deleting = nil
                    Task { await sync.sync() }
                }
            }
    }
}

extension View {
    func movementRowActions(_ m: Movement, editing: Binding<Movement?>, deleting: Binding<Movement?>) -> some View {
        modifier(MovementRowActions(movement: m, editing: editing, deleting: deleting))
    }

    func movementEditing(editing: Binding<Movement?>, deleting: Binding<Movement?>) -> some View {
        modifier(MovementEditing(editing: editing, deleting: deleting))
    }
}

enum MovementActions {
    /// Deleting is a tombstone, so iPhones and the web receive it when they sync.
    @MainActor
    static func delete(_ m: Movement, _ context: ModelContext) {
        withAnimation(.snappy) {
            m.deleted = true
            m.touch()
            try? context.save()
        }
    }
}

/// docs/design/one-view.md: every space in one list, with «Todo», «Personal», «Casa» chips; the search
/// looks in all of them. Inside a shared space, only that space.
struct MovementsView: View {
    @Query(filter: #Predicate<Movement> { $0.deleted == false }, sort: \Movement.occurredAt, order: .reverse)
    private var allMovements: [Movement]
    @Environment(\.harinaSpace) private var spaceM
    @State private var spaceFilter: String?
    private var scope: String? { Spaces.valid(spaceM).isEmpty ? spaceFilter : Spaces.valid(spaceM) }
    private var movements: [Movement] { scope.map { allMovements.inSpace($0) } ?? allMovements }
    @Query(filter: #Predicate<CategoryItem> { $0.deleted == false }) private var allCategories: [CategoryItem]
    private func category(_ m: Movement) -> CategoryItem? { allCategories.first { $0.space == m.space && $0.id == m.categoryId } }
    @State private var query = ""
    @State private var filter = "all"
    @State private var editing: Movement?
    @State private var deleting: Movement?
    static let filters = ["all", "expense", "income", "apple_pay", "review"]

    private var filtered: [Movement] {
        let q = MerchantKey.normalize(query)
        return movements.filter { m in
            (filter == "all" || (filter == "review" ? m.isPendingReview : m.kind == filter || m.source == filter))
                && (q.isEmpty || MerchantKey.normalize("\(m.merchant ?? "") \(m.note ?? "") \(category(m)?.displayName ?? "")").contains(q))
        }
    }

    var body: some View {
        let days = Dictionary(grouping: Array(filtered.prefix(300))) { Calendar.current.startOfDay(for: $0.occurredAt) }
            .map { DayGroup(day: $0.key, list: $0.value) }
            .sorted { $0.day > $1.day }
        let pending = movements.filter(\.isPendingReview).count
        List {
            if pending > 0 {
                Section {
                    NavigationLink { ReviewView() } label: {
                        HStack(spacing: 12) {
                            IconTile(systemName: "tray.fill", colors: [Color(hex: 0xFFB547), Color(hex: 0xFF7A45)], size: 34)
                            VStack(alignment: .leading, spacing: 2) {
                                Text("month.reviewTitle \(pending)").font(.body.weight(.semibold))
                                Text("month.reviewSub").font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
            }
            Section {
                if Spaces.multi && Spaces.valid(spaceM).isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            Button { withAnimation(.snappy) { spaceFilter = nil } } label: { Text("spaces.all") }
                                .buttonStyle(ChipStyle(selected: spaceFilter == nil))
                            ForEach(Spaces.all, id: \.self) { sp in
                                Button { withAnimation(.snappy) { spaceFilter = sp } } label: {
                                    Label(Spaces.name(sp), systemImage: sp.isEmpty ? "person.fill" : "person.2.fill")
                                }
                                .buttonStyle(ChipStyle(selected: spaceFilter == sp))
                            }
                        }
                    }
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets())
                }
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(Self.filters, id: \.self) { f in
                            Button { withAnimation(.snappy) { filter = f } } label: { Text(L("movements.filter." + f)) }
                                .buttonStyle(ChipStyle(selected: filter == f))
                        }
                    }
                }
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets())
            }
            if days.isEmpty {
                EmptyState(emoji: "🔎", title: "movements.title", text: "movements.empty")
                    .listRowBackground(Color.clear)
            }
            ForEach(days) { group in
                Section {
                    ForEach(group.list.sorted { $0.occurredAt > $1.occurredAt }) { m in
                        Button { editing = m } label: {
                            MovementRow(movement: m, category: category(m))
                        }
                        .buttonStyle(.plain)
                        // Swipe left to delete, right to edit; or hold for both.
                        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                            Button { deleting = m } label: { Label("form.delete", systemImage: "trash") }
                                .tint(.red)
                        }
                        .swipeActions(edge: .leading) {
                            Button { editing = m } label: { Label("form.edit", systemImage: "pencil") }
                                .tint(Color(hex: 0x4C8DFF))
                        }
                        .movementRowActions(m, editing: $editing, deleting: $deleting)
                    }
                } header: {
                    HStack {
                        Text(Formatting.dayHeader(group.day))
                        Spacer()
                        // Spaces are never added up (docs/design/one-view.md).
                        if Set(group.list.map(\.space)).count == 1 { Text(Formatting.dayTotals(group.list)).monospacedDigit() }
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(Theme.background)
        .navigationTitle("movements.title")
        .searchable(text: $query, prompt: Text("movements.search"))
        .movementEditing(editing: $editing, deleting: $deleting)
    }
}

// MARK: - Review

/// «Por revisar» of every space (or of the one in view). Any category fits, personal or shared, unless
/// the movement's pot, shared card or payer fixes its space (docs/design/shared-by-category.md).
struct ReviewView: View {
    @Environment(\.modelContext) private var context
    @Query(filter: #Predicate<Movement> { $0.deleted == false }, sort: \Movement.occurredAt, order: .reverse)
    private var allMovements: [Movement]
    @Environment(\.harinaSpace) private var spaceM
    private var movements: [Movement] { Spaces.valid(spaceM).isEmpty ? allMovements : allMovements.inSpace(Spaces.valid(spaceM)) }
    @Query(filter: #Predicate<CategoryItem> { $0.deleted == false }) private var allCategories: [CategoryItem]
    /// Only to call sync(): observing SyncService would rebuild this view on every sync step.
    private var sync: SyncService { SyncService.shared }
    @State private var moveFailed = false
    @State private var pendingShared: CategoryItem?
    @State private var pendingMovement: Movement?

    var body: some View {
        let pending = movements.filter(\.isPendingReview)
        let brain = Smart.everywhere(movements: allMovements, categories: allCategories)
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if pending.isEmpty {
                    EmptyState(emoji: "🎉", title: "review.emptyTitle", text: "review.empty").card()
                } else {
                    Text("review.intro").font(.subheadline).foregroundStyle(.secondary)
                    ForEach(pending) { m in
                        // The decision model ranks the categories; the best one is highlighted when it is likely.
                        let only = Placement.fixed(m)
                        let ranking = m.needsReview ? (best: CategoryItem?.none, ranked: [CategoryItem]())
                            : brain.ranking(for: m, suggested: m.suggestedCategoryId.map { $0.contains(":") ? $0 : Spaces.uid(m.space, $0) }, only: only)
                        let suggestion = ranking.best
                        VStack(alignment: .leading, spacing: 12) {
                            NavigationLink { MovementForm(movement: m) } label: {
                                MovementRow(movement: m, category: nil)
                            }
                            .buttonStyle(.plain)
                            if m.needsReview {
                                NavigationLink { MovementForm(movement: m) } label: {
                                    Label("review.fixAmount", systemImage: "pencil").frame(maxWidth: .infinity)
                                }
                                .buttonStyle(ChipStyle())
                            } else {
                                ScrollView(.horizontal, showsIndicators: false) {
                                    HStack(spacing: 8) {
                                        ForEach(ranking.ranked, id: \.uid) { c in
                                            Button { assign(c, to: m) } label: {
                                                HStack(spacing: 5) {
                                                    if c.uid == suggestion?.uid { Image(systemName: "sparkles") } else { Text(verbatim: Looks.of(c).glyph) }
                                                    Text(c.displayName)
                                                    if Spaces.multi && Spaces.isShared(c.space) { Image(systemName: "person.2.fill").font(.caption2) }
                                                }
                                            }
                                            .buttonStyle(ChipStyle(highlighted: c.uid == suggestion?.uid))
                                        }
                                    }
                                }
                            }
                        }
                        .card()
                        .transition(.asymmetric(insertion: .opacity, removal: .move(edge: .leading).combined(with: .opacity)))
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .background(Theme.background)
        .navigationTitle("review.title")
        .sensoryFeedback(.success, trigger: pending.count)
        .alert("spaces.moveFailed", isPresented: $moveFailed) {}
        .alert(Text(verbatim: SharedOnce.message(pendingShared?.space ?? "")), isPresented: Binding(
            get: { pendingShared != nil },
            set: { if !$0 { pendingShared = nil; pendingMovement = nil } })) {
            Button("spaces.firstSharedYes") {
                if let c = pendingShared, let m = pendingMovement {
                    SharedOnce.seen(c.space)
                    pendingShared = nil; pendingMovement = nil
                    assign(c, to: m)
                }
            }
            Button("app.cancel", role: .cancel) {}
        }
    }

    private func assign(_ c: CategoryItem, to m: Movement) {
        if c.space == m.space {
            withAnimation(.snappy) {
                m.setCategory(byPerson: c.id)
                m.touch()
                try? context.save()
            }
            Task { await sync.sync() }
            return
        }
        // A category of another space takes the movement there (it needs the server).
        if SharedOnce.needed(c.space) { pendingShared = c; pendingMovement = m; return }
        Task {
            if !(await Placement.apply(c.uid, to: m, context: context)) { moveFailed = true }
        }
    }
}
