// SPDX-License-Identifier: MPL-2.0
import HarinaKit
import SwiftData
import SwiftUI

/// New or existing movement. Built for speed: amount first, keyboard up, one tap per choice.
struct MovementForm: View {
    let movement: Movement?
    /// A reminder being paid («Ya pagué»): fills in the new movement.
    var prefill: ReminderDTO? = nil
    /// The «Anotar» tab: called after a new movement is saved, so the screen can move on and confirm it.
    var onSaved: ((Movement) -> Void)? = nil
    @Environment(\.modelContext) private var context
    @Environment(\.dismiss) private var dismiss
    /// Only to call sync(): observing SyncService would rebuild this view on every sync step.
    private var sync: SyncService { SyncService.shared }
    @Query(filter: #Predicate<CategoryItem> { $0.deleted == false }) private var allCategories: [CategoryItem]
    @Query(filter: #Predicate<AccountItem> { $0.deleted == false }) private var allAccounts: [AccountItem]
    @Query(filter: #Predicate<Movement> { $0.deleted == false }) private var allMovements: [Movement]
    @Environment(\.harinaSpace) private var spaceM

    // docs/design/shared-by-category.md: there is no «where does it go». A movement lives where its pot,
    // a shared card or its category is; the form shows every category, card and pot.
    /// The space of the screen, for a new movement with nothing picked yet.
    private var start: String { movement?.space ?? Spaces.valid(spaceM) }
    private var category: CategoryItem? { categoryUid.flatMap { u in allCategories.first { $0.uid == u } } }
    private var account: AccountItem? { accountId.flatMap { id in allAccounts.first { $0.id == id } } }
    private var pot: PotItem? { potUid.flatMap { u in allPots.first { $0.uid == u } } }
    /// Someone else's shared movement stays in its space; only who paid it can take it out.
    private var locked: String? { movement.flatMap { m in Spaces.isShared(m.space) && !Placement.isMine(m) ? m.space : nil } }
    /// A pot or a shared card fixes the space; then only that space's categories fit.
    private var fixed: String? { locked ?? pot?.space ?? account.flatMap { Spaces.isShared($0.space) ? $0.space : nil } }
    private var here: String {
        locked ?? CrossSpace.movementSpace(pot: pot?.space, account: account?.space, category: category?.space, current: start,
                                           isShared: Spaces.isShared)
    }
    /// The movement was paid with someone else's card: shown, kept, never changed here.
    private var foreignCard: String? {
        guard let m = movement, m.accountId != nil, account == nil || keepsForeign else { return nil }
        return Spaces.cardOf(m)
    }
    @State private var keepsForeign = false
    /// The first time something goes to a shared space, Harina says who will see it.
    @State private var confirmShared = false
    @State private var sharedOK = false
    /// Taking a shared movement back out: the others already saw it.
    @State private var confirmPrivate = false
    @State private var privateOK = false

    @State private var kind = "expense"
    @State private var amount = ""
    @State private var currency = AppSettings.defaultCurrency
    /// The picked category's uid, "<space>:<id>".
    @State private var categoryUid: String?
    @State private var accountId: String?
    @State private var date = Date()
    @State private var merchant = ""
    @State private var note = ""
    @State private var invalid = false
    @State private var moveFailed = false
    /// The pot's uid.
    @State private var potUid: String?
    /// With a pot in several accounts, which of them the money comes from (docs/design/pot-accounts.md).
    @State private var potAccountId: String?
    /// The category was set by the decision model, not by the person (shown with ✨, `category_auto` 1).
    @State private var autoPicked = false
    @Query(filter: #Predicate<PotItem> { $0.deleted == false }) private var allPots: [PotItem]
    @State private var saved = false
    @State private var confirmDelete = false
    /// Which field has the keyboard; the keyboard bar moves between them and hides it.
    private enum Field: Hashable { case amount, merchant, note }
    @FocusState private var focus: Field?
    /// Built once per screen over every space: the model is retrained from all labels, so not on every keystroke.
    @State private var brain: Brain?

    private let columns = [GridItem(.adaptive(minimum: 82), spacing: 8)]

    var body: some View {
        let f = fixed
        let suggestion: CategoryItem? = {
            guard categoryUid == nil, let brain else { return nil }
            let d = brain.decide(DecisionState(merchant: merchant, card: nil, amountMinor: nil, currency: currency))
            return d.band == .ask ? nil : brain.category(d.categoryId).flatMap { f == nil || $0.space == f ? $0 : nil }
        }()
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                Picker("form.kind", selection: $kind) {
                    Text("form.expense").tag("expense")
                    Text("form.income").tag("income")
                }
                .pickerStyle(.segmented)

                let pots = allPots.filter { p in
                    let g = locked ?? account.flatMap { Spaces.isShared($0.space) ? $0.space : nil }
                    return g == nil || p.space == g
                }
                if !pots.isEmpty && kind == "expense" {
                    Picker(selection: Binding(get: { potUid }, set: { u in withAnimation(.snappy) { potUid = u; potAccountId = nil; fitCategory() } })) {
                        Text("pots.notFromSavings").tag(String?.none)
                        ForEach(pots, id: \.uid) { p in
                            Text(verbatim: Spaces.isShared(p.space) ? "\(p.name) · \(Spaces.name(p.space))" : p.name).tag(Optional(p.uid))
                        }
                    } label: {
                        Label("pots.payWith", systemImage: "banknote")
                    }
                    .pickerStyle(.menu)
                    if let pot { potAccountPicker(pot) }
                }

                VStack(spacing: 10) {
                    Button {
                        currency = currency == "CRC" ? "USD" : "CRC"
                    } label: {
                        Text(verbatim: currency).font(.subheadline.weight(.bold))
                    }
                    .buttonStyle(ChipStyle())
                    .accessibilityLabel("form.currency")
                    TextField("form.amountPlaceholder", text: $amount)
                        .keyboardType(.decimalPad)
                        .multilineTextAlignment(.center)
                        .font(.system(size: 56, weight: .heavy))
                        .monospacedDigit()
                        .minimumScaleFactor(0.5)
                        .focused($focus, equals: .amount)
                        .foregroundStyle(kind == "income" ? Theme.earn : Color.primary)
                    if let raw = movement?.rawAmount {
                        Text("review.rawAmount \(raw)").font(.caption).foregroundStyle(.secondary)
                    }
                    // «Solo tú» or «Lo ve Ana», following what is picked.
                    if Spaces.multi {
                        Label(Spaces.whoSees(here), systemImage: Spaces.isShared(here) ? "person.2.fill" : "lock.fill")
                            .font(.caption).foregroundStyle(.secondary)
                            .animation(.snappy, value: here)
                    }
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 8)

                field("form.merchant") {
                    TextField("form.merchant", text: $merchant)
                        .focused($focus, equals: .merchant)
                        .submitLabel(.next)
                        .onSubmit { focus = .note }
                        .onChange(of: merchant) { _, _ in preselect() }
                        .padding(13)
                        .background(Theme.fill, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                }

                field("form.category") {
                    VStack(alignment: .leading, spacing: 12) {
                        ForEach(sections(f)) { section in
                            if let title = section.title {
                                Label(title, systemImage: section.shared ? "person.2.fill" : "person.fill")
                                    .font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                            }
                            LazyVGrid(columns: columns, spacing: 8) {
                                ForEach(section.categories, id: \.uid) { c in categoryButton(c, suggestion: suggestion) }
                            }
                        }
                    }
                }

                let accounts = allAccounts.filter { a in
                    let g = locked ?? pot?.space
                    return g == nil || a.space == g || a.space.isEmpty
                }.sorted { ($0.space.isEmpty ? 0 : 1, $0.name) < ($1.space.isEmpty ? 0 : 1, $1.name) }
                if !accounts.isEmpty || foreignCard != nil {
                    field("form.account") {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 8) {
                                // Someone else's card: shown, without its details.
                                if let foreignCard {
                                    Button {} label: { Label(foreignCard, systemImage: "creditcard") }
                                        .buttonStyle(ChipStyle(selected: true))
                                        .disabled(true)
                                }
                                ForEach(accounts) { a in
                                    Button {
                                        withAnimation(.snappy) {
                                            accountId = accountId == a.id ? nil : a.id
                                            keepsForeign = false
                                            fitCategory()
                                        }
                                    } label: {
                                        Label(a.name, systemImage: Spaces.isShared(a.space) ? "person.2.fill" : "creditcard")
                                    }
                                    .buttonStyle(ChipStyle(selected: accountId == a.id && !keepsForeign))
                                }
                            }
                        }
                    }
                }

                field("form.date") {
                    DatePicker("form.date", selection: $date).labelsHidden()
                }

                field("form.note") {
                    TextField("form.note", text: $note)
                        .focused($focus, equals: .note)
                        .submitLabel(.done)
                        .onSubmit { focus = nil }
                        .padding(13)
                        .background(Theme.fill, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                }

                Button(action: save) {
                    Label(LocalizedStringKey(kind == "income" ? "form.saveIncome" : "form.saveExpense"), systemImage: "checkmark")
                }
                .buttonStyle(BrandButtonStyle())
                .padding(.top, 4)

                if movement != nil {
                    Button(role: .destructive) { confirmDelete = true } label: {
                        Label("form.delete", systemImage: "trash").frame(maxWidth: .infinity)
                    }
                    .padding(.vertical, 6)
                }
            }
            .padding(18)
            .background(Theme.card, in: RoundedRectangle(cornerRadius: Theme.radius, style: .continuous))
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Theme.background)
        .navigationTitle(LocalizedStringKey(movement == nil ? "form.titleNew" : "form.titleEdit"))
        // The summary hides its navigation bar; the editor always shows it (back, and delete).
        .toolbar(.visible, for: .navigationBar)
        .toolbar {
            // The decimal pad has no return key: «Siguiente» goes on to the merchant, «Listo» hides it.
            ToolbarItemGroup(placement: .keyboard) {
                if focus == .amount {
                    Button("form.next") { focus = .merchant }
                }
                Spacer()
                Button("app.done") { focus = nil }.fontWeight(.semibold)
            }
            if movement != nil {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(role: .destructive) { confirmDelete = true } label: { Label("form.delete", systemImage: "trash") }
                        .tint(Theme.spend)
                }
            }
        }
        .alert("form.invalidAmount", isPresented: $invalid) {}
        .alert("spaces.moveFailed", isPresented: $moveFailed) {}
        .alert(Text(verbatim: SharedOnce.message(here)), isPresented: $confirmShared) {
            Button("spaces.firstSharedYes") {
                SharedOnce.seen(here)
                sharedOK = true
                save()
            }
            Button("app.cancel", role: .cancel) {}
        }
        .alert(Text(verbatim: String(format: L("spaces.backToPersonal"), Spaces.others(movement?.space ?? ""))), isPresented: $confirmPrivate) {
            Button("spaces.backToPersonalYes") {
                privateOK = true
                save()
            }
            Button("app.cancel", role: .cancel) {}
        }
        .confirmationDialog("form.confirmDelete", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("form.delete", role: .destructive) {
                movement?.deleted = true
                movement?.touch()
                finish(nil)
            }
        }
        .sensoryFeedback(.success, trigger: saved)
        .onAppear {
            load()
            brain = Smart.everywhere(movements: allMovements, categories: allCategories)
        }
    }

    /// The categories to pick from: the person's own first, then each shared space's, or only the
    /// space a pot, a shared card or the payer fixed.
    private struct Section: Identifiable {
        var space: String
        var title: String?
        var shared: Bool
        var categories: [CategoryItem]
        var id: String { space }
    }

    private func sections(_ only: String?) -> [Section] {
        let spaces = only.map { [$0] } ?? Spaces.all
        return spaces.compactMap { sp in
            let list = allCategories.inSpace(sp).sorted { $0.displayName < $1.displayName }
            guard !list.isEmpty else { return nil }
            let shared = Spaces.isShared(sp)
            let title: String? = !Spaces.multi ? nil
                : shared ? Spaces.sharedTitle(sp)
                : only == nil ? L("categories.yours") : nil
            return Section(space: sp, title: title, shared: shared, categories: list)
        }
    }

    private func categoryButton(_ c: CategoryItem, suggestion: CategoryItem?) -> some View {
        let selected = categoryUid == c.uid
        return Button {
            withAnimation(.snappy) {
                categoryUid = selected && !autoPicked ? nil : c.uid
                autoPicked = false
            }
        } label: {
            VStack(spacing: 6) {
                Tile(look: Looks.of(c), size: 36)
                Text(c.displayName).font(.caption.weight(.semibold)).lineLimit(1).minimumScaleFactor(0.8)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 10)
            .background(Theme.fill, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .strokeBorder(selected ? Color(hex: 0xFF6A4D) : .clear, lineWidth: 2)
            }
            .overlay(alignment: .topTrailing) {
                if suggestion?.uid == c.uid || (autoPicked && selected) {
                    Label("form.suggestedShort", systemImage: "sparkles")
                        .font(.caption2.weight(.heavy))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 6).padding(.vertical, 2)
                        .background(Theme.brandHorizontal, in: Capsule())
                        .offset(x: 4, y: -7)
                }
            }
        }
        .buttonStyle(.plain)
    }

    /// When a pot or a shared card fixes the space, a category of another space becomes the one with
    /// its name there, or none.
    private func fitCategory() {
        guard let f = fixed, let c = category, c.space != f else { return }
        categoryUid = allCategories.inSpace(f).first { MerchantKey.normalize($0.displayName) == MerchantKey.normalize(c.displayName) }?.uid
        autoPicked = autoPicked && categoryUid != nil
    }

    private func field<Content: View>(_ title: LocalizedStringKey, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.caption.weight(.bold)).foregroundStyle(.secondary).textCase(.uppercase)
            content()
        }
    }

    /// With a pot in several accounts, which of them the money comes from (docs/design/pot-accounts.md).
    @ViewBuilder private func potAccountPicker(_ pot: PotItem) -> some View {
        let mine: [AccountItem] = pot.accountItems(allAccounts)
        if mine.count > 1 {
            let chosen: String = pot.potAccount(potAccountId, allAccounts) ?? mine[0].id
            let selection = Binding<String>(get: { chosen }, set: { potAccountId = $0 })
            Picker(selection: selection) {
                ForEach(mine, id: \.id) { (a: AccountItem) in
                    Text(verbatim: a.nameWithOwner).tag(a.id)
                }
            } label: {
                Label("pots.whichAccount", systemImage: "building.columns")
            }
            .pickerStyle(.menu)
        }
    }

    private func load() {
        guard let m = movement else {
            if let p = prefill {
                merchant = p.name
                currency = p.currency ?? currency
                // A reminder belongs to a space: its category is that space's.
                categoryUid = p.category_id.map { Spaces.uid(start, $0) }
                accountId = p.account_id
                if let a = p.amount_minor { amount = Formatting.editable(a, currency) }
            }
            if prefill?.amount_minor == nil { focus = .amount }
            return
        }
        potUid = m.potId.map { Spaces.uid(m.space, $0) }; potAccountId = m.potAccountId
        kind = m.kind; currency = m.currency; categoryUid = m.categoryId.map { Spaces.uid(m.space, $0) }
        accountId = m.accountId
        keepsForeign = m.accountId != nil && account == nil
        date = m.occurredAt; merchant = m.merchant ?? ""; note = m.note ?? ""
        amount = m.needsReview && m.amountMinor == 0 ? "" : Formatting.editable(m.amountMinor, m.currency)
    }

    private func save() {
        guard let parsed = AmountParser.parse(amount, defaultCurrency: currency) else {
            invalid = true
            return
        }
        let target = here
        if target != movement?.space && !sharedOK && SharedOnce.needed(target) {
            confirmShared = true
            return
        }
        if let m = movement, target != m.space, Spaces.isShared(m.space), !Spaces.isShared(target), !privateOK {
            confirmPrivate = true
            return
        }
        sharedOK = false
        privateOK = false
        let m = movement ?? { () -> Movement in
            let dto = TransactionDTO(id: UUID().uuidString, kind: kind, amount_minor: 0, currency: currency, source: "manual",
                                     occurred_at: ISODate.string(date), updated_at: SyncRules.now(),
                                     space_id: Spaces.wire(target))
            let new = Movement(dto, dirty: true)
            context.insert(new)
            return new
        }()
        // An existing movement that changes space moves on the server first; it is restored if that fails.
        let moving = movement != nil && target != m.space
        let before = m.dto
        m.kind = kind
        m.amountMinor = parsed.minor
        m.currency = currency
        let catId = category.flatMap { $0.space == target ? $0.id : nil }
        if movement == nil && autoPicked {
            m.categoryId = catId
            m.categoryAuto = catId == nil ? 0 : 1
        } else {
            m.setCategory(byPerson: catId)
        }
        // Someone else's card stays as it was; otherwise the card picked, pointing to its space (seen
        // from where the movement is now: a move points it from the new space).
        if !keepsForeign {
            let from = moving ? m.space : target
            m.accountId = account?.id
            m.accountSpace = account.flatMap { $0.space == from ? nil : $0.space }
        }
        if m.kind == "expense" || m.kind == "saving" || m.kind == "withdrawal" { m.potId = pot?.id } else { m.potId = nil }
        // The account chosen, or the first one the form showed; with one account, that one.
        m.potAccountId = pot.flatMap { p in p.potAccount(potAccountId, allAccounts) ?? p.accountItems(allAccounts).first?.id }
        m.occurredAt = date
        m.merchant = merchant.isEmpty ? nil : String(merchant.prefix(200))
        m.note = note.isEmpty ? nil : String(note.prefix(1000))
        m.needsReview = false
        if moving {
            Task {
                do {
                    try await sync.move(m, to: target)
                    finish(nil)
                } catch {
                    m.update(from: before)
                    moveFailed = true
                }
            }
            return
        }
        m.touch()
        let needsCategory = movement == nil && categoryUid == nil && kind == "expense" && AppSettings.autoCategory
        finish(movement == nil ? m : nil)
        // Nothing chosen: the same steps as an Apple Pay payment (history, then Apple Intelligence or the
        // hosted model if the person turned it on). Sure, in its own space: it is set with ✨; otherwise
        // it waits in «Por revisar» with that category first.
        if needsCategory {
            Task {
                let decision = await Smart.categorize(m.dto, brain: Smart.everywhere(context))
                guard m.categoryId == nil else { return }
                let (space, id) = decision.categoryId.map(Placement.split) ?? ("", "")
                if decision.band == .act, decision.categoryId != nil, space == m.space {
                    m.categoryId = id
                    m.categoryAuto = 1
                    m.touch()
                    try? context.save()
                    await sync.sync()
                } else if let uid = Smart.suggestion(decision) {
                    m.suggestedCategoryId = uid
                    try? context.save()
                }
            }
        }
    }

    /// While typing the merchant of a new expense: if the history is sure, its category is selected.
    private func preselect() {
        guard movement == nil, kind == "expense", AppSettings.autoCategory, categoryUid == nil || autoPicked, let brain else { return }
        let d = brain.decide(DecisionState(merchant: merchant, card: nil, amountMinor: nil, currency: currency))
        let f = fixed
        withAnimation(.snappy) {
            if d.band == .act, let c = brain.category(d.categoryId), f == nil || c.space == f {
                categoryUid = c.uid
                autoPicked = true
            } else if autoPicked {
                categoryUid = nil
                autoPicked = false
            }
        }
    }

    /// `new`: the movement just created, if any.
    private func finish(_ new: Movement?) {
        try? context.save()
        saved.toggle()
        focus = nil
        Task { await sync.sync() }
        if movement != nil || prefill != nil || onSaved == nil {
            dismiss()
        } else {
            // The «Anotar» tab: clear it for next time and let the tab bar take the person back.
            amount = ""; merchant = ""; note = ""; categoryUid = nil; autoPicked = false; date = Date(); potUid = nil
            accountId = nil; keepsForeign = false
            if let new { onSaved?(new) }
        }
    }
}
