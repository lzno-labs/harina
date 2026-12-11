// MCP tools that change the person's own records (docs/design/mcp-everything.md): editing,
// moving and deleting movements, and the categories. They follow the app's rules
// (public/app.js): an edit marks the movement reviewed, a move between spaces leaves a tombstone
// in the old space, and deleting leaves a tombstone so every device sees it.
import { movementSpace, potAccounts } from "../public/insights.js";
import { formatMinor } from "./export.js";
import {
  amountOf, categoryName, editable, findAccount, findCategory, findRow, findSpace, has, loadData, MAX_BATCH, newRow, parseWhen, result, save, saveOne,
  spaceError, str, t, text, toolError, txOut, categoryLabel, findCategoryIn, sharedIn,
} from "./mcp-common.js";

export const KINDS = ["expense", "income", "saving", "withdrawal"];
const CURRENCIES = ["CRC", "USD"];
const COLOR = /^#[0-9a-fA-F]{6}$/;
// What the app gives a new category (public/app.js).
const NEW_ICON = "🏷️";
const NEW_COLOR = "#4c8dff";

const fail = (key) => ({ error: t(`mcp.errors.${key}`) });
const inSpace = (rows, space) => rows.filter((r) => r.space_id === space);
const listOf = (rows, nameOf) => rows.map(nameOf).filter(Boolean).join(", ");

/** Rows of a table in the person's spaces, every space's copy (not merged by id). */
async function rowsOf(db, who, table) {
  return db.all(`SELECT * FROM ${table} WHERE deleted = 0 AND space_id IN (${who.spaces.map(() => "?").join(",")})`, who.spaces);
}

/** The app's rule (public/app.js categoryAutoAfter): a person changing an automatic category corrects it. */
const autoAfter = (tx, category) => ((tx.category_auto ?? 0) === 1 ? (tx.category_id === category ? 1 : 2) : (tx.category_auto ?? 0));

/**
 * A pot for a movement: savings and withdrawals need one, an expense may be paid from one, and
 * the movement must be in the pot's space and currency, since its balance adds amounts as they are.
 */
export function checkPot(row, pot) {
  if (row.kind === "income") row.pot_id = null;
  else if (pot !== undefined) row.pot_id = pot?.id ?? null;
  if ((row.kind === "saving" || row.kind === "withdrawal") && !row.pot_id) return fail("potRequired");
  if (!row.pot_id) return {};
  if (pot && pot.space_id !== row.space_id) return fail("potSpace");
  if (pot && pot.currency !== row.currency) return { error: `${t("mcp.errors.potMovementCurrency")} ${pot.currency}.` };
  return {};
}

/**
 * Which of a pot's accounts a movement's money went into or came from (docs/design/pot-accounts.md).
 * `value` is what the person named (null clears it); without one, a movement whose pot changed
 * goes to the pot's only account, or to none when it has several.
 */
export function setPotAccount(row, pot, value, accounts, potChanged = true) {
  if (!row.pot_id) {
    row.pot_account_id = null;
    return {};
  }
  if (!pot) return {};
  const mine = potAccounts(pot).map((id) => accounts.find((a) => a.id === id)).filter(Boolean);
  if (value === null || value === "") row.pot_account_id = null;
  else if (value !== undefined) {
    const a = findAccount(mine, value);
    if (!a) return { error: mine.length ? `${t("mcp.errors.potAccount")} ${listOf(mine, (x) => x.name)}` : t("mcp.errors.potNoAccounts") };
    row.pot_account_id = a.id;
  } else if (potChanged || !row.pot_account_id) row.pot_account_id = mine.length === 1 ? mine[0].id : null;
  return {};
}

const txSchema = {
  type: "object",
  properties: {
    id: str("transaction_id"),
    kind: str("kind_any", { enum: KINDS }),
    amount: str("amount"),
    currency: str("currency", { enum: CURRENCIES }),
    merchant: { type: ["string", "null"], description: t("mcp.params.merchant") },
    category: { type: ["string", "null"], description: t("mcp.params.category_or_null") },
    account: { type: ["string", "null"], description: t("mcp.params.account_or_null") },
    pot: { type: ["string", "null"], description: t("mcp.params.pot") },
    pot_account: { type: ["string", "null"], description: t("mcp.params.movement_pot_account") },
    date: str("date_edit"),
    note: { type: ["string", "null"], description: t("mcp.params.note") },
    move_to_space: str("move_to_space"),
  },
  required: ["id"],
  additionalProperties: false,
};

/** One edit: the rows to push (the edited movement, plus a tombstone when it moves) or { error }. */
export function editRows(item, c, who) {
  const tx = c.byId.get(item.id);
  if (!tx) return fail("notFound");
  const row = editable(tx);
  if (has(item, "move_to_space")) {
    const space = findSpace(who, item.move_to_space);
    if (!space) return { error: spaceError(who) };
    row.space_id = space;
  }
  // docs/design/shared-by-category.md: without move_to_space, the category decides where it lives.
  let picked = null;
  if (!has(item, "move_to_space") && has(item, "category") && item.category !== null && item.category !== "") {
    picked = findCategoryIn(c.allCategories, item.category, who, row.space_id);
    if (!picked) return { error: `${t("mcp.errors.category")} ${listOf(c.allCategories, (x) => categoryLabel(x, who))}` };
    if (picked.space_id !== row.space_id) {
      const card = row.account_id ? row.account_space_id || row.space_id : null;
      const to = movementSpace({ pot: row.pot_id ? row.space_id : null, account: card, category: picked.space_id, current: row.space_id }, sharedIn(who));
      if (to !== picked.space_id) return { error: `${t("mcp.errors.categoryFixed")} ${listOf(inSpace(c.allCategories, row.space_id), categoryName)}` };
      // Only who paid a shared movement can take it back out (docs/adr/0009-money-across-spaces.md).
      if (sharedIn(who)(tx.space_id) && tx.created_by !== who.userId && card !== who.personal) return { error: t("mcp.errors.notYours") };
      row.space_id = to;
    }
  }
  const moved = row.space_id !== tx.space_id;
  if (has(item, "kind")) {
    if (!KINDS.includes(item.kind)) return fail("kind");
    row.kind = item.kind;
  }
  if (has(item, "currency")) {
    if (!CURRENCIES.includes(String(item.currency).toUpperCase())) return fail("currency");
    row.currency = String(item.currency).toUpperCase();
  }
  if (has(item, "amount")) {
    const minor = amountOf(item.amount, row.currency);
    if (minor === null) return fail("amount");
    row.amount_minor = minor;
  }
  if (has(item, "date")) {
    if (item.date === null || item.date === "") return fail("date");
    const when = parseWhen(item.date);
    if (!when) return fail("date");
    row.occurred_at = when.toISOString();
  }
  if (has(item, "merchant")) row.merchant = text(item.merchant, 200);
  if (has(item, "note")) row.note = text(item.note, 1000);

  // Categories, accounts and pots belong to a space: a movement points to ones in its own space.
  // As the app does when moving, the ones the new space does not have are cleared.
  const cats = inSpace(c.allCategories, row.space_id);
  const accs = inSpace(c.allAccounts, row.space_id);
  const pots = inSpace(c.pots, row.space_id);
  if (has(item, "category")) {
    if (item.category === null || item.category === "") row.category_id = null;
    else {
      const cat = picked ?? findCategory(cats, item.category);
      if (!cat) return { error: `${t("mcp.errors.category")} ${listOf(cats, categoryName)}` };
      row.category_id = cat.id;
    }
  } else if (moved && row.category_id && !cats.some((x) => x.id === row.category_id)) row.category_id = null;
  // A shared movement can be paid with the person's own accounts (docs/adr/0009-money-across-spaces.md).
  const own = row.space_id === who.personal ? [] : inSpace(c.allAccounts, who.personal);
  if (has(item, "account")) {
    if (item.account === null || item.account === "") Object.assign(row, { account_id: null, account_space_id: null });
    else {
      const a = findAccount([...accs, ...own], item.account);
      if (!a) return { error: accs.length + own.length ? `${t("mcp.errors.account")} ${listOf([...accs, ...own], (x) => x.name)}` : t("mcp.errors.noAccounts") };
      Object.assign(row, { account_id: a.id, account_space_id: a.space_id === row.space_id ? null : a.space_id });
    }
  } else if (moved && row.account_id) {
    // The card stays: it now points to the space it belongs to, or is cleared if that is not the person's.
    const from = tx.account_space_id || tx.space_id;
    const keeps = from === row.space_id || who.spaces.includes(from);
    Object.assign(row, keeps ? { account_space_id: from === row.space_id ? null : from } : { account_id: null, account_space_id: null });
  }
  let pot;
  if (has(item, "pot")) {
    if (item.pot === null || item.pot === "") pot = null;
    else {
      pot = findRow(pots, item.pot, row.space_id);
      if (!pot) return { error: pots.length ? `${t("mcp.errors.pot")} ${listOf(pots, (x) => x.name)}` : t("mcp.errors.noPots") };
    }
  } else if (row.pot_id) {
    pot = c.pots.find((p) => p.id === row.pot_id && p.space_id === row.space_id) ?? (moved ? null : undefined);
  }
  const potCheck = checkPot(row, pot);
  if (potCheck.error) return potCheck;
  const potRow = pot ?? (row.pot_id ? c.pots.find((p) => p.id === row.pot_id) : null);
  const where = setPotAccount(row, potRow, has(item, "pot_account") ? item.pot_account : undefined, c.allAccounts, row.pot_id !== tx.pot_id);
  if (where.error) return where;
  if (row.kind === "saving" || row.kind === "withdrawal") row.category_id = null;

  row.category_auto = autoAfter(tx, row.category_id);
  // As in the app, a movement the person edited is reviewed.
  row.needs_review = false;
  const rows = moved ? [{ ...editable(tx), deleted: true }, row] : [row];
  return { rows, row };
}

const brief = (tx) => ({ id: tx.id, date: tx.occurred_at, kind: tx.kind, amount: formatMinor(tx.amount_minor, tx.currency), currency: tx.currency, merchant: tx.merchant });

export const RECORD_WRITE_TOOLS = [
  {
    name: "update_transactions",
    scope: "harina.write",
    idempotent: true,
    destructive: true,
    inputSchema: {
      type: "object",
      properties: { transactions: { type: "array", minItems: 1, maxItems: MAX_BATCH, description: t("mcp.params.edits"), items: txSchema } },
      required: ["transactions"],
      additionalProperties: false,
    },
    async run({ db, who }, args) {
      const list = args.transactions;
      if (!Array.isArray(list) || !list.length) return toolError(t("mcp.errors.items"));
      if (list.length > MAX_BATCH) return toolError(t("mcp.errors.tooManyTransactions"));
      const data = await loadData(db, who, ["pots"]);
      const c = {
        ...data,
        byId: new Map(data.transactions.map((tx) => [tx.id, tx])),
        allCategories: data.allCategories,
        allAccounts: data.accounts,
      };
      const errors = [];
      const edits = [];
      const ids = new Set();
      list.forEach((item, index) => {
        if (!item || typeof item !== "object" || typeof item.id !== "string") return errors.push({ index, error: t("mcp.errors.notFound") });
        if (ids.has(item.id)) return errors.push({ index, error: t("mcp.errors.repeated") });
        ids.add(item.id);
        const built = editRows(item, c, who);
        if (built.error) return errors.push({ index, error: built.error });
        edits.push({ index, ...built });
      });
      const { saved, refused } = await save(db, who, "transactions", edits.flatMap((e) => e.rows));
      const cats = new Map(data.categories.map((x) => [x.id, x]));
      for (const x of c.allCategories) if (!cats.has(x.id)) cats.set(x.id, x);
      const accs = new Map(data.accounts.map((a) => [a.id, a]));
      const pots = new Map(data.pots.map((p) => [p.id, p]));
      const updated = [];
      for (const e of edits) {
        if (refused.has(e.row.id)) errors.push({ index: e.index, error: refused.get(e.row.id) });
        else updated.push({ index: e.index, ...txOut(saved.get(e.row.id) ?? e.row, cats, accs, pots) });
      }
      errors.sort((a, b) => a.index - b.index);
      return result({ updated, errors });
    },
  },
  {
    name: "delete_transactions",
    scope: "harina.write",
    idempotent: true,
    destructive: true,
    inputSchema: {
      type: "object",
      properties: { ids: { type: "array", minItems: 1, maxItems: MAX_BATCH, items: { type: "string" }, description: t("mcp.params.delete_ids") } },
      required: ["ids"],
      additionalProperties: false,
    },
    async run({ db, who }, args) {
      const list = args.ids;
      if (!Array.isArray(list) || !list.length) return toolError(t("mcp.errors.items"));
      if (list.length > MAX_BATCH) return toolError(t("mcp.errors.tooManyTransactions"));
      const { transactions } = await loadData(db, who);
      const byId = new Map(transactions.map((tx) => [tx.id, tx]));
      const found = [...new Set(list.map(String))].map((id) => byId.get(id)).filter(Boolean);
      const notFound = [...new Set(list.map(String))].filter((id) => !byId.has(id));
      const { refused } = await save(db, who, "transactions", found.map((tx) => ({ ...editable(tx), deleted: true })));
      const deleted = found.filter((tx) => !refused.has(tx.id)).map(brief);
      const errors = found.filter((tx) => refused.has(tx.id)).map((tx) => ({ id: tx.id, error: refused.get(tx.id) }));
      return result({ deleted, not_found: notFound, errors });
    },
  },
  {
    name: "save_category",
    scope: "harina.write",
    idempotent: true,
    destructive: true,
    inputSchema: {
      type: "object",
      properties: {
        category: str("category_to_edit"),
        name: str("category_name"),
        emoji: str("emoji"),
        color: { type: ["string", "null"], description: t("mcp.params.color"), pattern: "^#[0-9a-fA-F]{6}$" },
        remove: bool("remove_category"),
        move_movements_to: str("move_movements_to"),
        space: str("space"),
      },
      additionalProperties: false,
    },
    async run({ db, who }, args) {
      const space = findSpace(who, args.space);
      if (!space) return toolError(spaceError(who));
      const all = await rowsOf(db, who, "categories");
      const here = inSpace(all, space);
      let existing = null;
      if (args.category) {
        existing = findCategory(here, args.category);
        if (!existing) return toolError(`${t("mcp.errors.category")} ${listOf(here, categoryName)}`);
      }
      const name = has(args, "name") ? text(args.name, 100) : categoryName(existing);
      if (!name) return toolError(t("mcp.errors.name"));
      existing ??= findCategory(here, name);
      if (args.remove === true) {
        if (!existing) return toolError(t("mcp.errors.notFoundItem"));
        let to = null;
        if (args.move_movements_to) {
          to = findCategory(here.filter((x) => x.id !== existing.id), args.move_movements_to);
          if (!to) return toolError(`${t("mcp.errors.category")} ${listOf(here.filter((x) => x.id !== existing.id), categoryName)}`);
        }
        const used = await db.all("SELECT * FROM transactions WHERE deleted = 0 AND space_id = ? AND category_id = ?", [space, existing.id]);
        // Its movements first, so none is left pointing to a removed category.
        if (to && used.length) {
          const { refused } = await save(db, who, "transactions", used.map((tx) => ({ ...editable(tx), category_id: to.id, category_auto: autoAfter(tx, to.id) })));
          if (refused.size) return toolError([...refused.values()][0]);
        }
        const r = await saveOne(db, who, "categories", { ...editable(existing), deleted: true });
        if (r.error) return toolError(r.error);
        return result({
          removed: { id: existing.id, name: categoryName(existing) },
          movements_moved_to: to ? categoryName(to) : null,
          movements_moved: to ? used.length : 0,
          movements_left_without_category: to ? 0 : used.length,
        });
      }
      const row = existing ? editable(existing) : { ...newRow(space), icon: NEW_ICON, color: NEW_COLOR };
      const newName = args.category || !existing ? name : categoryName(existing);
      // As the app does: a suggested category keeps its translated name until it is renamed.
      row.name = existing?.key && !existing.name && newName === categoryName(existing) ? null : newName;
      if (has(args, "emoji")) row.icon = text(args.emoji, 16);
      if (has(args, "color")) {
        if (args.color === null || args.color === "") row.color = null;
        else if (!COLOR.test(args.color)) return toolError(t("mcp.errors.color"));
        else row.color = args.color.toLowerCase();
      }
      const r = await saveOne(db, who, "categories", row);
      if (r.error) return toolError(r.error);
      return result({ [existing ? "updated" : "created"]: categoryOut(r.row) });
    },
  },
];

function bool(key) {
  return { type: "boolean", description: t(`mcp.params.${key}`) };
}

export const categoryOut = (c) => ({ id: c.id, name: categoryName(c), emoji: c.icon ?? null, color: c.color ?? null, suggested: Boolean(c.key), space_id: c.space_id });
