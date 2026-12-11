// SPDX-License-Identifier: MPL-2.0
import AppIntents
import Foundation
import HarinaKit
import SwiftData

/// "Oye Siri, anota un gasto en harina" (docs/design/siri-y-notificaciones.md): for payments with no
/// automatic signal (SINPE Móvil, cash, transfers). Saves on the iPhone first, so it works offline.
struct AddMovementIntent: AppIntent {
    static let title: LocalizedStringResource = "voice.title"
    static let description = IntentDescription("voice.description")
    static let openAppWhenRun = false

    @Parameter(title: "voice.param.amount", requestValueDialog: IntentDialog("voice.ask.amount"))
    var amount: Double

    @Parameter(title: "voice.param.concept", requestValueDialog: IntentDialog("voice.ask.concept"))
    var concept: String

    @Parameter(title: "voice.param.kind", default: .expense)
    var kind: MovementKind

    @Parameter(title: "voice.param.currency")
    var currency: MovementCurrency?

    @Parameter(title: "voice.param.category")
    var category: CategoryEntity?

    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog {
        let cur = currency?.rawValue ?? AppSettings.defaultCurrency
        let scale = pow(10.0, Double(Money.minorUnits(cur)))
        let minor = Int64((amount * scale).rounded())
        guard minor > 0 else { throw $amount.needsValueError(IntentDialog("voice.ask.amount")) }

        let context = Store.container.mainContext
        let merchant = String(concept.trimmingCharacters(in: .whitespacesAndNewlines).prefix(200))
        // docs/design/shared-by-category.md: a spoken category decides where it goes (the personal one
        // first when both have that name); without one, the model's sure answer, else personal.
        let brain = Smart.everywhere(context)
        let spoken = category.flatMap { c in brain.category(c.id.contains(":") ? c.id : Spaces.uid("", c.id)) }
        var dto = TransactionDTO(
            id: UUID().uuidString, kind: kind.rawValue, amount_minor: minor, currency: cur,
            category_id: spoken?.id, merchant: merchant,
            source: "manual", occurred_at: ISODate.string(Date()), updated_at: SyncRules.now(),
            space_id: Spaces.wire(spoken?.space ?? "")
        )
        var picked = spoken
        // Without a spoken category, the decision model categorizes only when it is sure.
        var suggested: String?
        if picked == nil, kind == .expense, AppSettings.autoCategory {
            let d = await Smart.categorize(dto, brain: brain)
            if d.band == .act, let c = brain.category(d.categoryId), !SharedOnce.needed(c.space) {
                picked = c
                dto.category_id = c.id
                dto.category_auto = 1
                dto.space_id = Spaces.wire(c.space)
            } else {
                suggested = Smart.suggestion(d)
            }
        }
        let new = Movement(dto, dirty: true)
        new.suggestedCategoryId = suggested
        context.insert(new)
        try context.save()
        await SyncService.shared.sync()

        let money = Formatting.money(minor, cur)
        let name = picked?.displayName
        let text = name.map { String(localized: "voice.done.category \(money) \(dto.merchant ?? "") \($0)") }
            ?? String(localized: "voice.done \(money) \(dto.merchant ?? "")")
        return .result(dialog: IntentDialog(stringLiteral: text))
    }
}

enum MovementKind: String, AppEnum {
    case expense, income
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "voice.kind.type"
    static let caseDisplayRepresentations: [MovementKind: DisplayRepresentation] = [
        .expense: "voice.kind.expense",
        .income: "voice.kind.income",
    ]
}

enum MovementCurrency: String, AppEnum {
    case CRC, USD
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "voice.currency.type"
    static let caseDisplayRepresentations: [MovementCurrency: DisplayRepresentation] = [
        .CRC: "voice.currency.CRC",
        .USD: "voice.currency.USD",
    ]
}

/// A category Siri can match by name ("en comida").
struct CategoryEntity: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "voice.category.type"
    static let defaultQuery = CategoryQuery()

    let id: String
    let name: String
    let glyph: String

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(glyph) \(name)")
    }
}

/// Every category, personal first, then the shared ones named «Súper (compartida)»
/// (docs/design/shared-by-category.md). Ids are uids, "<space>:<id>".
struct CategoryQuery: EntityStringQuery {
    @MainActor
    private func all() -> [CategoryEntity] {
        let items = (try? Store.container.mainContext.fetch(FetchDescriptor<CategoryItem>(predicate: #Predicate { $0.deleted == false }))) ?? []
        return items.sorted(by: Smart.order).map { CategoryEntity(id: $0.uid, name: Smart.label($0), glyph: Looks.of($0).glyph) }
    }

    func entities(for identifiers: [String]) async throws -> [CategoryEntity] {
        // Older shortcuts saved a plain id: a personal category.
        let wanted = Set(identifiers.map { $0.contains(":") ? $0 : Spaces.uid("", $0) })
        return await MainActor.run { all().filter { wanted.contains($0.id) } }
    }

    func entities(matching string: String) async throws -> [CategoryEntity] {
        let key = MerchantKey.normalize(string)
        return await MainActor.run { all().filter { MerchantKey.normalize($0.name).contains(key) } }
    }

    func suggestedEntities() async throws -> [CategoryEntity] {
        await MainActor.run { all() }
    }
}
