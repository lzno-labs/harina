// SPDX-License-Identifier: MPL-2.0
import HarinaKit
import SwiftData
import SwiftUI

/// The decision model, its calibration and the recurring expenses, built from local data
/// (docs/design/fijos-y-categoria-automatica.md). Cheap enough to rebuild per screen.
struct Brain {
    let model: CategoryModel
    let calibration: Calibration
    let recurring: [Recurring]
    let categories: [CategoryItem]
    let stats: (auto: Int, corrected: Int, precision: Double?)
    /// Recent merchants the person categorized, for Apple Intelligence to follow their habits.
    let examples: [(merchant: String, category: String)]

    func category(_ id: String?) -> CategoryItem? { categories.first { $0.id == id } }

    /// Categories ranked by the model for a payment, and the one to highlight (suggest or act band).
    /// `suggested`: what Apple Intelligence or the hosted model proposed when the payment arrived;
    /// it goes first, ahead of the history's own guess.
    func ranking(for m: Movement, suggested: String? = nil) -> (best: CategoryItem?, ranked: [CategoryItem]) {
        let d = model.decide(calibration, DecisionState(m.dto))
        var ranked = d.ranked.compactMap { r in categories.first { $0.id == r.id } }
        var best = d.band == .ask ? nil : category(d.categoryId)
        if let s = category(suggested) {
            ranked = [s] + ranked.filter { $0.id != s.id }
            best = s
        }
        let rest = categories.filter { c in !ranked.contains { $0.id == c.id } }.sorted { $0.displayName < $1.displayName }
        return (best, ranked + rest)
    }
}

enum Smart {
    static func brain(movements: [Movement], categories: [CategoryItem], now: Date = Date()) -> Brain {
        let txs = movements.map(\.dto)
        let live = categories.filter { !$0.deleted }
        let active = Set(live.map(\.id))
        return Brain(model: CategoryModel.train(txs, active: active),
                     calibration: CategoryModel.calibrate(txs, active: active),
                     recurring: Insights.recurring(txs, now: now),
                     categories: live,
                     stats: CategoryModel.liveStats(txs),
                     examples: examples(txs, live))
    }

    /// Up to 40 distinct merchants, newest first, with the category the person gave them.
    static func examples(_ txs: [TransactionDTO], _ categories: [CategoryItem]) -> [(merchant: String, category: String)] {
        let active = Set(categories.map(\.id))
        var seen = Set<String>()
        var out: [(merchant: String, category: String)] = []
        for t in txs.filter({ CategoryModel.isLabel($0, active: active) }).sorted(by: { $0.occurred_at > $1.occurred_at }) {
            guard let m = t.merchant?.trimmingCharacters(in: .whitespacesAndNewlines), !m.isEmpty,
                  seen.insert(MerchantKey.normalize(m)).inserted,
                  let name = categories.first(where: { $0.id == t.category_id })?.displayName else { continue }
            out.append((String(m.prefix(60)), name))
            if out.count == 40 { break }
        }
        return out
    }

    /// The person's history first, then Apple Intelligence on the iPhone, or on devices without it the
    /// hosted decision model if the person agreed (docs/design/apple-intelligence.md,
    /// docs/design/hosted-decision-model.md). Only `act` assigns on its own.
    @MainActor
    static func categorize(_ dto: TransactionDTO, brain: Brain) async -> Decision {
        var d = brain.model.decide(brain.calibration, DecisionState(dto))
        guard d.band != .act else { return d }
        func pick(_ id: String, _ source: DecisionSource, sure: Bool) {
            d.categoryId = id
            d.source = source
            d.band = sure ? .act : .suggest
            d.ranked = [(id: id, p: 1)] + d.ranked.filter { $0.id != id }
        }
        if AppleIntelligence.status == .available {
            if AppSettings.appleIntelligence,
               let g = await AppleIntelligence.guess(merchant: dto.merchant, amount: Formatting.money(dto.amount_minor, dto.currency),
                                                     categories: brain.categories, examples: brain.examples) {
                pick(g.id, .ai, sure: g.sure)
            }
        } else if AppSettings.hostedDecider,
                  let h = await SyncService.shared.hostedCategory(merchant: dto.merchant, amountMinor: dto.amount_minor, currency: dto.currency),
                  brain.category(h.id) != nil {
            // Devices without Apple Intelligence, with the person's consent (docs/design/hosted-decision-model.md).
            pick(h.id, .hosted, sure: h.confidence >= AppSettings.hostedThreshold)
        }
        return d
    }

    /// The category to suggest in «Por revisar» when a decision was not sure enough to assign.
    static func suggestion(_ d: Decision) -> String? {
        d.band == .ask ? nil : d.categoryId
    }

    /// The decision model of one space: each space learns from its own movements and categories.
    @MainActor
    static func brain(_ context: ModelContext, space: String) -> Brain {
        let movements = (try? context.fetch(FetchDescriptor<Movement>(predicate: #Predicate { $0.deleted == false && $0.space == space }))) ?? []
        let categories = (try? context.fetch(FetchDescriptor<CategoryItem>(predicate: #Predicate { $0.deleted == false && $0.space == space }))) ?? []
        return brain(movements: movements, categories: categories)
    }
}

// MARK: - Recurring expenses

/// The person's answer to a detected charge (docs/design/fixed-charge-confirmation.md): only "yes"
/// counts as fixed, shows in Pagos and alerts the day before.
enum FixedChoices {
    static func answered(_ recurring: [Recurring], _ choices: [FixedChoiceItem], space: String) -> [Recurring] {
        Insights.withChoices(recurring, choices.inSpace(space).map(\.dto))
    }

    /// Saves "yes" or "no", or removes the answer (nil) so the charge is asked again.
    @MainActor
    static func set(_ r: Recurring, _ choice: String?, space: String, context: ModelContext) {
        let id = Insights.fixedId(r.key)
        let uid = Spaces.uid(space, id)
        if let c = try? context.fetch(FetchDescriptor<FixedChoiceItem>(predicate: #Predicate { $0.uid == uid })).first {
            if let choice {
                c.choice = choice
                c.merchant = r.merchant
                c.deleted = false
            } else {
                guard !c.deleted else { return }
                c.deleted = true
            }
            c.touch()
        } else if let choice {
            context.insert(FixedChoiceItem(FixedChoiceDTO(id: id, merchant: r.merchant, currency: r.currency, choice: choice,
                                                          updated_at: SyncRules.now(), space_id: Spaces.wire(space)), dirty: true))
        } else {
            return
        }
        try? context.save()
        Task {
            await SyncService.shared.sync()
            await Reminders.reschedule()
        }
    }
}

struct FixedRow: View {
    let item: Recurring
    let category: CategoryItem?

    private var when: String {
        let date = ISODate.date(item.next) ?? Date()
        let short = date.formatted(.dateTime.day().month(.abbreviated))
        switch item.status {
        case .missed: return String(localized: "fixed.missed \(short)")
        default:
            if item.daysToNext <= 0 { return L("fixed.today") }
            if item.daysToNext == 1 { return L("fixed.tomorrow") }
            if item.daysToNext <= 7 { return String(localized: "fixed.inDays \(item.daysToNext)") }
            return String(localized: "fixed.on \(short)")
        }
    }

    var body: some View {
        HStack(spacing: 12) {
            Tile(look: Looks.of(category))
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: item.merchant).font(.body.weight(.semibold)).lineLimit(1)
                HStack(spacing: 4) {
                    Text(verbatim: when)
                        .foregroundStyle(item.status == .missed ? Theme.warn : item.status == .soon ? Color(hex: 0xFF4F6D) : Color.secondary)
                        .fontWeight(item.status == .scheduled ? .regular : .bold)
                    Text(verbatim: "· " + L("fixed." + item.cadence.rawValue) + (item.sure ? "" : " · " + L("fixed.likely")))
                        .foregroundStyle(.secondary)
                }
                .font(.caption)
                .lineLimit(1)
            }
            Spacer(minLength: 8)
            VStack(alignment: .trailing, spacing: 2) {
                Text(verbatim: Formatting.money(item.amount, item.currency)).font(.body.weight(.bold)).monospacedDigit()
                if let change = item.priceChange {
                    Text("fixed.priceUp \(Formatting.money(change.from, item.currency))")
                        .font(.caption2.weight(.bold)).foregroundStyle(Theme.warn)
                }
            }
        }
    }
}

struct FixedView: View {
    @Environment(\.modelContext) private var context
    @Query(filter: #Predicate<FixedChoiceItem> { $0.deleted == false }) private var choices: [FixedChoiceItem]
    @Query(filter: #Predicate<Movement> { $0.deleted == false }) private var allMovements: [Movement]
    @Environment(\.harinaSpace) private var spaceM
    private var movements: [Movement] { allMovements.inSpace(Spaces.valid(spaceM)) }
    @Query(filter: #Predicate<CategoryItem> { $0.deleted == false }) private var allCategories: [CategoryItem]
    @Environment(\.harinaSpace) private var spaceC
    private var categories: [CategoryItem] { allCategories.inSpace(Spaces.valid(spaceC)) }

    var body: some View {
        let brain = Smart.brain(movements: movements, categories: categories)
        let all = FixedChoices.answered(brain.recurring, choices, space: Spaces.valid(spaceM))
        let items = all.filter { $0.choice == "yes" }
        let ask = all.filter { $0.choice == nil }
        let rejected = all.filter { $0.choice == "no" }
        let totals = Dictionary(grouping: items, by: \.currency).mapValues { $0.reduce(Int64(0)) { $0 + $1.monthly } }
        let attention = items.filter { $0.status == .missed || $0.priceChange != nil }
        let upcoming = items.filter { $0.status != .missed && $0.priceChange == nil }
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if all.isEmpty {
                    EmptyState(emoji: "🔁", title: "fixed.emptyTitle", text: "fixed.empty").card()
                } else {
                    ForEach(totals.keys.sorted(), id: \.self) { cur in
                        VStack(alignment: .leading, spacing: 4) {
                            Text("fixed.monthlyTotal \(cur)").font(.subheadline.weight(.semibold)).foregroundStyle(.secondary)
                            Text(verbatim: Formatting.money(totals[cur] ?? 0, cur)).font(.largeTitle.weight(.heavy)).monospacedDigit()
                            Text("fixed.yearlyTotal \(Formatting.money((totals[cur] ?? 0) * 12, cur))")
                                .font(.footnote.weight(.semibold)).foregroundStyle(.secondary)
                        }
                        .card()
                    }
                    if !ask.isEmpty {
                        section("fixed.ask", ask, brain, hint: "fixed.askHint", buttons: [("fixed.yes", "yes"), ("fixed.no", "no")])
                    }
                    if !attention.isEmpty { section("fixed.attention", attention, brain, buttons: [("fixed.notFixed", "no")]) }
                    if !upcoming.isEmpty { section("fixed.upcoming", upcoming, brain, buttons: [("fixed.notFixed", "no")]) }
                    if !rejected.isEmpty { section("fixed.rejected", rejected, brain, buttons: [("fixed.undo", nil)]) }
                    Text("fixed.how").font(.footnote).foregroundStyle(.secondary)
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .background(Theme.background)
        .navigationTitle("fixed.title")
    }

    private func section(_ title: LocalizedStringKey, _ list: [Recurring], _ brain: Brain, hint: LocalizedStringKey? = nil,
                         buttons: [(label: LocalizedStringKey, choice: String?)]) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(title).font(.headline)
            if let hint { Text(hint).font(.footnote).foregroundStyle(.secondary) }
            ForEach(list) { r in
                VStack(alignment: .leading, spacing: 8) {
                    FixedRow(item: r, category: brain.category(r.categoryId))
                    HStack(spacing: 8) {
                        ForEach(Array(buttons.enumerated()), id: \.offset) { _, b in
                            Button(b.label) {
                                withAnimation(.snappy) { FixedChoices.set(r, b.choice, space: Spaces.valid(spaceM), context: context) }
                            }
                            .buttonStyle(ChipStyle())
                        }
                    }
                }
            }
        }
        .card()
    }
}

// MARK: - Automatic category settings

struct AutoCategorySection: View {
    @Query(filter: #Predicate<Movement> { $0.deleted == false }) private var allMovements: [Movement]
    @Environment(\.harinaSpace) private var spaceM
    private var movements: [Movement] { allMovements.inSpace(Spaces.valid(spaceM)) }
    @Query(filter: #Predicate<CategoryItem> { $0.deleted == false }) private var allCategories: [CategoryItem]
    @Environment(\.harinaSpace) private var spaceC
    private var categories: [CategoryItem] { allCategories.inSpace(Spaces.valid(spaceC)) }
    @AppStorage("autoCategory") private var enabled = true
    @AppStorage("appleIntelligence") private var useAI = true
    @AppStorage("hostedDecider") private var hosted = false
    /// Hosted answers at or above this confidence assign on their own; below, they are a suggestion
    /// in «Por revisar» (docs/design/hosted-decision-model.md).
    @AppStorage("hostedThreshold") private var hostedThreshold = AppSettings.defaultHostedThreshold
    @State private var decider: DeciderStatus?
    @State private var askConsent = false
    @State private var busy = false
    @State private var failed = false

    private func setHosted(_ on: Bool) {
        busy = true
        failed = false
        Task {
            do { decider = try await SyncService.shared.setDeciderConsent(on) } catch { failed = true }
            busy = false
        }
    }

    private func aiNote(_ key: LocalizedStringKey) -> some View {
        Label { Text(key).font(.footnote).foregroundStyle(.secondary) } icon: { Image(systemName: "apple.intelligence") }
    }

    private func pct(_ x: Double?) -> String { x.map { $0.formatted(.percent.precision(.fractionLength(0))) } ?? L("auto.na") }

    var body: some View {
        let brain = Smart.brain(movements: movements, categories: categories)
        let cal = brain.calibration
        Section {
            Toggle(isOn: $enabled) {
                Label("auto.toggle", systemImage: "sparkles")
            }
            switch AppleIntelligence.status {
            case .available:
                Toggle(isOn: $useAI) {
                    VStack(alignment: .leading, spacing: 2) {
                        Label("ai.toggle", systemImage: "apple.intelligence")
                        Text("ai.footer").font(.footnote).foregroundStyle(.secondary)
                    }
                }
                .disabled(!enabled)
            case .turnedOff: aiNote("ai.turnedOff")
            case .notReady: aiNote("ai.notReady")
            case .notEligible: aiNote("ai.notEligible")
            case .unsupportedOS: aiNote("ai.unsupported")
            }
            if AppleIntelligence.status != .available, decider?.available == true {
                Toggle(isOn: Binding(get: { hosted }, set: { on in if on { askConsent = true } else { setHosted(false) } })) {
                    VStack(alignment: .leading, spacing: 2) {
                        Label("hosted.toggle", systemImage: "cloud")
                        Text("hosted.footer").font(.footnote).foregroundStyle(.secondary)
                    }
                }
                .disabled(!enabled || busy)
                .confirmationDialog("hosted.confirmTitle", isPresented: $askConsent, titleVisibility: .visible) {
                    Button("hosted.confirm") { setHosted(true) }
                    Button("app.cancel", role: .cancel) {}
                } message: {
                    Text("hosted.confirmBody")
                }
                if failed { Text("hosted.error").font(.footnote).foregroundStyle(Theme.warn) }
                if hosted {
                    VStack(alignment: .leading, spacing: 6) {
                        LabeledContent("hosted.threshold") {
                            Text(verbatim: hostedThreshold.formatted(.percent.precision(.fractionLength(0)))).monospacedDigit()
                        }
                        Slider(value: $hostedThreshold, in: 0.3...0.95, step: 0.05)
                        Text("hosted.thresholdHelp").font(.footnote).foregroundStyle(.secondary)
                        if hostedThreshold != AppSettings.defaultHostedThreshold {
                            Button("hosted.thresholdReset") { hostedThreshold = AppSettings.defaultHostedThreshold }.font(.footnote)
                        }
                    }
                    .disabled(!enabled)
                }
            }
            LabeledContent("auto.history") {
                Text(verbatim: cal.cases > 0 ? String(localized: "auto.historyValue \(pct(cal.accuracy)) \(cal.cases)") : L("auto.learning"))
                    .multilineTextAlignment(.trailing)
            }
            LabeledContent("auto.threshold") {
                Text(verbatim: cal.threshold == nil ? L("auto.notYet") : String(localized: "auto.thresholdValue \(pct(cal.threshold)) \(pct(cal.coverage))"))
                    .multilineTextAlignment(.trailing)
            }
            LabeledContent("auto.live") {
                Text(verbatim: brain.stats.auto + brain.stats.corrected > 0
                     ? String(localized: "auto.liveValue \(brain.stats.auto) \(brain.stats.corrected) \(pct(brain.stats.precision))")
                     : L("auto.noneYet"))
                    .multilineTextAlignment(.trailing)
            }
        } header: {
            Text("auto.title")
        } footer: {
            Text("auto.intro")
        }
        .task { if AppleIntelligence.status != .available { decider = await SyncService.shared.deciderStatus() } }
    }
}
