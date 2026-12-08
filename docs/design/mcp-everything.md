# Design: everything in harina from the assistant (MCP 1.5 and 1.6)

- **Issue:** owner request, 2026-12-08 ("de lo más importante es el mcp, quiero poder usar harina desde Claude"), right after version 2.3. Version 1.6, the same day: the owner found the assistant could not create a category or set a savings pot's balance ("quiero que el mcp sea lo mejor"), so 1.6 closes every gap left between the app and the assistant.
- **Status:** Approved by the owner in chat
- **Author:** owner session (claude)
- **Touches:** money data and personal data, written by the person's assistant with the person's consent. No new provider, no cost.

## Goal

Everything the person can do in the app about planning their money, they can also ask their assistant to do. Examples:

- «Pásale a harina el plan de diciembre de este Excel».
- «Mi Visa corta el 30 y se paga el 10».
- «La hipoteca está al 8,14 % y pago ₡250 000».
- «El marchamo es en diciembre, ₡240 000».
- «¿Cuánto me queda en el sobre de comida?».
- «¿Qué pagos vienen esta semana?».

1.5 left out what changes money records: deleting movements or changing their amounts, moving money into or out of savings, and removing accounts or pots. The app does all of that, so the assistant could not do everything the person can. 1.6 adds it (see "Version 1.6" below). Examples:

- «Crea la categoría Viajes y pásale estos 14 cargos».
- «Mi ahorro Viajes tiene $1500».
- «Esos cargos los pagué con el ahorro Viajes».
- «Ese Uber está repetido, bórralo».
- «La Visa es de la casa, pásala al espacio Casa».

## Relevant ADRs

- ADR-0002 (sync): every write goes through `push`, the same validated path as the apps, so the web and the iPhones receive it.
- ADR-0004 (harina as OAuth server): reads need `harina.read` and writes need `harina.write`, an unchecked switch on the consent page.
- ADR-0006 (spaces): rows stay in their space. A new row goes to the space the person names, or to their personal space.

None is contradicted.

## Tools added

### Read (`harina.read`)

| Tool | What it returns |
| --- | --- |
| `get_plan` | A month's plan lines (planned, actual, done) and the close per currency: planned and actual income and spending, the yearly set-aside, unplanned spending, and totals per priority. |
| `list_yearly_expenses` | Yearly expenses with their month, status, next due date, and the monthly set-aside per currency. |
| `list_budgets` | Envelopes with the month's spending, what is left and their level. |
| `list_pots` | Savings pots with balance, goal, progress and the account where the money is. |
| `list_reminders` | Monthly reminders with their next due date and status. |
| `get_upcoming` | Everything to pay soon: reminders and cards within 7 days, yearly expenses within 30 days, and envelopes near or over their limit. |
| `simulate_loan_payment` | A loan with an extra monthly payment or a one-time payment: months and interest left, and what it saves. Changes nothing. |

`list_accounts` also returns each card's cycle (last cut-off, due date, statement and spending) and each loan's projection (payoff month, months and interest left).

### Write (`harina.write`)

| Tool | What it changes |
| --- | --- |
| `save_account` | Creates an account or updates one: kind, whose, note, Wallet card, cut-off and due day, and a loan's currency, rate, payment and extra payment. Only the fields sent change. |
| `save_plan_lines` | Up to 100 lines of one month in a single call: creates, updates, checks off or removes them. |
| `copy_plan` | Copies the previous month's plan into an empty month, unchecked. |
| `save_yearly_expenses` | Up to 100 yearly expenses: creates, updates, marks paid or removes them. |
| `save_budget` | Creates, updates or removes an envelope. |
| `save_pot` | Creates or updates a savings pot. |
| `save_reminder` | Creates, updates, removes or marks a reminder paid this month. |

`set_account_balance` stays as it was.

## Rules

- **No duplicates when the assistant retries.** A save without an id updates the row with the same name, when one exists:
  - a plan line matches on the same month, kind, currency and name;
  - every other kind of row matches on its name.

  Saving the same list twice changes nothing. A row found by its name keeps how its name is written; only an id renames it. When the assistant names a space, a name only matches in that space (fixed in 1.6.1: saving the plan to «Casa» updated the personal lines with the same names instead of creating them in «Casa»).
- **Only what is sent changes.** An update starts from the stored row. A field the assistant leaves out keeps its value; `null` or `""` clears it.
- **A batch is checked line by line.** The valid lines are saved and each invalid one comes back with its reason, as `add_transactions` already does.
- **Tombstones keep flags valid.** Found while building this: deleting a checked-off plan line failed, because a tombstone set `done` (NOT NULL) to null. A tombstone now sets flags to 0, for every client.
- **Removing leaves a tombstone,** so every device sees it, as in the app. In 1.5 it applied to plan lines, yearly expenses, envelopes and reminders; since 1.6 also to movements, categories, accounts and pots.
- **Dates as the person lives them.** Months, cut-offs and due dates are counted in the person's time zone (`HARINA_TZ`), not the server's.
- **Consent.** The instructions tell the assistant to show the person what it will save, as a short list, and to wait for their yes. Write tools are marked idempotent; the ones that can remove a row are marked destructive.

## Version 1.6: the rest of the app

An audit of `public/app.js` against the tools found these gaps, all closed in 1.6:

| In the app | 1.5 | 1.6 |
| --- | --- | --- |
| Create, rename, recolor and remove a category | No | `save_category`: name, emoji and color, by id or name. Removing can first move its movements to another category (`move_movements_to`). `list_categories` returns the color too. |
| Edit a movement: kind, amount, currency, merchant, category, account, pot, date, note | Category only | `update_transactions`: up to 100 at once. Only what is sent changes, `null` clears, and the movement is marked reviewed, as in the app. |
| Move a movement or an account to another space | No | `move_to_space` in `update_transactions` and `save_account`: the app's `moveTo`, a tombstone in the old space and the same id in the new one. Categories, accounts and pots the new space lacks are cleared. |
| Delete a movement | No | `delete_transactions`: up to 100 ids. A deleted statement line is not added again by `reconcile_statement`. |
| Deposit into a pot, withdraw from it, pay an expense with savings | No | `add_transaction(s)` with `kind` `saving` or `withdrawal` and `pot`; an expense with `pot` was paid from savings. `update_transactions` sets or clears the pot of existing movements. |
| A pot's balance | No | `balance` in `save_pot`: one deposit or withdrawal for the difference, dated `balance_date`, the same as the person doing it in the app. Saving the same balance twice adds nothing. |
| Remove a pot or an account | No | `remove` in `save_pot` and `save_account`; their movements stay in the history, as in the app. |

Rules added:

- **A pot's movements follow the pot.** Savings and withdrawals need a pot. A movement with a pot is in the pot's space and currency, because its balance adds the amounts as they are. Income has no pot.
- **Savings are not spending.** `get_month_summary` counted every movement that was not income as spent; with pots that would count a deposit as spending. Now only expenses count, as in the app, and the summary adds `moved_to_savings`, `taken_from_savings` and `spent_from_savings`.
- **Lookups stay in the movement's space.** A category, account or pot named in an edit must exist in the space the movement ends up in.
- **Consent.** The write permission now covers deleting and changing amounts. The consent page and the connections list say so, and the destructive tools are marked `destructiveHint`. The instructions ask the assistant to show exactly what changes and wait for a yes.

## Alternatives considered

- **One generic `save` tool with an entity name:** fewer tools, but assistants pick wrong fields more often, and one schema cannot describe each kind of row well.
- **Create-only tools plus separate update tools:** twice the tools, and an assistant that retries a create makes duplicates.
- **A separate permission for deleting (1.6):** safer on paper, but the person already chose to let the assistant write, and in the app the same person deletes with one tap. A third switch on the consent page adds a choice most people cannot weigh. Rejected; the consent text now says plainly that writing includes deleting.
- **A tool per movement edit (1.6):** `update_transaction` for one movement. Fixing a statement often touches many movements at once, so the tool takes a list, like `add_transactions`.
- **A `move_pot_money` tool (1.6):** a deposit is a movement, so `add_transaction` with `kind` `saving` already says it, and the assistant learns one tool instead of two.

## Risks and safeguards

- **A wrong plan or a wrong account setting:** these are plans, not money records. The person sees them in the app and can fix them, and every write is a normal synced change.
- **Prompt injection through a statement or a spreadsheet:** text read from files is data. The assistant only writes after the person agrees. Since 1.6 a manipulated assistant with write permission could delete or change movements; the tools are marked destructive so clients ask before running them, each change is one the person could make in the app, and a deleted row stays as a tombstone in the database.
- **Connections that already allow writing:** the write permission now covers the plan and the accounts too, and since 1.6 deleting and changing movements. The consent page and the connections list say so, and the person can remove a connection in Settings at any time.
- **Cost:** none.

## Testing

Server tests call each tool through `/mcp` with an OAuth token, and cover:
- create, update by name, partial updates and clearing a field;
- batch errors and removal;
- spaces;
- the read tools' numbers, the same as the app's (`public/insights.js`);
- in 1.6 (`tests/mcp-records.test.js`): categories created, saved twice, renamed and removed with their movements moved; several movements edited, moved between spaces and deleted; a pot's balance, deposits, withdrawals, expenses paid from it and the month summary; accounts moved and removed.
