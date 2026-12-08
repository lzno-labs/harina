// Reconciling a bank or card statement with the movements already in harina
// (docs/design/mcp-statements.md). Pure functions: the MCP tools load the data and call these.
import { merchantKey } from "../public/insights.js";
import { parseAmount } from "../public/money.js";
import { sha256 } from "./crypto.js";

export const MAX_LINES = 300;
export const DEFAULT_DAYS = 3;
export const MAX_DAYS = 10;
/** An amount within this share of the statement's, with a similar merchant, is a possible match. */
const NEAR_AMOUNT = 0.15;
const NEAR_SIMILARITY = 0.5;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const IMPORT_KEY = /^[a-f0-9]{40}$/;

export class LineError extends Error {
  constructor(index, key) {
    super(key);
    this.index = index;
    this.key = key;
  }
}

/** Never store a full card number: keep only the last four digits of a long run of digits. */
export function maskCard(card) {
  if (typeof card !== "string") return null;
  const masked = card.replace(/\d[\d\s*•-]{6,}\d/g, (run) => `••${run.replace(/\D/g, "").slice(-4)}`).trim();
  return masked ? masked.slice(0, 100) : null;
}

const words = (s) => new Set(merchantKey(s).split(" ").filter((w) => w.length >= 3 && !/^\d+$/.test(w)));

/** Share of the shorter name's words found in the other one, 0 to 1. */
export function similarity(a, b) {
  const x = words(a);
  const y = words(b);
  if (!x.size || !y.size) return 0;
  let common = 0;
  for (const w of x) if (y.has(w) || [...y].some((v) => v.startsWith(w) || w.startsWith(v))) common++;
  return common / Math.min(x.size, y.size);
}

function dayNumber(day) {
  return Math.round(Date.parse(`${day}T00:00:00Z`) / 86400000);
}

/**
 * Checks and normalizes statement lines. Each line: date (AAAA-MM-DD), amount (positive),
 * currency, direction ("charge" or "credit"), description, and optional card, holder, reference.
 */
export function normalizeLines(lines, defaultCurrency) {
  if (!Array.isArray(lines) || !lines.length) throw new LineError(null, "mcp.errors.lines");
  if (lines.length > MAX_LINES) throw new LineError(null, "mcp.errors.tooManyLines");
  return lines.map((l, index) => {
    if (!l || typeof l !== "object") throw new LineError(index, "mcp.errors.invalid");
    if (typeof l.date !== "string" || !DAY.test(l.date) || Number.isNaN(Date.parse(l.date))) throw new LineError(index, "mcp.errors.date");
    const currency = l.currency ?? defaultCurrency;
    if (currency !== "CRC" && currency !== "USD") throw new LineError(index, "mcp.errors.currency");
    const minor = parseAmount(String(l.amount ?? "").replace(/^-/, ""), currency);
    if (minor === null || minor <= 0) throw new LineError(index, "mcp.errors.amount");
    const direction = l.direction ?? (String(l.amount ?? "").trim().startsWith("-") ? "credit" : "charge");
    if (direction !== "charge" && direction !== "credit") throw new LineError(index, "mcp.errors.direction");
    const text = (v, max) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
    return {
      index,
      date: l.date,
      minor,
      currency,
      kind: direction === "credit" ? "income" : "expense",
      description: text(l.description, 200),
      card: maskCard(l.card),
      holder: text(l.holder, 100),
      reference: text(l.reference, 100),
    };
  });
}

/**
 * A stable key per statement line, so adding the same line twice never duplicates it. Identical
 * lines in one statement (two equal coffees the same day) are told apart by their order.
 */
export async function importKeys(lines) {
  const seen = new Map();
  const out = [];
  for (const l of lines) {
    const base = [l.date, l.currency, l.minor, l.kind, merchantKey(l.description), merchantKey(l.card), merchantKey(l.holder), l.reference ?? ""].join("|");
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    out.push((await sha256(`statement:${base}|${n}`)).slice(0, 40));
  }
  return out;
}

export const importId = (key) => `st-${key}`;

/**
 * Pairs statement lines with movements. `txs` are live movements with `day` (local date) set;
 * `imported` maps import ids to rows already stored (live or deleted).
 * Returns, by line index: matched (with the movement), possible (amount differs), deleted (an
 * earlier import the person deleted) or missing; plus the movements of the period with no line.
 */
export function reconcile(lines, keys, txs, imported, days = DEFAULT_DAYS) {
  const byLine = new Map();
  const used = new Set();
  // 1. Lines added before through this flow, found by their key.
  lines.forEach((l, i) => {
    const row = imported.get(importId(keys[i]));
    if (!row) return;
    if (row.deleted) byLine.set(i, { status: "deleted" });
    else if (!used.has(row.id)) {
      used.add(row.id);
      byLine.set(i, { status: "matched", tx: row, how: "imported" });
    }
  });
  // 2. Same amount, currency and kind within the date window; closest date, then closest name.
  const pairs = [];
  lines.forEach((l, i) => {
    if (byLine.has(i)) return;
    const d = dayNumber(l.date);
    for (const tx of txs) {
      if (used.has(tx.id) || tx.currency !== l.currency || tx.kind !== l.kind) continue;
      const gap = Math.abs(dayNumber(tx.day) - d);
      if (gap > days) continue;
      const sim = similarity(l.description, tx.merchant ?? tx.note);
      if (tx.amount_minor === l.minor) pairs.push({ i, tx, score: gap * 10 - sim * 5 });
    }
  });
  pairs.sort((a, b) => a.score - b.score);
  for (const p of pairs) {
    if (byLine.has(p.i) || used.has(p.tx.id)) continue;
    used.add(p.tx.id);
    byLine.set(p.i, { status: "matched", tx: p.tx, how: "amount" });
  }
  // 3. A similar merchant with a different amount: a typo or a tip, for the person to decide.
  lines.forEach((l, i) => {
    if (byLine.has(i)) return;
    const d = dayNumber(l.date);
    let best = null;
    for (const tx of txs) {
      if (used.has(tx.id) || tx.currency !== l.currency || tx.kind !== l.kind) continue;
      const gap = Math.abs(dayNumber(tx.day) - d);
      if (gap > days || Math.abs(tx.amount_minor - l.minor) > l.minor * NEAR_AMOUNT) continue;
      const sim = similarity(l.description, tx.merchant ?? tx.note);
      if (sim < NEAR_SIMILARITY) continue;
      const score = gap * 10 - sim * 5;
      if (!best || score < best.score) best = { tx, score };
    }
    if (best) {
      used.add(best.tx.id);
      byLine.set(i, { status: "possible", tx: best.tx });
    } else byLine.set(i, { status: "missing" });
  });
  // 4. Movements of the statement's dates and currencies that no line explains.
  const first = lines.reduce((m, l) => (l.date < m ? l.date : m), lines[0].date);
  const last = lines.reduce((m, l) => (l.date > m ? l.date : m), lines[0].date);
  const currencies = new Set(lines.map((l) => l.currency));
  const kinds = new Set(lines.map((l) => l.kind));
  const unexplained = txs.filter((tx) => !used.has(tx.id) && tx.day >= first && tx.day <= last && currencies.has(tx.currency) && kinds.has(tx.kind));
  return { byLine, unexplained, period: { from: first, to: last } };
}
