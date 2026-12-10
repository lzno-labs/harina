// MCP tools for the plan, yearly expenses, accounts, envelopes, pots and reminders
// (docs/design/mcp-everything.md).
import assert from "node:assert/strict";
import { test } from "node:test";
import { cimdSetup, connect } from "./oauth-helpers.js";

const TZ = "America/Costa_Rica";
const dayCR = (d = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
const shift = (ym, n) => {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};

async function ready({ write = true } = {}) {
  const ctx = await cimdSetup();
  const { tokens } = await connect(ctx, { write });
  const h = await ctx.login();
  await ctx.call("/api/sync", {
    method: "POST",
    headers: h,
    body: {
      changes: {
        transactions: [
          { id: "t1", kind: "expense", amount_minor: 450000, currency: "CRC", category_id: "default-food", merchant: "Soda Tapia", source: "manual", occurred_at: new Date().toISOString(), updated_at: 1 },
          { id: "t3", kind: "income", amount_minor: 100000000, currency: "CRC", category_id: "default-salary", merchant: "Salario", source: "manual", occurred_at: new Date().toISOString(), updated_at: 1 },
        ],
      },
    },
  });
  const rpc = (method, params = {}) => ctx.call("/mcp", { method: "POST", body: { jsonrpc: "2.0", id: 7, method, params }, headers: { Authorization: `Bearer ${tokens.access_token}` } });
  const tool = async (name, args = {}) => (await (await rpc("tools/call", { name, arguments: args })).json()).result;
  const data = async (name, args) => {
    const r = await tool(name, args);
    assert.notEqual(r.isError, true, r.content?.[0]?.text);
    return r.structuredContent;
  };
  const pull = async () => (await (await ctx.call("/api/sync?since=0", { headers: h })).json()).records;
  return { ...ctx, rpc, tool, data, pull };
}

test("the plan of a month: saved from a list, saved again without duplicates, edited, checked off and removed", async () => {
  const { tool, data, pull } = await ready();
  const month = dayCR().slice(0, 7);
  const lines = [
    { name: "Salario", kind: "income", amount: "1.000.000", categories: ["Otros"] },
    { name: "Hipoteca", amount: "250000", priority: 1, owner: "Casa" },
    { name: "Comida", amount: "100000", priority: 2, categories: ["Comida"] },
    { name: "Netflix", amount: "18.99", currency: "USD", priority: 4 },
  ];
  const first = await data("save_plan_lines", { month, lines });
  assert.deepEqual(first.errors, []);
  assert.deepEqual(first.saved.map((s) => s.action), ["created", "created", "created", "created"]);
  const crc = first.totals.find((c) => c.currency === "CRC");
  assert.deepEqual([crc.planned_income, crc.planned_expenses, crc.planned_close], ["1000000.00", "350000.00", "650000.00"]);

  const again = await data("save_plan_lines", { month, lines });
  assert.deepEqual(again.saved.map((s) => s.action), ["updated", "updated", "updated", "updated"], "the same list twice never duplicates");
  assert.deepEqual(again.saved.map((s) => s.id), first.saved.map((s) => s.id));

  const plan = await data("get_plan", { month });
  assert.equal(plan.lines.length, 4);
  assert.equal(plan.lines[0].name, "Salario", "income first, then by priority");
  const comida = plan.lines.find((l) => l.name === "Comida");
  assert.deepEqual([comida.actual, comida.categories, comida.priority], ["4500.00", ["Comida"], 2]);
  assert.deepEqual([comida.used_percent, comida.alert], [5, "ok"], "a line with categories is an envelope");
  assert.equal(plan.month_closed, false);
  const envelopes = await data("list_budgets", { month });
  assert.deepEqual(envelopes.plan_lines.map((l) => l.name), ["Comida"], "the plan's envelopes are listed with the envelopes");
  assert.equal(plan.lines.find((l) => l.name === "Hipoteca").actual, null, "a line without categories is checked off by hand");

  // Only what is sent changes; null clears.
  const edit = await data("save_plan_lines", { month, lines: [{ name: "hipoteca", done: true }, { name: "Comida", owner: null, amount: "120000" }] });
  assert.deepEqual(edit.saved.map((s) => s.action), ["updated", "updated"]);
  const after = await data("get_plan", { month });
  const hip = after.lines.find((l) => l.name === "Hipoteca");
  assert.deepEqual([hip.done, hip.amount, hip.owner, hip.priority], [true, "250000.00", "Casa", 1]);
  assert.equal(after.lines.find((l) => l.name === "Comida").amount, "120000.00");

  // Renaming needs the id.
  await data("save_plan_lines", { month, lines: [{ line: hip.id, name: "Hipoteca BCR" }] });
  assert.ok((await data("get_plan", { month })).lines.some((l) => l.id === hip.id && l.name === "Hipoteca BCR"));

  const bad = await data("save_plan_lines", {
    month,
    lines: [{ name: "Gimnasio" }, { name: "Cine", amount: "5000", priority: 9 }, { name: "Yate", amount: "1", categories: ["Yates"] }, { name: "Nada", remove: true }, { name: "Ok", amount: "1" }, { name: "ok", amount: "2" }],
  });
  assert.deepEqual(bad.errors.map((e) => e.index), [0, 1, 2, 3, 5]);
  assert.match(bad.errors[2].error, /Comida/, "an unknown category lists the person's categories");
  assert.deepEqual(bad.saved.map((s) => s.name), ["Ok"], "the valid lines are saved");

  const removed = await data("save_plan_lines", { month, lines: [{ name: "Ok", remove: true }] });
  assert.equal(removed.saved[0].action, "removed");
  assert.equal((await data("get_plan", { month })).lines.length, 4);
  assert.equal((await tool("save_plan_lines", { month: "diciembre", lines })).isError, true);

  const records = await pull();
  assert.equal(records.plan_lines.filter((l) => !l.deleted).length, 4, "the lines reach the apps");
});

test("copying a plan: only into an empty month that follows one with a plan", async () => {
  const { tool, data } = await ready();
  const month = dayCR().slice(0, 7);
  await data("save_plan_lines", { month, lines: [{ name: "Hipoteca", amount: "250000", done: true }, { name: "Salario", kind: "income", amount: "1000000" }, { name: "Comida", amount: "1000", categories: ["Comida"] }] });
  const next = shift(month, 1);
  assert.equal((await data("get_plan", { month: next })).previous_month_has_plan, true);
  const copied = await data("copy_plan", { month: next });
  assert.equal(copied.copied, 3);
  const plan = await data("get_plan", { month: next });
  assert.equal(plan.lines.find((l) => l.name === "Hipoteca").done, false, "copied lines start unchecked");
  assert.equal(plan.lines.find((l) => l.name === "Comida").amount, "1000.00", "without adjust_to_actual the plan is copied as it was");
  assert.match((await tool("copy_plan", { month: next })).content[0].text, /ya tiene plan/);
  assert.match((await tool("copy_plan", { month: shift(month, -5) })).content[0].text, /no tiene plan/);
});

test("copying a plan adjusted to what was spent: a line that went over starts at its real amount", async () => {
  const { data } = await ready();
  const month = dayCR().slice(0, 7);
  await data("save_plan_lines", { month, lines: [{ name: "Comida", amount: "1000", categories: ["Comida"] }, { name: "Salario", kind: "income", amount: "5" }] });
  const before = await data("get_plan", { month });
  assert.deepEqual([before.lines.find((l) => l.name === "Comida").used_percent, before.lines.find((l) => l.name === "Comida").alert], [450, "over"]);
  await data("copy_plan", { month: shift(month, 1), adjust_to_actual: true });
  const next = await data("get_plan", { month: shift(month, 1) });
  assert.deepEqual(next.lines.map((l) => [l.name, l.amount]).sort(), [["Comida", "4500.00"], ["Salario", "5.00"]]);
});

test("yearly expenses: saved, marked paid like the app's switch, and the monthly set-aside", async () => {
  const { tool, data, pull } = await ready();
  const thisMonth = Number(dayCR().slice(5, 7));
  const later = thisMonth === 12 ? 6 : 12;
  const items = [
    { name: "Marchamo", amount: "240000", month: thisMonth, owner: "Gabo" },
    { name: "Seguro del carro", amount: "120000", month: later },
  ];
  const first = await data("save_yearly_expenses", { items });
  assert.deepEqual(first.saved.map((s) => s.action), ["created", "created"]);
  assert.equal(first.saved[0].status, "this_month");
  assert.deepEqual(first.monthly_set_aside, { CRC: "30000.00" });
  assert.deepEqual((await data("save_yearly_expenses", { items })).saved.map((s) => s.action), ["updated", "updated"]);

  const paid = await data("save_yearly_expenses", { items: [{ name: "marchamo", paid: true }] });
  assert.equal(paid.saved[0].status, "paid");
  assert.equal(paid.saved[0].owner, "Gabo", "fields not sent stay");
  const unpaid = await data("save_yearly_expenses", { items: [{ name: "Marchamo", paid: false }] });
  assert.equal(unpaid.saved[0].status, "this_month");

  const list = await data("list_yearly_expenses");
  assert.equal(list.yearly_expenses.length, 2);
  assert.deepEqual(list.total_per_year, { CRC: "360000.00" });

  const bad = await data("save_yearly_expenses", { items: [{ name: "Matrícula", amount: "100000" }, { name: "Regalos", amount: "0", month: 12 }] });
  assert.deepEqual(bad.errors.map((e) => e.index), [0, 1]);
  assert.equal((await data("save_yearly_expenses", { items: [{ name: "Seguro del carro", remove: true }] })).saved[0].action, "removed");
  assert.equal((await tool("save_yearly_expenses", { items: [] })).isError, true);
  const rows = (await pull()).yearly_expenses.filter((y) => !y.deleted);
  assert.deepEqual(rows.map((y) => y.name), ["Marchamo"]);
});

test("accounts: a card with its cycle, a loan with its projection, and partial edits", async () => {
  const { tool, data, pull } = await ready();
  const card = await data("save_account", { name: "BAC Visa", kind: "card", owner: "Gabo", closing_day: 30, due_day: 10, card: "Visa BAC" });
  assert.equal(card.created.closing_day, 30);
  const again = await data("save_account", { name: "bac visa", note: "Principal" });
  assert.equal(again.updated.id, card.created.id, "found by name, never duplicated");
  assert.deepEqual([again.updated.owner, again.updated.due_day, again.updated.note], ["Gabo", 10, "Principal"]);

  const loan = await data("save_account", { name: "Hipoteca", kind: "loan", rate_percent: "8,14", payment: "250000", extra_payment: "50000" });
  assert.deepEqual([loan.created.currency, loan.created.rate_percent, loan.created.payment, loan.created.extra_payment], ["CRC", 8.14, "250000.00", "50000.00"]);
  await data("set_account_balance", { account: "Hipoteca", balance_crc: "36060000", date: dayCR() });

  const list = (await data("list_accounts")).accounts;
  const visa = list.find((a) => a.name === "BAC Visa");
  assert.ok(visa.cycle.due && Number.isInteger(visa.cycle.days));
  const hip = list.find((a) => a.name === "Hipoteca");
  assert.ok(hip.projection.months_left > 0 && hip.projection.saves_months > 0);
  assert.equal(hip.balances.CRC, "36060000.00");

  const sim = await data("simulate_loan_payment", { account: "Hipoteca", extra_payment: "0", lump_sum: "5000000" });
  assert.ok(sim.months_left < sim.without_extra.months_left);
  assert.equal((await tool("simulate_loan_payment", { account: "BAC Visa" })).isError, true, "only loans");

  // Changing the kind clears what only the old kind has, as the app does.
  const cash = await data("save_account", { account: "BAC Visa", kind: "account" });
  assert.equal(cash.updated.closing_day, undefined);
  assert.equal((await tool("save_account", { name: "X", kind: "card", closing_day: 40 })).isError, true);
  assert.equal((await tool("save_account", { name: "X", kind: "loan", rate_percent: "200" })).isError, true);
  assert.equal((await tool("save_account", { account: "Nada", note: "x" })).isError, true);
  assert.equal((await tool("save_account", {})).isError, true);
  const row = (await pull()).accounts.find((a) => a.name === "Hipoteca");
  assert.deepEqual([row.rate_bp, row.payment_minor], [814, 25000000]);
});

test("envelopes, pots, reminders and what is due soon", async () => {
  const { tool, data } = await ready();
  const budget = await data("save_budget", { name: "Comida", amount: "10000", categories: ["Comida"] });
  assert.deepEqual([budget.created.spent, budget.created.left, budget.created.used_percent, budget.created.level], ["4500.00", "5500.00", 45, "ok"]);
  const tight = await data("save_budget", { name: "comida", amount: "5000" });
  assert.deepEqual([tight.updated.level, tight.updated.categories], ["warn", ["Comida"]]);
  assert.equal((await tool("save_budget", { name: "Ropa", amount: "1000" })).isError, true, "an envelope needs categories");
  assert.equal((await data("list_budgets")).budgets.length, 1);

  const pot = await data("save_pot", { name: "Vacaciones", goal: "100000", goal_date: `${Number(dayCR().slice(0, 4)) + 1}-12-01` });
  assert.deepEqual([pot.created.balance, pot.created.progress_percent, pot.created.left_to_goal], ["0.00", 0, "100000.00"]);
  assert.ok(pot.created.needed_per_month);
  assert.equal((await data("save_pot", { name: "Vacaciones", goal: "0" })).updated.goal, null);
  assert.equal((await data("list_pots")).pots.length, 1);

  const today = Number(dayCR().slice(8, 10));
  const rem = await data("save_reminder", { name: "Alquiler", day: today, amount: "300000" });
  assert.deepEqual([rem.created.status, rem.created.amount], ["today", "300000.00"]);
  const up = await data("get_upcoming");
  assert.ok(up.payments.some((p) => p.type === "reminder" && p.name === "Alquiler"));
  assert.ok(up.budgets_near_limit.some((b) => b.name === "Comida"));
  const paid = await data("save_reminder", { name: "Alquiler", paid_this_month: true });
  assert.deepEqual([paid.updated.status, paid.updated.amount], ["paid", "300000.00"]);
  assert.ok(!(await data("get_upcoming")).payments.some((p) => p.name === "Alquiler"), "a paid reminder is not due");
  assert.equal((await data("list_reminders")).reminders[0].paid_this_month, true);
  assert.equal((await tool("save_reminder", { name: "Luz" })).isError, true, "a new reminder needs its day");
  assert.equal((await data("save_reminder", { name: "Alquiler", remove: true })).removed.name, "Alquiler");
  assert.equal((await data("list_reminders")).reminders.length, 0);
  assert.equal((await data("save_budget", { budget: "Comida", remove: true })).removed.name, "Comida");
});

test("a read-only connection can read the plan but not save it", async () => {
  const { rpc, data } = await ready({ write: false });
  assert.deepEqual((await data("get_plan")).lines, []);
  const r = await rpc("tools/call", { name: "save_plan_lines", arguments: { month: "2026-12", lines: [{ name: "x", amount: "1" }] } });
  assert.equal(r.status, 403);
});

test("with a shared space, each category is listed once", async () => {
  // Regression: the personal space and "Casa" both have the suggested categories, with the same ids.
  const { call, login, data } = await ready();
  const casa = await call("/api/spaces", { method: "POST", headers: await login(), body: { name: "Casa" } });
  assert.equal(casa.status, 200);
  const list = (await data("list_categories")).categories;
  assert.equal(list.length, new Set(list.map((c) => c.id)).size);
  assert.equal(list.filter((c) => c.name === "Comida").length, 1);
  const budget = await data("save_budget", { name: "Comida", amount: "10000", categories: ["Comida"], space: "Casa" });
  assert.deepEqual(budget.created.categories, ["Comida"]);
});

test("saving to a named space never updates a row with the same name in another space", async () => {
  // Regression: moving the plan to «Casa» updated the personal lines with the same names instead.
  const { call, login, data } = await ready();
  await call("/api/spaces", { method: "POST", headers: await login(), body: { name: "Casa" } });
  const month = dayCR().slice(0, 7);
  const mine = await data("save_plan_lines", { month, lines: [{ name: "Agua", amount: "7000" }] });
  const shared = await data("save_plan_lines", { month, space: "Casa", lines: [{ name: "Agua", amount: "7000", owner: "Abi" }] });
  assert.equal(shared.saved[0].action, "created");
  assert.notEqual(shared.saved[0].id, mine.saved[0].id);
  assert.equal((await data("get_plan", { month, space: "Casa" })).lines.length, 1);
  assert.equal((await data("get_plan", { month, space: "personal" })).lines[0].owner, null, "the personal line is untouched");
  const again = await data("save_plan_lines", { month, lines: [{ name: "Agua", amount: "8000" }] });
  assert.equal(again.saved[0].id, mine.saved[0].id, "without a space, the personal line is updated");

  const pot = await data("save_pot", { name: "Viajes" });
  const sharedPot = await data("save_pot", { name: "Viajes", space: "Casa" });
  assert.ok(sharedPot.created && sharedPot.created.id !== pot.created.id);
  const acc = await data("save_account", { name: "Hipoteca", kind: "loan" });
  const sharedAcc = await data("save_account", { name: "Hipoteca", kind: "loan", space: "Casa" });
  assert.ok(sharedAcc.created && sharedAcc.created.id !== acc.created.id);
  const y = await data("save_yearly_expenses", { items: [{ name: "Marchamo", amount: "1000", month: 11 }] });
  const sharedY = await data("save_yearly_expenses", { space: "Casa", items: [{ name: "Marchamo", amount: "1000", month: 11 }] });
  assert.equal(sharedY.saved[0].action, "created");
  assert.notEqual(sharedY.saved[0].id, y.saved[0].id);
});

test("clear answers: whether a month has a plan, the personal space's name, and loans", async () => {
  const { tool, data } = await ready();
  const month = dayCR().slice(0, 7);
  assert.equal((await data("get_plan", { month })).has_plan, false);
  await data("save_plan_lines", { month, lines: [{ name: "Hipoteca", amount: "250000" }] });
  assert.equal((await data("get_plan", { month })).has_plan, true);

  const spaces = (await data("list_accounts")).spaces;
  assert.equal(spaces.find((s) => s.kind === "personal").name, "Personal");
  assert.equal((await data("save_budget", { name: "Comida", amount: "1000", categories: ["Comida"], space: "personal" })).created.name, "Comida");

  assert.match((await tool("simulate_loan_payment", { account: "Hipoteca" })).content[0].text, /No tienes préstamos/);
  await data("save_account", { name: "BAC Visa", kind: "card" });
  await data("save_account", { name: "Casa BCR", kind: "loan", payment: "250000" });
  assert.match((await tool("simulate_loan_payment", { account: "BAC Visa" })).content[0].text, /no es un préstamo.*Casa BCR/);
  assert.match((await tool("simulate_loan_payment", { account: "Nada" })).content[0].text, /No existe esa cuenta.*Casa BCR/);
});

test("a shared income line can be a member's aporte: the personal plan shows it with what they paid", async () => {
  const { call, login, data, tool } = await ready();
  const month = dayCR().slice(0, 7);
  const casa = await (await call("/api/spaces", { method: "POST", headers: await login(), body: { name: "Casa" } })).json();
  const accounts = await data("save_account", { name: "Visa", kind: "card" });
  const shared = await data("save_plan_lines", { month, space: "Casa", lines: [{ name: "Aporte mío", kind: "income", amount: "50000", member: "Primera" }] });
  assert.equal(shared.errors.length, 0, JSON.stringify(shared.errors));
  // A Casa purchase on the personal card counts as paid by the person, and keeps the card.
  const added = await data("add_transaction", { amount: "20000", merchant: "Super", space: "Casa", account: "Visa" });
  assert.ok(added.added.id);
  const plan = await data("get_plan", { month, space: "personal" });
  const aporte = plan.lines.find((l) => l.derived_from);
  assert.equal(aporte.derived_from.space_id, casa.id);
  assert.equal(aporte.kind, "expense");
  assert.equal(aporte.name, "Aporte a Casa");
  assert.match(aporte.amount, /50000/);
  assert.match(aporte.actual, /20000/);
  const casaPlan = await data("get_plan", { month, space: "Casa" });
  assert.equal(casaPlan.lines[0].member, "Primera");
  assert.match(casaPlan.contributions[0].paid, /20000/);
  // A member only goes on a shared income line.
  const bad = await tool("save_plan_lines", { month, lines: [{ name: "X", kind: "income", amount: "1", member: "Primera" }] });
  assert.match(JSON.stringify(bad), /aporte de un miembro/);
  // A name nobody in the space has: the error says who the members are.
  const unknown = await tool("save_plan_lines", { month, space: "Casa", lines: [{ name: "Y", kind: "income", amount: "1", member: "Nadie" }] });
  assert.match(JSON.stringify(unknown), /Nadie en Casa tiene ese nombre\. Sus miembros: Primera\./);
  assert.ok(accounts.created);
});
