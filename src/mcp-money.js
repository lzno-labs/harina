// MCP tools for planning money (docs/design/mcp-everything.md): the monthly plan, yearly
// expenses, envelopes, savings pots, reminders, what is due soon, and the accounts' setup. The
// numbers come from the same functions the app uses (public/insights.js).
import {
  aporteLines, budgetStatus, cardCycle, contributions, copyPlan, loanProjection, merchantKey, planStatus, potAccounts, potBalance, reminderStatus, yearlySetAside, yearlyStatus,
} from "../public/insights.js";
import {
  accountError, accountOut, amountOf, categoryError, categoryIds, categoryName, categoryNames, editable, findAccount, findCategory, findRow, findSpace, has, isDay,
  isMonth, loadData, localNow, namedSpace, localTxs, MAX_BATCH, money, moneyMap, monthIn, newRow, result, save, saveOne, signed, spaceError, str, t, text, toolError,
} from "./mcp-common.js";
import { listSpaces } from "./spaces.js";

const CURRENCIES = ["CRC", "USD"];
const PRIORITIES = [1, 2, 3, 4];

const int = (key, min, max, nullable = false) => ({ type: nullable ? ["integer", "null"] : "integer", minimum: min, maximum: max, description: t(`mcp.params.${key}`) });
const bool = (key) => ({ type: "boolean", description: t(`mcp.params.${key}`) });
const categoriesParam = { type: "array", maxItems: 20, items: { type: "string" }, description: t("mcp.params.categories") };
const monthParam = str("month", { pattern: "^\\d{4}-\\d{2}$" });

/** An integer from a number or numeric text, or undefined when it is not one in range. */
function intOf(value, min, max) {
  const n = typeof value === "string" && value.trim() ? Number(value.trim()) : value;
  return Number.isInteger(n) && n >= min && n <= max ? n : undefined;
}

const currencyOf = (value, fallback) => {
  const c = value === undefined || value === null || value === "" ? fallback : String(value).toUpperCase();
  return CURRENCIES.includes(c) ? c : null;
};

const fail = (key) => ({ error: t(`mcp.errors.${key}`) });

/** The connected person's data with dates in their time zone, and lookups by id. */
async function context(db, cfg, who, extra) {
  const data = await loadData(db, who, extra);
  return {
    ...data,
    txs: localTxs(data.transactions, cfg.timeZone),
    now: localNow(cfg.timeZone),
    month: monthIn(cfg.timeZone),
    cats: new Map(data.categories.map((c) => [c.id, c])),
    accs: new Map(data.accounts.map((a) => [a.id, a])),
  };
}

const inSpace = (rows, space) => (space ? rows.filter((r) => r.space_id === space) : rows);

/** Every space with its members (docs/adr/0009-money-across-spaces.md). */
async function membersOf(db, who) {
  return new Map((await listSpaces(db, who.userId)).map((s) => [s.id, s]));
}

/** A member of a shared space by id or name. */
function findMember(space, value) {
  const k = merchantKey(String(value ?? ""));
  return space?.members.find((m) => m.id === value || (k && merchantKey(m.name ?? "") === k)) ?? null;
}

/** Why a member was refused; in a shared space, who its members are, so the next try can name one. */
function memberError(kind, space) {
  if (kind !== "income" || space?.kind !== "shared") return fail("member");
  const names = space.members.map((m) => m.name ?? t("spaces.someone")).join(", ");
  return { error: t("mcp.errors.memberName", { space: space.name ?? "", names }) };
}

/** The space a read is limited to: none (every space), or the one the person named. */
function readSpace(who, value) {
  if (value === undefined || value === null || value === "") return { space: null };
  const space = findSpace(who, value);
  return space ? { space } : { error: spaceError(who) };
}

// ---------- outputs ----------

/** An account with its card cycle or its loan projection (docs/design/plan-accounts-debts.md). */
export function accountDetail(a, txs, now) {
  const out = accountOut(a);
  if (a.kind === "card") {
    const c = cardCycle(a, txs, now);
    out.cycle = c && {
      last_closing: c.lastClosing,
      next_closing: c.nextClosing,
      due: c.due,
      days: c.days,
      status: c.status,
      statement: c.statement ? moneyMap(c.statement) : null,
      spent_since_closing: moneyMap(c.spent),
    };
  }
  if (a.kind === "loan") out.projection = loanOut(loanProjection(a, {}, now));
  return out;
}

function loanOut(p) {
  if (!p) return null;
  const cur = p.currency;
  return {
    balance: money(p.balance, cur),
    currency: cur,
    never_paid_off: p.never,
    months_left: p.months,
    payoff_month: p.payoff,
    interest_left: money(p.interest, cur),
    without_extra: p.base ? { months_left: p.base.months, payoff_month: p.base.payoff, interest_left: money(p.base.interest, cur) } : null,
    saves_months: p.savedMonths,
    saves_interest: money(p.savedInterest, cur),
  };
}

const lineOrder = (a, b) =>
  (a.kind === b.kind ? 0 : a.kind === "income" ? -1 : 1) || (a.priority ?? 4) - (b.priority ?? 4) || String(a.name).localeCompare(String(b.name), "es");

function lineOut(l, cats, actual, status) {
  return {
    id: l.id,
    kind: l.kind,
    name: l.name,
    amount: money(l.amount_minor, l.currency),
    currency: l.currency,
    priority: l.kind === "expense" ? (l.priority ?? 4) : null,
    owner: l.owner ?? null,
    categories: categoryNames(l.category_ids, cats),
    done: Boolean(l.done),
    actual: actual === null || actual === undefined ? null : money(actual, l.currency),
    // docs/design/ux-journeys.md: an expense line with categories is an envelope (80 % and 100 %).
    used_percent: status ? Math.round(status.ratio * 100) : null,
    alert: status?.level ?? null,
    note: l.note ?? null,
    space_id: l.space_id,
    // docs/adr/0009-money-across-spaces.md: a shared income line that is one member's contribution,
    // and the derived «Aporte a Casa» line of a personal plan (edited through the shared line).
    member: l.member_name ?? null,
    derived_from: l.derived ? { space_id: l.space_id, lines: l.source_ids } : null,
  };
}

function totalsOut(st) {
  return st.byCurrency.map((c) => ({
    currency: c.currency,
    planned_income: money(c.plannedIncome, c.currency),
    planned_expenses: money(c.plannedExpense, c.currency),
    yearly_set_aside: money(c.setAside, c.currency),
    planned_close: signed(c.plannedClose, c.currency),
    actual_income: money(c.actualIncome, c.currency),
    actual_spent: money(c.actualSpent, c.currency),
    actual_close: signed(c.actualClose, c.currency),
    unplanned_spending: money(c.unplanned, c.currency),
    // docs/design/ux-journeys.md: the one close number the app shows.
    estimated_close: signed(c.estimatedClose, c.currency),
    on_track: c.level,
    by_priority: Object.entries(c.byPriority).map(([p, b]) => ({ priority: Number(p), planned: money(b.planned, c.currency), lines: b.lines, done: b.done })),
  }));
}

function yearlyOut(y, cats, now) {
  const s = yearlyStatus(y, now);
  return {
    id: y.id,
    name: y.name,
    amount: money(y.amount_minor, y.currency),
    currency: y.currency,
    month: y.month_of_year,
    owner: y.owner ?? null,
    categories: categoryNames(y.category_ids, cats),
    paid_year: y.paid_year ?? null,
    status: s.status,
    due: s.due,
    days: s.days,
    note: y.note ?? null,
    space_id: y.space_id,
  };
}

function budgetOut(b, txs, month, cats) {
  const s = budgetStatus(b, txs, month);
  return {
    id: b.id,
    name: b.name,
    amount: money(b.amount_minor, b.currency),
    currency: b.currency,
    categories: categoryNames(b.category_ids, cats),
    spent: money(s.spent, b.currency),
    left: signed(s.left, b.currency),
    used_percent: Math.round(s.ratio * 100),
    level: s.level,
    space_id: b.space_id,
  };
}

const monthsUntil = (from, to) => (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7));

function potOut(p, txs, accs, month) {
  const s = potBalance(p, txs);
  const left = s.goal ? Math.max(0, s.goal - s.balance) : null;
  const months = p.goal_date ? monthsUntil(month, p.goal_date.slice(0, 7)) : null;
  return {
    id: p.id,
    name: p.name,
    currency: p.currency,
    balance: signed(s.balance, p.currency),
    goal: money(s.goal, p.currency),
    goal_date: p.goal_date ?? null,
    progress_percent: s.progress === null ? null : Math.round(s.progress * 100),
    left_to_goal: money(left, p.currency),
    needed_per_month: left && months !== null && months > 0 ? money(Math.ceil(left / months), p.currency) : null,
    account: accs.get(p.account_id)?.name ?? null,
    account_id: p.account_id ?? null,
    // Where its money is (docs/design/pot-accounts.md): each account's part, and what has none.
    accounts: potAccounts(p).map((id) => ({
      account_id: id,
      name: accs.get(id)?.name ?? null,
      owner: accs.get(id)?.owner ?? null,
      balance: signed(s.byAccount[id] ?? 0, p.currency),
    })),
    unassigned: s.unassigned ? signed(s.unassigned, p.currency) : null,
    space_id: p.space_id,
  };
}

function reminderOut(r, now, month, cats, accs) {
  const s = reminderStatus(r, now);
  return {
    id: r.id,
    name: r.name,
    day: r.day_of_month,
    amount: money(r.amount_minor || null, r.currency),
    currency: r.amount_minor ? r.currency : null,
    category: categoryName(cats.get(r.category_id)),
    account: accs.get(r.account_id)?.name ?? null,
    paid_this_month: r.paid_month === month,
    status: s.status,
    due: s.due,
    days: s.days,
    note: r.note ?? null,
    space_id: r.space_id,
  };
}

// ---------- read tools ----------

export const MONEY_READ_TOOLS = [
  {
    name: "get_plan",
    scope: "harina.read",
    inputSchema: { type: "object", properties: { month: monthParam, space: str("read_space") }, additionalProperties: false },
    async run({ db, cfg, who }, args) {
      if (args.month !== undefined && !isMonth(args.month)) return toolError(t("mcp.errors.month"));
      const sp = readSpace(who, args.space);
      if (sp.error) return toolError(sp.error);
      const c = await context(db, cfg, who, ["plan_lines", "yearly_expenses"]);
      const month = args.month ?? c.month;
      const spaces = await membersOf(db, who);
      const named = (l) => ({ ...l, member_name: l.member_id ? (findMember(spaces.get(l.space_id), l.member_id)?.name ?? null) : null });
      const lines = inSpace(c.plan_lines, sp.space).map(named);
      // The personal plan includes what the person puts into each shared space.
      const extra = sp.space === who.personal ? aporteLines([...spaces.values()].map((s) => ({ ...s, lines: inSpace(c.plan_lines, s.id), txs: inSpace(c.txs, s.id) })), who.userId, month)
        // The same name the app and the web show: «Aporte a Casa».
        .map((l) => ({ ...l, name: t("plan.shareName", { name: l.name }) })) : [];
      const st = planStatus(lines, inSpace(c.yearly_expenses, sp.space), inSpace(c.txs, sp.space), month, c.now, extra);
      const mine = [...lines.filter((l) => l.month === month), ...extra].sort(lineOrder);
      const [y, m] = month.split("-").map(Number);
      const prev = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
      return result({
        month,
        lines: mine.map((l) => lineOut(l, c.cats, st.actual[l.id], st.lineStatus[l.id])),
        totals: totalsOut(st),
        contributions: sp.space && spaces.get(sp.space)?.kind === "shared"
          ? contributions(lines, inSpace(c.txs, sp.space), spaces.get(sp.space).members, month).map((x) => ({ member: findMember(spaces.get(sp.space), x.member_id)?.name ?? null, line: x.line.id, planned: money(x.line.amount_minor, x.line.currency), paid: money(x.paid, x.line.currency), currency: x.line.currency }))
          : null,
        month_closed: st.closed,
        has_plan: mine.length > 0,
        previous_month_has_plan: !mine.length && lines.some((l) => l.month === prev),
      });
    },
  },
  {
    name: "list_yearly_expenses",
    scope: "harina.read",
    inputSchema: { type: "object", properties: { space: str("read_space") }, additionalProperties: false },
    async run({ db, cfg, who }, args) {
      const sp = readSpace(who, args.space);
      if (sp.error) return toolError(sp.error);
      const c = await context(db, cfg, who, ["yearly_expenses"]);
      const items = inSpace(c.yearly_expenses, sp.space);
      const perYear = {};
      for (const y of items) perYear[y.currency] = (perYear[y.currency] ?? 0) + y.amount_minor;
      return result({
        yearly_expenses: items.map((y) => yearlyOut(y, c.cats, c.now)).sort((a, b) => a.days - b.days),
        total_per_year: moneyMap(perYear),
        monthly_set_aside: moneyMap(yearlySetAside(items)),
      });
    },
  },
  {
    name: "list_budgets",
    scope: "harina.read",
    inputSchema: { type: "object", properties: { month: monthParam, space: str("read_space") }, additionalProperties: false },
    async run({ db, cfg, who }, args) {
      if (args.month !== undefined && !isMonth(args.month)) return toolError(t("mcp.errors.month"));
      const sp = readSpace(who, args.space);
      if (sp.error) return toolError(sp.error);
      const c = await context(db, cfg, who, ["budgets", "plan_lines"]);
      const month = args.month ?? c.month;
      // Plan lines with categories work as envelopes too (docs/design/ux-journeys.md).
      const lines = inSpace(c.plan_lines, sp.space);
      const st = planStatus(lines, [], inSpace(c.txs, sp.space), month, c.now);
      const planLines = lines.filter((l) => l.month === month && st.lineStatus[l.id]).map((l) => lineOut(l, c.cats, st.actual[l.id], st.lineStatus[l.id]));
      return result({ month, budgets: inSpace(c.budgets, sp.space).map((b) => budgetOut(b, c.txs, month, c.cats)), plan_lines: planLines });
    },
  },
  {
    name: "list_pots",
    scope: "harina.read",
    inputSchema: { type: "object", properties: { space: str("read_space") }, additionalProperties: false },
    async run({ db, cfg, who }, args) {
      const sp = readSpace(who, args.space);
      if (sp.error) return toolError(sp.error);
      const c = await context(db, cfg, who, ["pots"]);
      return result({ pots: inSpace(c.pots, sp.space).map((p) => potOut(p, c.txs, c.accs, c.month)) });
    },
  },
  {
    name: "list_reminders",
    scope: "harina.read",
    inputSchema: { type: "object", properties: { space: str("read_space") }, additionalProperties: false },
    async run({ db, cfg, who }, args) {
      const sp = readSpace(who, args.space);
      if (sp.error) return toolError(sp.error);
      const c = await context(db, cfg, who, ["reminders"]);
      const list = inSpace(c.reminders, sp.space).map((r) => reminderOut(r, c.now, c.month, c.cats, c.accs));
      return result({ reminders: list.sort((a, b) => a.days - b.days) });
    },
  },
  {
    name: "get_upcoming",
    scope: "harina.read",
    inputSchema: { type: "object", properties: { days: int("upcoming_days", 1, 60) }, additionalProperties: false },
    async run({ db, cfg, who }, args) {
      const days = intOf(args.days, 1, 60) ?? 7;
      const c = await context(db, cfg, who, ["reminders", "yearly_expenses", "budgets"]);
      const payments = [];
      for (const r of c.reminders) {
        const o = reminderOut(r, c.now, c.month, c.cats, c.accs);
        if (o.status !== "paid" && o.days <= days) payments.push({ type: "reminder", id: o.id, name: o.name, due: o.due, days: o.days, status: o.status, amount: o.amount, currency: o.currency, account: o.account });
      }
      for (const a of c.accounts.filter((x) => x.kind === "card")) {
        const cy = cardCycle(a, c.txs, c.now);
        if (cy && cy.days <= days) {
          payments.push({ type: "card", id: a.id, name: a.name, due: cy.due, days: cy.days, status: cy.status, statement: cy.statement ? moneyMap(cy.statement) : null, spent_since_closing: moneyMap(cy.spent) });
        }
      }
      for (const y of c.yearly_expenses) {
        const o = yearlyOut(y, c.cats, c.now);
        const near = o.status === "this_month" || o.status === "late" || (o.status === "soon" && o.days <= Math.max(days, 30));
        if (near) payments.push({ type: "yearly", id: o.id, name: o.name, due: o.due, days: o.days, status: o.status, amount: o.amount, currency: o.currency });
      }
      const budgets = c.budgets.map((b) => budgetOut(b, c.txs, c.month, c.cats)).filter((b) => b.level !== "ok");
      return result({ today: c.now.toISOString().slice(0, 10), days, payments: payments.sort((a, b) => a.days - b.days), budgets_near_limit: budgets });
    },
  },
  {
    name: "simulate_loan_payment",
    scope: "harina.read",
    inputSchema: {
      type: "object",
      properties: { account: str("loan"), extra_payment: str("sim_extra"), lump_sum: str("sim_lump") },
      required: ["account"],
      additionalProperties: false,
    },
    async run({ db, cfg, who }, args) {
      const c = await context(db, cfg, who);
      const loans = c.accounts.filter((a) => a.kind === "loan");
      const loan = findAccount(loans, args.account);
      if (!loan) {
        if (!loans.length) return toolError(t("mcp.errors.noLoans"));
        const other = findAccount(c.accounts, args.account);
        return toolError(`${other ? t("mcp.errors.notLoan") : t("mcp.errors.account")} ${loans.map((a) => a.name).join(", ")}`);
      }
      const cur = loan.currency ?? cfg.defaultCurrency;
      const extra = has(args, "extra_payment") ? amountOf(args.extra_payment, cur, { zero: true }) : (loan.extra_minor ?? 0);
      const lump = has(args, "lump_sum") ? amountOf(args.lump_sum, cur, { zero: true }) : 0;
      if (extra === null || lump === null) return toolError(t("mcp.errors.amount"));
      const p = loanProjection(loan, { extra, lump }, c.now);
      if (!p) return toolError(t("mcp.errors.loanData"));
      return result({ loan: loan.name, extra_payment: money(extra, cur), lump_sum: money(lump, cur), ...loanOut(p) });
    },
  },
];

// ---------- writes: rows built from what the assistant sent ----------

/**
 * One plan line to save: found by id, or by the same month, kind, currency and name, so saving the
 * same list twice changes nothing. Only the fields sent change.
 */
function planLineRow(item, { cfg, month, inMonth, categories, space, strict, spaceInfo }) {
  if (!item || typeof item !== "object") return fail("invalid");
  let existing = null;
  if (item.line) {
    existing = inMonth.find((l) => l.id === item.line);
    if (!existing) return fail("notFoundItem");
  }
  const kind = item.kind ?? existing?.kind ?? "expense";
  if (kind !== "expense" && kind !== "income") return fail("invalid");
  const currency = currencyOf(item.currency, existing?.currency ?? cfg.defaultCurrency);
  if (!currency) return fail("currency");
  const name = has(item, "name") ? text(item.name, 100) : existing?.name;
  if (!name) return fail("name");
  const key = `${kind}|${currency}|${merchantKey(name)}`;
  if (!existing) {
    const same = inMonth.filter((l) => l.kind === kind && l.currency === currency && merchantKey(l.name) === merchantKey(name));
    existing = same.find((l) => l.space_id === space) ?? (strict ? null : (same[0] ?? null));
  }
  if (item.remove === true) {
    if (!existing) return fail("notFoundItem");
    return { row: { ...editable(existing), deleted: true }, key, removed: true };
  }
  const row = existing ? editable(existing) : { ...newRow(space), month, done: false, priority: kind === "expense" ? 1 : null };
  // Found by its name, a line keeps how it is written; only an id renames it.
  Object.assign(row, { kind, currency, name: item.line ? name : (existing?.name ?? name), month });
  if (has(item, "amount")) {
    const minor = amountOf(item.amount, currency, { zero: true });
    if (minor === null) return fail("amount");
    row.amount_minor = minor;
  } else if (!existing) return fail("amount");
  if (has(item, "priority")) {
    if (item.priority === null) row.priority = null;
    else if (!PRIORITIES.includes(intOf(item.priority, 1, 4))) return fail("priority");
    else row.priority = intOf(item.priority, 1, 4);
  }
  if (has(item, "owner")) row.owner = text(item.owner, 60);
  if (has(item, "note")) row.note = text(item.note, 500);
  if (has(item, "categories")) {
    const ids = categoryIds(categories, item.categories);
    if (ids.error) return ids;
    row.category_ids = ids.ids;
  }
  if (has(item, "done")) row.done = Boolean(item.done);
  if (has(item, "member")) {
    if (item.member === null || item.member === "") row.member_id = null;
    else {
      const m = kind === "income" && spaceInfo?.kind === "shared" ? findMember(spaceInfo, item.member) : null;
      if (!m) return memberError(kind, spaceInfo);
      row.member_id = m.id;
    }
  }
  return { row, key, created: !existing };
}

/** The year a yearly expense is next due, as the app counts it for its "paid" switch. */
const dueYear = (monthOfYear, now) => Number(yearlyStatus({ month_of_year: monthOfYear }, now).due.slice(0, 4));

function yearlyRow(item, { cfg, items, categories, space, now, strict }) {
  if (!item || typeof item !== "object") return fail("invalid");
  let existing = null;
  if (item.item) {
    existing = findRow(items, item.item, space, strict);
    if (!existing) return fail("notFoundItem");
  }
  const name = has(item, "name") ? text(item.name, 100) : existing?.name;
  if (!name) return fail("name");
  existing ??= findRow(items, name, space, strict);
  if (item.remove === true) {
    if (!existing) return fail("notFoundItem");
    return { row: { ...editable(existing), deleted: true }, key: existing.id, removed: true };
  }
  const row = existing ? editable(existing) : newRow(space);
  row.name = item.item ? name : (existing?.name ?? name);
  const currency = currencyOf(item.currency, existing?.currency ?? cfg.defaultCurrency);
  if (!currency) return fail("currency");
  row.currency = currency;
  if (has(item, "amount")) {
    const minor = amountOf(item.amount, currency);
    if (minor === null) return fail("amount");
    row.amount_minor = minor;
  } else if (!existing) return fail("amount");
  if (has(item, "month")) {
    const m = intOf(item.month, 1, 12);
    if (m === undefined) return fail("monthOfYear");
    row.month_of_year = m;
  } else if (!existing) return fail("monthOfYear");
  if (has(item, "owner")) row.owner = text(item.owner, 60);
  if (has(item, "note")) row.note = text(item.note, 500);
  if (has(item, "categories")) {
    const ids = categoryIds(categories, item.categories);
    if (ids.error) return ids;
    row.category_ids = ids.ids;
  }
  if (has(item, "paid")) {
    // As the app's switch: paid marks the next due year; unpaid undoes only that year.
    const due = dueYear(row.month_of_year, now);
    const year = row.paid_year ?? null;
    row.paid_year = item.paid ? Math.max(due, year ?? 0) : (year ?? 0) >= due ? due - 1 : year;
  }
  return { row, key: existing?.id ?? `new|${merchantKey(name)}`, created: !existing };
}

/** Saves a batch of built rows; returns what was saved and the errors, by the caller's index. */
async function saveBatch(db, who, entity, list, build) {
  if (!Array.isArray(list) || !list.length) return { error: t("mcp.errors.items") };
  if (list.length > MAX_BATCH) return { error: t("mcp.errors.tooManyItems") };
  const rows = [];
  const errors = [];
  const keys = new Set();
  list.forEach((item, index) => {
    const built = build(item);
    if (built.error) return errors.push({ index, error: built.error });
    if (keys.has(built.key)) return errors.push({ index, error: t("mcp.errors.repeated") });
    keys.add(built.key);
    rows.push({ index, ...built });
  });
  const { saved, refused } = await save(db, who, entity, rows.map((r) => r.row));
  const done = [];
  for (const r of rows) {
    if (refused.has(r.row.id)) errors.push({ index: r.index, error: refused.get(r.row.id) });
    else done.push({ index: r.index, row: saved.get(r.row.id) ?? r.row, created: Boolean(r.created), removed: Boolean(r.removed) });
  }
  errors.sort((a, b) => a.index - b.index);
  return { done, errors };
}

const action = (d) => (d.removed ? "removed" : d.created ? "created" : "updated");

/** A single-row save (envelope, pot or reminder): the stored row or a tool error. */
async function saveSingle(db, who, entity, row) {
  const r = await saveOne(db, who, entity, row);
  return r.error ? { error: toolError(r.error) } : r;
}

// ---------- write tools ----------

const planLineItem = {
  type: "object",
  properties: {
    line: str("plan_line"),
    name: str("plan_name"),
    kind: str("kind", { enum: ["expense", "income"] }),
    amount: str("plan_amount"),
    currency: str("currency", { enum: CURRENCIES }),
    priority: int("priority", 1, 4, true),
    owner: str("owner"),
    member: str("plan_member"),
    categories: categoriesParam,
    done: bool("done"),
    note: str("note"),
    remove: bool("remove"),
  },
  additionalProperties: false,
};

const yearlyItem = {
  type: "object",
  properties: {
    item: str("yearly_item"),
    name: str("yearly_name"),
    amount: str("amount"),
    currency: str("currency", { enum: CURRENCIES }),
    month: int("month_of_year", 1, 12),
    owner: str("owner"),
    categories: categoriesParam,
    paid: bool("yearly_paid"),
    note: str("note"),
    remove: bool("remove"),
  },
  additionalProperties: false,
};

export const MONEY_WRITE_TOOLS = [
  {
    name: "save_account",
    scope: "harina.write",
    idempotent: true,
    destructive: true,
    inputSchema: {
      type: "object",
      properties: {
        account: str("account_to_edit"),
        name: str("account_name"),
        kind: str("account_kind", { enum: ["account", "card", "cash", "loan"] }),
        owner: str("owner"),
        note: str("note"),
        card: str("wallet_card"),
        closing_day: int("closing_day", 1, 31, true),
        due_day: int("due_day", 1, 31, true),
        currency: str("loan_currency", { enum: CURRENCIES }),
        rate_percent: { type: ["number", "string", "null"], description: t("mcp.params.rate_percent") },
        payment: str("loan_payment"),
        extra_payment: str("loan_extra"),
        move_to_space: str("move_to_space"),
        remove: bool("remove_account"),
        space: str("space"),
      },
      additionalProperties: false,
    },
    async run({ db, cfg, who }, args) {
      const { accounts } = await loadData(db, who);
      let existing = null;
      if (args.account) {
        existing = findAccount(accounts, args.account);
        if (!existing) return toolError(accountError(accounts));
      }
      const space = findSpace(who, args.space);
      if (!space) return toolError(spaceError(who));
      const name = has(args, "name") ? text(args.name, 100) : existing?.name;
      if (!name) return toolError(t("mcp.errors.name"));
      existing ??= findRow(accounts, name, space, namedSpace(args));
      if (args.remove === true) {
        if (!existing) return toolError(accountError(accounts));
        const r = await saveSingle(db, who, "accounts", { ...editable(existing), deleted: true });
        // As in the app, its movements stay in the history.
        const used = (await db.first("SELECT COUNT(*) AS n FROM transactions WHERE deleted = 0 AND space_id = ? AND account_id = ?", [existing.space_id, existing.id])).n;
        return r.error ?? result({ removed: { id: existing.id, name: existing.name, movements_kept: used } });
      }
      const row = existing ? editable(existing) : { ...newRow(space), kind: "account" };
      row.name = args.account ? name : (existing?.name ?? name);
      if (has(args, "kind")) {
        if (!["account", "card", "cash", "loan"].includes(args.kind)) return toolError(t("mcp.errors.invalid"));
        row.kind = args.kind;
      }
      for (const k of ["owner", "note"]) if (has(args, k)) row[k] = text(args[k], k === "owner" ? 60 : 500);
      if (has(args, "card")) row.card = text(args.card, 100);
      for (const k of ["closing_day", "due_day"]) {
        if (!has(args, k)) continue;
        if (args[k] === null || args[k] === "") row[k] = null;
        else if (intOf(args[k], 1, 31) === undefined) return toolError(t("mcp.errors.day"));
        else row[k] = intOf(args[k], 1, 31);
      }
      if (has(args, "currency")) {
        const cur = currencyOf(args.currency, null);
        if (!cur) return toolError(t("mcp.errors.currency"));
        row.currency = cur;
      }
      if (row.kind === "loan") row.currency ??= cfg.defaultCurrency;
      if (has(args, "rate_percent")) {
        if (args.rate_percent === null || args.rate_percent === "") row.rate_bp = null;
        else {
          const r = Number(String(args.rate_percent).replace("%", "").replace(",", ".").trim());
          if (!Number.isFinite(r) || r < 0 || r > 100) return toolError(t("mcp.errors.rate"));
          row.rate_bp = Math.round(r * 100);
        }
      }
      for (const [k, col] of [["payment", "payment_minor"], ["extra_payment", "extra_minor"]]) {
        if (!has(args, k)) continue;
        const minor = amountOf(args[k], row.currency ?? cfg.defaultCurrency, { zero: true });
        if (args[k] !== null && args[k] !== "" && minor === null) return toolError(t("mcp.errors.amount"));
        row[col] = minor || null;
      }
      // As the app does: a loan has no Wallet card, only a card has cut-off and due days, and only
      // a loan has a rate and payments.
      if (row.kind === "loan") row.card = null;
      if (row.kind !== "card") Object.assign(row, { closing_day: null, due_day: null });
      if (row.kind !== "loan") Object.assign(row, { currency: null, rate_bp: null, payment_minor: null, extra_minor: null });
      // Moving an account to another space, as the app does: the same id in the new space and a
      // tombstone in the old one.
      if (has(args, "move_to_space")) {
        const to = findSpace(who, args.move_to_space);
        if (!to) return toolError(spaceError(who));
        if (existing && to !== existing.space_id) {
          row.space_id = to;
          const { saved, refused } = await save(db, who, "accounts", [{ ...editable(existing), deleted: true }, row]);
          if (refused.has(row.id)) return toolError(refused.get(row.id));
          return result({ updated: accountOut(saved.get(row.id) ?? row) });
        }
        row.space_id = to;
      }
      const r = await saveSingle(db, who, "accounts", row);
      if (r.error) return r.error;
      return result({ [existing ? "updated" : "created"]: accountOut(r.row) });
    },
  },
  {
    name: "save_plan_lines",
    scope: "harina.write",
    idempotent: true,
    destructive: true,
    inputSchema: {
      type: "object",
      properties: {
        month: str("plan_month", { pattern: "^\\d{4}-\\d{2}$" }),
        lines: { type: "array", minItems: 1, maxItems: MAX_BATCH, description: t("mcp.params.plan_lines"), items: planLineItem },
        space: str("space"),
      },
      required: ["month", "lines"],
      additionalProperties: false,
    },
    async run({ db, cfg, who }, args) {
      if (!isMonth(args.month)) return toolError(t("mcp.errors.month"));
      const space = findSpace(who, args.space);
      if (!space) return toolError(spaceError(who));
      const c = await context(db, cfg, who, ["plan_lines"]);
      const inMonth = c.plan_lines.filter((l) => l.month === args.month);
      const spaceInfo = (await membersOf(db, who)).get(space);
      const out = await saveBatch(db, who, "plan_lines", args.lines, (item) =>
        planLineRow(item, { cfg, month: args.month, inMonth, categories: c.categories, space, strict: namedSpace(args), spaceInfo }),
      );
      if (out.error) return toolError(out.error);
      const after = await context(db, cfg, who, ["plan_lines", "yearly_expenses"]);
      return result({
        month: args.month,
        saved: out.done.map((d) => ({ index: d.index, action: action(d), id: d.row.id, kind: d.row.kind, name: d.row.name, amount: money(d.row.amount_minor, d.row.currency), currency: d.row.currency })),
        errors: out.errors,
        totals: totalsOut(planStatus(after.plan_lines, after.yearly_expenses, after.txs, args.month, after.now)),
      });
    },
  },
  {
    name: "copy_plan",
    scope: "harina.write",
    inputSchema: {
      type: "object",
      properties: { month: str("plan_month", { pattern: "^\\d{4}-\\d{2}$" }), adjust_to_actual: bool("adjust_to_actual"), space: str("space") },
      required: ["month"],
      additionalProperties: false,
    },
    async run({ db, cfg, who }, args) {
      if (!isMonth(args.month)) return toolError(t("mcp.errors.month"));
      const space = findSpace(who, args.space);
      if (!space) return toolError(spaceError(who));
      const c = await context(db, cfg, who, ["plan_lines"]);
      const mine = c.plan_lines.filter((l) => l.space_id === space);
      if (mine.some((l) => l.month === args.month)) return toolError(t("mcp.errors.planExists"));
      const [y, m] = args.month.split("-").map(Number);
      const prev = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
      // With adjust_to_actual, a line that went over last month starts at what was really spent.
      const actual = args.adjust_to_actual ? planStatus(mine, [], inSpace(c.txs, space), prev, c.now).actual : null;
      const rows = copyPlan(mine, args.month, () => crypto.randomUUID(), actual).map(({ created_by: _by, ...l }) => ({ ...l, space_id: space, deleted: false, updated_at: Date.now() }));
      if (!rows.length) return toolError(t("mcp.errors.noPlanToCopy"));
      const { saved, refused } = await save(db, who, "plan_lines", rows);
      const after = await context(db, cfg, who, ["plan_lines", "yearly_expenses"]);
      return result({
        month: args.month,
        copied: saved.size,
        errors: [...refused.values()],
        totals: totalsOut(planStatus(after.plan_lines, after.yearly_expenses, after.txs, args.month, after.now)),
      });
    },
  },
  {
    name: "save_yearly_expenses",
    scope: "harina.write",
    idempotent: true,
    destructive: true,
    inputSchema: {
      type: "object",
      properties: { items: { type: "array", minItems: 1, maxItems: MAX_BATCH, description: t("mcp.params.yearly_items"), items: yearlyItem }, space: str("space") },
      required: ["items"],
      additionalProperties: false,
    },
    async run({ db, cfg, who }, args) {
      const space = findSpace(who, args.space);
      if (!space) return toolError(spaceError(who));
      const c = await context(db, cfg, who, ["yearly_expenses"]);
      const out = await saveBatch(db, who, "yearly_expenses", args.items, (item) =>
        yearlyRow(item, { cfg, items: c.yearly_expenses, categories: c.categories, space, now: c.now, strict: namedSpace(args) }),
      );
      if (out.error) return toolError(out.error);
      const after = await loadData(db, who, ["yearly_expenses"]);
      return result({
        saved: out.done.map((d) => ({ index: d.index, action: action(d), ...(d.removed ? { id: d.row.id, name: d.row.name } : yearlyOut(d.row, c.cats, c.now)) })),
        errors: out.errors,
        monthly_set_aside: moneyMap(yearlySetAside(after.yearly_expenses)),
      });
    },
  },
  {
    name: "save_budget",
    scope: "harina.write",
    idempotent: true,
    destructive: true,
    inputSchema: {
      type: "object",
      properties: {
        budget: str("budget_to_edit"),
        name: str("budget_name"),
        amount: str("budget_amount"),
        currency: str("currency", { enum: CURRENCIES }),
        categories: categoriesParam,
        remove: bool("remove"),
        space: str("space"),
      },
      additionalProperties: false,
    },
    async run({ db, cfg, who }, args) {
      const space = findSpace(who, args.space);
      if (!space) return toolError(spaceError(who));
      const c = await context(db, cfg, who, ["budgets"]);
      let existing = null;
      if (args.budget) {
        existing = findRow(c.budgets, args.budget, space, namedSpace(args));
        if (!existing) return toolError(t("mcp.errors.notFoundItem"));
      }
      const name = has(args, "name") ? text(args.name, 100) : existing?.name;
      if (!name) return toolError(t("mcp.errors.name"));
      existing ??= findRow(c.budgets, name, space, namedSpace(args));
      if (args.remove === true) {
        if (!existing) return toolError(t("mcp.errors.notFoundItem"));
        const r = await saveSingle(db, who, "budgets", { ...editable(existing), deleted: true });
        return r.error ?? result({ removed: { id: existing.id, name: existing.name } });
      }
      const row = existing ? editable(existing) : newRow(space);
      row.name = args.budget ? name : (existing?.name ?? name);
      const currency = currencyOf(args.currency, existing?.currency ?? cfg.defaultCurrency);
      if (!currency) return toolError(t("mcp.errors.currency"));
      row.currency = currency;
      if (has(args, "amount")) {
        const minor = amountOf(args.amount, currency);
        if (minor === null) return toolError(t("mcp.errors.amount"));
        row.amount_minor = minor;
      } else if (!existing) return toolError(t("mcp.errors.amount"));
      if (has(args, "categories")) {
        const ids = categoryIds(c.categories, args.categories);
        if (ids.error) return toolError(ids.error);
        row.category_ids = ids.ids;
      }
      if (!row.category_ids) return toolError(t("mcp.errors.categoriesRequired"));
      const r = await saveSingle(db, who, "budgets", row);
      if (r.error) return r.error;
      return result({ [existing ? "updated" : "created"]: budgetOut(r.row, c.txs, c.month, c.cats) });
    },
  },
  {
    name: "save_pot",
    scope: "harina.write",
    idempotent: true,
    destructive: true,
    inputSchema: {
      type: "object",
      properties: {
        pot: str("pot_to_edit"),
        name: str("pot_name"),
        currency: str("currency", { enum: CURRENCIES }),
        goal: str("pot_goal"),
        goal_date: str("pot_goal_date"),
        account: str("pot_account"),
        accounts: { type: ["array", "null"], maxItems: 10, items: { type: "string" }, description: t("mcp.params.pot_accounts") },
        balance: str("pot_balance"),
        balance_account: str("pot_balance_account"),
        balance_date: str("pot_balance_date"),
        remove: bool("remove_pot"),
        space: str("space"),
      },
      additionalProperties: false,
    },
    async run({ db, cfg, who }, args) {
      const space = findSpace(who, args.space);
      if (!space) return toolError(spaceError(who));
      const c = await context(db, cfg, who, ["pots"]);
      let existing = null;
      if (args.pot) {
        existing = findRow(c.pots, args.pot, space, namedSpace(args));
        if (!existing) return toolError(t("mcp.errors.notFoundItem"));
      }
      const name = has(args, "name") ? text(args.name, 100) : existing?.name;
      if (!name) return toolError(t("mcp.errors.name"));
      existing ??= findRow(c.pots, name, space, namedSpace(args));
      if (args.remove === true) {
        if (!existing) return toolError(t("mcp.errors.notFoundItem"));
        const r = await saveSingle(db, who, "pots", { ...editable(existing), deleted: true });
        // As in the app, its movements stay in the history.
        const used = c.transactions.filter((tx) => tx.pot_id === existing.id).length;
        return r.error ?? result({ removed: { id: existing.id, name: existing.name, movements_kept: used } });
      }
      const row = existing ? editable(existing) : newRow(space);
      row.name = args.pot ? name : (existing?.name ?? name);
      const currency = currencyOf(args.currency, existing?.currency ?? cfg.defaultCurrency);
      if (!currency) return toolError(t("mcp.errors.currency"));
      // Its movements are in its currency, so a pot that has any keeps it.
      if (existing && currency !== existing.currency && c.transactions.some((tx) => tx.pot_id === existing.id)) return toolError(t("mcp.errors.potCurrency"));
      row.currency = currency;
      if (has(args, "goal")) {
        const minor = amountOf(args.goal, currency, { zero: true });
        if (args.goal !== null && args.goal !== "" && minor === null) return toolError(t("mcp.errors.amount"));
        row.goal_minor = minor || null;
      }
      if (has(args, "goal_date")) {
        if (args.goal_date !== null && args.goal_date !== "" && !isDay(args.goal_date)) return toolError(t("mcp.errors.date"));
        row.goal_date = args.goal_date || null;
      }
      // A pot's accounts are accounts of its space; `account` sets one, `accounts` the whole list.
      const spaceAccs = c.accounts.filter((a) => a.space_id === row.space_id);
      const pick = (value) => findAccount(spaceAccs, value);
      if (has(args, "accounts") || has(args, "account")) {
        const values = has(args, "accounts") ? (args.accounts ?? []) : args.account === null || args.account === "" ? [] : [args.account];
        if (!Array.isArray(values) || values.length > 10) return toolError(t("mcp.errors.invalid"));
        const ids = [];
        for (const v of values) {
          const a = pick(v);
          if (!a) return toolError(accountError(spaceAccs));
          if (!ids.includes(a.id)) ids.push(a.id);
        }
        row.account_ids = ids.length ? ids : null;
        row.account_id = ids[0] ?? null;
      }
      let target = null;
      if (has(args, "balance")) {
        target = amountOf(args.balance, currency, { zero: true });
        if (target === null) return toolError(t("mcp.errors.amount"));
      }
      let when = new Date();
      if (has(args, "balance_date")) {
        if (!isDay(args.balance_date)) return toolError(t("mcp.errors.date"));
        when = new Date(`${args.balance_date}T12:00:00Z`);
      }
      // With several accounts, a balance is one account's part, so it needs to know which one.
      let part = null;
      if (has(args, "balance_account") && args.balance_account) {
        const ids = potAccounts(row);
        const a = findAccount(spaceAccs.filter((x) => ids.includes(x.id)), args.balance_account);
        if (!a) return toolError(`${t("mcp.errors.potAccount")} ${spaceAccs.filter((x) => ids.includes(x.id)).map((x) => x.name).join(", ")}`);
        part = a.id;
      } else if (target !== null && potAccounts(row).length > 1) return toolError(t("mcp.errors.potBalanceAccount"));
      const r = await saveSingle(db, who, "pots", row);
      if (r.error) return r.error;
      // The app keeps a pot's balance as its deposits and withdrawals, so a new balance is one
      // movement for the difference, as if the person had deposited or withdrawn it.
      let adjustment = null;
      if (target !== null) {
        const now = potBalance(r.row, c.transactions);
        const only = potAccounts(r.row).length === 1 ? potAccounts(r.row)[0] : null;
        const diff = target - (part ? (now.byAccount[part] ?? 0) : now.balance);
        if (diff) {
          const tx = {
            ...newRow(r.row.space_id),
            kind: diff > 0 ? "saving" : "withdrawal",
            amount_minor: Math.abs(diff),
            currency: r.row.currency,
            pot_id: r.row.id,
            pot_account_id: part ?? only,
            merchant: r.row.name,
            note: t("mcp.potAdjustment"),
            source: "manual",
            occurred_at: when.toISOString(),
          };
          const m = await saveSingle(db, who, "transactions", tx);
          if (m.error) return m.error;
          c.txs.push(...localTxs([m.row], cfg.timeZone));
          adjustment = { id: m.row.id, kind: m.row.kind, amount: money(m.row.amount_minor, m.row.currency), date: m.row.occurred_at };
        }
      }
      return result({ [existing ? "updated" : "created"]: potOut(r.row, c.txs, c.accs, c.month), ...(target !== null ? { balance_movement: adjustment } : {}) });
    },
  },
  {
    name: "save_reminder",
    scope: "harina.write",
    idempotent: true,
    destructive: true,
    inputSchema: {
      type: "object",
      properties: {
        reminder: str("reminder_to_edit"),
        name: str("reminder_name"),
        day: int("reminder_day", 1, 31),
        amount: str("reminder_amount"),
        currency: str("currency", { enum: CURRENCIES }),
        category: str("category"),
        account: str("account"),
        note: str("note"),
        paid_this_month: bool("paid_this_month"),
        remove: bool("remove"),
        space: str("space"),
      },
      additionalProperties: false,
    },
    async run({ db, cfg, who }, args) {
      const space = findSpace(who, args.space);
      if (!space) return toolError(spaceError(who));
      const c = await context(db, cfg, who, ["reminders"]);
      let existing = null;
      if (args.reminder) {
        existing = findRow(c.reminders, args.reminder, space, namedSpace(args));
        if (!existing) return toolError(t("mcp.errors.notFoundItem"));
      }
      const name = has(args, "name") ? text(args.name, 100) : existing?.name;
      if (!name) return toolError(t("mcp.errors.name"));
      existing ??= findRow(c.reminders, name, space, namedSpace(args));
      if (args.remove === true) {
        if (!existing) return toolError(t("mcp.errors.notFoundItem"));
        const r = await saveSingle(db, who, "reminders", { ...editable(existing), deleted: true });
        return r.error ?? result({ removed: { id: existing.id, name: existing.name } });
      }
      const row = existing ? editable(existing) : newRow(space);
      row.name = args.reminder ? name : (existing?.name ?? name);
      if (has(args, "day")) {
        const d = intOf(args.day, 1, 31);
        if (d === undefined) return toolError(t("mcp.errors.day"));
        row.day_of_month = d;
      } else if (!existing) return toolError(t("mcp.errors.day"));
      if (has(args, "amount") || has(args, "currency")) {
        const currency = currencyOf(args.currency, existing?.currency ?? cfg.defaultCurrency);
        if (!currency) return toolError(t("mcp.errors.currency"));
        const minor = has(args, "amount") ? amountOf(args.amount, currency, { zero: true }) : (existing?.amount_minor ?? null);
        if (has(args, "amount") && args.amount !== null && args.amount !== "" && minor === null) return toolError(t("mcp.errors.amount"));
        // As the app does: a reminder without an amount has no currency either.
        row.amount_minor = minor || null;
        row.currency = minor ? currency : null;
      }
      if (has(args, "category")) {
        if (args.category === null || args.category === "") row.category_id = null;
        else {
          const cat = findCategory(c.categories, args.category);
          if (!cat) return toolError(categoryError(c.categories));
          row.category_id = cat.id;
        }
      }
      if (has(args, "account")) {
        if (args.account === null || args.account === "") row.account_id = null;
        else {
          const a = findAccount(c.accounts, args.account);
          if (!a) return toolError(accountError(c.accounts));
          row.account_id = a.id;
        }
      }
      if (has(args, "note")) row.note = text(args.note, 500);
      if (has(args, "paid_this_month")) row.paid_month = args.paid_this_month ? c.month : row.paid_month === c.month ? null : row.paid_month;
      const r = await saveSingle(db, who, "reminders", row);
      if (r.error) return r.error;
      return result({ [existing ? "updated" : "created"]: reminderOut(r.row, c.now, c.month, c.cats, c.accs) });
    },
  },
];
