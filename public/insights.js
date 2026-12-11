// Insights computed locally from the person's own movements (docs/design/fijos-y-categoria-automatica.md):
// a small decision model for categories and the detection of recurring expenses.
// The same algorithms live in ios/HarinaKit/Sources/HarinaKit/Insights.swift; both are checked
// against tests/fixtures/insights.json. Keep them in step.

const DAY = 86_400_000;

/** Same normalization as the server and the iPhone: case, accents and punctuation do not matter. */
export function merchantKey(name) {
  return (name ?? "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

// ---------- decision model for categories ----------

export const SUGGEST_AT = 0.4;
export const TARGET_PRECISION = 0.95;
export const MIN_CALIBRATION_CASES = 20;
const THRESHOLDS = [50, 55, 60, 65, 70, 75, 80, 85, 90, 95, 99].map((x) => x / 100);
const MERCHANT_WEIGHT = 3;

/** The state the model answers about: merchant, card, amount and currency. */
export function features(s) {
  const out = [];
  const m = merchantKey(s.merchant);
  if (m) {
    for (let i = 0; i < MERCHANT_WEIGHT; i++) out.push(`m:${m}`);
    for (const w of m.split(" ")) if (w.length >= 2 && !/^\d+$/.test(w)) out.push(`w:${w}`);
  }
  const c = merchantKey(s.card);
  if (c) out.push(`c:${c}`);
  if (s.currency && Number.isFinite(s.amount_minor) && s.amount_minor >= 0) {
    out.push(`a:${s.currency}:${Math.floor(Math.log2(s.amount_minor / 100 + 1))}`);
  }
  return out;
}

/** Labels the person set or corrected (never the model's own automatic answers). */
export function isLabel(tx, activeIds) {
  return !tx.deleted && tx.kind === "expense" && tx.category_id && activeIds.has(tx.category_id) && (tx.category_auto ?? 0) !== 1;
}

export function emptyModel() {
  return { docs: 0, classes: new Map(), vocab: new Set() };
}

export function learn(model, tx) {
  let c = model.classes.get(tx.category_id);
  if (!c) model.classes.set(tx.category_id, (c = { docs: 0, total: 0, counts: new Map() }));
  c.docs += 1;
  model.docs += 1;
  for (const f of features(tx)) {
    c.counts.set(f, (c.counts.get(f) ?? 0) + 1);
    c.total += 1;
    model.vocab.add(f);
  }
}

// Plain code-point order (not locale collation), so the Swift implementation sorts the same way.
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byDate = (a, b) => cmp(a.occurred_at, b.occurred_at) || cmp(a.id, b.id);

export function trainCategoryModel(txs, activeIds) {
  const model = emptyModel();
  for (const tx of txs.filter((t) => isLabel(t, activeIds)).sort(byDate)) learn(model, tx);
  return model;
}

/**
 * Probability per category, highest first, and a calibrated-style confidence in [0, 1]:
 * (p_max - 1/n) / (1 - 1/n), n = number of categories the model knows.
 */
export function predict(model, state) {
  const n = model.classes.size;
  const fsAll = features(state);
  const known = model.vocab.has(`m:${merchantKey(state.merchant)}`);
  // Some word of the merchant was seen before; without it the answer is only the prior.
  const merchantSignal = fsAll.some((f) => (f.startsWith("m:") || f.startsWith("w:")) && model.vocab.has(f));
  if (n === 0) return { ranked: [], confidence: 0, knownMerchant: known, merchantSignal };
  const V = model.vocab.size;
  const fs = fsAll.filter((f) => model.vocab.has(f));
  const scores = [];
  for (const [id, c] of model.classes) {
    let lp = Math.log(c.docs / model.docs);
    for (const f of fs) lp += Math.log(((c.counts.get(f) ?? 0) + 1) / (c.total + V));
    scores.push([id, lp]);
  }
  const max = Math.max(...scores.map(([, v]) => v));
  const exp = scores.map(([id, v]) => [id, Math.exp(v - max)]);
  const sum = exp.reduce((a, [, v]) => a + v, 0);
  const ranked = exp.map(([id, v]) => ({ id, p: v / sum })).sort((a, b) => b.p - a.p || cmp(a.id, b.id));
  const confidence = n < 2 ? 0 : Math.max(0, (ranked[0].p - 1 / n) / (1 - 1 / n));
  return { ranked, confidence, knownMerchant: known, merchantSignal };
}

/**
 * Replays the person's labels in date order, each predicted from the earlier ones, and picks the
 * lowest threshold whose predictions were right at least 95 times in 100 (over 20 or more cases).
 */
export function calibrate(txs, activeIds) {
  const labels = txs.filter((t) => isLabel(t, activeIds)).sort(byDate);
  const model = emptyModel();
  const cases = [];
  for (const tx of labels) {
    if (model.classes.size >= 2 && model.docs >= 10) {
      const r = predict(model, tx);
      cases.push({ confidence: r.confidence, correct: r.ranked[0].id === tx.category_id, known: r.knownMerchant });
    }
    learn(model, tx);
  }
  const accuracy = cases.length ? cases.filter((c) => c.correct).length / cases.length : null;
  const known = cases.filter((c) => c.known);
  for (const t of THRESHOLDS) {
    const above = known.filter((c) => c.confidence >= t);
    if (above.length < MIN_CALIBRATION_CASES) continue;
    const precision = above.filter((c) => c.correct).length / above.length;
    if (precision >= TARGET_PRECISION) {
      return { threshold: t, cases: cases.length, accuracy, precision, coverage: known.length ? above.length / known.length : 0 };
    }
  }
  return { threshold: null, cases: cases.length, accuracy, precision: null, coverage: 0 };
}

/** Confidence a shared category needs before it is assigned on its own: a mistake shows the movement to someone else. */
export const SHARED_ACT_AT = 0.9;

/**
 * Bands: act (assign automatically), suggest (highlight in review) or ask. `shared` holds the
 * categories that are shared with someone (docs/design/shared-by-category.md): acting on one of
 * them needs at least SHARED_ACT_AT.
 */
export function decide(model, calibration, state, shared = null) {
  const r = predict(model, state);
  const top = r.ranked[0];
  let band = "ask";
  const bar = calibration.threshold === null ? null : top && shared?.has(top.id) ? Math.max(calibration.threshold, SHARED_ACT_AT) : calibration.threshold;
  if (top && bar !== null && r.knownMerchant && r.confidence >= bar) band = "act";
  else if (top && r.merchantSignal && r.confidence >= SUGGEST_AT) band = "suggest";
  return { band, categoryId: top?.id ?? null, confidence: r.confidence, ranked: r.ranked };
}

/** How the automatic categories did in real use: kept versus corrected by the person. */
export function liveStats(txs) {
  const live = txs.filter((t) => !t.deleted);
  const auto = live.filter((t) => t.category_auto === 1).length;
  const corrected = live.filter((t) => t.category_auto === 2).length;
  return { auto, corrected, precision: auto + corrected ? auto / (auto + corrected) : null };
}

// ---------- recurring expenses ----------

export const CADENCES = {
  weekly: { min: 5, max: 9, grace: 2, perMonth: 52 / 12 },
  monthly: { min: 25, max: 35, grace: 5, perMonth: 1 },
  yearly: { min: 350, max: 380, grace: 15, perMonth: 1 / 12 },
};

function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const same = (a, b) => Math.abs(a - b) / Math.min(a, b) <= 0.02;

/**
 * A fixed price that changed in one of the last two charges, for example 6.99 → 7.99.
 * Bills that vary every month (electricity) never qualify: the price before the change must be stable.
 */
export function priceChange(amounts) {
  const n = amounts.length;
  let i = n - 1;
  while (i > 0 && same(amounts[i], amounts[i - 1])) i--;
  if (i === 0 || i < n - 2) return null;
  const before = amounts.slice(0, i);
  const after = amounts.slice(i);
  const stable = (xs) => xs.every((x) => same(x, xs[0]));
  return stable(before) && stable(after) ? { from: before[before.length - 1], to: after[after.length - 1] } : null;
}

/**
 * Expenses that repeat with the same merchant and currency, a regular cadence and a similar amount.
 * @returns list sorted by the next expected charge
 */
export function detectRecurring(txs, now = new Date()) {
  const groups = new Map();
  for (const t of txs) {
    if (t.deleted || t.kind !== "expense") continue;
    const k = merchantKey(t.merchant);
    if (!k) continue;
    const key = `${k}|${t.currency}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(t);
  }
  const out = [];
  for (const [key, list] of groups) {
    if (list.length < 2) continue;
    list.sort(byDate);
    const times = list.map((t) => Date.parse(t.occurred_at));
    const intervals = times.slice(1).map((t, i) => (t - times[i]) / DAY);
    const period = median(intervals);
    const cadence = Object.keys(CADENCES).find((c) => period >= CADENCES[c].min && period <= CADENCES[c].max);
    if (!cadence) continue;
    const { min, max, grace, perMonth } = CADENCES[cadence];
    const inWindow = intervals.filter((d) => d >= min && d <= max).length;
    if (inWindow / intervals.length < 0.75) continue;
    const amounts = list.map((t) => t.amount_minor);
    const lo = Math.min(...amounts);
    if (lo <= 0 || Math.max(...amounts) / lo > 1.35) continue;
    const last = list[list.length - 1];
    const lastTime = times[times.length - 1];
    const sinceLast = (now.getTime() - lastTime) / DAY;
    if (sinceLast > 2.5 * period) continue; // ended
    const next = lastTime + Math.round((period * DAY) / 60_000) * 60_000; // whole minutes
    const daysToNext = (next - now.getTime()) / DAY;
    const status = -daysToNext > grace ? "missed" : daysToNext <= 7 ? "soon" : "scheduled";
    out.push({
      key,
      merchant: last.merchant,
      currency: last.currency,
      amount: last.amount_minor,
      cadence,
      period: Math.round(period),
      count: list.length,
      confidence: list.length >= 3 ? "sure" : "likely",
      last: new Date(lastTime).toISOString(),
      next: new Date(next).toISOString(),
      daysToNext: Math.ceil(daysToNext),
      status,
      priceChange: priceChange(amounts),
      categoryId: last.category_id ?? null,
      monthly: Math.round(last.amount_minor * perMonth),
    });
  }
  return out.sort((a, b) => cmp(a.next, b.next) || cmp(a.key, b.key));
}

// ---------- the person's answer: fixed or not (docs/design/fixed-charge-confirmation.md) ----------

/** The synced id of the answer for a detected charge: same on the server, the web and the iPhone. */
export function fixedId(key) {
  const bar = key.lastIndexOf("|");
  const words = key.slice(0, bar).replace(/ /g, "-").slice(0, 60);
  return `${words}_${key.slice(bar + 1)}`;
}

/**
 * Detected charges with the person's answer: `choice` is "yes", "no" or null (not answered yet).
 * `choices` are fixed_choices rows; deleted ones do not count.
 */
export function withChoices(recurring, choices) {
  const by = new Map();
  for (const c of choices) if (!c.deleted) by.set(c.id, c.choice);
  return recurring.map((r) => ({ ...r, choice: by.get(fixedId(r.key)) ?? null }));
}

/**
 * Month-end estimate for one currency, from day 3 of the current month:
 * spent so far + fixed charges still due this month + daily variable spending times days left.
 */
export function projectMonth(txs, recurring, currency, now = new Date()) {
  const day = now.getDate();
  if (day < 3) return null;
  const start = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 1).getTime();
  const daysInMonth = Math.round((end - start) / DAY);
  const fixedKeys = new Set(recurring.filter((r) => r.currency === currency).map((r) => r.key));
  let spent = 0;
  let fixedSoFar = 0;
  for (const t of txs) {
    if (t.deleted || t.kind !== "expense" || t.currency !== currency) continue;
    const at = Date.parse(t.occurred_at);
    if (at < start || at > now.getTime()) continue;
    spent += t.amount_minor;
    if (fixedKeys.has(`${merchantKey(t.merchant)}|${currency}`)) fixedSoFar += t.amount_minor;
  }
  let fixedRemaining = 0;
  for (const r of recurring) {
    if (r.currency !== currency) continue;
    const next = Date.parse(r.next);
    if (next < now.getTime()) {
      // Late: still expected this month if it has not been charged since the month began.
      if (Date.parse(r.last) < start) fixedRemaining += r.amount;
      continue;
    }
    for (let d = next; d < end; d += r.period * DAY) fixedRemaining += r.amount;
  }
  const dailyVariable = (spent - fixedSoFar) / day;
  const projected = Math.round(spent + fixedRemaining + dailyVariable * (daysInMonth - day));
  return { spent, fixedRemaining, dailyVariable: Math.round(dailyVariable), projected };
}

// ---------- envelopes, savings pots and reminders (docs/design/budgets-reminders-savings.md) ----------

const pad2 = (n) => String(n).padStart(2, "0");
/** Local "YYYY-MM" of an ISO date or a Date. */
export function localMonth(d) {
  const x = d instanceof Date ? d : new Date(d);
  return `${x.getFullYear()}-${pad2(x.getMonth() + 1)}`;
}

/** Spending of a month in an envelope's categories and currency; level ok, warn (80 %) or over. */
export function budgetStatus(budget, txs, month) {
  const ids = new Set(typeof budget.category_ids === "string" ? JSON.parse(budget.category_ids) : budget.category_ids);
  let spent = 0;
  for (const t of txs) {
    if (t.deleted || t.kind !== "expense" || t.currency !== budget.currency || !ids.has(t.category_id)) continue;
    if (localMonth(t.occurred_at) === month) spent += t.amount_minor;
  }
  const ratio = budget.amount_minor > 0 ? spent / budget.amount_minor : 0;
  return { spent, left: budget.amount_minor - spent, ratio, level: ratio >= 1 ? "over" : ratio >= 0.8 ? "warn" : "ok" };
}

/** The accounts where a pot's money is, in order (docs/design/pot-accounts.md). */
export function potAccounts(pot) {
  const ids = Array.isArray(pot.account_ids) ? pot.account_ids : pot.account_ids ? JSON.parse(pot.account_ids) : [];
  return ids.length ? ids : pot.account_id ? [pot.account_id] : [];
}

/**
 * A pot's balance: savings minus withdrawals minus expenses paid from it. `byAccount` splits it by
 * the pot's accounts: each movement counts for its `pot_account_id`, or for the pot's only account
 * when it has one; the rest is `unassigned`.
 */
export function potBalance(pot, txs) {
  const accounts = potAccounts(pot);
  const byAccount = Object.fromEntries(accounts.map((id) => [id, 0]));
  let saved = 0;
  let out = 0;
  let unassigned = 0;
  for (const t of txs) {
    if (t.deleted || t.pot_id !== pot.id) continue;
    let sign = 0;
    if (t.kind === "saving") (saved += t.amount_minor), (sign = 1);
    else if (t.kind === "withdrawal" || t.kind === "expense") (out += t.amount_minor), (sign = -1);
    if (!sign) continue;
    // A movement for an account the pot no longer has stays unassigned until it is moved.
    const acc = t.pot_account_id ? (t.pot_account_id in byAccount ? t.pot_account_id : null) : accounts.length === 1 ? accounts[0] : null;
    if (acc) byAccount[acc] += sign * t.amount_minor;
    else unassigned += sign * t.amount_minor;
  }
  const balance = saved - out;
  const goal = pot.goal_minor ?? null;
  return { balance, saved, goal, progress: goal ? Math.max(0, Math.min(1, balance / goal)) : null, byAccount, unassigned };
}

/**
 * Next due date of a monthly reminder (day 31 is the month's last day) and its status: paid this
 * month (then the due date is next month's), late, today, soon (3 days) or upcoming.
 */
export function reminderStatus(reminder, now = new Date()) {
  const dueIn = (y, m) => new Date(y, m, Math.min(reminder.day_of_month, new Date(y, m + 1, 0).getDate()));
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const paid = reminder.paid_month === localMonth(today);
  const due = paid ? dueIn(today.getFullYear(), today.getMonth() + 1) : dueIn(today.getFullYear(), today.getMonth());
  const days = Math.round((due - today) / 86400000);
  const status = paid ? "paid" : days < 0 ? "late" : days === 0 ? "today" : days <= 3 ? "soon" : "upcoming";
  return { due: `${due.getFullYear()}-${pad2(due.getMonth() + 1)}-${pad2(due.getDate())}`, days, status };
}

// ---------- monthly plan, yearly expenses, card cycles and debts (docs/design/plan-accounts-debts.md) ----------

const idList = (v) => (Array.isArray(v) ? v : v ? JSON.parse(v) : []);
const parseBalances = (v) => (v && typeof v === "object" ? v : v ? JSON.parse(v) : {});
const shiftYm = (ym, n) => {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
};
const ymd = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
/** Day `day` of a month (0-based month), or its last day when the month is shorter. */
const clampDay = (y, m, day) => new Date(y, m, Math.min(day, new Date(y, m + 1, 0).getDate()));
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const daysBetween = (a, b) => Math.round((b - a) / 86400000);

/** Set-aside per month for yearly expenses: each amount divided by 12, per currency. */
export function yearlySetAside(items) {
  const out = {};
  for (const y of items) if (!y.deleted) out[y.currency] = (out[y.currency] ?? 0) + y.amount_minor;
  for (const c of Object.keys(out)) out[c] = Math.round(out[c] / 12);
  return out;
}

/**
 * A month's plan against what happened, per currency, and each line's actual (null for a line
 * without categories, which the person checks off by hand).
 */
export function planStatus(lines, yearly, txs, month, now = new Date(), extra = []) {
  // A month that already ended closes at what happened: income that did not come will not come,
  // and a line with categories ends at what it reached.
  const closed = month < localMonth(now);
  // `extra`: derived lines with their own actual, like «Aporte a Casa» (aporteLines below).
  const mine = [...lines.filter((l) => !l.deleted && l.month === month), ...extra.filter((l) => l.month === month)];
  const inMonth = txs.filter((t) => !t.deleted && (t.kind === "expense" || t.kind === "income") && localMonth(t.occurred_at) === month);
  const setAside = yearlySetAside(yearly);
  const currencies = new Set([...mine.map((l) => l.currency), ...inMonth.map((t) => t.currency), ...Object.keys(setAside)]);
  const actual = {};
  for (const l of mine) {
    const ids = new Set(idList(l.category_ids));
    actual[l.id] = l.derived ? l.actual
      : ids.size
      ? inMonth.filter((t) => t.kind === l.kind && t.currency === l.currency && ids.has(t.category_id)).reduce((a, t) => a + t.amount_minor, 0)
      : null;
  }
  const byCurrency = [...currencies].sort().map((currency) => {
    const ls = mine.filter((l) => l.currency === currency);
    const sum = (list) => list.reduce((a, x) => a + x.amount_minor, 0);
    const plannedIncome = sum(ls.filter((l) => l.kind === "income"));
    const plannedExpense = sum(ls.filter((l) => l.kind === "expense"));
    const aside = setAside[currency] ?? 0;
    const txc = inMonth.filter((t) => t.currency === currency);
    const actualIncome = sum(txc.filter((t) => t.kind === "income"));
    // What the person paid in a shared space left their pocket too (docs/adr/0009-money-across-spaces.md).
    const actualSpent = sum(txc.filter((t) => t.kind === "expense")) + ls.filter((l) => l.derived).reduce((a, l) => a + l.actual, 0);
    const covered = new Set(ls.filter((l) => l.kind === "expense").flatMap((l) => idList(l.category_ids)));
    const unplanned = sum(txc.filter((t) => t.kind === "expense" && !covered.has(t.category_id)));
    // The estimated close (docs/design/ux-journeys.md): every line ends at its plan, or at what it
    // already reached when that is more; a line without categories ends at its plan. Income is the
    // planned one, or what came in when that is more. The summary, the plan page and the MCP all
    // show this one number.
    const expectedIncome = closed ? actualIncome : Math.max(plannedIncome, actualIncome);
    const lineEnd = (l) => (closed ? actual[l.id] ?? l.amount_minor : Math.max(l.amount_minor, actual[l.id] ?? 0));
    const expectedExpense = sum(ls.filter((l) => l.kind === "expense").map((l) => ({ amount_minor: lineEnd(l) })));
    const estimatedClose = expectedIncome - expectedExpense - unplanned - aside;
    const hasPlan = ls.length > 0;
    const level = !hasPlan ? "none" : estimatedClose < 0 ? "over" : estimatedClose < plannedIncome - plannedExpense - aside ? "watch" : "ok";
    const byPriority = {};
    for (const l of ls.filter((x) => x.kind === "expense")) {
      const p = l.priority ?? 4;
      const b = (byPriority[p] ??= { planned: 0, done: 0, lines: 0 });
      b.planned += l.amount_minor;
      b.lines++;
      if (l.done) b.done++;
    }
    return {
      currency,
      plannedIncome,
      plannedExpense,
      setAside: aside,
      plannedClose: plannedIncome - plannedExpense - aside,
      actualIncome,
      actualSpent,
      actualClose: actualIncome - actualSpent,
      unplanned,
      expectedIncome,
      expectedExpense,
      estimatedClose,
      level,
      byPriority,
    };
  });
  // Plan lines are the envelopes (docs/design/ux-journeys.md): an expense line with categories
  // warns at 80 % and is over at 100 %, like an envelope.
  const lineStatus = {};
  for (const l of mine) {
    if (l.kind !== "expense" || actual[l.id] === null || actual[l.id] === undefined) continue;
    const spent = actual[l.id];
    const ratio = l.amount_minor > 0 ? spent / l.amount_minor : spent > 0 ? 1 : 0;
    lineStatus[l.id] = { spent, left: l.amount_minor - spent, ratio, level: ratio >= 1 ? "over" : ratio >= 0.8 ? "warn" : "ok" };
  }
  return { byCurrency, actual, lineStatus, closed };
}

/**
 * New rows for `month` with the lines of the month before, unchecked. With `actual` (planStatus of
 * the month before), an expense line that went over starts at what was really spent.
 */
export function copyPlan(lines, month, newId, actual = null) {
  const prev = shiftYm(month, -1);
  return lines
    .filter((l) => !l.deleted && l.month === prev)
    .map(({ seq: _s, updated_at: _u, ...l }) => {
      const amount = actual && l.kind === "expense" ? Math.max(l.amount_minor, actual[l.id] ?? 0) : l.amount_minor;
      return { ...l, amount_minor: amount, id: newId(), month, done: false, category_ids: idList(l.category_ids) };
    });
}

/**
 * Next due month of a yearly expense (its first day), days until then and status: this_month, paid
 * (the next one is already paid), late (its month was last month and it is not paid; after that it
 * rolls to next year), soon (60 days) or upcoming.
 */
export function yearlyStatus(item, now = new Date()) {
  const today = startOfDay(now);
  const y = today.getFullYear();
  const m = today.getMonth() + 1;
  const paidYear = item.paid_year ?? 0;
  const prevMonth = m === 1 ? 12 : m - 1;
  const prevYear = m === 1 ? y - 1 : y;
  let dueYear;
  let status;
  if (item.month_of_year === m) {
    dueYear = y;
    status = paidYear >= y ? "paid" : "this_month";
  } else if (item.month_of_year === prevMonth && paidYear < prevYear) {
    dueYear = prevYear;
    status = "late";
  } else {
    dueYear = item.month_of_year > m ? y : y + 1;
    if (paidYear >= dueYear) status = "paid";
  }
  const due = new Date(dueYear, item.month_of_year - 1, 1);
  const days = daysBetween(today, due);
  status ??= days <= 60 ? "soon" : "upcoming";
  return { due: ymd(due), days, status };
}

/**
 * A card's cycle: last and next cut-off, the due date of the open statement (the due day after the
 * last cut-off, or after the next one once that passed), spending since the last cut-off per
 * currency, what the cycle that just closed spent (`closed`), and the statement's balances when
 * they are from on or after the last cut-off.
 */
export function cardCycle(account, txs, now = new Date()) {
  const c = account.closing_day;
  const d = account.due_day;
  if (!c || !d) return null;
  const today = startOfDay(now);
  const thisClosing = clampDay(today.getFullYear(), today.getMonth(), c);
  const last = today >= thisClosing ? thisClosing : clampDay(today.getFullYear(), today.getMonth() - 1, c);
  const next = clampDay(last.getFullYear(), last.getMonth() + 1, c);
  const dueAfter = (closing) => (d > c ? clampDay(closing.getFullYear(), closing.getMonth(), d) : clampDay(closing.getFullYear(), closing.getMonth() + 1, d));
  let due = dueAfter(last);
  const open = due >= today;
  if (!open) due = dueAfter(next);
  const days = daysBetween(today, due);
  const prev = clampDay(last.getFullYear(), last.getMonth() - 1, c);
  const spent = {};
  const closed = {};
  for (const t of txs) {
    if (t.deleted || t.kind !== "expense" || t.account_id !== account.id) continue;
    const day = startOfDay(new Date(t.occurred_at));
    if (day > last && day <= today) spent[t.currency] = (spent[t.currency] ?? 0) + t.amount_minor;
    else if (day > prev && day <= last) closed[t.currency] = (closed[t.currency] ?? 0) + t.amount_minor;
  }
  const statement = open && account.balance_on && account.balance_on >= ymd(last) ? parseBalances(account.balances) : null;
  return {
    lastClosing: ymd(last),
    nextClosing: ymd(next),
    due: ymd(due),
    days,
    status: days === 0 ? "today" : days <= 3 ? "soon" : "upcoming",
    spent,
    closed,
    statement,
  };
}

export const MAX_LOAN_MONTHS = 600;

function amortize(balance, monthlyRate, payment, lump = 0) {
  let b = balance - lump;
  let months = 0;
  let interest = 0;
  while (b > 0) {
    if (months >= MAX_LOAN_MONTHS) return { never: true, months, interest };
    const i = Math.round(b * monthlyRate);
    if (payment <= i) return { never: true, months, interest };
    interest += i;
    b = b + i - payment;
    months++;
  }
  return { never: false, months, interest };
}

/**
 * A loan month by month: interest is balance times rate over 12, the payment (plus the planned
 * extra) goes against it. Returns months left, payoff month and interest left, with and without the
 * extra payment and a one-time payment, and what they save. Null without balance or payment.
 */
export function loanProjection(account, { extra = account.extra_minor ?? 0, lump = 0 } = {}, now = new Date()) {
  const cur = account.currency;
  const balance = cur ? parseBalances(account.balances)[cur] : undefined;
  if (!balance || balance <= 0 || !account.payment_minor) return null;
  const r = (account.rate_bp ?? 0) / 10000 / 12;
  const base = amortize(balance, r, account.payment_minor);
  const plan = amortize(balance, r, account.payment_minor + (extra || 0), lump || 0);
  const start = account.balance_on ? account.balance_on.slice(0, 7) : localMonth(now);
  return {
    balance,
    currency: cur,
    months: plan.never ? null : plan.months,
    payoff: plan.never ? null : shiftYm(start, plan.months),
    interest: plan.never ? null : plan.interest,
    never: plan.never,
    base: base.never ? null : { months: base.months, payoff: shiftYm(start, base.months), interest: base.interest },
    savedMonths: base.never || plan.never ? null : base.months - plan.months,
    savedInterest: base.never || plan.never ? null : base.interest - plan.interest,
  };
}

// ---------- money across spaces (docs/adr/0009-money-across-spaces.md) ----------

/**
 * The member who paid a movement of a shared space: the owner of the personal account it was
 * charged to or, with no account, whoever added it. Paid with the space's own account: nobody.
 */
export function paidBy(tx, members) {
  if (tx.account_space_id) return members.find((m) => m.personal === tx.account_space_id)?.id ?? null;
  if (tx.account_id) return null;
  return tx.created_by ?? null;
}

/** What one member put into a shared space in a month, per currency: expenses and savings they paid. */
export function paidIn(txs, members, memberId, month) {
  const out = {};
  for (const t of txs) {
    if (t.deleted || (t.kind !== "expense" && t.kind !== "saving") || localMonth(t.occurred_at) !== month) continue;
    if (paidBy(t, members) === memberId) out[t.currency] = (out[t.currency] ?? 0) + t.amount_minor;
  }
  return out;
}

/**
 * A member's contribution lines of a shared space (income lines with their member_id), with what
 * they really paid that month. The line's actual is the paid amount in its currency.
 */
export function contributions(lines, txs, members, month) {
  const own = lines.filter((l) => !l.deleted && l.month === month && l.kind === "income" && l.member_id);
  const paid = new Map();
  return own.map((l) => {
    if (!paid.has(l.member_id)) paid.set(l.member_id, paidIn(txs, members, l.member_id, month));
    return { line: l, member_id: l.member_id, paid: paid.get(l.member_id)[l.currency] ?? 0 };
  });
}

/**
 * The derived «Aporte a Casa» lines of a personal plan: one per shared space and currency where the
 * person has a contribution line. `spaces` are { id, kind, name, members, lines, txs }.
 */
export function aporteLines(spaces, meId, month) {
  const out = [];
  for (const sp of spaces) {
    if (sp.kind !== "shared") continue;
    const mine = sp.lines.filter((l) => !l.deleted && l.month === month && l.kind === "income" && l.member_id === meId);
    const paid = paidIn(sp.txs, sp.members, meId, month);
    for (const currency of [...new Set(mine.map((l) => l.currency))].sort()) {
      const of = mine.filter((l) => l.currency === currency);
      out.push({
        id: `aporte-${sp.id}-${currency}`,
        derived: true,
        space_id: sp.id,
        source_ids: of.map((l) => l.id),
        month,
        kind: "expense",
        name: sp.name,
        amount_minor: of.reduce((a, l) => a + l.amount_minor, 0),
        currency,
        priority: 1,
        category_ids: null,
        actual: paid[currency] ?? 0,
      });
    }
  }
  return out;
}

/** Movements charged to a space's accounts: its own, plus those of other spaces paid with them. */
export function chargedTo(spaceId, allTxs) {
  return allTxs.filter((t) => (t.space_id === spaceId && !t.account_space_id) || t.account_space_id === spaceId);
}

// ---------- where a movement lives (docs/design/shared-by-category.md) ----------

/** A category, account or pot across spaces: "<space>:<id>", as the model and the lists key them. */
export const uidOf = (spaceId, id) => (id ? `${spaceId}:${id}` : null);

/** The movements with their category keyed by space, so the same id in two spaces is two categories. */
export const keyedBySpace = (txs) => txs.map((t) => (t.category_id ? { ...t, category_id: uidOf(t.space_id, t.category_id) } : t));

/**
 * The space a movement lives in: the pot's, else a shared card's, else the category's, else the
 * card's, else where it already is (a new one: the personal space). Each value is a space id or
 * null; `isShared(id)` says whether a space is shared.
 */
export function movementSpace({ pot = null, account = null, category = null, current }, isShared) {
  if (pot) return pot;
  if (account && isShared(account)) return account;
  if (category) return category;
  return account ?? current;
}
