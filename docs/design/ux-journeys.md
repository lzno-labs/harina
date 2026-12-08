# Design: customer journeys and a simpler app

- **Issue:** owner request, 2026-12-08: «ya que tenemos muchas nuevas características… mejorar el UX. Piensa en customer journeys».
- **Status:** Approved and built. The owner delegated the decisions on 2026-12-08 («toma tú las decisiones»). Phase 1 shipped in #45. On the same day the owner asked to build everything at once, so phases 2 and 3 are one PR.
- **Author:** owner session (claude)
- **Touches:** navigation and screens on web and iPhone. No new data in phase 1, no AI, no cost.

## Why now

Harina grew from «where does my money go» to plan, yearly expenses, cards, debts, envelopes, reminders, pots, spaces and an assistant. Each feature was added as one more card or one more settings row. With a real month of data, the web summary is 12 cards and 3 688 px tall at phone width (the iPhone summary stacks the same cards). Everything is there, but nothing says what to look at first.

## Who uses it

- **The owner:** iPhone, web and assistant. Runs a couple's budget, has two cards in colones and dollars, a mortgage and a monthly plan that replaced a spreadsheet.
- **A partner who joins a shared space:** has their own accounts and personal space, shares the house, savings and loan.
- **Family and friends in Costa Rica on Android or only the web:** no Apple Pay capture. They type expenses or use the assistant.
- **Someone who just wants to know where the money goes:** no plan, no envelopes. Capture and a monthly view are enough.

## The journeys

| # | Journey | How often | What the person wants |
| --- | --- | --- | --- |
| 1 | **Start** | Once | See value on day one, without setting up ten things. |
| 2 | **Spend** | Daily | Pay and forget: the payment lands with its category, or one tap fixes it. |
| 3 | **How am I doing?** | Several times a week | One answer: on track or not, and what to watch. |
| 4 | **Tidy up** | Weekly, 2 minutes | Clear what needs review in one place. |
| 5 | **Pay what is due** | Weekly | One list of what is coming (cards, bills, yearly, subscriptions), and «ya pagué». |
| 6 | **Close and plan the month** | Monthly | See how the month ended against the plan, carry the plan forward, move what is left to savings. |
| 7 | **Card statement** | Monthly per card | Know what to pay, and match the statement so nothing is missing. |
| 8 | **Save for something** | Monthly | Put money in, see progress, pay from it. |
| 9 | **As a couple** | Monthly | Each person keeps their own; the shared part is visible to both without switching all the time. |

## What gets in the way today

Seen in the web with a seeded month (empty person and full person) and in the iPhone code (`RootView.swift`, `SettingsView.swift`).

1. **No hierarchy on the summary (journey 3).** Twelve cards in a fixed order. Cards with nothing to act on take the same room as the review queue.
2. **Three different «close» numbers (journey 3, 6).** The summary says «a este ritmo cierras el mes en ₡655 622 (estimado)», which is projected spending, not a close. The plan card says «Cierre planeado ₡1 887 064» and «Cierre real ₡2 273 843». Mid-month, «real» is income minus what was spent so far, so it looks like a great result that will not happen.
3. **Money tools live in Settings (journeys 5, 6, 8).** Plan, envelopes, pots, reminders and yearly expenses are under «Ajustes, Tu dinero». The plan, the owner's main monthly tool, has no tab.
4. **Four kinds of «payment coming» in three places (journey 5).** Reminders, yearly expenses, card payments and detected fixed charges. The summary's «Próximos pagos» merges three of them, but «Ver todos» opens only reminders, and only reminders have «Ya pagué». Fixed charges have their own card and page.
5. **Envelopes and plan lines do the same thing (journey 6).** Both are «a monthly amount for these categories, and how much is used». The person sets the same limit twice.
6. **The web start list assumes an iPhone (journey 1).** «Vincula tu iPhone» and «Activa la captura de Apple Pay» can never be done on Android, so the list stays «2 de 4» until hidden.
7. **Month end has no moment (journey 6).** Copying the plan exists, but nothing invites the person to look back at the month or carry the plan forward.
8. **Couples switch spaces to see anything shared (journey 9).** The personal summary says nothing about «Casa», so the shared savings and loan are out of sight unless the person switches.
9. **Small things:**
   - Income shows «Sin categoría» in lists, as if it needed a category.
   - The movements list has no «por revisar» filter.
   - «Fijos» is reachable only from its summary card.

## Proposal

### Phase 1: a summary that answers «how am I doing?» (no data changes)

- **One status at the top.** One sentence and one meter per currency, for example «Vas bien: llevas ₡169 193 de ₡555 972 planeados y faltan 23 días». Without a plan, it compares with last month.
- **One close number:** «Cierras el mes en ≈ ₡X».
  - **Formula:** expected income, minus projected spending, minus the yearly set-aside.
  - **Expected income:** the planned income, or what came in if that is more.
  - **Projected spending:** `projectMonth`, the same function as today.
  - **The plan page uses the same number:** it shows «Planeado» and «Estimado» side by side, and «Hasta hoy» replaces «Real» while the month is open.
- **«Para hoy»:** up to three things to do, each done in one tap:
  - movements to review;
  - payments due in 3 days or less, with «Ya pagué»;
  - a card that closes today, or a pot that reached its goal.
  - When there is nothing to do, it says so in one line.
- **Cards only when they say something:**
  - Envelopes show only when one is at 80 % or more.
  - Pots and debts show as one short line each.
  - The full lists live in their own pages.
- **«Pagos» as one page.** Cards, reminders, yearly expenses and fixed charges together, sorted by date, each with «Ya pagué». The summary's «Ver todos» opens it.
- **Web start list without an iPhone.** First it asks «¿Usas iPhone?».
  - With an iPhone, it keeps today's steps.
  - Without one, the steps are: anotar un gasto, conectar tu asistente, hacer tu plan.
- **Small fixes:**
  - no «Sin categoría» on income;
  - a «Por revisar» filter in Movements;
  - «Fijos» inside «Pagos».

### Phase 2: navigation by what the person does

- **Tabs:** Resumen · Movimientos · + · **Plan** · Ajustes.
  - «Revisar» stops being a tab. The review queue is the first item of «Para hoy» and a filter in Movements, with the badge on Movements.
- **The «Plan» tab:**
  - Plan del mes;
  - Pagos;
  - Ahorros;
  - Deudas;
  - Gastos anuales.
- **Ajustes is setup only:**
  - Cuentas y tarjetas;
  - Categorías;
  - Espacios;
  - iPhone;
  - Conexiones;
  - Datos.

### Phase 3: the monthly moments

- **Close the month.** On the 1st (and until the person dismisses it), «Así cerró noviembre» shows:
  - plan against reality, per line and per currency;
  - the three lines that went over;
  - «Copiar el plan a diciembre», with the amounts already set to what was really spent where that was more;
  - «¿Pasas el sobrante a un ahorro?».
- **Card statement.** On a card's closing day, the card row shows:
  - the amount to pay per currency;
  - «Cuadrar el estado», which explains how to do it with the assistant.
  - A later version can import the bank's CSV.
- **Couples.**
  - The personal summary has one «Casa» line: the shared plan's status, and what is due there this week.
  - A plan line can be «Aporte a Casa», so each person's personal plan includes their share.
  - A person invited to a space gets a short start that asks only for their own cards and personal plan.

## Decisions

Taken on 2026-12-08 by the owner session, under the owner's delegation. Each one can be reverted.

1. **Envelopes become plan lines with alerts** (phase 2). A plan line with categories already measures real against planned. It gets the 80 % and 100 % alerts, and «Sobres» shows those lines. Existing envelopes keep working. The PRD change goes to the owner with the `dueño` label.
2. **The «Revisar» tab goes away** (phase 2). The queue is the first item of «Para hoy» and a filter in Movements, with the badge on Movements. «Plan» takes the tab.
3. **Phases in order, each one its own PR:** phase 1 now (web, iPhone and MCP together), then phase 2, then phase 3.
4. **Phase 1 details:**
   - Envelopes show in the summary only at 80 % or more.
   - The fixed charges card and the plan card leave the summary. The hero shows the plan, and «Pagos» shows the fixed charges.
   - The pace chart shows only when there is spending this month or the one before.
   - «Ya pagué» applies to reminders and yearly expenses. A card payment is a transfer and fixed charges come by themselves, so those rows have no button.

## How phases 2 and 3 are built

No new data: everything reads what plan lines, envelopes, cards and spaces already store.

- **Plan lines as envelopes.** `planStatus` (web, MCP) and `PlanTools.plan` (HarinaKit) return `lineStatus`: each expense line with categories, warn at 80 % and over at 100 %, like `budgetStatus`. «Sobres» lists those lines first and «Nuevo sobre» creates one. Envelopes made before keep working; the summary and the iPhone alert skip an old envelope whose categories a line of the month already covers.
- **A month that ended closes at what happened.** Income as it came, and each line with categories at what it reached. Lines without categories keep their plan, since only the person knows whether they were paid.
- **Copying the plan adjusted to what was spent.** `copyPlan` and `PlanTools.copy` take the actuals of the month before: an expense line that went over starts at what was spent, the rest keep their plan. The MCP's `copy_plan` takes `adjust_to_actual`.
- **Tabs.** Resumen · Movimientos · + · Plan · Ajustes. The review badge is on Movimientos, which shows the queue on top. A notification that used to open «Revisar» opens the queue as a sheet. The web keeps `#/revisar` and sends the old `#/ajustes/sobres`, `ahorros`, `recordatorios` and `anuales` links to `#/plan/...`.
- **The Plan tab** opens the month's plan, with links on top to Pagos, Sobres, Ahorros, Deudas (a new page that lists the loans) and Gastos anuales.
- **«Así cerró …»** shows in the summary for the first 10 days of a month, until dismissed, per space.
- **Card statement.** For the two days after a card's cut-off, its row in «Para hoy» shows what the closed cycle spent (`cardCycle().closed`), or the statement's balance when it was saved after the cut-off, and how to check the statement with the assistant.
- **Couples.**
  - From the personal space, the summary has one line per shared space: its estimated close and what is due there this week. A tap switches to that space.
  - The plan page offers «Aporte a {space}» as a ready-made expense line.
  - When the person shares a space with someone else, the start list asks for their own accounts and personal plan.
- **The tabs notice** shows once, only to people with movements from before 2026-12-09.

## Relevant ADRs

- **ADR-0006 (spaces):** the «Casa» line on the personal summary only reads spaces the person is a member of.
- No ADR is contradicted, and phases 1 and 2 add no data.

## Risks and safeguards

- **Moving things people already know:** phase 2 changes the tabs. The first launch after the update shows one line: «Revisar ahora está en el Resumen».
- **Numbers that disagree:** the close number comes from one function used by the summary, the plan page and the MCP (`get_plan`), with tests.
- **Privacy:** nothing new leaves the device or the server.

## Testing

- The close and status functions get unit tests on the server and in HarinaKit, with the same cases.
- The web summary is checked in a browser at phone width with an empty person and a full month, and with nothing to do.
- The iPhone summary is checked in the simulator before TestFlight.
