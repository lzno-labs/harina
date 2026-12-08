// SPDX-License-Identifier: AGPL-3.0-only
// Monthly plan, yearly expenses, real accounts, card cycles and debts (docs/design/plan-accounts-debts.md).
import assert from "node:assert/strict";
import { test } from "node:test";
import { cardCycle, copyPlan, loanProjection, planStatus, yearlySetAside, yearlyStatus } from "../public/insights.js";
import { setup } from "./helpers.js";

const now = Date.now();
const tx = (over) => ({ kind: "expense", amount_minor: 100000, currency: "CRC", source: "manual", occurred_at: "2026-12-10T12:00:00", updated_at: now, ...over });

test("plan lines, yearly expenses and the new account fields sync, validate and stay in their space", async () => {
  const { call, person } = await setup();
  const ana = await person("Ana");
  const beto = await person("Beto");
  const push = (h, changes) => call("/api/sync", { method: "POST", headers: h, body: { changes } });
  const ok = await push(ana.headers, {
    accounts: [
      { id: "mc", name: "MC Black", card: "BAC", kind: "card", owner: "Gabo", balances: { USD: 284498, CRC: 7963680 }, balance_on: "2026-12-03", closing_day: 3, due_day: 18, updated_at: now },
      { id: "casa", name: "Hipoteca", kind: "loan", currency: "CRC", balances: { CRC: 3606000000 }, rate_bp: 814, payment_minor: 25000000, updated_at: now },
    ],
    plan_lines: [
      { id: "l1", month: "2026-12", kind: "income", name: "Salario", amount_minor: 244303634, currency: "CRC", owner: "Gabo", updated_at: now },
      { id: "l2", month: "2026-12", kind: "expense", name: "Súper", amount_minor: 30000000, currency: "CRC", priority: 1, category_ids: ["default-groceries"], updated_at: now },
      { id: "l3", month: "2026-12", kind: "expense", name: "Casa", amount_minor: 125000000, currency: "CRC", priority: 1, category_ids: [], updated_at: now },
    ],
    yearly_expenses: [{ id: "y1", name: "Marchamo", amount_minor: 70166400, currency: "CRC", month_of_year: 11, paid_year: 2026, updated_at: now }],
    pots: [{ id: "p1", name: "Viaje", currency: "USD", account_id: "mc", updated_at: now }],
  });
  assert.equal(ok.status, 200, await ok.clone().text());
  const body = await ok.json();
  const mc = body.records.accounts.find((a) => a.id === "mc");
  assert.equal(mc.balances, '{"CRC":7963680,"USD":284498}', "balances stored as sorted JSON");
  assert.equal(body.records.plan_lines.find((l) => l.id === "l3").category_ids, null, "an empty list is no list");

  // An older iPhone renames the card without the new fields: the balance and cycle stay.
  const renamed = await (await push(ana.headers, { accounts: [{ id: "mc", name: "Black", card: "BAC", updated_at: now + 1 }] })).json();
  assert.equal(renamed.records.accounts[0].name, "Black");
  assert.equal(renamed.records.accounts[0].closing_day, 3);
  assert.equal(renamed.records.accounts[0].balances, '{"CRC":7963680,"USD":284498}');
  // null still clears.
  const cleared = await (await push(ana.headers, { accounts: [{ id: "mc", name: "Black", balances: null, updated_at: now + 2 }] })).json();
  assert.equal(cleared.records.accounts[0].balances, null);
  assert.equal(cleared.records.accounts[0].due_day, 18);

  for (const bad of [
    { accounts: [{ id: "x", name: "x", kind: "crypto", updated_at: now }] },
    { accounts: [{ id: "x", name: "x", balances: { crc: 1 }, updated_at: now }] },
    { accounts: [{ id: "x", name: "x", balances: { CRC: 1.5 }, updated_at: now }] },
    { accounts: [{ id: "x", name: "x", closing_day: 0, updated_at: now }] },
    { accounts: [{ id: "x", name: "x", rate_bp: 10001, updated_at: now }] },
    { plan_lines: [{ id: "x", month: "2026-13", kind: "expense", name: "x", amount_minor: 1, currency: "CRC", updated_at: now }] },
    { plan_lines: [{ id: "x", month: "2026-12", kind: "saving", name: "x", amount_minor: 1, currency: "CRC", updated_at: now }] },
    { plan_lines: [{ id: "x", month: "2026-12", kind: "expense", name: "x", amount_minor: 1, currency: "CRC", priority: 5, updated_at: now }] },
    { yearly_expenses: [{ id: "x", name: "x", amount_minor: 1, currency: "CRC", month_of_year: 13, updated_at: now }] },
  ]) {
    assert.equal((await push(ana.headers, bad)).status, 400, JSON.stringify(bad));
  }
  const pulled = await (await call("/api/sync?since=0", { headers: beto.headers })).json();
  assert.deepEqual([pulled.records.plan_lines.length, pulled.records.yearly_expenses.length], [0, 0]);
  const mine = await (await call("/api/sync?since=0", { headers: ana.headers })).json();
  assert.equal(mine.records.plan_lines.length, 3);
  const exported = await (await call("/api/export.json", { headers: ana.headers })).json();
  assert.equal(exported.plan_lines.find((l) => l.id === "l2").amount, "300000.00");
  assert.deepEqual(exported.plan_lines.find((l) => l.id === "l2").category_ids, ["default-groceries"]);
  assert.equal(exported.yearly_expenses[0].name, "Marchamo");
  assert.deepEqual(exported.accounts.find((a) => a.id === "casa").balances, { CRC: 3606000000 });

  // Regression: deleting a checked-off plan line failed, because a tombstone set `done` (NOT NULL) to null.
  const l1 = mine.records.plan_lines.find((l) => l.id === "l1");
  assert.equal((await push(ana.headers, { plan_lines: [{ ...l1, done: 1, updated_at: now + 3 }] })).status, 200);
  const deleted = await push(ana.headers, { plan_lines: [{ ...l1, deleted: true, updated_at: now + 4 }] });
  assert.equal(deleted.status, 200, await deleted.clone().text());
  assert.equal((await deleted.json()).records.plan_lines[0].deleted, 1);
});

test("plan: planned and actual close per currency, line actuals, set-aside and unplanned spending", () => {
  const lines = [
    { id: "i", month: "2026-12", kind: "income", amount_minor: 1000000, currency: "CRC" },
    { id: "s", month: "2026-12", kind: "expense", amount_minor: 300000, currency: "CRC", priority: 1, category_ids: '["sup"]' },
    { id: "c", month: "2026-12", kind: "expense", amount_minor: 400000, currency: "CRC", priority: 1, done: 1 },
    { id: "f", month: "2026-12", kind: "expense", amount_minor: 100000, currency: "CRC", priority: 3, category_ids: ["fun"] },
    { id: "old", month: "2026-11", kind: "expense", amount_minor: 999, currency: "CRC" },
    { id: "u", month: "2026-12", kind: "expense", amount_minor: 5000, currency: "USD", priority: 2 },
  ];
  const yearly = [{ amount_minor: 120000, currency: "CRC" }, { amount_minor: 2400, currency: "USD" }];
  const txs = [
    tx({ id: "1", category_id: "sup", amount_minor: 250000 }),
    tx({ id: "2", category_id: "fun", amount_minor: 150000 }),
    tx({ id: "3", category_id: "other", amount_minor: 70000 }),
    tx({ id: "4", amount_minor: 30000 }),
    tx({ id: "5", kind: "income", amount_minor: 1100000 }),
    tx({ id: "6", category_id: "sup", amount_minor: 1, occurred_at: "2026-11-30T12:00:00" }),
    tx({ id: "7", kind: "saving", amount_minor: 50000 }),
  ];
  const mid = new Date("2026-12-15T12:00:00");
  const st = planStatus(lines, yearly, txs, "2026-12", mid);
  const crc = st.byCurrency.find((c) => c.currency === "CRC");
  assert.equal(crc.plannedIncome, 1000000);
  assert.equal(crc.plannedExpense, 800000);
  assert.equal(crc.setAside, 10000);
  assert.equal(crc.plannedClose, 190000);
  assert.equal(crc.actualIncome, 1100000);
  assert.equal(crc.actualSpent, 500000, "savings are not spending");
  assert.equal(crc.actualClose, 600000);
  assert.equal(crc.unplanned, 100000, "spending outside every line's categories");
  assert.deepEqual(crc.byPriority[1], { planned: 700000, done: 1, lines: 2 });
  assert.deepEqual(st.actual, { i: null, s: 250000, c: null, f: 150000, u: null });
  // One close number: income 1 100 000 (more than planned) minus each line at its plan or what it
  // reached (300 000 + 400 000 + 150 000) minus unplanned 100 000 minus the set-aside 10 000.
  assert.deepEqual([crc.expectedIncome, crc.expectedExpense, crc.estimatedClose, crc.level], [1100000, 850000, 140000, "watch"]);
  const usd = st.byCurrency.find((c) => c.currency === "USD");
  assert.equal(usd.plannedClose, -5200);
  assert.deepEqual([usd.estimatedClose, usd.level], [-5200, "over"], "a plan that closes below zero is never on track");
  const ok = planStatus([{ id: "i", month: "2026-12", kind: "income", amount_minor: 800000, currency: "CRC" }, { id: "s", month: "2026-12", kind: "expense", amount_minor: 300000, currency: "CRC", category_ids: '["sup"]' }], [], txs, "2026-12", mid);
  assert.deepEqual([ok.byCurrency[0].estimatedClose, ok.byCurrency[0].level], [1100000 - 300000 - 250000, "ok"], "more income than planned makes up for 250 000 of unplanned spending");
  assert.equal(planStatus([], [], txs, "2026-12", mid).byCurrency[0].level, "none", "without a plan there is nothing to be on track with");
  // Plan lines are the envelopes: «s» used 250 000 of 300 000 (83 %), «f» went over.
  assert.equal(st.lineStatus.s.level, "warn");
  assert.deepEqual([st.lineStatus.f.left, st.lineStatus.f.level], [-50000, "over"]);
  assert.equal(st.lineStatus.c, undefined, "a line without categories is checked off by hand, it has no alert");
  assert.equal(st.closed, false);
  // Once the month ended, it closes at what happened: income as it came, each line with
  // categories at what it reached (250 000 + 150 000), the others at their plan (400 000).
  const done = planStatus(lines, yearly, txs, "2026-12", new Date("2027-01-05T12:00:00"));
  const crcDone = done.byCurrency.find((c) => c.currency === "CRC");
  assert.equal(done.closed, true);
  assert.deepEqual([crcDone.expectedIncome, crcDone.expectedExpense, crcDone.estimatedClose, crcDone.level], [1100000, 800000, 190000, "ok"]);
  assert.deepEqual(yearlySetAside([{ amount_minor: 70166400, currency: "CRC" }]), { CRC: 5847200 });
});

test("plan: copying the previous month makes unchecked new rows", () => {
  let n = 0;
  const copy = copyPlan([{ id: "a", month: "2026-11", kind: "expense", name: "Casa", amount_minor: 1, currency: "CRC", done: 1, category_ids: '["x"]', seq: 9, updated_at: 5 }, { id: "b", month: "2026-10", kind: "expense", name: "Old", amount_minor: 1, currency: "CRC" }], "2026-12", () => `n${++n}`);
  assert.deepEqual(copy, [{ id: "n1", month: "2026-12", kind: "expense", name: "Casa", amount_minor: 1, currency: "CRC", done: false, category_ids: ["x"] }]);
  assert.equal(copyPlan([{ id: "a", month: "2026-12" }], "2027-01", () => "z")[0].month, "2027-01", "across the year end");
  const adjusted = copyPlan([
    { id: "a", month: "2026-11", kind: "expense", amount_minor: 100, currency: "CRC" },
    { id: "b", month: "2026-11", kind: "expense", amount_minor: 100, currency: "CRC" },
    { id: "i", month: "2026-11", kind: "income", amount_minor: 100, currency: "CRC" },
  ], "2026-12", () => "z", { a: 150, b: 40, i: 300 });
  assert.deepEqual(adjusted.map((l) => l.amount_minor), [150, 100, 100], "a line that went over starts at what was spent; income and lines under plan keep their plan");
});

test("yearly expense: next due month and status across the year", () => {
  const at = (d) => new Date(`${d}T12:00:00`);
  const marchamo = { month_of_year: 12, amount_minor: 1, currency: "CRC" };
  assert.deepEqual(yearlyStatus(marchamo, at("2026-10-15")), { due: "2026-12-01", days: 47, status: "soon" });
  assert.equal(yearlyStatus(marchamo, at("2026-06-15")).status, "upcoming");
  assert.equal(yearlyStatus(marchamo, at("2026-12-10")).status, "this_month");
  assert.equal(yearlyStatus({ ...marchamo, paid_year: 2026 }, at("2026-12-10")).status, "paid");
  const jan = { month_of_year: 1, paid_year: 2026 };
  assert.deepEqual(yearlyStatus(jan, at("2026-12-10")), { due: "2027-01-01", days: 22, status: "soon" });
  assert.deepEqual(yearlyStatus({ month_of_year: 11 }, at("2026-12-10")), { due: "2026-11-01", days: -39, status: "late" });
  assert.equal(yearlyStatus({ month_of_year: 12 }, at("2027-01-10")).status, "late", "late across the year end");
  assert.equal(yearlyStatus({ month_of_year: 12, paid_year: 2026 }, at("2027-01-10")).status, "upcoming");
  assert.deepEqual(yearlyStatus({ month_of_year: 6 }, at("2026-12-10")), { due: "2027-06-01", days: 173, status: "upcoming" }, "after a month it rolls to next year");
});

test("card cycle: cut-off, due date, spending since the cut-off and the statement", () => {
  const at = (d) => new Date(`${d}T12:00:00`);
  const mc = { id: "mc", closing_day: 3, due_day: 18, balances: '{"CRC":6532065,"USD":281006}', balance_on: "2026-12-03" };
  const txs = [
    tx({ id: "1", account_id: "mc", amount_minor: 1000, occurred_at: "2026-12-03T10:00:00" }),
    tx({ id: "2", account_id: "mc", amount_minor: 2000, occurred_at: "2026-12-04T10:00:00" }),
    tx({ id: "3", account_id: "mc", amount_minor: 300, currency: "USD", occurred_at: "2026-12-09T10:00:00" }),
    tx({ id: "4", account_id: "other", amount_minor: 9999, occurred_at: "2026-12-05T10:00:00" }),
  ];
  const c = cardCycle(mc, txs, at("2026-12-10"));
  assert.deepEqual(c, { lastClosing: "2026-12-03", nextClosing: "2027-01-03", due: "2026-12-18", days: 8, status: "upcoming", spent: { CRC: 2000, USD: 300 }, closed: { CRC: 1000 }, statement: { CRC: 6532065, USD: 281006 } });
  assert.equal(cardCycle(mc, txs, at("2026-12-16")).status, "soon");
  assert.equal(cardCycle(mc, txs, at("2026-12-18")).status, "today");
  const after = cardCycle(mc, txs, at("2026-12-20"));
  assert.equal(after.due, "2027-01-18", "once paid day passes, the next statement's due date");
  assert.equal(after.statement, null);
  assert.equal(cardCycle(mc, txs, at("2026-12-02")).lastClosing, "2026-11-03");
  // Cut-off after the due day: the due date is in the next month; short months use their last day.
  const late = cardCycle({ id: "z", closing_day: 31, due_day: 10 }, [], at("2027-02-15"));
  assert.deepEqual([late.lastClosing, late.due], ["2027-01-31", "2027-03-10"]);
  assert.equal(cardCycle({ id: "n" }, [], at("2026-12-10")), null);
});

test("loan: months left, payoff, interest, and what extra payments save", () => {
  const casa = { currency: "CRC", balances: { CRC: 1200000 }, rate_bp: 1200, payment_minor: 110000, balance_on: "2026-12-01" };
  const p = loanProjection(casa, { extra: 0 });
  assert.equal(p.months, 12);
  assert.equal(p.payoff, "2027-12");
  assert.ok(p.interest > 0 && p.interest < 100000);
  const extra = loanProjection(casa, { extra: 50000 });
  assert.ok(extra.months < p.months);
  assert.equal(extra.savedMonths, p.months - extra.months);
  assert.ok(extra.savedInterest > 0);
  const lump = loanProjection(casa, { extra: 0, lump: 600000 });
  assert.ok(lump.months <= 6);
  const short = loanProjection({ ...casa, payment_minor: 10000 });
  assert.equal(short.never, true, "the payment does not cover the interest");
  assert.equal(short.months, null);
  assert.equal(loanProjection({ currency: "CRC", balances: null, payment_minor: 1 }), null);
  // The owner's mortgage sheet: ₡36.06 M at 8.14 % with ₡250 000 a month barely covers interest.
  const owner = loanProjection({ currency: "CRC", balances: { CRC: 3606000000 }, rate_bp: 814, payment_minor: 25000000, balance_on: "2026-12-01" }, { extra: 0 });
  assert.ok(owner.months > 300);
  const withExtra = loanProjection({ currency: "CRC", balances: { CRC: 3606000000 }, rate_bp: 814, payment_minor: 25000000, balance_on: "2026-12-01" }, { extra: 10000000 });
  assert.ok(withExtra.savedInterest > 1000000000, "an extra ₡100 000 a month saves millions in interest");
});

test("a pot's accounts and a movement's pot account sync, and an older app keeps them", async () => {
  const { call, person } = await setup();
  const ana = await person("Ana");
  const push = (changes) => call("/api/sync", { method: "POST", headers: ana.headers, body: { changes } });
  const first = await push({
    accounts: [{ id: "a1", name: "Ahorro Gabo", updated_at: now }, { id: "a2", name: "Ahorro Abi", updated_at: now }],
    pots: [{ id: "p1", name: "Viajes", currency: "USD", account_id: "a1", account_ids: ["a1", "a2", "a1"], updated_at: now }],
    transactions: [tx({ id: "t1", kind: "saving", currency: "USD", pot_id: "p1", pot_account_id: "a2", occurred_at: "2026-12-10T12:00:00Z" })],
  });
  assert.equal(first.status, 200, await first.clone().text());
  const body = await first.json();
  assert.equal(body.records.pots[0].account_ids, '["a1","a2"]', "stored as a JSON list without repeats");
  assert.equal(body.records.transactions[0].pot_account_id, "a2");

  // An older iPhone edits both without the new fields: they stay.
  const old = await (await push({
    pots: [{ id: "p1", name: "Viaje", currency: "USD", account_id: "a1", updated_at: now + 1 }],
    transactions: [tx({ id: "t1", kind: "saving", currency: "USD", pot_id: "p1", amount_minor: 2000, occurred_at: "2026-12-10T12:00:00Z", updated_at: now + 1 })],
  })).json();
  assert.equal(old.records.pots[0].account_ids, '["a1","a2"]');
  assert.equal(old.records.transactions[0].pot_account_id, "a2");
  assert.equal((await push({ pots: [{ id: "p1", name: "x", currency: "USD", account_ids: Array.from({ length: 11 }, (_, i) => `a${i}`), updated_at: now + 2 }] })).status, 400);
});
