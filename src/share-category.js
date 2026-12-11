// SPDX-License-Identifier: AGPL-3.0-only
// Sharing a personal category with a shared space (docs/design/shared-by-category.md): either a new
// shared category with the same name and look (the default), or the category moved with its past
// movements. Built on `push`, so every row gets a new seq and reaches the devices like any change.
import { merchantKey } from "../public/insights.js";
import { lookup } from "./locales.js";
import { push, ValidationError } from "./sync.js";

/** Movements moved per push: each one is a tombstone and a copy, under MAX_PUSH with room to spare. */
const CHUNK = 200;
const nameOf = (c) => c.name || lookup("es", `categories.default.${c.key}`) || c.key || c.id;
const strip = ({ seq: _seq, created_by: _by, ...row }) => row;

/**
 * @param {{ spaces: string[], personal: string, userId: string }} who
 * @param {string} categoryId a category of the person's personal space
 * @param {{ to?: string, history?: boolean }} body `to`: the shared space (needed with more than one)
 */
export async function shareCategory(db, who, categoryId, body, now = Date.now()) {
  const from = who.personal;
  const shared = (await db.all(`SELECT id FROM spaces WHERE kind = 'shared' AND id IN (${who.spaces.map(() => "?").join(",")})`, who.spaces)).map((s) => s.id);
  const to = typeof body?.to === "string" ? body.to : shared.length === 1 ? shared[0] : null;
  if (!to || !shared.includes(to)) throw new ValidationError("invalid_space", "to");
  const history = body?.history === true;
  const cat = await db.first("SELECT * FROM categories WHERE space_id = ? AND id = ? AND deleted = 0", [from, categoryId]);
  if (!cat) throw new ValidationError("invalid_category", "id");

  // The same category there already (same id, or the same name): use it instead of a second one.
  const there = await db.all("SELECT * FROM categories WHERE space_id = ? AND deleted = 0", [to]);
  const same = there.find((c) => c.id === cat.id) ?? there.find((c) => merchantKey(nameOf(c)) === merchantKey(nameOf(cat)));
  const target = same ? strip(same) : { ...strip(cat), id: cat.id, space_id: to, deleted: false, updated_at: now };
  const changes = same ? {} : { categories: [target] };
  if (!history) {
    if (!same) await push(db, changes, who, now);
    return { space_id: to, id: target.id, moved: 0, kept: true };
  }

  // Movements paid from a pot stay personal (the pot decides first), and so does the category then.
  const txs = await db.all("SELECT * FROM transactions WHERE space_id = ? AND category_id = ? AND deleted = 0", [from, cat.id]);
  const moving = txs.filter((t) => !t.pot_id);
  const used = txs.length > moving.length || (await usedElsewhere(db, from, cat.id));
  const rows = moving.flatMap((t) => {
    const row = { ...strip(t), needs_review: Boolean(t.needs_review), updated_at: now };
    const card = t.account_id ? (t.account_space_id || from) : null;
    return [
      { ...row, deleted: true },
      { ...row, space_id: to, category_id: target.id, account_space_id: card === to ? null : card, deleted: false },
    ];
  });
  for (let i = 0; i === 0 || i < rows.length; i += CHUNK * 2) {
    const part = { ...(i === 0 ? changes : {}), transactions: rows.slice(i, i + CHUNK * 2) };
    if (i + CHUNK * 2 >= rows.length && !used) part.categories = [...(part.categories ?? []), { ...strip(cat), deleted: true, updated_at: now }];
    if (Object.values(part).some((l) => l.length)) await push(db, part, who, now);
  }
  return { space_id: to, id: target.id, moved: moving.length, kept: used };
}

/** Whether something else of the personal space still points to the category. */
async function usedElsewhere(db, space, id) {
  if (await db.first("SELECT 1 FROM reminders WHERE space_id = ? AND category_id = ? AND deleted = 0", [space, id])) return true;
  for (const table of ["budgets", "plan_lines", "yearly_expenses"]) {
    const rows = await db.all(`SELECT category_ids FROM ${table} WHERE space_id = ? AND deleted = 0 AND category_ids IS NOT NULL`, [space]);
    if (rows.some((r) => idList(r.category_ids).includes(id))) return true;
  }
  return false;
}

function idList(v) {
  if (Array.isArray(v)) return v;
  try {
    const parsed = JSON.parse(v);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
