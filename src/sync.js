// Offline-first sync (docs/adr/0002-sync.md): every synced row has a client id, a client
// `updated_at` for last-writer-wins, a `deleted` tombstone, and a server `seq`.

export const MAX_PUSH = 500;
export const PULL_LIMIT = 1000;
const MAX_FUTURE_MS = 24 * 60 * 60 * 1000;

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const CURRENCY = /^[A-Z]{3}$/;
const COLOR = /^#[0-9a-f]{6}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

/** Field rules per entity: [column, type, options]. Order is the column order. */
export const ENTITIES = {
  accounts: [
    ["name", "string", { required: true, max: 100 }],
    ["card", "string", { max: 100 }],
    // docs/design/plan-accounts-debts.md. `keep`: absent from an older app's record, the stored value stays.
    ["kind", "enum", { values: ["account", "card", "cash", "loan"], keep: true }],
    ["owner", "string", { max: 60, keep: true }],
    ["note", "string", { max: 500, keep: true }],
    ["currency", "currency", { keep: true }],
    ["balances", "amounts", { keep: true }],
    ["balance_on", "day", { keep: true }],
    ["closing_day", "int", { min: 1, max: 31, keep: true }],
    ["due_day", "int", { min: 1, max: 31, keep: true }],
    ["rate_bp", "int", { min: 0, max: 10000, keep: true }],
    ["payment_minor", "int", { min: 0, max: 1e15, keep: true }],
    ["extra_minor", "int", { min: 0, max: 1e15, keep: true }],
  ],
  categories: [
    ["key", "string", { max: 40 }],
    ["name", "string", { max: 100 }],
    ["icon", "string", { max: 16 }],
    ["color", "color", {}],
  ],
  transactions: [
    ["kind", "enum", { required: true, values: ["expense", "income", "saving", "withdrawal"] }],
    ["amount_minor", "int", { required: true, min: 0, max: 1e15 }],
    ["currency", "currency", { required: true }],
    ["category_id", "id", {}],
    ["account_id", "id", {}],
    ["pot_id", "id", {}],
    ["merchant", "string", { max: 200 }],
    ["note", "string", { max: 1000 }],
    ["card", "string", { max: 100 }],
    ["source", "enum", { required: true, values: ["manual", "apple_pay"] }],
    ["raw_amount", "string", { max: 100 }],
    ["needs_review", "bool", {}],
    ["category_auto", "int", { min: 0, max: 2 }],
    ["occurred_at", "date", { required: true }],
    // docs/design/pot-accounts.md: the pot's account the money went into or came out of.
    ["pot_account_id", "id", { keep: true }],
    // docs/adr/0009-money-across-spaces.md: the space of account_id when it is not this one.
    ["account_space_id", "id", { keep: true }],
  ],
  // docs/design/budgets-reminders-savings.md
  reminders: [
    ["name", "string", { required: true, max: 100 }],
    ["amount_minor", "int", { min: 0, max: 1e15 }],
    ["currency", "currency", {}],
    ["day_of_month", "int", { required: true, min: 1, max: 31 }],
    ["category_id", "id", {}],
    ["account_id", "id", {}],
    ["paid_month", "month", {}],
    ["note", "string", { max: 500 }],
  ],
  budgets: [
    ["name", "string", { required: true, max: 100 }],
    ["amount_minor", "int", { required: true, min: 1, max: 1e15 }],
    ["currency", "currency", { required: true }],
    ["category_ids", "idlist", { required: true, max: 20 }],
  ],
  pots: [
    ["name", "string", { required: true, max: 100 }],
    ["currency", "currency", { required: true }],
    ["goal_minor", "int", { min: 1, max: 1e15 }],
    ["goal_date", "day", {}],
    ["account_id", "id", { keep: true }],
    // docs/design/pot-accounts.md: every account where the pot's money is; account_id is the first.
    ["account_ids", "idlist", { max: 10, keep: true }],
  ],
  // docs/design/plan-accounts-debts.md
  plan_lines: [
    ["month", "month", { required: true }],
    ["kind", "enum", { required: true, values: ["income", "expense"] }],
    ["name", "string", { required: true, max: 100 }],
    ["amount_minor", "int", { required: true, min: 0, max: 1e15 }],
    ["currency", "currency", { required: true }],
    ["priority", "int", { min: 1, max: 4 }],
    ["owner", "string", { max: 60 }],
    ["category_ids", "idlist", { max: 20 }],
    ["done", "bool", {}],
    ["note", "string", { max: 500 }],
    // docs/adr/0009-money-across-spaces.md: the member whose contribution this income line is.
    ["member_id", "id", { keep: true }],
  ],
  yearly_expenses: [
    ["name", "string", { required: true, max: 100 }],
    ["amount_minor", "int", { required: true, min: 1, max: 1e15 }],
    ["currency", "currency", { required: true }],
    ["month_of_year", "int", { required: true, min: 1, max: 12 }],
    ["owner", "string", { max: 60 }],
    ["category_ids", "idlist", { max: 20 }],
    ["paid_year", "int", { min: 2000, max: 2200 }],
    ["note", "string", { max: 500 }],
  ],
  // docs/design/fixed-charge-confirmation.md: the id comes from the detection key (fixedId in public/insights.js).
  fixed_choices: [
    ["merchant", "string", { max: 200 }],
    ["currency", "currency", { required: true }],
    ["choice", "enum", { required: true, values: ["yes", "no"] }],
  ],
};

const MAX_CURRENCIES = 10;

export class ValidationError extends Error {
  constructor(code, detail) {
    super(code);
    this.code = code;
    this.detail = detail;
  }
}

function checkField(entity, [col, type, opt], value) {
  const where = `${entity}.${col}`;
  if (value === undefined || value === null || value === "") {
    if (opt.required) throw new ValidationError("invalid_record", `${where} is required`);
    return type === "bool" ? 0 : null;
  }
  switch (type) {
    case "string":
      if (typeof value !== "string" || value.length > opt.max) throw new ValidationError("invalid_record", where);
      return value.trim();
    case "enum":
      if (!opt.values.includes(value)) throw new ValidationError("invalid_record", where);
      return value;
    case "int":
      if (!Number.isSafeInteger(value) || value < opt.min || value > opt.max) throw new ValidationError("invalid_record", where);
      return value;
    case "currency":
      if (typeof value !== "string" || !CURRENCY.test(value)) throw new ValidationError("invalid_record", where);
      return value;
    case "color":
      if (typeof value !== "string" || !COLOR.test(value)) throw new ValidationError("invalid_record", where);
      return value;
    case "id":
      if (typeof value !== "string" || !ID.test(value)) throw new ValidationError("invalid_record", where);
      return value;
    case "bool":
      if (typeof value !== "boolean" && value !== 0 && value !== 1) throw new ValidationError("invalid_record", where);
      return value ? 1 : 0;
    case "month":
      if (typeof value !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) throw new ValidationError("invalid_record", where);
      return value;
    case "day":
      if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) throw new ValidationError("invalid_record", where);
      return value;
    case "idlist": {
      // A JSON list of ids, stored as text; sent as a list or as its JSON.
      let list = value;
      if (typeof list === "string") {
        try {
          list = JSON.parse(list);
        } catch {
          throw new ValidationError("invalid_record", where);
        }
      }
      if (Array.isArray(list) && !list.length && !opt.required) return null;
      if (!Array.isArray(list) || !list.length || list.length > opt.max || !list.every((x) => typeof x === "string" && ID.test(x))) {
        throw new ValidationError("invalid_record", where);
      }
      return JSON.stringify([...new Set(list)]);
    }
    case "amounts": {
      // Minor units per currency, stored as JSON text: {"CRC": 45066271, "USD": 58463}.
      let map = value;
      if (typeof map === "string") {
        try {
          map = JSON.parse(map);
        } catch {
          throw new ValidationError("invalid_record", where);
        }
      }
      if (!map || typeof map !== "object" || Array.isArray(map)) throw new ValidationError("invalid_record", where);
      const entries = Object.entries(map);
      if (entries.length > MAX_CURRENCIES || !entries.every(([c, v]) => CURRENCY.test(c) && Number.isSafeInteger(v) && Math.abs(v) <= 1e15)) {
        throw new ValidationError("invalid_record", where);
      }
      return entries.length ? JSON.stringify(Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : 1)))) : null;
    }
    case "date":
      if (typeof value !== "string" || !ISO_DATE.test(value) || Number.isNaN(Date.parse(value))) {
        throw new ValidationError("invalid_record", where);
      }
      return value;
  }
  throw new Error(`unknown type ${type}`);
}

/** Validates one pushed record and returns the row to store (without seq or space). */
export function validateRecord(entity, rec, now = Date.now()) {
  const fields = ENTITIES[entity];
  if (!fields) throw new ValidationError("invalid_entity", entity);
  if (!rec || typeof rec !== "object") throw new ValidationError("invalid_record", entity);
  if (typeof rec.id !== "string" || !ID.test(rec.id)) throw new ValidationError("invalid_record", `${entity}.id`);
  if (!Number.isSafeInteger(rec.updated_at) || rec.updated_at < 0) {
    throw new ValidationError("invalid_record", `${entity}.updated_at`);
  }
  const deleted = rec.deleted ? 1 : 0;
  // A clock more than a day ahead would make its rows beat every later edit: they count as
  // written now instead of being refused (docs/adr/0008-partial-push.md).
  const row = { id: rec.id, updated_at: rec.updated_at > now + MAX_FUTURE_MS ? now : rec.updated_at, deleted };
  for (const f of fields) {
    // A tombstone keeps only what the table needs to stay valid: a flag (NOT NULL) becomes 0.
    row[f[0]] = deleted && !f[2].required ? (f[1] === "bool" ? 0 : null) : checkField(entity, f, rec[f[0]]);
  }
  if (row.needs_review === null) row.needs_review = 0;
  if (row.category_auto === null) row.category_auto = 0;
  return row;
}

function upsertStatement(entity, row) {
  const data = [...ENTITIES[entity].map((f) => f[0]), "updated_at", "deleted"];
  const cols = ["space_id", "id", ...data, ...(entity === "transactions" ? ["created_by"] : [])];
  // created_by is set by the first write only; the rest follow last-writer-wins.
  const sets = [...data, "seq"].map((c) => `${c} = excluded.${c}`).join(", ");
  return {
    sql:
      `INSERT INTO ${entity} (${cols.join(", ")}, seq) ` +
      `VALUES (${cols.map(() => "?").join(", ")}, (SELECT value FROM meta WHERE key = 'seq')) ` +
      `ON CONFLICT (space_id, id) DO UPDATE SET ${sets} WHERE excluded.updated_at > ${entity}.updated_at`,
    params: cols.map((c) => row[c]),
  };
}

async function isMember(db, space, userId) {
  return Boolean(await db.first("SELECT 1 FROM members WHERE space_id = ? AND user_id = ?", [space, userId]));
}

/** The spaces a request may touch (docs/adr/0006-people-and-spaces.md). */
function inSpaces(spaces) {
  if (!spaces?.length) throw new ValidationError("no_space");
  return { sql: `space_id IN (${spaces.map(() => "?").join(",")})`, params: spaces };
}

const BUMP = { sql: "UPDATE meta SET value = value + 1 WHERE key = 'seq'", params: [] };

/**
 * Fields marked `keep` that a record leaves out (older apps do not know them) take the stored
 * value, so editing a card on an older iPhone never erases its balance. `null` still clears them.
 */
async function withKept(db, entity, space, rec) {
  const kept = ENTITIES[entity].filter((f) => f[2].keep && rec && typeof rec === "object" && !(f[0] in rec)).map((f) => f[0]);
  if (!kept.length || typeof rec.id !== "string") return rec;
  const old = await db.first(`SELECT ${kept.join(", ")} FROM ${entity} WHERE space_id = ? AND id = ?`, [space, rec.id]);
  return old ? { ...old, ...rec } : rec;
}

/**
 * A movement may be paid with an account of another space only if the person pushing is in that
 * space, or the value is the one already stored (docs/adr/0009-money-across-spaces.md).
 */
async function checkAccountSpace(db, space, row, who) {
  const other = row.account_space_id;
  if (!other || other === space || who.spaces.includes(other)) {
    if (other === space) row.account_space_id = null;
    return;
  }
  const old = await db.first("SELECT account_space_id FROM transactions WHERE space_id = ? AND id = ?", [space, row.id]);
  if (old?.account_space_id !== other) throw new ValidationError("invalid_record", "transactions.account_space_id");
}

/** The field a validation detail names: "transactions.note is required" gives "note". */
function fieldOf(detail) {
  const f = String(detail ?? "").split(" ")[0].split(".")[1];
  return f || null;
}

/**
 * Applies pushed changes with last-writer-wins and returns the server's current version of
 * every saved row, so a device whose change lost adopts the winner. A row goes to the space it
 * names, or to the person's personal space; a space the person is not in is refused.
 *
 * By default one invalid record refuses the whole push: the web saves one record at a time and
 * shows the error. With `partial` (the iPhone's queue, docs/adr/0008-partial-push.md), records are
 * grouped by entity and id, so a move (a tombstone and a copy with the same id) succeeds or fails
 * whole; a group with an invalid record is left out and reported in `rejected`, and the rest is
 * saved, so one bad record never blocks the others.
 * @param {import("./storage/db.js").Db} db
 * @param {Record<string, unknown[]>} changes
 * @param {{ spaces: string[], personal: string, userId: string }} who
 * @param {{ partial?: boolean }} [options]
 */
export async function push(db, changes, who, now = Date.now(), { partial = false } = {}) {
  if (!changes || typeof changes !== "object") throw new ValidationError("invalid_changes");
  let count = 0;
  for (const [entity, list] of Object.entries(changes)) {
    if (!ENTITIES[entity] && !partial) throw new ValidationError("invalid_entity", entity);
    if (!Array.isArray(list)) throw new ValidationError("invalid_changes", entity);
    count += list.length;
  }
  if (count > MAX_PUSH) throw new ValidationError("too_many_records");
  /** @type {Map<string, { entity: string, id: string, rows: any[], refused: object | null }>} */
  const groups = new Map();
  for (const [entity, list] of Object.entries(changes)) {
    for (const rec of list) {
      const id = typeof rec?.id === "string" ? rec.id : "";
      const key = `${entity}\u0000${id}`;
      if (!groups.has(key)) groups.set(key, { entity, id, rows: [], refused: null });
      const group = groups.get(key);
      try {
        if (!ENTITIES[entity]) throw new ValidationError("invalid_entity", entity);
        const space = rec?.space_id ?? who.personal;
        if (typeof space !== "string" || !who.spaces.includes(space)) throw new ValidationError("invalid_space", `${entity}.space_id`);
        const row = validateRecord(entity, await withKept(db, entity, space, rec), now);
        if (entity === "transactions") await checkAccountSpace(db, space, row, who);
        // Moving a movement to another space keeps who added it, if that person is in the space too.
        const by = typeof rec.created_by === "string" && rec.created_by !== who.userId && (await isMember(db, space, rec.created_by)) ? rec.created_by : who.userId;
        group.rows.push([entity, { ...row, space_id: space, created_by: by }]);
      } catch (e) {
        if (!partial || !(e instanceof ValidationError)) throw e;
        group.refused ??= {
          entity,
          id,
          space_id: typeof rec?.space_id === "string" ? rec.space_id : null,
          error: e.code,
          field: e.code === "invalid_record" ? fieldOf(e.detail) : null,
        };
      }
    }
  }
  const rows = [];
  const rejected = [];
  for (const g of groups.values()) {
    if (g.refused) rejected.push(g.refused);
    else rows.push(...g.rows);
  }
  if (rows.length) await db.batch(rows.flatMap(([e, r]) => [BUMP, upsertStatement(e, r)]));
  const out = {};
  for (const entity of Object.keys(ENTITIES)) {
    out[entity] = [];
    for (const [e, r] of rows) {
      if (e !== entity) continue;
      out[entity].push(await db.first(`SELECT * FROM ${entity} WHERE space_id = ? AND id = ?`, [r.space_id, r.id]));
    }
  }
  return partial ? { seq: await currentSeq(db), records: out, rejected } : { seq: await currentSeq(db), records: out };
}

export async function currentSeq(db) {
  return (await db.first("SELECT value FROM meta WHERE key = 'seq'")).value;
}

/**
 * Everything changed after `since` in the given spaces. `more` means call again with `seq` as
 * the new `since`.
 */
export async function pull(db, since, spaces, limit = PULL_LIMIT) {
  const w = inSpaces(spaces);
  const records = {
    accounts: await db.all(`SELECT * FROM accounts WHERE seq > ? AND ${w.sql} ORDER BY seq`, [since, ...w.params]),
    categories: await db.all(`SELECT * FROM categories WHERE seq > ? AND ${w.sql} ORDER BY seq`, [since, ...w.params]),
    reminders: await db.all(`SELECT * FROM reminders WHERE seq > ? AND ${w.sql} ORDER BY seq`, [since, ...w.params]),
    budgets: await db.all(`SELECT * FROM budgets WHERE seq > ? AND ${w.sql} ORDER BY seq`, [since, ...w.params]),
    pots: await db.all(`SELECT * FROM pots WHERE seq > ? AND ${w.sql} ORDER BY seq`, [since, ...w.params]),
    plan_lines: await db.all(`SELECT * FROM plan_lines WHERE seq > ? AND ${w.sql} ORDER BY seq`, [since, ...w.params]),
    yearly_expenses: await db.all(`SELECT * FROM yearly_expenses WHERE seq > ? AND ${w.sql} ORDER BY seq`, [since, ...w.params]),
    fixed_choices: await db.all(`SELECT * FROM fixed_choices WHERE seq > ? AND ${w.sql} ORDER BY seq`, [since, ...w.params]),
    transactions: await db.all(`SELECT * FROM transactions WHERE seq > ? AND ${w.sql} ORDER BY seq LIMIT ?`, [since, ...w.params, limit + 1]),
  };
  let seq = await currentSeq(db);
  let more = false;
  if (records.transactions.length > limit) {
    records.transactions.length = limit;
    seq = records.transactions[limit - 1].seq;
    more = true;
  }
  return { seq, more, records };
}

/** Normalized merchant name used to remember a merchant's category. */
export function merchantKey(name) {
  return (name ?? "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}
