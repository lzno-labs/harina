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
        // The space this merchant went to last time, else personal (docs/design/one-view.md).
        let history = ((try? context.fetch(FetchDescriptor<Movement>(predicate: #Predicate { $0.deleted == false }))) ?? []).map(\.dto)
        let guess = CrossSpace.suggestSpace(history, merchant: merchant).map { Spaces.local($0) } ?? Spaces.current
        let space = Spaces.all.contains(guess) ? guess : Spaces.current
        // A spoken category is the personal one: in another space, the one with the same name.
        let categoryId = category.flatMap { c -> String? in
            guard !space.isEmpty else { return c.id }
            let items = (try? context.fetch(FetchDescriptor<CategoryItem>(predicate: #Predicate { $0.deleted == false && $0.space == space }))) ?? []
            return (items.first { $0.id == c.id } ?? items.first { $0.displayName == c.name })?.id
        }
        var dto = TransactionDTO(
            id: UUID().uuidString, kind: kind.rawValue, amount_minor: minor, currency: cur,
            category_id: categoryId, merchant: merchant,
            source: "manual", occurred_at: ISODate.string(Date()), updated_at: SyncRules.now(),
            space_id: Spaces.wire(space)
        )
        let brain = Smart.brain(context, space: space)
        // Without a spoken category, the decision model categorizes only when it is sure.
        var suggested: String?
        if dto.category_id == nil, kind == .expense, AppSettings.autoCategory {
            let d = await Smart.categorize(dto, brain: brain)
            if d.band == .act, let id = d.categoryId { dto.category_id = id; dto.category_auto = 1 } else { suggested = Smart.suggestion(d) }
        }
        let new = Movement(dto, dirty: true)
        new.suggestedCategoryId = suggested
        context.insert(new)
        try context.save()
        await SyncService.shared.sync()

        let money = Formatting.money(minor, cur)
        let name = brain.category(dto.category_id)?.displayName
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

struct CategoryQuery: EntityStringQuery {
    @MainActor
    private func all() -> [CategoryEntity] {
        let space = Spaces.current
        let items = (try? Store.container.mainContext.fetch(FetchDescriptor<CategoryItem>(predicate: #Predicate { $0.deleted == false && $0.space == space }))) ?? []
        return items.map { CategoryEntity(id: $0.id, name: $0.displayName, glyph: Looks.of($0).glyph) }
            .sorted { $0.name < $1.name }
    }

    func entities(for identifiers: [String]) async throws -> [CategoryEntity] {
        await MainActor.run { all().filter { identifiers.contains($0.id) } }
    }

    func entities(matching string: String) async throws -> [CategoryEntity] {
        let key = MerchantKey.normalize(string)
        return await MainActor.run { all().filter { MerchantKey.normalize($0.name).contains(key) } }
    }

    func suggestedEntities() async throws -> [CategoryEntity] {
        await MainActor.run { all() }
    }
}
