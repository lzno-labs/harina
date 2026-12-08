# Confirming fixed charges

Status: Approved by the owner on 2026-12-08 («eso debería ser como una sugerencia y el usuario poder aceptarlo como pago recurrente»).

Applies: ADR-0002 (sync), ADR-0006 (people and spaces), docs/design/fijos-y-categoria-automatica.md (detection).

## Problem

Harina finds charges that repeat (same merchant, currency, cadence and a similar amount) and, until now, treated every one as fixed: the summary card said «Encontramos X» with only «Entendido», the charge showed in Pagos, and the iPhone alerted the day before. Two car washes a month apart look the same as a subscription, and there was no way to say «this is not fixed».

## What changes

A detected charge is a **suggestion** until the person answers it.

| Answer | Summary card | Pagos, «Para hoy», alerts | Fijos page | Month-end estimate |
| --- | --- | --- | --- | --- |
| none yet | asks «¿Es un cobro fijo?» with «Sí, es fijo» and «No» | not shown, no alert | under «¿Son fijos?», with Sí / No | counted (it is still a good guess) |
| yes | never asks again | shown, alert the day before | in the list and the totals, with «No es fijo» | counted |
| no | never asks again | not shown, no alert | under «No son fijos», with «Deshacer» | not counted |

- The card shows one suggestion at a time, the next one after an answer. «Ahora no» still hides it in that browser or iPhone only.
- Charges found before this change start as suggestions: the old «Entendido» was not an answer.
- «Deshacer» removes the answer, so the charge is a suggestion again.

## Data

A new synced entity, `fixed_choices`, like every other one (ADR-0002: client id, `updated_at`, tombstone, `seq`, per space):

| Field | Type | Notes |
| --- | --- | --- |
| `merchant` | string, max 200 | The name as last seen, to show the answer even when the charge is no longer detected. |
| `currency` | currency, required | |
| `choice` | `yes` or `no`, required | |

The id is derived from the detection key (`<merchant words>|<currency>`), so the iPhone, the web and the assistant write the same row for the same charge and never duplicate it: words joined with `-`, cut to 60 characters, then `_` and the currency (for example `eco-carwash_CRC`). Two devices answering offline converge by last writer wins.

The answer lives in the space whose movements were detected, like the rest of that space's data. Export includes it; deleting all data and leaving or deleting a space remove it with the rest.

## Assistant (MCP)

- `list_recurring` adds `fixed`: `true`, `false` or `null` (not answered yet), and `pending_count`.
- New write tool `set_recurring`: `merchant` (as `list_recurring` shows it), optional `currency`, and `fixed` (`true`, `false`, or `null` to undo). It writes to the space of the merchant's latest movement, or where an answer already exists.
- `get_month_summary` leaves charges answered «no» out of its projection.

## Out of scope

- Turning a confirmed charge into a reminder with its own day: reminders already exist for payments that are not card charges.
- Learning from «no» to stop detecting similar merchants.
