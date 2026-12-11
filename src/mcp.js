// Remote MCP endpoint (docs/design/mcp.md): JSON-RPC over Streamable HTTP with JSON responses,
// no sessions. Serves clients on protocol 2026-07-28 (server/discover, version in _meta) and older
// clients that still open with initialize.
import { decide as decideCategory, detectRecurring, fixedId, merchantKey, projectMonth, calibrate, trainCategoryModel, withChoices } from "../public/insights.js";
import { formatMinor } from "./export.js";
import {
  accountError, accountName, accountOut, balancesOf, categoryError, categoryName, dayIn, editable, findAccount, findCategory, findRow, findSpace, loadData, localNow, localTxs, MAX_BATCH,
  newRow, parseWhen, result, saveOne, signed, spaceError, spaceOut, spacesFor, str, t, toolError, txOut, categoryLabel, findCategoryIn, placeOf, sharedIn,
} from "./mcp-common.js";
import { accountDetail, MONEY_READ_TOOLS, MONEY_WRITE_TOOLS } from "./mcp-money.js";
import { categoryOut, checkPot, editRows, KINDS, RECORD_WRITE_TOOLS, setPotAccount } from "./mcp-records.js";
import { verifyAccessToken } from "./oauth.js";
import { DEFAULT_DAYS, IMPORT_KEY, importId, importKeys, LineError, maskCard, MAX_DAYS, MAX_LINES, normalizeLines, reconcile } from "./statements.js";
import { push, ValidationError } from "./sync.js";
import { parseAmount } from "../public/money.js";

export const MODERN_VERSIONS = ["2026-07-28"];
export const LEGACY_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const VERSION_KEY = "io.modelcontextprotocol/protocolVersion";
const SERVER_INFO = { name: "harina", version: "1.10.0" };

class RpcError extends Error {
  constructor(code, message, data, status = 200) {
    super(message);
    this.code = code;
    this.data = data;
    this.status = status;
  }
}

// ---------- tools ----------

const lineMessage = (e) => (e.index === null ? t(e.key) : `${t("mcp.errors.line")} ${e.index + 1}: ${t(e.key)}`);

/** Movements added before from a statement, live or deleted, by id. */
async function importedRows(db, spaces) {
  const rows = await db.all(`SELECT id, deleted FROM transactions WHERE id LIKE 'st-%' AND space_id IN (${spaces.map(() => "?").join(",")})`, spaces);
  return new Map(rows.map((r) => [r.id, r]));
}

/** Checks one movement to add and builds its row, or returns { error } for the person. */
function buildTransaction(args, { cfg, who, allCategories, accounts, pots }) {
  const kind = args.kind ?? "expense";
  if (!KINDS.includes(kind)) return { error: t("mcp.errors.kind") };
  // A saving or a withdrawal goes to a pot, in the pot's space and currency, as the app does.
  let pot = null;
  if (args.pot) {
    const named = args.space ? findSpace(who, args.space) : null;
    pot = findRow(named ? pots.filter((p) => p.space_id === named) : pots, args.pot, named ?? who.personal);
    if (!pot) return { error: pots.length ? `${t("mcp.errors.pot")} ${pots.map((p) => p.name).join(", ")}` : t("mcp.errors.noPots") };
  }
  const currency = args.currency ?? (pot && kind !== "income" ? pot.currency : cfg.defaultCurrency);
  if (currency !== "CRC" && currency !== "USD") return { error: t("mcp.errors.currency") };
  const minor = parseAmount(String(args.amount ?? ""), currency);
  if (minor === null || minor <= 0) return { error: t("mcp.errors.amount") };
  // docs/design/shared-by-category.md: a named space is where it goes; otherwise its pot, shared
  // card or category decides, and the category must be one of that space.
  const named = args.space ? findSpace(who, args.space) : null;
  if (args.space && !named) return { error: spaceError(who) };
  let category = null;
  if (args.category) {
    const pool = named ? allCategories.filter((c) => c.space_id === named) : allCategories;
    category = findCategoryIn(pool, args.category, who);
    if (!category) return { error: categoryError(pool, who) };
  }
  let account = null;
  if (args.account) {
    account = findAccount(accounts, args.account);
    if (!account) return { error: accountError(accounts) };
  }
  const space = named ?? placeOf(who, { pot, account, category });
  if (category && category.space_id !== space) {
    const here = allCategories.filter((c) => c.space_id === space);
    category = findCategory(here, categoryName(category));
    if (!category) return { error: `${t("mcp.errors.categoryFixed")} ${here.map(categoryName).join(", ")}` };
  }
  const when = parseWhen(args.date);
  if (!when) return { error: t("mcp.errors.date") };
  const text = (v, max) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
  const moving = kind === "saving" || kind === "withdrawal";
  const tx = {
    id: args.import_key ? importId(args.import_key) : crypto.randomUUID(),
    space_id: space,
    kind,
    amount_minor: minor,
    currency,
    category_id: category?.id ?? null,
    account_id: account?.id ?? null,
    // docs/adr/0009-money-across-spaces.md: a shared movement paid with the person's own account.
    account_space_id: account && account.space_id !== space ? account.space_id : null,
    pot_id: pot?.id ?? null,
    merchant: text(args.merchant, 200) ?? (moving ? pot?.name ?? null : null),
    note: text(args.note, 1000),
    card: maskCard(args.card),
    source: "manual",
    occurred_at: when.toISOString(),
    updated_at: Date.now(),
  };
  const potCheck = checkPot(tx, pot);
  if (potCheck.error) return potCheck;
  const where = setPotAccount(tx, pot, args.pot_account, accounts);
  if (where.error) return where;
  if (moving) tx.category_id = null;
  return { tx, category: moving ? null : category, pot };
}


const BASE_TOOLS = [
  {
    name: "get_month_summary",
    scope: "harina.read",
    inputSchema: { type: "object", properties: { month: str("month", { pattern: "^\\d{4}-\\d{2}$" }) }, additionalProperties: false },
    async run({ db, cfg, who }, args) {
      const { transactions, categories, fixed_choices: choices } = await loadData(db, who, ["fixed_choices"]);
      const month = args.month ?? dayIn(cfg.timeZone, new Date().toISOString()).slice(0, 7);
      const cats = new Map(categories.map((c) => [c.id, c]));
      const inMonth = transactions.filter((tx) => dayIn(cfg.timeZone, tx.occurred_at).startsWith(month));
      // Charges the person said are not fixed stay out of the estimate (docs/design/fixed-charge-confirmation.md).
      const recurring = recurringWithChoices(transactions, choices).filter((r) => r.choice !== "no");
      const byCurrency = {};
      for (const tx of inMonth) {
        const cur = (byCurrency[tx.currency] ??= { spent: 0, income: 0, saved: 0, withdrawn: 0, fromSavings: 0, byCategory: {} });
        if (tx.kind === "income") cur.income += tx.amount_minor;
        else if (tx.kind === "saving") cur.saved += tx.amount_minor;
        else if (tx.kind === "withdrawal") cur.withdrawn += tx.amount_minor;
        else {
          if (tx.pot_id) cur.fromSavings += tx.amount_minor;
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
          // Moving money into or out of a savings pot is not spending; an expense paid from one is.
          moved_to_savings: formatMinor(v.saved, currency),
          taken_from_savings: formatMinor(v.withdrawn, currency),
          spent_from_savings: formatMinor(v.fromSavings, currency),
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
        kind: str("kind_any", { enum: KINDS }),
        account: str("account"),
        pot: str("pot_filter"),
        limit: { type: "integer", minimum: 1, maximum: 100, description: t("mcp.params.limit") },
      },
      additionalProperties: false,
    },
    async run({ db, cfg, who }, args) {
      const { transactions, categories, allCategories, accounts, pots } = await loadData(db, who, ["pots"]);
      const cats = new Map(categories.map((c) => [c.id, c]));
      const accs = new Map(accounts.map((a) => [a.id, a]));
      const potMap = new Map(pots.map((p) => [p.id, p]));
      const q = merchantKey(args.query);
      const cat = args.category ? findCategoryIn(allCategories, args.category, who) : null;
      if (args.category && !cat) return toolError(categoryError(allCategories, who));
      // «Súper» finds the personal and the shared «Súper»; «Súper (compartida)» only the shared one.
      const sameName = (c) => (String(args.category).trim().endsWith(t("categories.sharedSuffix")) ? c === cat : merchantKey(categoryName(c)) === merchantKey(categoryName(cat)));
      const catKeys = cat ? new Set(allCategories.filter(sameName).map((c) => `${c.space_id}:${c.id}`)) : null;
      const acc = args.account ? findAccount(accounts, args.account) : null;
      if (args.account && !acc) return toolError(accountError(accounts));
      const pot = args.pot ? findRow(pots, args.pot, who.personal) : null;
      if (args.pot && !pot) return toolError(pots.length ? `${t("mcp.errors.pot")} ${pots.map((p) => p.name).join(", ")}` : t("mcp.errors.noPots"));
      const limit = Math.min(Math.max(Number(args.limit) || 30, 1), 100);
      const list = transactions
        .filter((tx) => {
          const day = dayIn(cfg.timeZone, tx.occurred_at);
          if (args.from && day < args.from) return false;
          if (args.to && day > args.to) return false;
          if (args.kind && tx.kind !== args.kind) return false;
          if (catKeys && !catKeys.has(`${tx.space_id}:${tx.category_id}`)) return false;
          if (acc && tx.account_id !== acc.id) return false;
          if (pot && tx.pot_id !== pot.id) return false;
          if (q && !merchantKey(`${tx.merchant ?? ""} ${tx.note ?? ""} ${categoryName(cats.get(tx.category_id)) ?? ""}`).includes(q)) return false;
          return true;
        })
        .sort((a, b) => (a.occurred_at < b.occurred_at ? 1 : -1));
      return result({ total: list.length, transactions: list.slice(0, limit).map((tx) => txOut(tx, cats, accs, potMap)) });
    },
  },
  {
    name: "list_recurring",
    scope: "harina.read",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async run({ db, who }) {
      const { transactions, categories, fixed_choices: choices } = await loadData(db, who, ["fixed_choices"]);
      const cats = new Map(categories.map((c) => [c.id, c]));
      const rec = recurringWithChoices(transactions, choices).map((r) => ({
        merchant: r.merchant,
        fixed: r.choice === null ? null : r.choice === "yes",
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
      return result({ recurring: rec, pending_count: rec.filter((r) => r.fixed === null).length });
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
      const { allCategories } = await loadData(db, who);
      const shared = sharedIn(who);
      return result({ categories: allCategories.map((c) => ({ ...categoryOut(c), name: categoryLabel(c, who), shared: shared(c.space_id) })) });
    },
  },
  {
    name: "list_accounts",
    scope: "harina.read",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async run({ db, cfg, who }) {
      const { accounts, transactions } = await loadData(db, who);
      const now = localNow(cfg.timeZone);
      const txs = localTxs(transactions, cfg.timeZone);
      return result({ accounts: accounts.map((a) => accountDetail(a, txs, now)), spaces: who.list.map(spaceOut) });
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
        kind: str("kind_any", { enum: KINDS }),
        merchant: str("merchant"),
        category: str("category"),
        date: str("date"),
        note: str("note"),
        account: str("account"),
        pot: str("pot"),
        pot_account: str("movement_pot_account"),
        space: str("space"),
      },
      required: ["amount"],
      additionalProperties: false,
    },
    async run({ db, cfg, who }, args) {
      const { allCategories, accounts, pots } = await loadData(db, who, ["pots"]);
      const built = buildTransaction(args, { cfg, who, allCategories, accounts, pots });
      if (built.error) return toolError(built.error);
      const { tx, category, pot } = built;
      try {
        await push(db, { transactions: [tx] }, who);
      } catch (e) {
        if (e instanceof ValidationError) return toolError(`${t("mcp.errors.invalid")} ${e.detail ?? ""}`.trim());
        throw e;
      }
      return result({ added: { id: tx.id, amount: formatMinor(tx.amount_minor, tx.currency), currency: tx.currency, kind: tx.kind, category: categoryName(category), pot: pot?.name ?? null, pot_account: accountName(accounts, tx.pot_account_id), date: tx.occurred_at } });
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
              kind: str("kind_any", { enum: KINDS }),
              merchant: str("merchant"),
              category: str("category"),
              date: str("date"),
              note: str("note"),
              account: str("account"),
              pot: str("pot"),
              pot_account: str("movement_pot_account"),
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
      // Without a named space each movement goes where its pot, card or category says.
      const space = args.space ? findSpace(who, args.space) : null;
      if (args.space && !space) return toolError(spaceError(who));
      const { allCategories, accounts, pots } = await loadData(db, who, ["pots"]);
      const imported = await importedRows(db, space ? [space] : who.spaces);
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
        const built = buildTransaction({ ...item, space: args.space }, { cfg, who, allCategories, accounts, pots });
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
              pot: r.pot?.name ?? null,
              pot_account: accountName(accounts, r.tx.pot_account_id),
            });
          }
        }
      }
      errors.sort((a, b) => a.index - b.index);
      return result({ added, skipped, errors });
    },
  },
  {
    // An account's balance from a statement; the rest of the account is edited with save_account.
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
      if (!account) return toolError(accountError(accounts));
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
      // The same edit as update_transactions: a shared category moves it (docs/design/shared-by-category.md).
      const data = await loadData(db, who, ["pots"]);
      const c = { ...data, byId: new Map(data.transactions.map((x) => [x.id, x])), allAccounts: data.accounts };
      const tx = c.byId.get(String(args.transaction_id ?? ""));
      if (!tx) return toolError(t("mcp.errors.notFound"));
      if (!findCategoryIn(data.allCategories, args.category, who, tx.space_id)) return toolError(categoryError(data.allCategories, who));
      const edit = editRows({ id: tx.id, category: args.category }, c, who);
      if (edit.error) return toolError(edit.error);
      await push(db, { transactions: edit.rows.map((r) => ({ ...r, updated_at: Math.max(Date.now(), tx.updated_at + 1) })) }, who);
      const category = data.allCategories.find((x) => x.space_id === edit.row.space_id && x.id === edit.row.category_id);
      return result({ categorized: { id: tx.id, category: categoryLabel(category, who) } });
    },
  },
];

/** Detected charges with the person's answers from every space; the latest answer wins. */
function recurringWithChoices(transactions, choices) {
  return withChoices(detectRecurring(transactions, new Date()), [...choices].sort((a, b) => a.updated_at - b.updated_at));
}

/** The person's answer to a detected charge: fixed, not fixed, or no answer again (docs/design/fixed-charge-confirmation.md). */
const SET_RECURRING = {
  name: "set_recurring",
  scope: "harina.write",
  idempotent: true,
  inputSchema: {
    type: "object",
    properties: {
      merchant: str("recurring_merchant"),
      currency: str("currency", { enum: ["CRC", "USD"] }),
      fixed: { type: ["boolean", "null"], description: t("mcp.params.recurring_fixed") },
    },
    required: ["merchant", "fixed"],
    additionalProperties: false,
  },
  async run({ db, who }, args) {
    const { transactions, fixed_choices: choices } = await loadData(db, who, ["fixed_choices"]);
    const k = merchantKey(args.merchant);
    const fits = (key, currency) => key === k && (!args.currency || currency === args.currency);
    const targets = new Map();
    for (const r of detectRecurring(transactions, new Date())) {
      if (fits(r.key.slice(0, r.key.lastIndexOf("|")), r.currency)) targets.set(fixedId(r.key), { merchant: r.merchant, currency: r.currency });
    }
    for (const c of choices) {
      if (fits(merchantKey(c.merchant), c.currency)) targets.set(c.id, { merchant: c.merchant, currency: c.currency });
    }
    if (!k || !targets.size) return toolError(t("mcp.errors.recurringNotFound"));
    const currencies = [...new Set([...targets.values()].map((x) => x.currency))];
    if (currencies.length > 1) return toolError(`${t("mcp.errors.recurringCurrency")} ${currencies.join(", ")}`);
    const out = [];
    for (const [id, x] of targets) {
      const existing = choices.filter((c) => c.id === id).sort((a, b) => b.updated_at - a.updated_at)[0];
      if (args.fixed === null) {
        if (!existing) continue;
        const r = await saveOne(db, who, "fixed_choices", { ...editable(existing), deleted: true });
        if (r.error) return toolError(r.error);
      } else {
        // A new answer goes to the space of the merchant's latest movement, where the charge was found.
        const last = transactions
          .filter((tx) => tx.kind === "expense" && tx.currency === x.currency && merchantKey(tx.merchant) === k)
          .sort((a, b) => (a.occurred_at < b.occurred_at ? 1 : -1))[0];
        const base = existing ? editable(existing) : { ...newRow(last?.space_id ?? who.personal), id };
        const r = await saveOne(db, who, "fixed_choices", { ...base, merchant: x.merchant, currency: x.currency, choice: args.fixed ? "yes" : "no" });
        if (r.error) return toolError(r.error);
      }
      out.push({ merchant: x.merchant, currency: x.currency, fixed: args.fixed });
    }
    return result({ saved: out });
  },
};

const at = (name) => BASE_TOOLS.findIndex((tool) => tool.name === name);

/** Reading first (summary, movements, accounts, then the plan and money tools), then writing. */
export const TOOLS = [
  ...BASE_TOOLS.slice(0, at("list_accounts") + 1),
  ...MONEY_READ_TOOLS,
  ...BASE_TOOLS.slice(at("list_accounts") + 1),
  SET_RECURRING,
  ...RECORD_WRITE_TOOLS,
  ...MONEY_WRITE_TOOLS,
];

function toolList(scopes) {
  return TOOLS.filter((tool) => scopes.includes(tool.scope)).map((tool) => {
    const read = tool.scope === "harina.read";
    return {
      name: tool.name,
      title: t(`mcp.tools.${tool.name}.title`),
      description: t(`mcp.tools.${tool.name}.description`),
      inputSchema: tool.inputSchema,
      // Saving by id or name is idempotent: the same call twice changes nothing more.
      annotations: { readOnlyHint: read, destructiveHint: Boolean(tool.destructive), idempotentHint: read || Boolean(tool.idempotent), openWorldHint: false },
    };
  });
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
