# Design: everything in harina from the assistant (MCP 1.5)

- **Issue:** owner request, 2026-12-08 ("de lo más importante es el mcp, quiero poder usar harina desde Claude"), right after version 2.3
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

Out of scope, as before:
- deleting movements or changing their amounts;
- moving money;
- deleting accounts or savings pots, since movements point to them.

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

  Saving the same list twice changes nothing. A row found by its name keeps how its name is written; only an id renames it.
- **Only what is sent changes.** An update starts from the stored row. A field the assistant leaves out keeps its value; `null` or `""` clears it.
- **A batch is checked line by line.** The valid lines are saved and each invalid one comes back with its reason, as `add_transactions` already does.
- **Tombstones keep flags valid.** Found while building this: deleting a checked-off plan line failed, because a tombstone set `done` (NOT NULL) to null. A tombstone now sets flags to 0, for every client.
- **Removing applies to plans only:** plan lines, yearly expenses, envelopes and reminders. It leaves a tombstone, so every device sees it. Movements, accounts and pots are never removed.
- **Dates as the person lives them.** Months, cut-offs and due dates are counted in the person's time zone (`HARINA_TZ`), not the server's.
- **Consent.** The instructions tell the assistant to show the person what it will save, as a short list, and to wait for their yes. Write tools are marked idempotent; the ones that can remove a row are marked destructive.

## Alternatives considered

- **One generic `save` tool with an entity name:** fewer tools, but assistants pick wrong fields more often, and one schema cannot describe each kind of row well.
- **Create-only tools plus separate update tools:** twice the tools, and an assistant that retries a create makes duplicates.

## Risks and safeguards

- **A wrong plan or a wrong account setting:** these are plans, not money records. The person sees them in the app and can fix them, and every write is a normal synced change.
- **Prompt injection through a statement or a spreadsheet:** text read from files is data. The assistant only writes after the person agrees, and it cannot delete movements or change amounts.
- **Connections that already allow writing:** the write permission now covers the plan and the accounts too. The consent page and the connections list say so, and the person can remove a connection in Settings at any time.
- **Cost:** none.

## Testing

Server tests call each tool through `/mcp` with an OAuth token, and cover:
- create, update by name, partial updates and clearing a field;
- batch errors and removal;
- spaces;
- the read tools' numbers, the same as the app's (`public/insights.js`).
