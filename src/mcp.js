// Remote MCP endpoint (docs/design/mcp.md): JSON-RPC over Streamable HTTP with JSON responses,
// no sessions. Serves clients on protocol 2026-07-28 (server/discover, version in _meta) and older
// clients that still open with initialize.
import { decide as decideCategory, detectRecurring, merchantKey, projectMonth, calibrate, trainCategoryModel } from "../public/insights.js";
import { parseAmount } from "../public/money.js";
import { formatMinor } from "./export.js";
import { lookup } from "./locales.js";
import { verifyAccessToken } from "./oauth.js";
import { spacesOf } from "./people.js";
import { DEFAULT_DAYS, IMPORT_KEY, importId, importKeys, LineError, maskCard, MAX_DAYS, MAX_LINES, normalizeLines, reconcile } from "./statements.js";
import { push, ValidationError } from "./sync.js";

export const MODERN_VERSIONS = ["2026-07-28"];
export const LEGACY_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const VERSION_KEY = "io.modelcontextprotocol/protocolVersion";
const SERVER_INFO = { name: "harina", version: "1.4.0" };
const LANG = "es";
const t = (key) => lookup(LANG, key);

class RpcError extends Error {
  constructor(code, message, data, status = 200) {
    super(message);
    this.code = code;
    this.data = data;
    this.status = status;
  }
}

// ---------- data helpers ----------

async function spacesFor(db, userId) {
  const s = await spacesOf(db, userId);
  return { spaces: s.ids, personal: s.personal, list: s.list, userId };
}

/** Rows of the connected person's spaces only (docs/adr/0006-people-and-spaces.md). */
async function loadData(db, who) {
  const w = `space_id IN (${who.spaces.map(() => "?").join(",")})`;
  const [transactions, categories, accounts] = await Promise.all([
    db.all(`SELECT * FROM transactions WHERE deleted = 0 AND ${w}`, who.spaces),
    db.all(`SELECT * FROM categories WHERE deleted = 0 AND ${w}`, who.spaces),
    db.all(`SELECT * FROM accounts WHERE deleted = 0 AND ${w}`, who.spaces),
  ]);
  return { transactions, categories, accounts };
}

const signed = (minor, currency) => `${minor < 0 ? "-" : ""}${formatMinor(Math.abs(minor), currency)}`;

const categoryName = (c) => (c ? c.name || lookup(LANG, `categories.default.${c.key}`) || c.key : null);

function dayIn(tz, iso) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}

function txOut(tx, cats, accounts) {
  const c = cats.get(tx.category_id);
  return {
    id: tx.id,
    date: tx.occurred_at,
    kind: tx.kind,
    amount: formatMinor(tx.amount_minor, tx.currency),
    currency: tx.currency,
    merchant: tx.merchant,
    category: categoryName(c),
    category_id: tx.category_id,
    category_set_automatically: tx.category_auto === 1,
    account: accounts.get(tx.account_id)?.name ?? null,
    card: tx.card ?? null,
    note: tx.note,
    source: tx.source,
    needs_review: Boolean(tx.needs_review) || (tx.kind === "expense" && !tx.category_id),
  };
}

function findCategory(categories, value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const byId = categories.find((c) => c.id === value);
  if (byId) return byId;
  const k = merchantKey(value);
  return categories.find((c) => merchantKey(categoryName(c)) === k) ?? null;
}

function findAccount(accounts, value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const byId = accounts.find((a) => a.id === value);
  if (byId) return byId;
  const k = merchantKey(value);
  return accounts.find((a) => merchantKey(a.name) === k) ?? accounts.find((a) => a.card && merchantKey(a.card) === k) ?? null;
}

/** The space a write goes to: its id or name, or the person's personal space. */
function findSpace(who, value) {
  if (value === undefined || value === null || value === "") return who.personal;
  const k = merchantKey(String(value));
  return who.list.find((s) => s.id === value || (s.name && merchantKey(s.name) === k))?.id ?? null;
}

const spaceOut = (s) => ({ id: s.id, name: s.name ?? null, kind: s.kind });

const balancesOf = (a) => (a.balances ? JSON.parse(a.balances) : {});

/** An account with its 2.3 fields (docs/design/plan-accounts-debts.md); amounts as decimal text. */
function accountOut(a) {
  const balances = Object.fromEntries(Object.entries(balancesOf(a)).map(([c, v]) => [c, formatMinor(v, c)]));
  const out = { id: a.id, name: a.name, card: a.card ?? null, space_id: a.space_id, kind: a.kind ?? null, owner: a.owner ?? null, note: a.note ?? null, balances, balance_on: a.balance_on ?? null };
  if (a.kind === "card") Object.assign(out, { closing_day: a.closing_day ?? null, due_day: a.due_day ?? null });
  if (a.kind === "loan") {
    Object.assign(out, {
      currency: a.currency ?? null,
      rate_percent: a.rate_bp === null || a.rate_bp === undefined ? null : a.rate_bp / 100,
      payment: a.payment_minor && a.currency ? formatMinor(a.payment_minor, a.currency) : null,
      extra_payment: a.extra_minor && a.currency ? formatMinor(a.extra_minor, a.currency) : null,
    });
  }
  return out;
}

/** A date (AAAA-MM-DD, kept at midday UTC so it stays the same day) or an ISO date and time. */
function parseWhen(value) {
  if (value === undefined || value === null || value === "") return new Date();
  const d = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00Z`) : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

const toolError = (message) => ({ content: [{ type: "text", text: message }], isError: true });

function result(data) {
  return { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data };
}

// ---------- tools ----------

const MAX_BATCH = 100;

const lineMessage = (e) => (e.index === null ? t(e.key) : `${t("mcp.errors.line")} ${e.index + 1}: ${t(e.key)}`);

/** Movements added before from a statement, live or deleted, by id. */
async function importedRows(db, spaces) {
  const rows = await db.all(`SELECT id, deleted FROM transactions WHERE id LIKE 'st-%' AND space_id IN (${spaces.map(() => "?").join(",")})`, spaces);
  return new Map(rows.map((r) => [r.id, r]));
}

/** Checks one movement to add and builds its row, or returns { error } for the person. */
function buildTransaction(args, { cfg, who, categories, accounts }) {
  const currency = args.currency ?? cfg.defaultCurrency;
  if (currency !== "CRC" && currency !== "USD") return { error: t("mcp.errors.currency") };
  const minor = parseAmount(String(args.amount ?? ""), currency);
  if (minor === null || minor <= 0) return { error: t("mcp.errors.amount") };
  let category = null;
  if (args.category) {
    category = findCategory(categories, args.category);
    if (!category) return { error: `${t("mcp.errors.category")} ${categories.map(categoryName).join(", ")}` };
  }
  let account = null;
  if (args.account) {
    account = findAccount(accounts, args.account);
    if (!account) return { error: `${t("mcp.errors.account")} ${accounts.map((a) => a.name).join(", ") || "-"}` };
  }
  const space = findSpace(who, args.space);
  if (!space) return { error: `${t("mcp.errors.space")} ${who.list.map((s) => s.name ?? s.id).join(", ")}` };
  const when = parseWhen(args.date);
  if (!when) return { error: t("mcp.errors.date") };
  const kind = args.kind ?? "expense";
  if (kind !== "expense" && kind !== "income") return { error: t("mcp.errors.invalid") };
  const text = (v, max) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
  const tx = {
    id: args.import_key ? importId(args.import_key) : crypto.randomUUID(),
    space_id: space,
    kind,
    amount_minor: minor,
    currency,
    category_id: category?.id ?? null,
    account_id: account?.id ?? null,
    merchant: text(args.merchant, 200),
    note: text(args.note, 1000),
    card: maskCard(args.card),
    source: "manual",
    occurred_at: when.toISOString(),
    updated_at: Date.now(),
  };
  return { tx, category };
}

const str = (key, extra = {}) => ({ type: "string", description: t(`mcp.params.${key}`), ...extra });

export const TOOLS = [
  {
    name: "get_month_summary",
    scope: "harina.read",
    inputSchema: { type: "object", properties: { month: str("month", { pattern: "^\\d{4}-\\d{2}$" }) }, additionalProperties: false },
    async run({ db, cfg, who }, args) {
      const { transactions, categories } = await loadData(db, who);
      const month = args.month ?? dayIn(cfg.timeZone, new Date().toISOString()).slice(0, 7);
      const cats = new Map(categories.map((c) => [c.id, c]));
      const inMonth = transactions.filter((tx) => dayIn(cfg.timeZone, tx.occurred_at).startsWith(month));
      const recurring = detectRecurring(transactions, new Date());
      const byCurrency = {};
      for (const tx of inMonth) {
        const cur = (byCurrency[tx.currency] ??= { spent: 0, income: 0, byCategory: {} });
        if (tx.kind === "income") cur.income += tx.amount_minor;
        else {
          cur.spent += tx.amount_minor;
          const name = categoryName(cats.get(tx.category_id)) ?? t("categories.uncategorized");
          cur.byCategory[name] = (cur.byCategory[name] ?? 0) + tx.amount_minor;
        }
      }
      const isCurrent = month === dayIn(cfg.timeZone, new Date().toISOString()).slice(0, 7);
      const currencies = Object.entries(byCurrency).map(([currency, v]) => {
        const projection = isCurrent ? projectMonth(transactions, recurring, currency, new Date()) : null;
        return {
          currency,
          spent: formatMinor(v.spent, currency),
          income: formatMinor(v.income, currency),
          balance: signed(v.income - v.spent, currency),
          by_category: Object.entries(v.byCategory)
            .sort((a, b) => b[1] - a[1])
            .map(([category, amount]) => ({ category, amount: formatMinor(amount, currency) })),
          projected_month_end_spending: projection ? formatMinor(projection.projected, currency) : null,
        };
      });
      const pending = transactions.filter((tx) => tx.needs_review || (tx.kind === "expense" && !tx.category_id)).length;
      return result({ month, currencies, movements: inMonth.length, to_review: pending });
    },
  },
  {
    name: "search_transactions",
    scope: "harina.read",
    inputSchema: {
      type: "object",
      properties: {
        query: str("query"),
        from: str("from", { pattern: "^\\d{4}-\\d{2}-\\d{2}$" }),
        to: str("to", { pattern: "^\\d{4}-\\d{2}-\\d{2}$" }),
        category: str("category"),
        kind: str("kind", { enum: ["expense", "income"] }),
        limit: { type: "integer", minimum: 1, maximum: 100, description: t("mcp.params.limit") },
      },
      additionalProperties: false,
    },
    async run({ db, cfg, who }, args) {
      const { transactions, categories, accounts } = await loadData(db, who);
      const cats = new Map(categories.map((c) => [c.id, c]));
      const accs = new Map(accounts.map((a) => [a.id, a]));
      const q = merchantKey(args.query);
      const cat = args.category ? findCategory(categories, args.category) : null;
      if (args.category && !cat) return toolError(`${t("mcp.errors.category")} ${categories.map(categoryName).join(", ")}`);
      const limit = Math.min(Math.max(Number(args.limit) || 30, 1), 100);
      const list = transactions
        .filter((tx) => {
          const day = dayIn(cfg.timeZone, tx.occurred_at);
          if (args.from && day < args.from) return false;
          if (args.to && day > args.to) return false;
          if (args.kind && tx.kind !== args.kind) return false;
          if (cat && tx.category_id !== cat.id) return false;
          if (q && !merchantKey(`${tx.merchant ?? ""} ${tx.note ?? ""} ${categoryName(cats.get(tx.category_id)) ?? ""}`).includes(q)) return false;
          return true;
        })
        .sort((a, b) => (a.occurred_at < b.occurred_at ? 1 : -1));
      return result({ total: list.length, transactions: list.slice(0, limit).map((tx) => txOut(tx, cats, accs)) });
    },
  },
  {
    name: "list_recurring",
    scope: "harina.read",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async run({ db, who }) {
      const { transactions, categories } = await loadData(db, who);
      const cats = new Map(categories.map((c) => [c.id, c]));
      const rec = detectRecurring(transactions, new Date()).map((r) => ({
        merchant: r.merchant,
        amount: formatMinor(r.amount, r.currency),
        currency: r.currency,
        cadence: r.cadence,
        next_charge: r.next,
        status: r.status,
        sure: r.confidence === "sure",
        monthly_equivalent: formatMinor(r.monthly, r.currency),
        price_change: r.priceChange ? { from: formatMinor(r.priceChange.from, r.currency), to: formatMinor(r.priceChange.to, r.currency) } : null,
        category: categoryName(cats.get(r.categoryId)),
      }));
      return result({ recurring: rec });
    },
  },
  {
    name: "list_to_review",
    scope: "harina.read",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async run({ db, who }) {
      const { transactions, categories, accounts } = await loadData(db, who);
      const cats = new Map(categories.map((c) => [c.id, c]));
      const accs = new Map(accounts.map((a) => [a.id, a]));
      const active = new Set(categories.map((c) => c.id));
      const model = trainCategoryModel(transactions, active);
      const cal = calibrate(transactions, active);
      const pending = transactions
        .filter((tx) => tx.needs_review || (tx.kind === "expense" && !tx.category_id))
        .sort((a, b) => (a.occurred_at < b.occurred_at ? 1 : -1))
        .map((tx) => {
          const d = decideCategory(model, cal, tx);
          return { ...txOut(tx, cats, accs), suggested_category: d.band === "ask" ? null : categoryName(cats.get(d.categoryId)) };
        });
      return result({ to_review: pending });
    },
  },
  {
    name: "list_categories",
    scope: "harina.read",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async run({ db, who }) {
      const { categories } = await loadData(db, who);
      return result({ categories: categories.map((c) => ({ id: c.id, name: categoryName(c), emoji: c.icon ?? null })) });
    },
  },
  {
    name: "list_accounts",
    scope: "harina.read",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async run({ db, who }) {
      const { accounts } = await loadData(db, who);
      return result({ accounts: accounts.map(accountOut), spaces: who.list.map(spaceOut) });
    },
  },
  {
    name: "reconcile_statement",
    scope: "harina.read",
    inputSchema: {
      type: "object",
      properties: {
        lines: {
          type: "array",
          minItems: 1,
          maxItems: MAX_LINES,
          description: t("mcp.params.lines"),
          items: {
            type: "object",
            properties: {
              date: str("line_date", { pattern: "^\\d{4}-\\d{2}-\\d{2}$" }),
              amount: str("line_amount"),
              currency: str("currency", { enum: ["CRC", "USD"] }),
              direction: str("line_direction", { enum: ["charge", "credit"] }),
              description: str("line_description"),
              card: str("line_card"),
              holder: str("line_holder"),
              reference: str("line_reference"),
            },
            required: ["date", "amount"],
            additionalProperties: false,
          },
        },
        days: { type: "integer", minimum: 0, maximum: MAX_DAYS, description: t("mcp.params.days") },
      },
      required: ["lines"],
      additionalProperties: false,
    },
    async run({ db, cfg, who }, args) {
      let lines;
      try {
        lines = normalizeLines(args.lines, cfg.defaultCurrency);
      } catch (e) {
        if (e instanceof LineError) return toolError(lineMessage(e));
        throw e;
      }
      const days = Number.isInteger(args.days) ? Math.min(Math.max(args.days, 0), MAX_DAYS) : DEFAULT_DAYS;
      const { transactions, categories, accounts } = await loadData(db, who);
      const cats = new Map(categories.map((c) => [c.id, c]));
      const accs = new Map(accounts.map((a) => [a.id, a]));
      const keys = await importKeys(lines);
      const txs = transactions.filter((tx) => tx.kind === "expense" || tx.kind === "income").map((tx) => ({ ...tx, day: dayIn(cfg.timeZone, tx.occurred_at) }));
      const imported = await importedRows(db, who.spaces);
      const { byLine, unexplained, period } = reconcile(lines, keys, txs, imported, days);

      const active = new Set(categories.map((c) => c.id));
      const model = trainCategoryModel(transactions, active);
      const cal = calibrate(transactions, active);
      const lineOut = (l, i) => ({
        line: l.index,
        import_key: keys[i],
        date: l.date,
        amount: formatMinor(l.minor, l.currency),
        currency: l.currency,
        kind: l.kind,
        description: l.description,
        card: l.card,
        holder: l.holder,
      });
      const out = { matched: [], possible: [], missing: [], deleted_before: [] };
      const summary = {};
      lines.forEach((l, i) => {
        const r = byLine.get(i);
        const sum = (summary[l.currency] ??= { lines: 0, matched: 0, possible: 0, missing: 0, missing_charges: 0, missing_credits: 0 });
        sum.lines++;
        if (r.status === "matched") {
          sum.matched++;
          out.matched.push({ line: l.index, transaction_id: r.tx.id, how: r.how });
        } else if (r.status === "possible") {
          sum.possible++;
          out.possible.push({ ...lineOut(l, i), transaction: txOut(r.tx, cats, accs) });
        } else if (r.status === "deleted") {
          out.deleted_before.push(lineOut(l, i));
        } else {
          sum.missing++;
          if (l.kind === "expense") sum.missing_charges += l.minor;
          else sum.missing_credits += l.minor;
          const d = l.kind === "expense" ? decideCategory(model, cal, { merchant: l.description, card: l.card, amount_minor: l.minor, currency: l.currency }) : { band: "ask" };
          out.missing.push({ ...lineOut(l, i), suggested_category: d.band === "ask" ? null : categoryName(cats.get(d.categoryId)) });
        }
      });
      const only = unexplained.sort((a, b) => (a.occurred_at < b.occurred_at ? -1 : 1));
      return result({
        period,
        days,
        summary: Object.entries(summary).map(([currency, s]) => ({
          currency,
          ...s,
          missing_charges: formatMinor(s.missing_charges, currency),
          missing_credits: formatMinor(s.missing_credits, currency),
        })),
        ...out,
        only_in_harina: only.slice(0, 100).map((tx) => txOut(tx, cats, accs)),
        only_in_harina_total: only.length,
      });
    },
  },
  {
    name: "add_transaction",
    scope: "harina.write",
    inputSchema: {
      type: "object",
      properties: {
        amount: str("amount"),
        currency: str("currency", { enum: ["CRC", "USD"] }),
        kind: str("kind", { enum: ["expense", "income"] }),
        merchant: str("merchant"),
        category: str("category"),
        date: str("date"),
        note: str("note"),
        account: str("account"),
        space: str("space"),
      },
      required: ["amount"],
      additionalProperties: false,
    },
    async run({ db, cfg, who }, args) {
      const { categories, accounts } = await loadData(db, who);
      const built = buildTransaction(args, { cfg, who, categories, accounts });
      if (built.error) return toolError(built.error);
      const { tx, category } = built;
      try {
        await push(db, { transactions: [tx] }, who);
      } catch (e) {
        if (e instanceof ValidationError) return toolError(`${t("mcp.errors.invalid")} ${e.detail ?? ""}`.trim());
        throw e;
      }
      return result({ added: { id: tx.id, amount: formatMinor(tx.amount_minor, tx.currency), currency: tx.currency, kind: tx.kind, category: categoryName(category), date: tx.occurred_at } });
    },
  },
  {
    name: "add_transactions",
    scope: "harina.write",
    inputSchema: {
      type: "object",
      properties: {
        transactions: {
          type: "array",
          minItems: 1,
          maxItems: MAX_BATCH,
          description: t("mcp.params.transactions"),
          items: {
            type: "object",
            properties: {
              amount: str("amount"),
              currency: str("currency", { enum: ["CRC", "USD"] }),
              kind: str("kind", { enum: ["expense", "income"] }),
              merchant: str("merchant"),
              category: str("category"),
              date: str("date"),
              note: str("note"),
              account: str("account"),
              card: str("line_card"),
              import_key: str("import_key", { pattern: "^[a-f0-9]{40}$" }),
            },
            required: ["amount", "date"],
            additionalProperties: false,
          },
        },
        space: str("space"),
      },
      required: ["transactions"],
      additionalProperties: false,
    },
    async run({ db, cfg, who }, args) {
      const list = args.transactions;
      if (!Array.isArray(list) || !list.length) return toolError(t("mcp.errors.lines"));
      if (list.length > MAX_BATCH) return toolError(t("mcp.errors.tooManyTransactions"));
      const space = findSpace(who, args.space);
      if (!space) return toolError(`${t("mcp.errors.space")} ${who.list.map((s) => s.name ?? s.id).join(", ")}`);
      const { categories, accounts } = await loadData(db, who);
      const imported = await importedRows(db, [space]);
      const added = [];
      const skipped = [];
      const errors = [];
      const rows = [];
      const keysInCall = new Set();
      list.forEach((item, index) => {
        if (!item || typeof item !== "object") return errors.push({ index, error: t("mcp.errors.invalid") });
        if (!item.date) return errors.push({ index, error: t("mcp.errors.date") });
        if (item.import_key !== undefined && (typeof item.import_key !== "string" || !IMPORT_KEY.test(item.import_key))) {
          return errors.push({ index, error: t("mcp.errors.importKey") });
        }
        if (item.import_key) {
          const prior = imported.get(importId(item.import_key));
          if (prior) return skipped.push({ index, id: prior.id, reason: prior.deleted ? "deleted_in_harina" : "already_added" });
          if (keysInCall.has(item.import_key)) return skipped.push({ index, id: importId(item.import_key), reason: "repeated_in_call" });
          keysInCall.add(item.import_key);
        }
        const built = buildTransaction({ ...item, space }, { cfg, who, categories, accounts });
        if (built.error) return errors.push({ index, error: built.error });
        rows.push({ index, ...built });
      });
      if (rows.length) {
        const res = await push(db, { transactions: rows.map((r) => r.tx) }, who, Date.now(), { partial: true });
        const refused = new Map(res.rejected.map((r) => [r.id, r]));
        for (const r of rows) {
          const bad = refused.get(r.tx.id);
          if (bad) errors.push({ index: r.index, error: `${t("mcp.errors.invalid")} ${bad.field ?? bad.error}` });
          else {
            added.push({
              index: r.index,
              id: r.tx.id,
              date: r.tx.occurred_at,
              amount: formatMinor(r.tx.amount_minor, r.tx.currency),
              currency: r.tx.currency,
              kind: r.tx.kind,
              merchant: r.tx.merchant,
              category: categoryName(r.category),
            });
          }
        }
      }
      errors.sort((a, b) => a.index - b.index);
      return result({ added, skipped, errors });
    },
  },
  {
    // The only edit to an account: its balance from a statement. Movements' amounts still cannot change.
    name: "set_account_balance",
    scope: "harina.write",
    inputSchema: {
      type: "object",
      properties: { account: str("account"), balance_crc: str("balance_crc"), balance_usd: str("balance_usd"), date: str("balance_date") },
      required: ["account", "date"],
      additionalProperties: false,
    },
    async run({ db, who }, args) {
      const { accounts } = await loadData(db, who);
      const account = findAccount(accounts, args.account);
      if (!account) return toolError(`${t("mcp.errors.account")} ${accounts.map((a) => a.name).join(", ")}`);
      if (typeof args.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(args.date) || Number.isNaN(new Date(`${args.date}T12:00:00Z`).getTime())) {
        return toolError(t("mcp.errors.date"));
      }
      const balances = balancesOf(account);
      let given = 0;
      for (const [key, currency] of [["balance_crc", "CRC"], ["balance_usd", "USD"]]) {
        if (args[key] === undefined || args[key] === null || args[key] === "") continue;
        const text = String(args[key]).trim();
        const minor = /^0+([.,]0+)?$/.test(text) ? 0 : parseAmount(text, currency);
        if (minor === null || minor === undefined) return toolError(t("mcp.errors.amount"));
        given++;
        if (minor) balances[currency] = minor;
        else delete balances[currency];
      }
      if (!given) return toolError(t("mcp.errors.balance"));
      const { seq: _seq, ...row } = account;
      // Only these two fields change; the other 2.3 fields are left out and the server keeps them.
      const change = { id: row.id, space_id: row.space_id, name: row.name, card: row.card, balances, balance_on: args.date, deleted: false, updated_at: Math.max(Date.now(), row.updated_at + 1) };
      try {
        await push(db, { accounts: [change] }, who);
      } catch (e) {
        if (e instanceof ValidationError) return toolError(`${t("mcp.errors.invalid")} ${e.detail ?? ""}`.trim());
        throw e;
      }
      const saved = await db.first("SELECT * FROM accounts WHERE space_id = ? AND id = ?", [row.space_id, row.id]);
      return result({ updated: accountOut(saved) });
    },
  },
  {
    name: "categorize_transaction",
    scope: "harina.write",
    inputSchema: {
      type: "object",
      properties: { transaction_id: str("transaction_id"), category: str("category") },
      required: ["transaction_id", "category"],
      additionalProperties: false,
    },
    async run({ db, who }, args) {
      const { categories } = await loadData(db, who);
      const category = findCategory(categories, args.category);
      if (!category) return toolError(`${t("mcp.errors.category")} ${categories.map(categoryName).join(", ")}`);
      const tx = await db.first(
        `SELECT * FROM transactions WHERE id = ? AND deleted = 0 AND space_id IN (${who.spaces.map(() => "?").join(",")})`,
        [String(args.transaction_id ?? ""), ...who.spaces],
      );
      if (!tx) return toolError(t("mcp.errors.notFound"));
      // A person (through their assistant) changing an automatic category is a correction.
      const auto = tx.category_auto === 1 ? (tx.category_id === category.id ? 1 : 2) : tx.category_auto;
      const { seq: _seq, created_by: _by, ...row } = tx;
      await push(db, { transactions: [{ ...row, category_id: category.id, category_auto: auto, needs_review: Boolean(row.needs_review), deleted: false, updated_at: Math.max(Date.now(), tx.updated_at + 1) }] }, who);
      return result({ categorized: { id: tx.id, category: categoryName(category) } });
    },
  },
];

function toolList(scopes) {
  return TOOLS.filter((tool) => scopes.includes(tool.scope)).map((tool) => ({
    name: tool.name,
    title: t(`mcp.tools.${tool.name}.title`),
    description: t(`mcp.tools.${tool.name}.description`),
    inputSchema: tool.inputSchema,
    annotations: { readOnlyHint: tool.scope === "harina.read", destructiveHint: false, idempotentHint: tool.scope === "harina.read", openWorldHint: false },
  }));
}

// ---------- HTTP ----------

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers } });
}

// Clients must request exactly the scopes in this challenge (MCP authorization spec), so both are
// offered here; the consent page keeps writing optional and unchecked.
function challenge(cfg, extra = "") {
  const metadata = `${cfg.origin}/.well-known/oauth-protected-resource/mcp`;
  return `Bearer resource_metadata="${metadata}", scope="harina.read harina.write"${extra}`;
}

/** Handles /mcp. Returns a Response. */
export async function handleMcp(req, { db, cfg }) {
  if (req.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
  const origin = req.headers.get("Origin");
  if (origin && origin !== cfg.origin && !cfg.mcpOrigins.includes(origin)) return json({ error: "bad_origin" }, 403);

  const bearer = (req.headers.get("Authorization") ?? "").match(/^Bearer\s+(.+)$/i)?.[1];
  const grant = await verifyAccessToken(db, cfg, bearer);
  if (!grant) {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Unauthorized" } }, 401, { "WWW-Authenticate": challenge(cfg) });
  }

  let msg;
  try {
    msg = JSON.parse(await req.text());
  } catch {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  }
  if (Array.isArray(msg) || !msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return json({ jsonrpc: "2.0", id: msg?.id ?? null, error: { code: -32600, message: "Invalid Request" } }, 400);
  }
  // Notifications (no id) are accepted and need no answer.
  if (msg.id === undefined || msg.id === null) return new Response(null, { status: 202 });

  const id = msg.id;
  const reply = (r) => json({ jsonrpc: "2.0", id, result: r });
  const fail = (e) => json({ jsonrpc: "2.0", id, error: { code: e.code, message: e.message, ...(e.data ? { data: e.data } : {}) } }, e.status);

  try {
    const params = msg.params ?? {};
    const metaVersion = params._meta?.[VERSION_KEY];
    const headerVersion = req.headers.get("MCP-Protocol-Version");

    if (msg.method === "initialize") {
      // Legacy handshake (2025 revisions): answer with the requested version when we know it.
      const asked = params.protocolVersion;
      const version = LEGACY_VERSIONS.includes(asked) ? asked : LEGACY_VERSIONS[0];
      return reply({ protocolVersion: version, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO, instructions: t("mcp.instructions") });
    }

    const modern = Boolean(metaVersion) || MODERN_VERSIONS.includes(headerVersion);
    if (modern) {
      if (headerVersion && metaVersion && headerVersion !== metaVersion) throw new RpcError(-32020, "Header mismatch: MCP-Protocol-Version does not match _meta", null, 400);
      const version = metaVersion ?? headerVersion;
      if (!MODERN_VERSIONS.includes(version)) {
        throw new RpcError(-32022, "Unsupported protocol version", { supported: [...MODERN_VERSIONS, ...LEGACY_VERSIONS], requested: version }, 400);
      }
      const hMethod = req.headers.get("Mcp-Method");
      if (hMethod && hMethod !== msg.method) throw new RpcError(-32020, `Header mismatch: Mcp-Method header value '${hMethod}' does not match body value '${msg.method}'`, null, 400);
      const hName = req.headers.get("Mcp-Name");
      if (hName && msg.method === "tools/call" && hName !== params.name) {
        throw new RpcError(-32020, `Header mismatch: Mcp-Name header value '${hName}' does not match body value '${params.name}'`, null, 400);
      }
    } else if (headerVersion && !LEGACY_VERSIONS.includes(headerVersion)) {
      throw new RpcError(-32022, "Unsupported protocol version", { supported: [...MODERN_VERSIONS, ...LEGACY_VERSIONS], requested: headerVersion }, 400);
    }
    const complete = modern ? { resultType: "complete" } : {};

    switch (msg.method) {
      case "server/discover":
        return reply({
          ...complete,
          resultType: "complete",
          supportedVersions: [...MODERN_VERSIONS, ...LEGACY_VERSIONS],
          capabilities: { tools: {} },
          instructions: t("mcp.instructions"),
          _meta: { "io.modelcontextprotocol/serverInfo": SERVER_INFO },
        });
      case "ping":
        return reply({ ...complete });
      case "tools/list":
        return reply({ ...complete, tools: toolList(grant.scopes) });
      case "tools/call": {
        const tool = TOOLS.find((x) => x.name === params.name);
        if (!tool) throw new RpcError(-32602, `Unknown tool: ${params.name}`);
        if (!grant.scopes.includes(tool.scope)) {
          return json({ jsonrpc: "2.0", id, error: { code: -32001, message: "Insufficient scope" } }, 403, {
            "WWW-Authenticate": `Bearer error="insufficient_scope", scope="harina.read harina.write", resource_metadata="${cfg.origin}/.well-known/oauth-protected-resource/mcp", error_description="write permission required"`,
          });
        }
        const args = params.arguments && typeof params.arguments === "object" ? params.arguments : {};
        return reply({ ...complete, ...(await tool.run({ db, cfg, who: await spacesFor(db, grant.userId) }, args)) });
      }
      default:
        throw new RpcError(-32601, `Method not found: ${msg.method}`);
    }
  } catch (e) {
    if (e instanceof RpcError) return fail(e);
    console.error(e);
    return fail(new RpcError(-32603, "Internal error"));
  }
}
