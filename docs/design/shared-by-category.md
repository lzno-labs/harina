# Sharing follows what you pick

Status: Approved by the owner on 2026-12-11, with «crear una nueva» as the default when sharing a category («de acuerdo con la recomendación de crear una nueva al compartir una categoría»).

Applies: ADR-0006 (people and spaces), ADR-0009 (money across spaces), ADR-0005 (hosted decider), docs/design/one-view.md (replaces its Anotar toggle and learned space), docs/design/apple-pay-capture.md, docs/design/hosted-decision-model.md. Decision record: ADR-0010.

## Problem

Today every movement answers two questions: where it goes (Personal or Casa) and which category. The first one is new since one-view, and it shows:

- Anotar has a «Personal / Casa» toggle, and its default is learned from the merchant's last movement. People have to check it every time.
- Apple Pay movements go to the card's space, with a special rule to send a personal card's purchase to Casa. The decision model only picks a category inside that space, so a wrong space means a wrong list of categories.
- Every shared space is seeded with the default categories, so Luis sees «Súper» twice: his and Casa's.

The person already decides what something is (a category), how they paid (a card) and what it is for (a pot). Asking where it goes on top of that is one decision too many.

## Principle

Sharing is a property of the things you already pick. A category, a card or a pot can be shared with Ana. A movement is shared when it touches one of them. There is no separate «where does it go» choice.

Storage does not change: every row still lives in exactly one space (ADR-0006). What changes is who chooses that space: the app derives it from the movement's category, card and pot.

## The rule

For a movement, in this order:

1. **Pot.** Saving into or withdrawing from a shared pot makes the movement shared.
2. **Card.** Paying with a shared card (an account in Casa) makes the movement shared. The category list then shows only shared categories, because Ana will see the movement.
3. **Category.** Otherwise the category decides. A shared category («Súper», compartida con Ana) makes the movement shared; a personal one keeps it private. A personal card with a shared category is the ADR-0009 case: the movement lives in Casa, `account_space_id` keeps Luis's card, and the Plan counts it as his aporte.
4. **No category yet.** A movement waiting in «Por revisar» stays in the card's space (private for a personal card) until it gets a category. Nothing is shown to Ana before someone chooses.

Changing the category of a movement later moves it with the same rule. Moving a shared movement back to personal is allowed only for the person who paid it (ADR-0009 payer), and the app says that Ana already saw it.

## Screens

| Where | Change |
| --- | --- |
| Anotar | No Personal / Casa toggle. One category grid: your categories first, then a section «Compartidas con Ana», each with a two person icon. Cards and pots from both spaces in one list, shared ones with the same icon. The line under the amount says «Solo tú» or «Lo ve Ana» and follows the rule as you pick. |
| Apple Pay notice | The notice offers the top categories across both spaces, shared ones with the icon. Choosing one applies the rule. |
| Ajustes → Categorías | One list. Each category has a switch «Compartida con Ana». |
| Movimientos, Resumen, Plan | No change from one-view: tags and sections keep showing which space each row is in. |

## Sharing a category

Turning on «Compartida con Ana» for a personal category asks one question, with the second option selected by default:

- «Compartir «Súper» con sus 23 gastos»: the category moves to Casa with its past movements, which Ana will then see. The count is shown before confirming.
- «Crear una «Súper» compartida nueva» (default): a new empty category in Casa with the same name and icon. The personal one stays, with its history.

One endpoint does either in a single step: `POST /api/categories/:id/share` with `{ "history": true | false }`. It runs as one write on the server, so a half moved category can not happen, and it syncs to the devices like any other change.

Turning a shared category back into a personal one is out of scope. A shared category can be renamed or deleted like today.

When a name exists on both sides («Súper» personal and «Súper» compartida), both are shown, told apart by the icon.

## Decision model

- One model over the union of the person's categories, keyed by `space:id` so the same id in two spaces never collides.
- A shared category needs a higher confidence to act on its own than a personal one, because a mistake shows the movement to Ana. Below that bar it suggests and the movement waits in «Por revisar».
- `suggestSpace` and the learned space go away, in the web app, in HarinaKit (`CrossSpace.suggestSpace`) and in the Siri intents.
- The hosted decider (ADR-0005) receives the same union of categories; nothing new leaves the device.

## Other places

- **Siri:** a spoken category name matches the personal category first, then the shared one.
- **MCP:** a category is resolved across personal and shared, with the same order. Tool answers say «compartida» next to shared categories.
- **New shared space:** it starts without default categories. Creating it asks which ones to share, with a few suggestions (Súper, Casa, Servicios, Mascotas), using «Crear nueva» for each.
- **People with one space:** nothing changes. No icons, no sections.
- **Unchanged:** the Plan, the aporte line, «Tarjeta de Luis», pots as accounts, and never adding money from two spaces together.

## Existing data

Shared spaces created before this change have the seeded default categories. A one time cleanup with each household, through the app or the MCP with their confirmation: keep the shared categories they use, delete the unused duplicates. No automatic migration deletes anything.

## Default when sharing

«Crear una «Súper» compartida nueva» is selected by default; moving the history is the second option. It never shows Ana past movements by surprise. Decided by the owner on 2026-12-11.

## Tests

- The rule: pot, then card, then category, then card's space, as a pure function in `insights.js` and `HarinaKit`, with the same cases in both.
- Sharing a category with and without history, including movements that sync while it runs.
- The decider: same id in two spaces, and the higher bar for shared categories.
- Anotar and the Apple Pay notice in the iOS logic tests: the grid sections and the «Lo ve Ana» line.
