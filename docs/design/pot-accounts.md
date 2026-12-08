# Design: a savings pot in several accounts

- **Issue:** owner request, 2026-12-08. The couple's travel savings is one pot, but the money is in two bank accounts: one of each person. Approved by the owner in chat.
- **Status:** Approved by the owner in chat
- **Author:** owner session (claude)
- **Touches:** money data. No new provider, no cost.

## Goal

A pot such as «Viajes» in the shared space «Casa» says in which accounts its money is: one, several, or none. It still has one balance and one goal. Harina also shows how much of it is in each account.

## Relevant ADRs

- ADR-0002 (sync): two new optional columns, synced like the others. Older apps that do not send them keep the stored value (`keep`).
- ADR-0006 (spaces): a pot's accounts are accounts of the pot's space. In «Casa», each person adds their own account and marks it as theirs (`owner`).

None is contradicted.

## Data

- `pots.account_ids`: a JSON list of up to 10 account ids, in order. `account_id` stays as the first one, for apps from before this change.
- `transactions.pot_account_id`: for a deposit, a withdrawal or an expense paid from the pot, the pot account the money went into or came out of.

## Rules

- **The accounts of a pot:** `account_ids`, or `[account_id]` when only the old column is set.
- **Balance per account:**
  - Each movement with a pot counts for the account in its `pot_account_id`.
  - A movement without one counts for the pot's only account when it has exactly one. Pots from before this change keep working this way.
  - With several accounts, a movement without one counts as «not assigned».
  - The pot's balance is the sum of its accounts' balances, the same number as today.
- **Choosing the account:**
  - When a pot has more than one account, the app asks which one on a deposit, a withdrawal, or an expense paid with savings. It suggests the first account.
  - With one account, the app does not ask.
- **Removing an account from a pot:** its movements stay. They count as «not assigned» until they are moved to another account.
- **A pot's currency** stays fixed once it has movements, as today. Every account of a pot holds its money in the pot's currency.

## App (web and iPhone)

- **The pot's form:** «Cuentas donde está la plata» is a list of the space's accounts to check, in place of a single account.
- **The pot in the list:**
  - Shows its total and, under it, each account with its owner and its part, for example «USD Vacaciones (Gabo) $4 888,57».
  - Shows «Sin cuenta» when some money is not assigned to an account.
- **Deposit and withdraw:** ask for the account when there are several.
- **The movement form:** when an expense is paid with savings and the pot has several accounts, it asks «¿De qué cuenta?».

## Assistant (MCP)

- **`save_pot`:**
  - `accounts` sets the whole list; `account` stays for a single account.
  - `balance` together with `balance_account` sets one account's part, with a deposit or withdrawal for the difference.
  - With several accounts and no `balance_account`, `balance` is refused, since it would not know which account.
- **Movements:** `add_transaction(s)` and `update_transactions` take `pot_account`.
- **`list_pots`:** returns each account's part (`accounts`) and the part that is not assigned.

## Alternatives considered

- **Two pots, one per person:** this is what the owner did not want. The trip is one goal, so the app would add the two up by hand.
- **Use the movement's `account_id` as the pot's account:** an expense paid with savings is charged to a card. `account_id` already says which card, so the pot account needs its own field.
- **A per-account balance stored on the pot:** it would drift from the movements, and every other balance in harina comes from movements.

## Risks and safeguards

- **Older apps** do not send the new fields. The server keeps the stored values (`keep`), so an old iPhone editing a pot does not erase its accounts. An old iPhone's new deposit has no `pot_account_id`, so it counts as «not assigned» in a pot with several accounts. The person can move it to an account.
- **Privacy:** in a shared space, each person sees the other's account in the pot, because the account is in that space. The person chooses to put it there; their personal accounts stay in their personal space.
- **Cost:** none.

## Testing

- **Server:** the new columns and `keep`; the balance per account with the old single account, several accounts and «not assigned».
- **MCP:** `accounts`, `balance_account` and `pot_account`.
- **iPhone (HarinaKit):** the same balance per account, as on the server.
