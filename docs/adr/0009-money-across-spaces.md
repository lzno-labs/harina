# ADR-0009: Money that crosses spaces

- **Status:** Accepted
- **Date:** 2026-12-09
- **Extends:** ADR-0006
- **Author:** owner session (claude)

## Context

ADR-0006 keeps every row inside one space. Two things in real life cross that line:

1. **A personal card pays a shared expense.** The groceries for «Casa» go on Luis's card. Today the
   movement either lives in Casa without a card (the card's cycle and its statement miss it), or in
   the personal space (the household never sees it).
2. **Each person puts money into the shared space.** The shared plan expects «Aporte Luis» and
   «Aporte Ana»; each personal plan has to set that money aside. Today these are two lines typed
   twice, with nothing that keeps them equal and no way to see what was really paid.

docs/design/one-view.md shows every space on the same screens; it needs both.

## Decision

**A movement can be paid with an account of another space.** `transactions.account_space_id`
(nullable id) says which space `account_id` belongs to; empty means the movement's own space.

- The server accepts a value only if the person pushing is a member of that space, or the value is
  the one already stored (someone else in Casa edits the note of Luis's purchase).
- People who are not members of that space never see the account: their app shows «Tarjeta de
  Luis» from the member list, never a name, a balance or a number.
- A card's cycle, its statement reconciliation and its alerts include every movement charged to it,
  in any space the owner of the card belongs to.
- Moving a movement between spaces keeps the card: into a shared space, `account_space_id` is set
  to the space it came from; back into that space, it is cleared.

**A shared plan's income line can belong to a member.** `plan_lines.member_id` (nullable user id)
marks an income line of a shared space as that member's contribution.

- That one line is the only source. Each member's personal plan shows a derived line «Aporte a
  Casa» with the same amount; editing either edits the shared line. Nothing is copied, so the two
  can never disagree, and the other members see the same number.
- What was really paid is computed, never typed: the shared space's expenses and savings that month
  paid by that member. A movement is paid by a member when its `account_space_id` is that member's
  personal space or, with no account, when that member added it. A movement paid with an account
  of the shared space itself is paid by nobody.
- The spaces response adds, for each member, the id of their personal space (`personal`). It is an
  opaque id: knowing it gives no access (ADR-0006).

## Options considered

1. **Copy rows across spaces** (a mirror of the personal aporte line in Casa, a mirror of the Casa
   charge in the personal space). Rejected: two rows that must stay equal through offline edits,
   copies of next month's plan and deletions; the first missed case shows two different numbers.
2. **The personal line is the source** (`plan_lines.to_space_id`). Rejected: the other members
   cannot read a personal space, so the shared plan could not show it without a copy (option 1).
3. **Accounts that live in several spaces.** Rejected: an account would need its own membership
   rules, and its balance would leak to people who only share the household.

## Consequences

- Migration 0011 adds both columns; both are `keep` fields (ADR-0002), so an older app that does not
  know them never erases them.
- Export (JSON, CSV, SQLite) carries both columns.
- A self-hosted server works the same: no provider involved.
- Reverting: drop the columns and the derived lines; the rows keep working as rows of their own
  space.
