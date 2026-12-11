// SPDX-License-Identifier: MPL-2.0
import HarinaKit
import SwiftUI

// docs/design/one-view.md: there is no selected space. Every screen shows every space; a view draws
// the space in its environment, and a merged screen draws one section per space.

private struct HarinaSpaceKey: EnvironmentKey { static let defaultValue = "" }

extension EnvironmentValues {
    /// The local space a view draws ("" personal).
    var harinaSpace: String {
        get { self[HarinaSpaceKey.self] }
        set { self[HarinaSpaceKey.self] = newValue }
    }
}

/// «Casa» on a shared row of a merged list. Nothing for the personal space or with one space.
struct SpaceTag: View {
    let space: String
    var body: some View {
        if Spaces.multi && Spaces.isShared(space) {
            HStack(spacing: 3) {
                Image(systemName: "person.2.fill").font(.system(size: 9, weight: .bold))
                Text(verbatim: Spaces.name(space))
            }
            .font(.caption2.weight(.bold))
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(Color.secondary.opacity(0.14), in: Capsule())
            .foregroundStyle(.primary)
        }
    }
}

/// A section title of a merged screen: the space's name and who sees it.
struct SpaceHeader: View {
    let space: String
    var title: LocalizedStringKey?
    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            if let title { Text(title).font(.title2.weight(.bold)) } else { Text(verbatim: Spaces.name(space)).font(.title2.weight(.bold)) }
            Spacer()
            Label(Spaces.whoSees(space), systemImage: space.isEmpty ? "lock.fill" : "person.2.fill")
                .font(.caption.weight(.semibold)).foregroundStyle(.secondary)
        }
        .padding(.top, 10)
    }
}

/// The derived «Aporte a Casa» lines of the personal plan (docs/adr/0009-money-across-spaces.md).
enum Aporte {
    static func lines(_ month: String, lines: [PlanLineItem], movements: [Movement]) -> [CrossSpace.DerivedLine] {
        guard let me = Spaces.me?.id else { return [] }
        let shared = Spaces.shared.map { sp in
            CrossSpace.Shared(id: sp.id, name: sp.name ?? "", members: sp.members,
                              lines: lines.inSpace(sp.id).map(\.dto), txs: movements.inSpace(sp.id).map(\.dto))
        }
        return CrossSpace.aporteLines(shared, me: me, month: month, name: { String(localized: "plan.shareName \($0)") })
    }

    /// What each member paid in a shared space this month, by aporte line id.
    static func contributions(_ space: String, month: String, lines: [PlanLineItem], movements: [Movement]) -> [String: CrossSpace.Contribution] {
        guard Spaces.isShared(space) else { return [:] }
        let list = CrossSpace.contributions(lines.inSpace(space).map(\.dto), movements.inSpace(space).map(\.dto),
                                            members: Spaces.members(space), month: month)
        return Dictionary(list.map { ($0.lineId, $0) }, uniquingKeysWith: { a, _ in a })
    }
}

/// The first time something goes into a shared space, Harina says who will see it (docs/design/one-view.md).
enum SharedOnce {
    static func needed(_ space: String) -> Bool {
        Spaces.isShared(space) && !AppSettings.defaults.bool(forKey: "sharedSeen.\(space)")
    }
    static func seen(_ space: String) { AppSettings.defaults.set(true, forKey: "sharedSeen.\(space)") }
    static func message(_ space: String) -> String {
        String(format: L("spaces.firstShared"), Spaces.name(space), Spaces.whoSees(space))
    }
}

/// Personal and shared spaces: members, invitations, joining and leaving.
struct SpacesView: View {
    @EnvironmentObject private var sync: SyncService
    @State private var myName = ""
    @State private var newSpace = ""
    @State private var joinCode = ""
    @State private var invite: (space: SpaceInfo, code: String)?
    @State private var confirmLeave: SpaceInfo?
    @State private var renaming: SpaceInfo?
    @State private var renameText = ""
    @State private var failed: LocalizedStringKey?
    @State private var working = false
    @State private var chooseCategories = false

    private var me: SpaceInfo.Member? { sync.spaces.first?.members.first(where: \.me) }

    var body: some View {
        Form {
            Section {
                TextField("spaces.myName", text: $myName)
                    .onSubmit { run { try await sync.setMyName(myName) } }
            } footer: {
                Text("spaces.myNameHint")
            }
            Section {
                ForEach(sync.spaces) { sp in
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Image(systemName: sp.isPersonal ? "person.fill" : "person.2.fill").foregroundStyle(sp.isPersonal ? Color(hex: 0x8B5CF6) : Theme.earn)
                            Text(verbatim: Spaces.name(Spaces.local(sp.id))).font(.body.weight(.semibold))
                            Spacer()
                            if !sp.isPersonal {
                                Button("spaces.invite") { run { invite = (sp, try await sync.invite(to: sp.id)) } }
                                    .buttonStyle(.bordered)
                            }
                        }
                        Text(verbatim: sp.isPersonal ? L("spaces.personalHint") : members(sp)).font(.caption).foregroundStyle(.secondary)
                    }
                    .swipeActions {
                        if !sp.isPersonal {
                            Button(sp.role == "owner" ? L("spaces.delete") : L("spaces.leave"), role: .destructive) { confirmLeave = sp }
                            if sp.role == "owner" {
                                Button(L("spaces.rename")) { renameText = sp.name ?? ""; renaming = sp }
                            }
                        }
                    }
                }
            } header: {
                Text("spaces.title")
            } footer: {
                Text("spaces.hint")
            }
            Section("spaces.createTitle") {
                TextField("spaces.newName", text: $newSpace)
                Button("spaces.create") {
                    let name = newSpace.trimmingCharacters(in: .whitespaces)
                    run {
                        _ = try await sync.createSpace(name: name)
                        newSpace = ""
                        // A shared space starts without categories: the person picks which to share.
                        chooseCategories = true
                    }
                }
                .disabled(newSpace.trimmingCharacters(in: .whitespaces).isEmpty || working)
            }
            Section("spaces.joinTitle") {
                TextField("spaces.joinCode", text: $joinCode).textInputAutocapitalization(.characters).autocorrectionDisabled()
                Button("spaces.join") {
                    run {
                        _ = try await sync.join(code: joinCode)
                        joinCode = ""
                    }
                }
                .disabled(joinCode.count < 8 || working)
            }
            if let failed { Text(failed).foregroundStyle(.red) }
        }
        .navigationTitle("spaces.title")
        .onAppear { myName = me?.name ?? "" }
        .task { try? await sync.refreshSpaces() }
        .navigationDestination(isPresented: $chooseCategories) {
            CategoriesPage(note: "spaces.chooseCategories").environmentObject(sync)
        }
        .sheet(isPresented: Binding(get: { invite != nil }, set: { if !$0 { invite = nil } })) {
            if let invite { InviteSheet(space: invite.space, code: invite.code) }
        }
        .confirmationDialog(Text(verbatim: confirmLeave.map { $0.role == "owner" ? String(localized: "spaces.confirmDelete \($0.name ?? "")") : String(localized: "spaces.confirmLeave \($0.name ?? "")") } ?? ""),
                            isPresented: Binding(get: { confirmLeave != nil }, set: { if !$0 { confirmLeave = nil } }), titleVisibility: .visible) {
            if let sp = confirmLeave {
                Button(sp.role == "owner" ? L("spaces.delete") : L("spaces.leave"), role: .destructive) {
                    run { if sp.role == "owner" { try await sync.deleteSpace(sp.id) } else { try await sync.leave(sp.id) } }
                }
            }
        }
        .alert("spaces.rename", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField("spaces.newName", text: $renameText)
            Button("spaces.save") { if let sp = renaming { run { try await sync.renameSpace(sp.id, name: renameText) } } }
            Button("app.cancel", role: .cancel) {}
        }
    }

    private func members(_ sp: SpaceInfo) -> String {
        sp.members.map { $0.me ? L("spaces.you") : ($0.name ?? L("spaces.someone")) }.joined(separator: ", ")
    }

    private func run(_ work: @escaping () async throws -> Void) {
        working = true
        failed = nil
        Task {
            do { try await work() } catch SyncError.server(400) { failed = "spaces.failedCode" } catch { failed = "spaces.failed" }
            working = false
        }
    }
}

/// The invitation: a code to type and a link to send (it opens the web for people without the app).
struct InviteSheet: View {
    let space: SpaceInfo
    let code: String
    @Environment(\.dismiss) private var dismiss

    private var link: URL? {
        AppSettings.serverURL.flatMap { URL(string: "\($0.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/")))/#/unirme/\(code)") }
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 18) {
                Image(systemName: "person.2.fill").font(.system(size: 40)).foregroundStyle(Theme.earn)
                Text("spaces.inviteTitle \(space.name ?? "")").font(.title2.weight(.heavy)).multilineTextAlignment(.center)
                Text(verbatim: code).font(.system(.largeTitle, design: .monospaced).weight(.bold)).textSelection(.enabled)
                Text("spaces.inviteHelp").font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
                if let link {
                    ShareLink(item: link, message: Text("spaces.inviteMessage \(space.name ?? "") \(code)")) {
                        Label("spaces.share", systemImage: "square.and.arrow.up").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(BrandButtonStyle())
                }
                Spacer()
            }
            .padding(24)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("app.done") { dismiss() } } }
        }
    }
}

/// "Al crear tu cuenta aceptas los términos de uso y el aviso de privacidad" with links, when the build
/// names them (Info.plist `HarinaTermsURL`, `HarinaPrivacyURL`).
struct LegalLine: View {
    static func url(_ key: String) -> URL? {
        guard let text = Bundle.main.object(forInfoDictionaryKey: key) as? String, text.hasPrefix("https://") else { return nil }
        return URL(string: text)
    }

    var body: some View {
        if let terms = Self.url("HarinaTermsURL"), let privacy = Self.url("HarinaPrivacyURL") {
            Text(Self.line(terms: terms, privacy: privacy))
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
    }

    private static func line(terms: URL, privacy: URL) -> AttributedString {
        func link(_ key: String, _ url: URL) -> AttributedString {
            var a = AttributedString(L(key))
            a.link = url
            a.underlineStyle = .single
            return a
        }
        return AttributedString(L("legal.before")) + link("legal.terms", terms) + AttributedString(L("legal.and"))
            + link("legal.privacy", privacy) + AttributedString(".")
    }
}
