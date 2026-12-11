# ADR-0010: Sharing follows what you pick

- **Status:** Accepted
- **Date:** 2026-12-11
- **Supersedes:** ADR-0006, only its rule «sharing is choosing the space» and its seeding of default categories in shared spaces (extends ADR-0009)
- **Author:** owner session (claude)

## Context

ADR-0006 keeps every account, category and transaction in exactly one space, and says that sharing is choosing the space. With one view for every space (docs/design/one-view.md), that choice became a toggle on every movement, a learned default per merchant, a special rule for Apple Pay, and duplicated categories in each shared space. The owner found it too complicated and asked for a model where sharing comes from things people already pick.

## Options

- **A. Spaces (today).** Every movement picks a space, then a category from that space. Clear storage, one extra decision per movement.
- **B. Shared categories.** A category is personal or shared; a movement in a shared category is seen by both. Matches how people think about «Súper» or «Viajes», but does not cover a shared card.
- **C. Shared accounts.** A card or pot is personal or shared; everything paid with it is seen by both. Matches a joint card, but not a personal card paying for the house.
- **D. B and C together.** A movement is shared when its pot, card or category is shared, in that order.
- **E. Per row access lists.** Rejected in ADR-0006: every query and sync path would need to check them.

## Decision

Option D. The space of a movement is derived from what it touches: a shared pot, else a shared card, else the category's space, else (no category yet) the card's space. A movement waiting for a category stays private.

Storage does not change: rows still live in one space, categories, accounts and pots still belong to one space, and a personal card paying into a shared category uses `account_space_id` from ADR-0009. The only new server surface is one endpoint that shares a category, moving its history or creating a new shared one, in a single write.

New shared spaces no longer get default categories; the person chooses which categories to share.

The decision model ranks the union of personal and shared categories, keyed by `space:id`, with a higher bar to act on a shared category.

## Consequences

- Anotar, the Apple Pay notice and Siri lose the space choice and the learned space (`suggestSpace`).
- A wrong category can now show a movement to the other person; the higher confidence bar and «Por revisar» limit that.
- Existing shared spaces keep their seeded categories until each household cleans them up; nothing is deleted automatically.
- People with a single space see no change.
- Reversible: the rule lives in the clients; going back to an explicit space choice needs no data migration.
