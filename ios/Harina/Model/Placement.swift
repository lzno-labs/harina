// SPDX-License-Identifier: MPL-2.0
import Foundation
import HarinaKit
import SwiftData

/// Where a movement lives (docs/design/shared-by-category.md): its pot's space, else a shared card's,
/// else its category's. Local spaces: "" is the personal one.
enum Placement {
    /// A category uid, "<space>:<id>", split; a plain id (older notifications) is a personal one.
    static func split(_ uid: String) -> (space: String, id: String) {
        guard let cut = uid.firstIndex(of: ":") else { return ("", uid) }
        return (String(uid[..<cut]), String(uid[uid.index(after: cut)...]))
    }

    /// The person paid it: added it, or it was charged to one of their own cards.
    static func isMine(_ m: Movement) -> Bool {
        m.createdBy == nil || m.createdBy == Spaces.me?.id || m.accountSpace == ""
    }

    /// The space of the movement's card, if it has one.
    static func cardSpace(_ m: Movement) -> String? {
        m.accountId == nil ? nil : (m.accountSpace ?? m.space)
    }

    /// The space a movement can not leave, if any: someone else's shared movement, one paid from a
    /// pot, or one paid with a shared card. Then only that space's categories fit.
    static func fixed(_ m: Movement) -> String? {
        if Spaces.isShared(m.space) && !isMine(m) { return m.space }
        if m.potId != nil { return m.space }
        if let card = cardSpace(m), Spaces.isShared(card) { return card }
        return nil
    }

    /// Sets a category picked from any space: in the movement's own space here; in another one the
    /// movement moves there with it (it needs the server). False when it could not be set.
    @MainActor
    static func apply(_ uid: String, to m: Movement, context: ModelContext) async -> Bool {
        let (space, id) = split(uid)
        if let f = fixed(m), f != space { return false }
        if space == m.space {
            m.setCategory(byPerson: id)
            m.touch()
            try? context.save()
            await SyncService.shared.sync()
            return true
        }
        let before = (m.categoryId, m.categoryAuto)
        m.setCategory(byPerson: id)
        do {
            try await SyncService.shared.move(m, to: space)
            await SyncService.shared.sync()
            return true
        } catch {
            m.categoryId = before.0
            m.categoryAuto = before.1
            return false
        }
    }
}
