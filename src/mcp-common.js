// Shared helpers for the MCP tools (src/mcp.js and src/mcp-money.js): the person's data, names,
// dates in the person's time zone, amounts as decimal text and tool results.
import { merchantKey, movementSpace } from "../public/insights.js";
import { parseAmount } from "../public/money.js";
import { formatMinor } from "./export.js";
import { lookup } from "./locales.js";
import { spacesOf } from "./people.js";
import { push, ValidationError } from "./sync.js";

export const LANG = "es";
/** A text in the person's language; `{name}` style placeholders are filled from `vars`. */
export const t = (key, vars) => {
  const s = lookup(LANG, key);
  return vars ? s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? "")) : s;
};

export const MAX_BATCH = 100;

// ---------- data ----------

export async function spacesFor(db, userId) {
  const s = await spacesOf(db, userId);
  return { spaces: s.ids, personal: s.personal, list: s.list, userId };
}

const BASE_TABLES = ["transactions", "categories", "accounts"];

/**
 * Rows of the connected person's spaces only (docs/adr/0006-people-and-spaces.md): movements,
 * categories and accounts, plus the other tables asked for (plan_lines, yearly_expenses, budgets,
 * pots, reminders).
 */
export async function loadData(db, who, extra = []) {
  const w = `space_id IN (${who.spaces.map(() => "?").join(",")})`;
  const tables = [...BASE_TABLES, ...extra];
  const rows = await Promise.all(tables.map((table) => db.all(`SELECT * FROM ${table} WHERE deleted = 0 AND ${w}`, who.spaces)));
  const data = Object.fromEntries(tables.map((table, i) => [table, rows[i]]));
  // Every category of every space, for movements (docs/design/shared-by-category.md); `categories`
  // is one per id, for names.
  data.allCategories = data.categories;
  data.categories = oneById(data.categories, who.personal);
  return data;
}

/**
 * Categories with the same id in two spaces are one category for the person (the suggested ones
 * converge by id, docs/adr/0006-people-and-spaces.md): each id once, the personal space's first.
 */
function oneById(categories, personal) {
  const byId = new Map();
  for (const c of categories) if (!byId.has(c.id) || c.space_id === personal) byId.set(c.id, c);
  return [...byId.values()];
}

// ---------- names and lookups ----------

export const categoryName = (c) => (c ? c.name || lookup(LANG, `categories.default.${c.key}`) || c.key : null);

const byIdOrName = (rows, value, nameOf) => {
  if (typeof value !== "string" || !value.trim()) return null;
  const byId = rows.find((r) => r.id === value);
  if (byId) return byId;
  const k = merchantKey(value);
  return rows.find((r) => merchantKey(nameOf(r) ?? "") === k) ?? null;
};

export const findCategory = (categories, value) => byIdOrName(categories, value, categoryName);

/** Whether a space of the person is shared. */
export const sharedIn = (who) => (id) => who.list.some((s) => s.id === id && s.kind === "shared");

/** A category's name for the assistant: a shared one says so, «Súper (compartida)». */
export const categoryLabel = (c, who) => (c && sharedIn(who)(c.space_id) ? `${categoryName(c)} ${t("categories.sharedSuffix")}` : categoryName(c));

/**
 * A category by id or name across the person's spaces (docs/design/shared-by-category.md): in
 * `prefer` first, then the personal space, then the shared ones. «Súper (compartida)» only
 * matches a shared category.
 */
export function findCategoryIn(all, value, who, prefer = who.personal) {
  if (typeof value !== "string") return null;
  const suffix = t("categories.sharedSuffix");
  const onlyShared = value.trim().toLowerCase().endsWith(suffix.toLowerCase());
  const name = onlyShared ? value.trim().slice(0, -suffix.length) : value;
  const rank = (c) => (c.space_id === prefer ? 0 : c.space_id === who.personal ? 1 : 2);
  const pool = (onlyShared ? all.filter((c) => sharedIn(who)(c.space_id)) : all).toSorted((a, b) => rank(a) - rank(b));
  return findCategory(pool, name);
}

/** The space a new movement lives in when the assistant does not name one: its pot's, shared card's or category's. */
export const placeOf = (who, { pot, account, category }) =>
  movementSpace({ pot: pot?.space_id ?? null, account: account?.space_id ?? null, category: category?.space_id ?? null, current: who.personal }, sharedIn(who));

export function findAccount(accounts, value) {
  const found = byIdOrName(accounts, value, (a) => a.name);
  if (found || typeof value !== "string" || !value.trim()) return found;
  const k = merchantKey(value);
  return accounts.find((a) => a.card && merchantKey(a.card) === k) ?? null;
}

/**
 * A row by id or by name, preferring the given space when two spaces have the same name. With
 * `strict` (the person named the space), a name only matches in that space, so saving to «Casa»
 * creates the row there instead of updating one with the same name in another space.
 */
export function findRow(rows, value, space, strict = false) {
  if (typeof value !== "string" || !value.trim()) return null;
  const byId = rows.find((r) => r.id === value);
  if (byId) return byId;
  const k = merchantKey(value);
  const same = rows.filter((r) => merchantKey(r.name ?? "") === k);
  return same.find((r) => r.space_id === space) ?? (strict ? null : (same[0] ?? null));
}

/** True when the assistant named the space a save goes to. */
export const namedSpace = (args) => args.space !== undefined && args.space !== null && args.space !== "";

/** The space a write goes to: its id or name, or the person's personal space. */
export function findSpace(who, value) {
  if (value === undefined || value === null || value === "") return who.personal;
  const k = merchantKey(String(value));
  return who.list.find((s) => s.id === value || (spaceName(s) && merchantKey(spaceName(s)) === k))?.id ?? null;
}

/** A space for the assistant; the personal one has no name of its own, so it gets the app's. */
export const spaceName = (s) => s.name ?? (s.kind === "personal" ? t("spaces.personal") : null);
export const spaceOut = (s) => ({ id: s.id, name: spaceName(s), kind: s.kind });

export const categoryError = (categories, who = null) => `${t("mcp.errors.category")} ${categories.map((c) => (who ? categoryLabel(c, who) : categoryName(c))).join(", ")}`;
/** An account's name by id, from a list of accounts. */
export const accountName = (accounts, id) => (id ? (accounts.find((a) => a.id === id)?.name ?? null) : null);

export const accountError = (accounts) => (accounts.length ? `${t("mcp.errors.account")} ${accounts.map((a) => a.name).join(", ")}` : t("mcp.errors.noAccounts"));
export const spaceError = (who) => `${t("mcp.errors.space")} ${who.list.map((s) => spaceName(s) ?? s.id).join(", ")}`;

/** Category ids from a list of ids or names; { error } names the person's categories. */
export function categoryIds(categories, list) {
  if (list === null || list === undefined || list === "") return { ids: null };
  const values = Array.isArray(list) ? list : [list];
  const ids = [];
  for (const v of values) {
    const c = findCategory(categories, v);
    if (!c) return { error: categoryError(categories) };
    ids.push(c.id);
  }
  return { ids: ids.length ? [...new Set(ids)] : null };
}

export const idList = (v) => (Array.isArray(v) ? v : v ? JSON.parse(v) : []);

/** Names of a row's categories, skipping ones that were deleted. */
export function categoryNames(ids, cats) {
  return idList(ids)
    .map((id) => categoryName(cats.get(id)))
    .filter(Boolean);
}

export function txOut(tx, cats, accounts, pots = new Map()) {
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
    pot: tx.pot_id ? (pots.get(tx.pot_id)?.name ?? null) : null,
    pot_id: tx.pot_id ?? null,
    pot_account: tx.pot_id ? (accounts.get(tx.pot_account_id)?.name ?? null) : null,
    note: tx.note,
    source: tx.source,
    needs_review: Boolean(tx.needs_review) || (tx.kind === "expense" && !tx.category_id),
    space_id: tx.space_id,
  };
}

// ---------- dates ----------

export function dayIn(tz, iso) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}

export const monthIn = (tz, iso = new Date().toISOString()) => dayIn(tz, iso).slice(0, 7);

/**
 * The app's math (public/insights.js) counts days with the runtime's local clock, which on the
 * server is UTC. These give it the person's day: "now" and each movement at midday UTC of their
 * day in `tz`, so months, cut-offs and due dates match what the person sees in the app.
 */
export const localNow = (tz) => new Date(`${dayIn(tz, new Date().toISOString())}T12:00:00Z`);
export const localTxs = (txs, tz) => txs.map((tx) => ({ ...tx, occurred_at: `${dayIn(tz, tx.occurred_at)}T12:00:00Z` }));

/** A date (AAAA-MM-DD, kept at midday UTC so it stays the same day) or an ISO date and time. */
export function parseWhen(value) {
  if (value === undefined || value === null || value === "") return new Date();
  const d = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00Z`) : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

export const isDay = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(new Date(`${v}T12:00:00Z`).getTime());
export const isMonth = (v) => typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);

// ---------- amounts ----------

export const signed = (minor, currency) => `${minor < 0 ? "-" : ""}${formatMinor(Math.abs(minor), currency)}`;
export const money = (minor, currency) => (minor === null || minor === undefined || !currency ? null : signed(minor, currency));
export const moneyMap = (map) => Object.fromEntries(Object.entries(map ?? {}).map(([c, v]) => [c, signed(v, c)]));

/** Minor units from "4500", "12.50", "12.500,50" or a number; 0 when zero is allowed; null when invalid. */
export function amountOf(value, currency, { zero = false } = {}) {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  if (/^0+([.,]0+)?$/.test(text)) return zero ? 0 : null;
  const minor = parseAmount(text, currency);
  return minor === null || minor <= 0 ? null : minor;
}

export const balancesOf = (a) => (a.balances ? JSON.parse(a.balances) : {});

/** An account with its 2.3 fields (docs/design/plan-accounts-debts.md); amounts as decimal text. */
export function accountOut(a) {
  const out = {
    id: a.id,
    name: a.name,
    card: a.card ?? null,
    space_id: a.space_id,
    kind: a.kind ?? null,
    owner: a.owner ?? null,
    note: a.note ?? null,
    balances: moneyMap(balancesOf(a)),
    balance_on: a.balance_on ?? null,
  };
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

// ---------- results and writes ----------

export const toolError = (message) => ({ content: [{ type: "text", text: message }], isError: true });

export function result(data) {
  return { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data };
}

export const str = (key, extra = {}) => ({ type: "string", description: t(`mcp.params.${key}`), ...extra });

/** A stored row ready to push back: without the server's seq and author, live, with a newer clock. */
export function editable(row) {
  const { seq: _seq, created_by: _by, ...rest } = row;
  return { ...rest, deleted: false, updated_at: Math.max(Date.now(), (row.updated_at ?? 0) + 1) };
}

export const newRow = (space) => ({ id: crypto.randomUUID(), space_id: space, deleted: false, updated_at: Date.now() });

/**
 * Saves rows of one entity with the sync rules, each on its own: returns the saved rows by id and
 * the reason each refused one was refused.
 */
export async function save(db, who, entity, rows) {
  if (!rows.length) return { saved: new Map(), refused: new Map() };
  const res = await push(db, { [entity]: rows }, who, Date.now(), { partial: true });
  const saved = new Map((res.records[entity] ?? []).map((r) => [r.id, r]));
  const refused = new Map(res.rejected.map((r) => [r.id, `${t("mcp.errors.invalid")} ${r.field ?? r.error}`]));
  return { saved, refused };
}

/** Saves one row; returns the stored row, or { error } for the person. */
export async function saveOne(db, who, entity, row) {
  try {
    const { saved, refused } = await save(db, who, entity, [row]);
    if (refused.has(row.id)) return { error: refused.get(row.id) };
    return { row: saved.get(row.id) };
  } catch (e) {
    if (e instanceof ValidationError) return { error: `${t("mcp.errors.invalid")} ${e.detail ?? e.code}` };
    throw e;
  }
}

/** Text from the assistant: trimmed and cut to the server's limit; "" or null clears it. */
export const text = (v, max) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

/** True when the assistant sent this field, even as null (to clear it). */
export const has = (args, key) => Object.prototype.hasOwnProperty.call(args, key) && args[key] !== undefined;
