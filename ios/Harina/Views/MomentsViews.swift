// SPDX-License-Identifier: MPL-2.0
import HarinaKit
import SwiftData
import SwiftUI

// The monthly moments and the shared spaces in the summary (docs/design/ux-journeys.md, phase 3),
// and the one-time notice that the tabs changed (phase 2).

private func saveAndSync(_ context: ModelContext) {
    try? context.save()
    Task {
        await SyncService.shared.sync()
        await Reminders.reschedule()
    }
}

/// «Así cerró noviembre»: in the first days of a month, the last one against its plan, the lines that
/// went over, the plan carried forward at what was spent, and what is left to save.
struct CloseCard: View {
    let movements: [Movement]
    @Environment(\.modelContext) private var context
    @Query(filter: #Predicate<PlanLineItem> { $0.deleted == false }) private var allLines: [PlanLineItem]
    @Query(filter: #Predicate<YearlyItem> { $0.deleted == false }) private var allYearly: [YearlyItem]
    @Environment(\.harinaSpace) private var space
    /// "space:month" of each close already put away, comma separated.
    @AppStorage("closeSeen") private var seen = ""

    var body: some View {
        let now = Date()
        let here = Spaces.valid(space)
        let thisMonth = MoneyTools.month(now)
        let prev = PlanTools.shiftMonth(thisMonth, -1)
        let key = "\(here):\(prev)"
        let lines = allLines.inSpace(here)
        let prevLines = lines.filter { $0.month == prev }
        let st = PlanTools.plan(prevLines.map(\.dto), yearly: allYearly.inSpace(here).map(\.dto), movements.map(\.dto), month: prev)
        let rows = st.byCurrency.filter { $0.level != .none }
        let early = Calendar.current.component(.day, from: now) <= 10
        if early && !rows.isEmpty && !seen.split(separator: ",").contains(Substring(key)) {
            let over = Array(prevLines.filter { st.lineStatus[$0.id]?.level == .over }
                .sorted { (st.lineStatus[$0.id]?.left ?? 0) < (st.lineStatus[$1.id]?.left ?? 0) }.prefix(3))
            let planned = lines.contains { $0.month == thisMonth }
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    Text("close.title \(PlanText.monthName(prev))").font(.headline)
                    Spacer()
                    Button("close.hide") { seen = seen.isEmpty ? key : seen + "," + key }
                        .font(.subheadline.weight(.semibold))
                }
                ForEach(rows, id: \.currency) { c in
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(levelKey(c.level)).font(.body.weight(.semibold))
                            Text("close.planned \(Formatting.money(c.plannedClose, c.currency))").font(.caption).foregroundStyle(.secondary)
                        }
                        Spacer()
                        Text(verbatim: Formatting.money(c.estimatedClose, c.currency)).font(.body.weight(.bold)).monospacedDigit()
                            .foregroundStyle(c.level == .over ? Theme.spend : c.level == .watch ? Theme.warn : Color.primary)
                    }
                }
                if !over.isEmpty {
                    Text("close.over").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                    ForEach(over, id: \.uid) { l in
                        HStack {
                            Text(verbatim: l.name)
                            Spacer()
                            Text(verbatim: String(localized: "budgets.over \(Formatting.money(-(st.lineStatus[l.id]?.left ?? 0), l.currency))"))
                                .foregroundStyle(Theme.spend).monospacedDigit()
                        }
                        .font(.subheadline)
                    }
                }
                if !planned {
                    Button { copy(lines, st, to: thisMonth) } label: {
                        Label("close.copy \(PlanText.monthName(thisMonth))", systemImage: "doc.on.doc").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    Text("close.copyHint").font(.caption).foregroundStyle(.secondary)
                }
                if rows.contains(where: { $0.estimatedClose > 0 }) {
                    NavigationLink { PotsView() } label: { Text("close.save").frame(maxWidth: .infinity) }
                        .buttonStyle(.bordered)
                }
            }
            .card()
        }
    }

    private func levelKey(_ level: PlanTools.PlanLevel) -> LocalizedStringKey {
        switch level {
        case .ok: return "close.level.ok"
        case .watch: return "close.level.watch"
        default: return "close.level.over"
        }
    }

    private func copy(_ lines: [PlanLineItem], _ st: PlanTools.PlanState, to month: String) {
        for dto in PlanTools.copy(lines.map(\.dto), to: month, now: SyncRules.now(), actual: st.actual, newId: { UUID().uuidString }) {
            context.insert(PlanLineItem(dto, dirty: true))
        }
        saveAndSync(context)
    }
}

/// Under «Tu mes», one block per shared space (docs/design/one-view.md): its plan's close, what is due
/// there this week, and what the person put in against their aporte. A tap opens that space.
struct HomeCard: View {
    let month: String
    let open: (String) -> Void
    @Query(filter: #Predicate<PlanLineItem> { $0.deleted == false }) private var lines: [PlanLineItem]
    @Query(filter: #Predicate<YearlyItem> { $0.deleted == false }) private var yearly: [YearlyItem]
    @Query(filter: #Predicate<ReminderItem> { $0.deleted == false }) private var reminders: [ReminderItem]
    @Query(filter: #Predicate<Movement> { $0.deleted == false }) private var movements: [Movement]
    @Environment(\.harinaSpace) private var space

    var body: some View {
        let shared = Spaces.shared
        if Spaces.valid(space).isEmpty && !shared.isEmpty {
            let mine = Aporte.lines(month, lines: lines, movements: movements)
            VStack(spacing: 12) {
                ForEach(shared, id: \.id) { sp in
                    let local = Spaces.local(sp.id)
                    Button { open(local) } label: {
                        HStack(spacing: 12) {
                            IconTile(systemName: "person.2.fill", colors: [Color(hex: 0x22C58B), Color(hex: 0x0EA5A4)], size: 34)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(verbatim: Spaces.name(local)).font(.body.weight(.semibold))
                                Text(verbatim: summary(local)).font(.caption).foregroundStyle(.secondary).monospacedDigit()
                                ForEach(mine.filter { $0.space == sp.id }) { l in
                                    Text("home.put \(Formatting.money(l.actual, l.currency)) \(Formatting.money(l.amount, l.currency))")
                                        .font(.caption).foregroundStyle(.secondary).monospacedDigit()
                                }
                                Text(verbatim: Spaces.whoSees(local)).font(.caption2).foregroundStyle(.tertiary)
                            }
                            Spacer()
                            Image(systemName: "chevron.right").foregroundStyle(.tertiary)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
            .card()
        }
    }

    private func summary(_ sp: String) -> String {
        let ym = month
        let st = PlanTools.plan(lines.inSpace(sp).filter { $0.month == ym }.map(\.dto), yearly: yearly.inSpace(sp).map(\.dto),
                                movements.inSpace(sp).map(\.dto), month: ym)
        var parts: [String] = []
        if let c = st.byCurrency.first(where: { $0.level != .none }) {
            let amount = Formatting.money(c.estimatedClose, c.currency)
            switch c.level {
            case .ok: parts.append(String(localized: "home.level.ok \(amount)"))
            case .watch: parts.append(String(localized: "home.level.watch \(amount)"))
            default: parts.append(String(localized: "home.level.over \(amount)"))
            }
        }
        let due = reminders.inSpace(sp).filter { let r = MoneyTools.reminder($0.dto); return r.status != .paid && r.days <= 7 }.count
            + yearly.inSpace(sp).filter { let y = PlanTools.yearly($0.dto); return y.status != .paid && y.days <= 7 }.count
        if due > 0 { parts.append(String(localized: "home.due \(due)")) }
        return parts.isEmpty ? L("home.nothing") : parts.joined(separator: " · ")
    }
}

/// Once, for people who used the old tabs: «Revisar» moved and «Plan» has its own tab.
struct TabsNotice: View {
    let movements: [Movement]
    @AppStorage("tabsNoticeSeen") private var seen = false

    var body: some View {
        if !seen, let cutoff = ISODate.date("2026-12-09T00:00:00Z"), movements.contains(where: { $0.occurredAt < cutoff }) {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: "sparkles").foregroundStyle(Theme.warn)
                Text("month.tabsMoved").font(.subheadline)
                Spacer(minLength: 4)
                Button("month.gotIt") { withAnimation(.snappy) { seen = true } }.font(.subheadline.weight(.semibold))
            }
            .card()
        }
    }
}

/// A card that just cut: what to pay by when, and how to check the statement with the assistant.
struct CardCutRow: View {
    let account: AccountItem
    let cycle: PlanTools.CardCycle
    @State private var help = false

    var body: some View {
        let amount = PlanText.amounts(cycle.statement ?? cycle.closed)
        let due = ISODate.day(from: cycle.due).map(Formatting.day) ?? cycle.due
        HStack(alignment: .top, spacing: 12) {
            IconTile(systemName: "creditcard.fill", colors: [Color(hex: 0x4C8DFF), Color(hex: 0x6A5CFF)], size: 34)
            VStack(alignment: .leading, spacing: 4) {
                Text("cards.cut \(account.name)").font(.body.weight(.semibold)).lineLimit(1)
                if amount.isEmpty {
                    Text("cards.cutNothing").font(.caption).foregroundStyle(.secondary)
                } else {
                    Text("cards.cutPay \(amount) \(due)").font(.caption).monospacedDigit().foregroundStyle(Theme.warn)
                }
                DisclosureGroup(isExpanded: $help) {
                    Text("cards.reconcileHow").font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                } label: {
                    Text("cards.reconcile").font(.caption.weight(.semibold))
                }
            }
        }
    }
}

enum CardCut {
    /// Days since a card's last cut-off ("2026-12-07"), in local days.
    static func daysSince(_ ymd: String, now: Date = Date()) -> Int? {
        let p = ymd.split(separator: "-").compactMap { Int($0) }
        let cal = Calendar.current
        guard p.count == 3, let d = cal.date(from: DateComponents(year: p[0], month: p[1], day: p[2])) else { return nil }
        return cal.dateComponents([.day], from: d, to: cal.startOfDay(for: now)).day
    }

    /// The two days after the cut-off, the card's row is about the statement.
    static func justCut(_ cycle: PlanTools.CardCycle) -> Bool {
        guard let d = daysSince(cycle.lastClosing) else { return false }
        return d >= 0 && d <= 2
    }
}
