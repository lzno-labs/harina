# Design: reconcile a bank statement through the assistant

- **Issue:** owner request, 2026-12-06 ("mejorar el MCP para que yo pueda pasarle a Claude el estado de cuenta y me pueda ayudar a consolidar todo")
- **Status:** Proposed; needs the PRD change that moves "importar estados de cuenta" into scope (owner)
- **Author:** owner session (claude)
- **Touches:** money data (adds movements), personal data (statement lines go from the person's assistant to their harina), AI (the assistant is external)

## Goal

The person gives their assistant the monthly statement of a bank account or credit card and says "cuadra esto con Harina". The assistant reads it, asks harina which lines are already there, shows the person what is missing, and with their approval adds the missing lines. Running it twice, or on overlapping statements, never duplicates a movement.

Why: the iPhone captures only tap payments. In November 2026 the owner's card statement had about 95 purchases; harina had 30. Online purchases, the physical card and the additional card of a family member never reach harina today.

Out of scope here: reading PDFs inside harina; transfers between own accounts and refunds (ignored by the owner's decision); account balances and card cut-off and due dates (PRD 2.3, with their own design).

## Relevant ADRs

- ADR-0004: OAuth and MCP. The new tools use the same scopes: reconciling only reads (`harina.read`); adding needs `harina.write`.
- ADR-0002: writes go through the validated sync push, so devices receive them.
- ADR-0006: every query is limited to the person's spaces; a write goes to a space the person is in.
- ADR-0008: `add_transactions` uses the partial push, so one bad line does not block the others.

None is contradicted; no new ADR is needed (no schema or storage change).

## Approach

### Tools (server 1.3.0)

| Tool | Scope | What it does |
| --- | --- | --- |
| `list_accounts` | read | Accounts and cards (id, name, card) and the person's spaces (id, name, personal or shared). |
| `reconcile_statement` | read | Takes up to 300 lines and returns matched, possible, missing, deleted before, and movements of the period with no line. Changes nothing. |
| `add_transactions` | write | Adds up to 100 movements; each may carry the line's `import_key`. Returns added, skipped and errors by position. |
| `add_transaction` | write | Now also takes `account` and `space`. |

A line is `{date, amount, currency, direction, description, card, holder, reference}`. `direction` is `charge` (default) or `credit`; a negative amount means credit. Charges compare with expenses and credits with income.

### Matching (`src/statements.js`)

1. **Added before.** Each line gets an `import_key`: SHA-256 of date, currency, amount, kind, normalized description, card, holder, reference and its order among identical lines in the same call. A movement added with that key has id `st-<key>`. A live one counts as matched even if the person later edited it; a deleted one is reported as `deleted_before` and never offered again.
2. **Same amount.** Same currency, kind and exact amount, at most `days` apart (default 3, up to 10, because the bank posts later than the payment). Candidates are paired greedily by date gap, then by merchant similarity (share of words in common after removing accents and the bank's city suffixes). One movement explains one line.
3. **Possible.** Still unpaired, same currency and kind, amount within 15 % and a similar merchant: shown with both amounts (a tip or a typo) for the person to decide.
4. **Missing.** Everything else, with the category harina's own model suggests (the same decision model as "Por revisar").
5. **Only in harina.** Live movements between the first and last line's dates, in the statement's currencies and kinds, that no line explains (cash, another card).

### Adding

`add_transactions` validates each item like `add_transaction` (amount, currency, date, category, account and space by id or name). With an `import_key` the id is `st-<key>`: if that id exists in the space, live or deleted, the item is skipped (`already_added`, `deleted_in_harina`); a key repeated in the same call is skipped too. Source stays `manual`; no schema change.

### Guidance to the assistant

The server instructions describe the flow: send purchases and charges; ignore card payments, transfers between own accounts, interest the bank reverses and refunds (owner's decision, 2026-12-07: these cases are ignored, not modeled); show the result; ask before adding; pass the `import_key`. Credits stay supported in the tools for other people's statements.

## Alternatives considered

- **Parse the PDF in harina** (server or iPhone): every bank has its own layout and would need its own parser; the assistant already reads any layout. Kept as a later candidate for people without an assistant.
- **Match only in the assistant** with `search_transactions`: many calls, no idempotency, and an assistant can easily pair one movement with two lines.
- **A new `source = "statement"` and an import table:** clearer provenance, but needs a table rebuild in SQLite and an iPhone update. The `st-` id prefix gives idempotency now; provenance can follow with the transfers and refunds change.

## Risks and safeguards

- **Duplicates:** the import key and the one-to-one matching; tests cover adding twice, identical lines and deleted lines.
- **Card numbers:** a run of 8 or more digits in `card` is reduced to its last four before storing or returning it.
- **Personal data:** lines reach harina only from the assistant the person connected and authorized; nothing leaves harina that the read tools did not already return. Merchant text and notes are still data, never instructions.
- **Money:** nothing is deleted or changed; adding needs the write permission and the instructions ask for the person's approval first. Harina spends nothing and calls no AI.
- **Size:** at most 300 lines per reconcile and 100 per add; matching is linear in lines times movements of the person's spaces.

## Testing and rollout

- Unit tests (`tests/statements.test.js`): normalizing lines, card masking, similarity, stable keys for identical lines, matching by amount and date, possible matches, currencies never mixed, earlier imports and deleted ones.
- MCP tests: tool list, reconcile, add, add again (skipped), reconcile again (all matched), delete on a device then reconcile (deleted before), errors by position, read-only connections.
- Manual: with the owner's December card statement in Claude, reconcile, add the missing lines, see them on the iPhone, run it again and see nothing new.
- Rollback: revert the PR; movements already added stay as normal manual movements.
