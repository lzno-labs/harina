# One view for every space

Status: Approved by the owner on 2026-12-09 («Dale pero quiero todo en una sola fase todo junto en la menor cantidad de PRs»).

Replaced in part by docs/design/shared-by-category.md (ADR-0010): the Anotar «Personal / Casa» toggle and the learned space below no longer apply.

Applies: ADR-0006 (people and spaces), ADR-0009 (money across spaces), docs/design/ux-journeys.md (summary, plan, Pagos), docs/design/people-and-spaces.md.

## Problem

A person in a shared space («Casa») sees one space at a time and switches with a selector. Nothing on the personal screens says what happens in Casa, and nothing in Casa says who paid. To answer «how is my month, counting what I put into the house?» they switch back and forth and add in their head.

## Principles

1. **No selector.** Every screen shows every space the person is in. The space is a property of each row, shown as a tag, not a mode of the app.
2. **Never one total across spaces.** «Your month» is the personal space plus what you put into each shared space. Casa's money is not yours to add to your balance.
3. **Say who sees it.** Every shared thing says «Lo ve Ana»; every personal thing says «Solo tú» where the person decides where something goes.
4. **Nothing changes for one space.** Without a shared space there are no tags, no chips, no sections and no toggle.
5. **No per-row permissions.** What is in a shared space is visible to all its members (ADR-0006).

## Screens

| Screen | What it shows |
| --- | --- |
| Resumen | «Tu mes»: the personal summary. Its estimated close includes the line «Aporte a Casa» (ADR-0009). Under it, one block per shared space: the shared plan's estimated close, what is due this week, and what you put in this month against your aporte. The block opens that space's own summary, with a back link. |
| Movimientos | One list of every space, newest first. A shared row has the tag «Casa» and, when someone else added it, «Ana». Chips «Todo», «Personal», «Casa». Search looks in every space. |
| Plan | «Mi plan», then one section per shared space with its own close, lines and links (sobres, ahorros, deudas, anuales). «Aporte a Casa» in Mi plan says how much was really paid. |
| Pagos | Every space's payments in one list, each shared one with its tag. |
| Anotar | A «Personal / Casa» toggle with «Solo tú» or «Lo ve Ana» under it. The default is the space where this merchant went last time; the Apple Pay notice uses the same default. Categories and accounts follow the chosen space; in a shared space, your own cards are offered too, as «Tu tarjeta». |
| Ajustes | Unchanged: categories, cards and automatic categories are per space, each with its section. |

## Behaviour

- **Moving a movement** to another space keeps its category: the category with the same id or name there, or a copy of it created there. It keeps the card (ADR-0009). The first time something goes into a shared space, Harina says once «Ana va a ver este movimiento».
- **Your card in Casa.** A Casa purchase on your card counts in that card's cycle, alerts and statement reconciliation. The other members see «Tarjeta de Luis», never its name or balance.
- **Aporte.** «Añadir aporte a Casa» in Mi plan creates the shared income line «Aporte Luis» that belongs to you. Mi plan shows it as «Aporte a Casa»: planned amount, and paid so far (Casa expenses and savings paid by you this month). Casa's plan shows each member's line with what each one paid.
- **Learned space.** The default space for a merchant is the space of its last movement; with no history, the personal space.

## Out of scope

- Splitting one movement between people, and settling debts between members.
- A combined net worth across spaces.

## Implementation notes

- Web: the visible space comes from the route. `#/s/<space>/…` opens any page in that space; the top-level pages are the merged ones. Event handlers keep the space they were drawn in.
- iPhone: a SwiftUI environment value replaces the stored selection, so any screen can be drawn for any space; merged screens draw one section per space.
- MCP: `get_plan` and `get_month_summary` of a personal space include the derived aporte lines; `save_plan_lines` takes `member` on a shared income line; `reconcile_statement` includes charges on the card from every space.
