# Design: monthly plan, yearly expenses, real accounts, card cycles and debts

- **Issue:** owner request, 2026-12-07 ("dale con todas esas cosas en una sola fase"), from their yearly budget spreadsheet and their bank and card statements
- **Status:** Proposed; scope in the PRD, version 2.3 (lzno-labs/empresa#47, owner)
- **Author:** owner session (claude)
- **Touches:** money data, personal data (owners' names). No AI, no provider, no cost.

## Goals

1. **Monthly plan:** what the owner keeps in a spreadsheet today. Expected income per person, expense lines with amount, currency, priority (essential, family, treats, other) and whose they are; planned versus actual, and the month's close (income minus expenses) per currency. A month's plan is copied to the next one.
2. **Yearly expenses:** once-a-year payments (vehicle tax, insurance, tuition) with their month and amount; how much to set aside each month, an alert before they come, and planned versus paid.
3. **Real accounts:** every account or card with owner, currency, kind (account, card, cash, loan), what it is for, and its real balance, typed in or set by the assistant from a statement. A savings pot can point to the account where the money is.
4. **Card cycle:** cut-off day and due day; an alert before the due day with the amount to pay per currency.
5. **Mortgage and debts:** balance, yearly rate, monthly payment and planned extra payment; payoff date, interest left, and what an extra payment saves.

Out of scope (owner's decisions, 2026-12-07): transfers between own accounts and refunds as kinds (ignored), alerts for hidden charges, exchange rates and combined totals. Also out: moving money, interest on savings, debts that change rate.

## Relevant ADRs

- ADR-0002 (sync): every new row syncs with client ids, `updated_at` last-writer-wins and tombstones.
- ADR-0006 (spaces): every row belongs to a space; a shared «Casa» space holds the family plan.
- ADR-0008 (partial push): the iPhone's queue keeps working when one record is refused.

None is contradicted. Migration 0008 only adds columns and tables, so no table rebuild and no new ADR.

## Data

### `accounts` (new columns, all optional)

| Column | Meaning |
| --- | --- |
| `kind` | `account`, `card`, `cash` or `loan`; empty for accounts made before 2.3 |
| `owner` | whose it is, free text («Gabo», «Abi»): a family member may not use Harina |
| `note` | what it is for («Pago casa», «Ahorro viaje») |
| `currency` | main currency; required for a loan |
| `balances` | JSON map currency to minor units, `{"CRC": 45066271, "USD": 58463}`; a card has two. For cards and loans it is what is owed |
| `balance_on` | day of that balance (`AAAA-MM-DD`) |
| `closing_day`, `due_day` | card cut-off and due days, 1 to 31 (short months use their last day) |
| `rate_bp` | loan yearly rate in basis points (8.14 % is 814) |
| `payment_minor` | loan monthly payment, in `currency` |
| `extra_minor` | loan planned extra payment per month |

Older iPhones push accounts without these fields. A field that is absent (not `null`) keeps its stored value, so renaming a card from an older version never erases its balance. Only these new columns work this way; every other field keeps plain last-writer-wins.

### `pots.account_id` (new, optional)

The account where the pot's money is. It is only shown; the pot's balance is still its movements.

### `plan_lines` (new)

`month` (`AAAA-MM`), `kind` (`income` or `expense`), `name`, `amount_minor`, `currency`, `priority` (1 essential, 2 family, 3 treats, 4 other; expenses only), `owner`, `category_ids` (optional JSON list), `done` (checked off by hand), `note`.

- **Actual of a line:** the month's spending (or income) in its categories and currency. A line without categories has no actual; the person checks it off.
- **Month close, per currency:**
  - planned: income lines minus expense lines minus the yearly set-aside;
  - actual: income minus spending of the month, as in the summary;
  - unplanned: spending in categories that no line of the month has.
- **Copy:** «Copiar de <mes anterior>» makes new rows for this month with the same fields, `done` off. It is offered when a month has no lines.

### `yearly_expenses` (new)

`name`, `amount_minor`, `currency`, `month_of_year` (1 to 12), `owner`, `category_ids` (optional), `paid_year`, `note`.

- **Set-aside per month:** amount divided by 12, per currency. It shows in the plan's close.
- **Status:** `this_month`; `paid` (the next one is already paid); `soon` (due within 60 days); `upcoming`. Unpaid, it is `late` during the month after its month; then it rolls to next year, so an item added late in the year is not shown as late for months.
- **Paid** is checked off by hand. When the item has categories, the plan also shows the spending of its month in them.

## Math (`public/insights.js`, `HarinaKit/MoneyTools.swift`, same rules and tests)

- `planStatus(lines, yearly, txs, month)` gives per currency: planned income and expenses, set-aside, planned close, actual income and spending, actual close, unplanned spending, and each line's actual.
- `yearlyStatus(item, now)` gives the next due month, the days until its first day, and the status.
- `cardCycle(account, txs, now)` gives:
  - the last and next cut-off;
  - the due date of the open statement: the due day after the last cut-off, or after the next one once it passed;
  - days left;
  - spending this cycle per currency: expenses with that account since the last cut-off;
  - the statement balance, when `balance_on` is on or after the last cut-off.
- `loanProjection(account, {extra, lump})` simulates month by month. Interest is balance × rate / 12; payment plus extra goes against it.
  - It gives months left, the payoff month and total interest.
  - It stops at 600 months, and reports `never` when the payment does not cover the interest.
  - Run with and without the extra and a one-time payment, it shows the months and interest saved.

## Where it shows (web and iPhone, same texts from the locale files)

- **Summary:**
  - a «Plan de <mes>» card with planned and actual close and a bar per priority;
  - «Próximos pagos» adds cards due within 7 days (amount of the statement, or spending of the cycle when there is none) and yearly expenses within 30 days;
  - a «Deudas» card with each loan's balance and payoff month.
- **Plan page** (web `#/plan`; iPhone from the summary card):
  - lines grouped by income and priority, each with planned, actual and a check;
  - the yearly set-aside;
  - the close;
  - copy from the previous month;
  - a month switcher.
- **Settings, «Tu dinero»:**
  - «Cuentas y tarjetas» (the cards page grows into this). The form shows the fields for its kind: balance and date for all, cut-off and due day for cards, rate, payment and extra payment for loans with their projection and a one-time payment simulator.
  - «Gastos anuales», a new page.
  - Pots get an optional account.
- **iPhone notifications** (local, with the existing scheduling):
  - card due: three days before and on the day, with the amount per currency when known;
  - yearly expense: on the first day of the month before, and on the first day of its month.

## Assistant (MCP)

After lzno-labs/harina#35 is merged, `list_accounts` returns the new fields. A new write tool, `set_account_balance` (account, balances and date), lets the assistant update a balance from a statement. Changing balances is the only edit it can make: amounts of movements still cannot be changed.

## Alternatives considered

- **Plan lines that repeat** (start and end month) instead of rows per month: fewer rows, but every month's change needs exceptions. The spreadsheet has one sheet per month, and copying is one tap.
- **Owner as a member id:** cleaner in a shared space, but the owner's partner may not have a Harina account. Free text works for both; it can become a member link later.
- **Balances computed from movements:** Harina does not see every movement (transfers are ignored by decision), so a computed balance would be wrong. The balance from the statement is the truth, with its date.
- **A separate `loans` table:** a loan is an account with three more fields; one table keeps pickers, spaces and export simple.

## Risks and safeguards

- **Wrong money advice:** projections are labeled as estimates. They use the person's own rate and payment, and say «no alcanza» when the payment does not cover interest. Harina never moves money.
- **Old app versions:** absent fields are kept on accounts (above). New tables are unknown to old apps and ignored.
- **Data:** everything stays in the person's spaces, is exported (JSON gets `plan_lines` and `yearly_expenses`), and is deleted with the space or the account.
- **Cost:** none. Local notifications, no provider.

## Testing and rollout

- Server tests:
  - sync and validation of the new tables and columns;
  - absent fields kept on accounts;
  - export and delete.
- Logic tests on the web and in HarinaKit, with the same cases:
  - plan close, with lines with and without categories, set-aside and unplanned spending;
  - yearly status across the year end;
  - card cycle around the cut-off, the due day and short months;
  - loan projection, with the extra payment, a lump sum and a payment that does not cover the interest.
- Manual: the owner loads December from the spreadsheet, the two BAC cards with their cycle, the mortgage from the «Casa» sheet, and the vehicle tax as a yearly expense, then checks the close against the spreadsheet.
- Rollback: revert the PR. The new columns and tables stay unused, and migration 0008 does not need undoing.
