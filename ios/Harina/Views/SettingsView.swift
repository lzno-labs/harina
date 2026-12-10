// SPDX-License-Identifier: MPL-2.0
import HarinaKit
import SwiftData
import SwiftUI
import UIKit

/// Settings as a short list (docs/design/onboarding.md): the account on top, then one row per area
/// with its current state; the details live one tap away.
struct SettingsView: View {
    @EnvironmentObject private var sync: SyncService
    @Query(filter: #Predicate<CategoryItem> { $0.deleted == false }) private var allCategories: [CategoryItem]
    @Query(filter: #Predicate<AccountItem> { $0.deleted == false }) private var allAccounts: [AccountItem]
    @Query(filter: #Predicate<Movement> { $0.deleted == false }, sort: \Movement.occurredAt) private var movements: [Movement]
    @Environment(\.harinaSpace) private var space
    @AppStorage("appLock") private var appLock = true
    @AppStorage("autoCategory") private var autoCategory = true

    private var current: String { Spaces.valid(space) }
    private var categories: [CategoryItem] { allCategories.inSpace(current) }

    var body: some View {
        Form {
            Section {
                NavigationLink { AccountView() } label: { AccountCard() }
            }
            // The server refused some changes (docs/adr/0008-partial-push.md); the rest keeps syncing.
            if !sync.rejected.isEmpty {
                Section {
                    NavigationLink { RejectedChangesView() } label: {
                        Label {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("rejected.count \(sync.rejected.count)").font(.headline)
                                Text("rejected.hint").font(.caption).foregroundStyle(.secondary)
                            }
                        } icon: {
                            Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(Theme.warn)
                        }
                    }
                }
            }
            if sync.isLinked, sync.me?.hasPasskey == false {
                Section { PasskeyNudge() }
            }
            Section("settings.setup") {
                if sync.isLinked {
                    row("spaces.title", "person.2.fill", [Color(hex: 0x22C58B), Color(hex: 0x0EA5A4)],
                        value: sync.spaces.map { Spaces.name(Spaces.local($0.id)) }.joined(separator: ", ")) { SpacesView() }
                }
                row("categories.title", "square.grid.2x2.fill", Theme.brandColors,
                    value: String(localized: "categories.count \(categories.count)")) {
                    // One section per space: each space has its own categories (docs/design/one-view.md).
                    ScrollView {
                        VStack(alignment: .leading, spacing: 12) {
                            ForEach(current.isEmpty ? Spaces.all : [current], id: \.self) { sp in
                                if Spaces.multi { SpaceHeader(space: sp) }
                                CategoriesGrid().environment(\.harinaSpace, sp)
                            }
                        }
                        .padding(16)
                    }
                    .background(Theme.background)
                    .navigationTitle("categories.title")
                }
                row("accounts.title", "creditcard.fill", [Color(hex: 0x4C8DFF), Color(hex: 0x6A5CFF)],
                    value: "\(allAccounts.count)") { CardsView() }
                row("auto.title", "sparkles", [Color(hex: 0xFFB547), Color(hex: 0xFF7A45)], value: autoSummary) {
                    Form { AutoCategorySection() }.navigationTitle("auto.title")
                }
            }
            Section("settings.capture") {
                row("settings.captureRow", "bolt.fill", [Color(hex: 0xFF5F6D), Color(hex: 0xFF4F6D)],
                    value: AppSettings.defaultCurrency) { CaptureSettingsView() }
                row("alerts.title", "bell.badge.fill", [Color(hex: 0x8B5CF6), Color(hex: 0x6366F1)],
                    value: String(format: "%02d:00", Reminders.hour)) { AlertsSettingsView() }
            }
            Section {
                Toggle(isOn: $appLock) {
                    Label { Text("settings.appLock") } icon: { IconTile(systemName: "faceid", colors: [Color(hex: 0x8B5CF6), Color(hex: 0x6366F1)], size: 30) }
                }
                ShareLink(item: exportFile()) {
                    Label { Text("settings.export") } icon: { IconTile(systemName: "square.and.arrow.up", colors: [Color(hex: 0x8E97A8), Color(hex: 0x5F6779)], size: 30) }
                }
                .foregroundStyle(.primary)
                if let terms = LegalLine.url("HarinaTermsURL"), let privacy = LegalLine.url("HarinaPrivacyURL") {
                    Link(destination: privacy) { Text("legal.privacyTitle") }
                    Link(destination: terms) { Text("legal.termsTitle") }
                }
            } header: {
                Text("settings.data")
            } footer: {
                Text("settings.privacy")
            }
            Section {
                Button("settings.replayOnboarding") { UserDefaults.standard.set(false, forKey: "onboarded") }
                    .font(.footnote)
            } footer: {
                Text(verbatim: "Harina \(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "")")
            }
        }
        .navigationTitle("tab.settings")
        .tint(Color(hex: 0xFF4F6D))
    }

    private var autoSummary: String {
        guard autoCategory else { return L("settings.off") }
        let p = Smart.brain(movements: movements.inSpace(current), categories: categories).stats.precision
        return p.map { String(localized: "settings.autoValue \($0.formatted(.percent.precision(.fractionLength(0))))") } ?? L("settings.on")
    }

    private func row<Destination: View>(_ title: LocalizedStringKey, _ symbol: String, _ colors: [Color], value: String,
                                        @ViewBuilder destination: @escaping () -> Destination) -> some View {
        NavigationLink {
            destination()
        } label: {
            HStack(spacing: 12) {
                IconTile(systemName: symbol, colors: colors, size: 30)
                Text(title)
                Spacer(minLength: 8)
                Text(verbatim: value).foregroundStyle(.secondary).lineLimit(1)
            }
        }
    }

    /// Everything on this iPhone as CSV (the web also exports JSON).
    private func exportFile() -> URL {
        let headers = ["date", "kind", "amount", "currency", "category", "account", "merchant", "note", "card", "source", "needs_review", "id"]
            .map { L("export." + $0) }
        let csv = CSVExport.make(
            movements.map(\.dto), headers: headers,
            categoryName: { id in allCategories.first { $0.id == id }?.displayName ?? "" },
            accountName: { id in allAccounts.first { $0.id == id }?.name ?? "" },
            label: { L("label." + $0) }
        )
        let url = FileManager.default.temporaryDirectory.appending(path: "harina.csv")
        try? csv.write(to: url, atomically: true, encoding: .utf8)
        return url
    }
}

/// Top of settings: who you are, where your data lives and whether it is in sync.
struct AccountCard: View {
    @EnvironmentObject private var sync: SyncService

    private var me: SpaceInfo.Member? { sync.spaces.first?.members.first(where: \.me) }

    var body: some View {
        HStack(spacing: 14) {
            ZStack {
                Circle().fill(Theme.brand)
                Text(verbatim: String((me?.name ?? "H").prefix(1)).uppercased()).font(.title3.weight(.heavy)).foregroundStyle(.white)
            }
            .frame(width: 48, height: 48)
            VStack(alignment: .leading, spacing: 3) {
                if sync.isLinked, let host = AppSettings.serverURL?.host() {
                    Text(verbatim: me?.name ?? host).font(.headline)
                    if sync.lastError != nil {
                        Label("settings.syncError", systemImage: "exclamationmark.triangle.fill").font(.caption).foregroundStyle(.orange)
                    } else if !sync.rejected.isEmpty {
                        Label("rejected.short \(sync.rejected.count)", systemImage: "exclamationmark.triangle.fill").font(.caption).foregroundStyle(.orange)
                    } else if let last = sync.lastSync {
                        Text("settings.syncedAt \(host) \(last.formatted(.relative(presentation: .named)))").font(.caption).foregroundStyle(.secondary)
                    } else {
                        Text(verbatim: host).font(.caption).foregroundStyle(.secondary)
                    }
                } else {
                    Text("settings.noAccount").font(.headline)
                    Text("settings.noAccountHint").font(.caption).foregroundStyle(.secondary)
                }
            }
        }
        .padding(.vertical, 4)
    }
}

/// The account: sync, the web on the computer, linking and unlinking.
struct AccountView: View {
    @EnvironmentObject private var sync: SyncService
    @State private var confirmUnlink = false

    var body: some View {
        Form {
            if sync.isLinked, let url = AppSettings.serverURL {
                Section {
                    LabeledContent("settings.linkedTo") { Text(verbatim: url.host() ?? url.absoluteString) }
                    if let last = sync.lastSync {
                        LabeledContent("settings.lastSync") { Text(last.formatted(date: .abbreviated, time: .shortened)) }
                    }
                    if sync.lastError != nil { Text("settings.syncError").foregroundStyle(.orange) }
                    Button("settings.syncNow") { Task { await sync.sync() } }.disabled(sync.syncing)
                }
                if sync.me?.hasPasskey == false {
                    Section { PasskeyNudge() }
                }
                Section {
                    NavigationLink("webcode.title") { WebCodeView() }
                } footer: {
                    Text("settings.webHint")
                }
                Section {
                    Button("settings.unlink", role: .destructive) { confirmUnlink = true }
                } footer: {
                    Text("settings.unlinkHint")
                }
                // Deleting the account is done on the web, after signing in with the passkey: a link
                // straight to that page (App Store Review Guideline 5.1.1(v)).
                Section {
                    if let page = URL(string: "/#/ajustes/cuenta", relativeTo: url)?.absoluteURL {
                        Link(destination: page) {
                            Label("settings.deleteAccount", systemImage: "trash").foregroundStyle(Theme.spend)
                        }
                    }
                } footer: {
                    Text("settings.deleteAccountHint")
                }
            } else {
                Section {
                    NavigationLink("settings.link") { LinkView() }
                } footer: {
                    Text("settings.linkHint")
                }
            }
        }
        .navigationTitle("settings.account")
        .confirmationDialog("settings.unlinkConfirm", isPresented: $confirmUnlink, titleVisibility: .visible) {
            Button("settings.unlink", role: .destructive) { sync.unlink() }
        }
    }
}

/// Shown while the account has no passkey: today only this iPhone can open it, so deleting the app
/// or losing the phone would lock the person out (docs/adr/0007-passkeys-in-the-app.md).
struct PasskeyNudge: View {
    @EnvironmentObject private var sync: SyncService
    @Environment(\.authorizationController) private var authController
    @State private var working = false
    @State private var failed = false

    private var inApp: Bool { Passkeys.available(for: AppSettings.serverURL) }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label {
                Text("passkey.warning.title").font(.headline)
            } icon: {
                Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(Theme.warn)
            }
            Text(inApp ? LocalizedStringKey("passkey.warning.text") : LocalizedStringKey("passkey.warning.textWeb")).font(.subheadline).foregroundStyle(.secondary)
            if failed { Text("passkey.createFailed").font(.footnote).foregroundStyle(.red) }
            if inApp {
                Button { Task { await create() } } label: {
                    if working { ProgressView().frame(maxWidth: .infinity) } else {
                        Label("passkey.create", systemImage: "person.badge.key.fill").frame(maxWidth: .infinity)
                    }
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .disabled(working)
            } else {
                NavigationLink("webcode.title") { WebCodeView() }.font(.subheadline.weight(.semibold))
            }
        }
        .padding(.vertical, 4)
    }

    private func create() async {
        working = true
        failed = false
        defer { working = false }
        do {
            try await Passkeys.create(controller: authController)
        } catch {
            failed = !Passkeys.cancelled(error)
        }
    }
}

/// Cards and accounts: each belongs to a space, where its Apple Pay payments land.
struct CardsView: View {
    @Environment(\.modelContext) private var context
    @EnvironmentObject private var sync: SyncService
    @Query(filter: #Predicate<AccountItem> { $0.deleted == false }, sort: \AccountItem.name) private var allAccounts: [AccountItem]
    @Environment(\.harinaSpace) private var space
    @State private var adding: String?
    @State private var editing: AccountItem?

    var body: some View {
        // One section per space; a card is usable in a shared space without moving it (docs/adr/0009-money-across-spaces.md).
        let here = Spaces.valid(space)
        List {
            ForEach(here.isEmpty ? Spaces.all : [here], id: \.self) { sp in
                section(sp, allAccounts.inSpace(sp))
            }
        }
        .navigationTitle("accounts.title")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { adding = here } label: { Label("accounts.add", systemImage: "plus") }
            }
        }
        .sheet(isPresented: Binding(get: { adding != nil }, set: { if !$0 { adding = nil } })) {
            NavigationStack { AccountForm() }.environmentObject(sync).environment(\.harinaSpace, adding ?? "")
        }
        .sheet(item: $editing) { a in NavigationStack { AccountForm(account: a) }.environmentObject(sync).environment(\.harinaSpace, a.space) }
    }

    @ViewBuilder private func section(_ sp: String, _ accounts: [AccountItem]) -> some View {
        if !(Spaces.multi && accounts.isEmpty && !sp.isEmpty) {
            Section {
                ForEach(accounts) { a in
                    HStack(spacing: 12) {
                        IconTile(systemName: a.kind == "loan" ? "house.fill" : "creditcard.fill", colors: [Color(hex: 0x4C8DFF), Color(hex: 0x6A5CFF)], size: 32)
                        VStack(alignment: .leading) {
                            Text(verbatim: a.name)
                            let sub = AccountText.subtitle(a)
                            if !sub.isEmpty { Text(verbatim: sub).font(.caption).foregroundStyle(.secondary) }
                        }
                        Spacer()
                        if sync.spaces.count > 1 {
                            Menu {
                                ForEach(sync.spaces.filter { Spaces.local($0.id) != a.space }) { sp in
                                    Button(Spaces.name(Spaces.local(sp.id))) { Task { try? await sync.move(a, to: Spaces.local(sp.id)) } }
                                }
                            } label: {
                                Label(Spaces.name(a.space), systemImage: "arrow.left.arrow.right").font(.caption.weight(.semibold))
                            }
                        }
                    }
                    .tapToEdit { editing = a }
                }
                .onDelete { idx in
                    for i in idx { accounts[i].deleted = true; accounts[i].touch() }
                    try? context.save()
                    Task { await sync.sync() }
                }
            } header: {
                if Spaces.multi { SpaceHeader(space: sp).textCase(nil).foregroundStyle(.primary) }
            } footer: {
                Text(accounts.isEmpty ? "accounts.empty" : "accounts.cardHint")
            }
        }
    }
}

/// New or existing account, card, cash or loan (docs/design/plan-accounts-debts.md): name, whose it
/// is, its balance from the statement, the card's cut-off and due days, or the loan's rate and
/// payment with its projection. The Wallet card name assigns Apple Pay payments to it.
struct AccountForm: View {
    let account: AccountItem?
    @Environment(\.modelContext) private var context
    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject private var sync: SyncService
    @Environment(\.harinaSpace) private var space
    @State private var name: String
    @State private var card: String
    @State private var kind: String
    @State private var owner: String
    @State private var note: String
    @State private var crc: String
    @State private var usd: String
    @State private var hasBalanceDate: Bool
    @State private var balanceDate: Date
    @State private var closingDay: Int
    @State private var dueDay: Int
    @State private var loanCurrency: String
    @State private var rate: String
    @State private var payment: String
    @State private var extra: String
    @State private var lump = ""
    @State private var confirmDelete = false

    static let kinds = ["account", "card", "cash", "loan"]

    init(account: AccountItem? = nil) {
        self.account = account
        _name = State(initialValue: account?.name ?? "")
        _card = State(initialValue: account?.card ?? "")
        _kind = State(initialValue: account?.kind ?? "card")
        _owner = State(initialValue: account?.owner ?? "")
        _note = State(initialValue: account?.note ?? "")
        let b = account?.balances ?? [:]
        _crc = State(initialValue: b["CRC"].map { Formatting.editable($0, "CRC") } ?? "")
        _usd = State(initialValue: b["USD"].map { Formatting.editable($0, "USD") } ?? "")
        _hasBalanceDate = State(initialValue: account?.balanceOn != nil)
        _balanceDate = State(initialValue: account?.balanceOn.flatMap { ISODate.day(from: $0) } ?? Date())
        _closingDay = State(initialValue: account?.closingDay ?? 0)
        _dueDay = State(initialValue: account?.dueDay ?? 0)
        let cur = account?.currency ?? "CRC"
        _loanCurrency = State(initialValue: cur)
        _rate = State(initialValue: account?.rateBp.map { (Double($0) / 100).formatted(.number.precision(.fractionLength(0...2)).grouping(.never)) } ?? "")
        _payment = State(initialValue: account?.paymentMinor.map { Formatting.editable($0, cur) } ?? "")
        _extra = State(initialValue: account?.extraMinor.map { Formatting.editable($0, cur) } ?? "")
    }

    private var cleanName: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }
    private func blank(_ text: String) -> Bool { text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    private func amount(_ text: String, _ cur: String) -> Int64? { blank(text) ? nil : planAmount(text, cur) }

    /// The yearly rate in basis points (8,14 → 814), or nil.
    private var rateBp: Int? {
        let t = rate.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: ",", with: ".")
        guard let v = Double(t), v >= 0, v <= 100 else { return nil }
        return Int((v * 100).rounded())
    }

    private var missing: LocalizedStringKey? {
        if cleanName.isEmpty { return "accounts.needName" }
        if (!blank(crc) && amount(crc, "CRC") == nil) || (!blank(usd) && amount(usd, "USD") == nil) { return "form.invalidAmount" }
        if kind == "loan" {
            if rateBp == nil { return "loans.badRate" }
            if (!blank(payment) && amount(payment, loanCurrency) == nil) || (!blank(extra) && amount(extra, loanCurrency) == nil) { return "form.invalidAmount" }
        }
        return nil
    }

    private var balances: [String: Int64] {
        var b: [String: Int64] = [:]
        if let c = amount(crc, "CRC") { b["CRC"] = c }
        if let u = amount(usd, "USD") { b["USD"] = u }
        return b
    }

    /// The loan as it would be saved, for the projection.
    private var draft: AccountDTO {
        let bal = balances[loanCurrency].map { [loanCurrency: $0] }
        return AccountDTO(id: account?.id ?? "draft", name: cleanName, updated_at: 0, currency: loanCurrency, balances: bal,
                          balance_on: hasBalanceDate ? ISODate.day(balanceDate) : nil, rate_bp: rateBp,
                          payment_minor: amount(payment, loanCurrency), extra_minor: amount(extra, loanCurrency))
    }

    var body: some View {
        Form {
            Section {
                TextField("accounts.name", text: $name)
                Picker("accounts.kind", selection: $kind) {
                    ForEach(AccountForm.kinds, id: \.self) { k in Text(verbatim: L("accounts.kinds." + k)).tag(k) }
                }
                TextField("accounts.owner", text: $owner)
                TextField("accounts.note", text: $note)
            } footer: {
                if let missing { Text(missing).foregroundStyle(Theme.warn) }
            }
            Section {
                HStack {
                    TextField("accounts.balanceCRC", text: $crc).keyboardType(.decimalPad)
                    Text(verbatim: "CRC").foregroundStyle(.secondary)
                }
                HStack {
                    TextField("accounts.balanceUSD", text: $usd).keyboardType(.decimalPad)
                    Text(verbatim: "USD").foregroundStyle(.secondary)
                }
                Toggle("accounts.balanceOn", isOn: $hasBalanceDate)
                if hasBalanceDate { DatePicker("accounts.balanceOn", selection: $balanceDate, displayedComponents: .date) }
            } header: {
                Text("accounts.balance")
            } footer: {
                Text("accounts.balanceHint")
            }
            if kind == "card" {
                Section {
                    dayPicker("accounts.closingDay", $closingDay)
                    dayPicker("accounts.dueDay", $dueDay)
                } footer: {
                    Text("accounts.cycleHint")
                }
            }
            if kind == "loan" {
                Section {
                    CurrencyPicker(currency: $loanCurrency)
                    TextField("accounts.rate", text: $rate).keyboardType(.decimalPad)
                    TextField("accounts.payment", text: $payment).keyboardType(.decimalPad)
                    TextField("accounts.extra", text: $extra).keyboardType(.decimalPad)
                    TextField("loans.lump", text: $lump).keyboardType(.decimalPad)
                }
                Section {
                    LoanSummary(projection: PlanTools.loan(draft, lump: amount(lump, loanCurrency) ?? 0))
                }
            }
            if kind != "loan" {
                Section {
                    TextField("accounts.card", text: $card).autocorrectionDisabled()
                } footer: {
                    Text("accounts.addHint")
                }
            }
            if account != nil {
                Section {
                    Button("accounts.delete", role: .destructive) { confirmDelete = true }
                }
            }
        }
        .navigationTitle(account == nil ? "accounts.add" : "accounts.edit")
        .navigationBarTitleDisplayMode(.inline)
        .keyboardDoneButton()
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("app.cancel") { dismiss() } }
            ToolbarItem(placement: .confirmationAction) { Button("form.save", action: save).disabled(missing != nil) }
        }
        .confirmationDialog("accounts.confirmDelete", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("form.delete", role: .destructive) {
                account?.deleted = true
                account?.touch()
                finish()
            }
        }
    }

    /// Day 1 to 31, or none (0).
    private func dayPicker(_ title: LocalizedStringKey, _ value: Binding<Int>) -> some View {
        Picker(title, selection: value) {
            Text("accounts.noDay").tag(0)
            ForEach(1...31, id: \.self) { d in Text(verbatim: "\(d)").tag(d) }
        }
    }

    private func save() {
        guard missing == nil else { return }
        let n = String(cleanName.prefix(100))
        let c = card.trimmingCharacters(in: .whitespacesAndNewlines)
        let cardValue = kind == "loan" || c.isEmpty ? nil : String(c.prefix(100))
        let a: AccountItem
        if let account {
            a = account
            a.name = n
            a.card = cardValue
        } else {
            a = AccountItem(AccountDTO(id: UUID().uuidString, name: n, card: cardValue, updated_at: SyncRules.now(),
                                       space_id: Spaces.wire(Spaces.valid(space))), dirty: true)
            context.insert(a)
        }
        let o = owner.trimmingCharacters(in: .whitespacesAndNewlines)
        let t = note.trimmingCharacters(in: .whitespacesAndNewlines)
        a.kind = kind
        a.owner = o.isEmpty ? nil : String(o.prefix(60))
        a.note = t.isEmpty ? nil : String(t.prefix(500))
        a.balances = balances
        a.balanceOn = hasBalanceDate ? ISODate.day(balanceDate) : nil
        a.closingDay = kind == "card" && closingDay > 0 ? closingDay : nil
        a.dueDay = kind == "card" && dueDay > 0 ? dueDay : nil
        a.currency = kind == "loan" ? loanCurrency : nil
        a.rateBp = kind == "loan" ? rateBp : nil
        a.paymentMinor = kind == "loan" ? amount(payment, loanCurrency) : nil
        a.extraMinor = kind == "loan" ? amount(extra, loanCurrency) : nil
        a.touch()
        finish()
    }

    private func finish() {
        try? context.save()
        Task { await sync.sync() }
        dismiss()
    }
}

/// Apple Pay capture: the shortcut guide, the category notification and the fallback currency.
struct CaptureSettingsView: View {
    @AppStorage("defaultCurrency") private var defaultCurrency = "CRC"
    @AppStorage("categoryNotifications") private var notify = true

    var body: some View {
        Form {
            Section {
                NavigationLink("settings.automationHelp") { AutomationHelpView() }
            }
            Section {
                NavigationLink { CaptureLogView() } label: {
                    LabeledContent("capturelog.title") {
                        if let last = CaptureLog.runs.first?.startedAt {
                            Text("capturelog.last \(last.formatted(.relative(presentation: .named)))")
                        } else {
                            Text("capturelog.none")
                        }
                    }
                }
            } footer: {
                Text("capturelog.footer")
            }
            Section {
                Toggle("settings.notify", isOn: $notify)
                    .onChange(of: notify) { _, on in
                        if on { Task { await PaymentNotifier.requestPermission() } }
                    }
                Picker("settings.defaultCurrency", selection: $defaultCurrency) {
                    Text(verbatim: "CRC").tag("CRC")
                    Text(verbatim: "USD").tag("USD")
                }
            }
        }
        .navigationTitle("settings.captureRow")
    }
}

struct LinkView: View {
    @EnvironmentObject private var sync: SyncService
    @Environment(\.dismiss) private var dismiss
    @State private var server = "https://"
    @State private var otherServer = LinkView.defaultServer == nil
    @State private var code = ""
    @State private var working = false
    @State private var failed: LocalizedStringKey?
    @Environment(\.authorizationController) private var authController

    /// The server this build offers by default (Info.plist `HarinaDefaultServer`), if any.
    static var defaultServer: URL? {
        guard let text = Bundle.main.object(forInfoDictionaryKey: "HarinaDefaultServer") as? String,
              text.hasPrefix("https://"), let url = URL(string: text), url.host() != nil else { return nil }
        return url
    }

    var body: some View {
        Form {
            Section {
                if let preset = Self.defaultServer, !otherServer {
                    LabeledContent("link.serverLabel") { Text(verbatim: preset.host() ?? preset.absoluteString) }
                } else {
                    TextField("link.server", text: $server).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                }
                TextField("link.code", text: $code).textInputAutocapitalization(.characters).autocorrectionDisabled()
            } footer: {
                Text("link.help")
            }
            if Self.defaultServer != nil {
                Section {
                    Toggle("link.useOther", isOn: $otherServer)
                } footer: {
                    Text("link.otherHelp")
                }
            }
            Button("link.button") { Task { await link() } }.disabled(working || code.count < 8)
            if let url = chosenServer, Passkeys.available(for: url) {
                Section {
                    Button { Task { await passkeySignIn(url) } } label: {
                        Label("passkey.signIn", systemImage: "person.badge.key.fill")
                    }
                    .disabled(working)
                } footer: {
                    Text("passkey.signInHint")
                }
            }
            Section {
                Button("signup.button") { Task { await signUp() } }.disabled(working)
            } header: {
                Text("signup.header")
            } footer: {
                VStack(alignment: .leading, spacing: 6) {
                    Text("signup.footer")
                    LegalLine()
                }
            }
            if let failed { Text(failed).foregroundStyle(.red) }
        }
        .navigationTitle("settings.link")
    }

    private var chosenServer: URL? {
        let url = !otherServer ? Self.defaultServer : URL(string: server.trimmingCharacters(in: .whitespaces))
        guard let url, url.scheme == "https" || url.host() == "localhost" else { return nil }
        return url
    }

    private func passkeySignIn(_ url: URL) async {
        working = true
        failed = nil
        defer { working = false }
        do {
            try await Passkeys.signIn(server: url, controller: authController)
            dismiss()
        } catch {
            if !Passkeys.cancelled(error) { failed = "passkey.failed" }
        }
    }

    private func signUp() async {
        guard let url = chosenServer else {
            failed = "link.badServer"
            return
        }
        working = true
        defer { working = false }
        do {
            try await sync.signUp(server: url, deviceName: UIDevice.current.name)
            await sync.sync()
            dismiss()
        } catch SyncError.signupClosed {
            failed = "signup.closed"
        } catch {
            failed = "link.failed"
        }
    }

    private func link() async {
        guard let url = chosenServer else {
            failed = "link.badServer"
            return
        }
        working = true
        defer { working = false }
        do {
            try await sync.link(server: url, code: code, deviceName: UIDevice.current.name)
            await sync.sync()
            dismiss()
        } catch SyncError.invalidLinkCode {
            failed = "link.badCode"
        } catch {
            failed = "link.failed"
        }
    }
}

/// One-step guide to create the "Transaction" automation that runs our App Intent.
struct AutomationHelpView: View {
    var body: some View {
        List {
            Section {
                ForEach(Array(AutomationGuide.stepKeys(short: false).enumerated()), id: \.offset) { item in
                    let text = L(item.element)
                    // The manual steps carry their number; the shorter ones get it here.
                    Text(verbatim: text.first?.isNumber == true ? text : "\(item.offset + 1). \(text)")
                }
            } footer: {
                Text("automation.footer")
            }
            Section {
                Button { AutomationGuide.open() } label: {
                    Label(LocalizedStringKey(AutomationGuide.shortcutURL == nil ? "automation.open" : "automation.add"), systemImage: "arrow.up.forward.app")
                }
            }
        }
        .navigationTitle("settings.automationHelp")
    }
}

/// A one-time code to open this account on the web, where the person adds a passkey
/// (docs/design/people-and-spaces.md).
struct WebCodeView: View {
    @EnvironmentObject private var sync: SyncService
    @State private var code: String?
    @State private var failed = false

    var body: some View {
        Form {
            Section {
                if let code {
                    Text(verbatim: code)
                        .font(.system(.largeTitle, design: .monospaced).weight(.bold))
                        .frame(maxWidth: .infinity)
                        .textSelection(.enabled)
                } else if failed {
                    Text("webcode.failed").foregroundStyle(.red)
                } else {
                    ProgressView().frame(maxWidth: .infinity)
                }
            } footer: {
                if let host = AppSettings.serverURL?.host() {
                    Text("webcode.help \(host)")
                }
            }
            Button("webcode.new") { Task { await load() } }
        }
        .navigationTitle("webcode.title")
        .task { await load() }
    }

    private func load() async {
        failed = false
        code = nil
        do { code = try await sync.webCode() } catch { failed = true }
    }
}

enum AccountText {
    /// "Tarjeta de crédito · Gabo · ₡450 662,71 + USD 584,63 al 30 nov · BAC Visa"
    static func subtitle(_ a: AccountItem) -> String {
        let bal = PlanText.amounts(a.balances)
        let balance: String? = bal.isEmpty ? nil
            : a.balanceOn.flatMap { ISODate.day(from: $0) }.map { String(localized: "accounts.asOf \(bal) \(Formatting.day($0))") } ?? bal
        return [PlanText.kind(a.kind), a.owner, balance, a.card].compactMap { $0 }.joined(separator: " · ")
    }
}

/// What a loan's projection says: payoff, interest left and what the extra payment saves.
struct LoanSummary: View {
    let projection: PlanTools.LoanProjection?

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let p = projection, !p.never {
                Text(verbatim: PlanText.loan(p)).font(.body.weight(.semibold))
                if let interest = p.interest {
                    Text("loans.interest \(Formatting.money(interest, p.currency))").font(.caption).foregroundStyle(.secondary)
                }
                if let months = p.savedMonths, months > 0, let saved = p.savedInterest {
                    Text("loans.saves \(months) \(Formatting.money(saved, p.currency))").font(.caption.weight(.semibold)).foregroundStyle(Theme.earn)
                }
                Text("loans.estimate").font(.caption2).foregroundStyle(.secondary)
            } else if projection?.never == true {
                Text("loans.never").font(.body.weight(.semibold)).foregroundStyle(Theme.spend)
            } else {
                Text("loans.needData").foregroundStyle(.secondary)
            }
        }
    }
}
