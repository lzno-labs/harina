// harina web client: a small single page app over the same sync API the iPhone uses.
import { applyI18n, loadLocale, region, t } from "./i18n.js";
import { formatMoney, minorToInput, parseAmount } from "./money.js";
import { createPasskey, getPasskey, supported } from "./webauthn.js";
import qrcode from "./vendor/qrcode-generator-2.0.4.js";
import { aporteLines, budgetStatus, calibrate, cardCycle, chargedTo, contributions, copyPlan, decide, detectRecurring, fixedId, keyedBySpace, liveStats, loanProjection, merchantKey, movementSpace, planStatus, potAccounts, potBalance, projectMonth, reminderStatus, trainCategoryModel, uidOf, withChoices, yearlySetAside, yearlyStatus } from "./insights.js";

const CURRENCIES = ["CRC", "USD"];
const state = {
  origin: "",
  accounts: new Map(),
  categories: new Map(),
  transactions: new Map(),
  month: monthOf(new Date()),
  currency: null,
  filter: "all",
  query: "",
  back: "#/",
  devices: [],
  connections: 0,
  // Every row of every space the person is in, keyed by "space:id" (docs/design/people-and-spaces.md).
  all: { accounts: new Map(), categories: new Map(), transactions: new Map(), reminders: new Map(), budgets: new Map(), pots: new Map(), plan_lines: new Map(), yearly_expenses: new Map(), fixed_choices: new Map() },
  reminders: new Map(),
  budgets: new Map(),
  pots: new Map(),
  plan_lines: new Map(),
  yearly_expenses: new Map(),
  fixed_choices: new Map(),
  prefill: null,
  spaces: [],
  space: null,
};
const app = document.getElementById("app");
let main;

// ---------- DOM helpers ----------

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  setAttrs(el, attrs);
  for (const c of children.flat(Infinity)) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

function setAttrs(el, attrs) {
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    // docs/design/one-view.md: a handler runs in the space it was drawn in, and a link opens there.
    if (k.startsWith("on")) el.addEventListener(k.slice(2), inSpaceOf(v));
    else if (k === "href") el.setAttribute(k, link(v));
    else if (k === "text") el.textContent = v;
    else if (k === "bg") el.style.background = v;
    else if (k === "pct") el.style.width = `${v}%`; // through the CSSOM: the CSP forbids style attributes
    else if (k === "width") el.style.width = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
}

const SVGNS = "http://www.w3.org/2000/svg";
function s(tag, attrs = {}, ...children) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) el.setAttribute(k, v);
  for (const c of children.flat()) if (c) el.append(c);
  return el;
}

const ICONS = {
  home: "M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z",
  list: "M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01",
  plus: "M12 5v14M5 12h14",
  inbox: "M22 12h-6l-2 3h-4l-2-3H2M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z",
  settings: "M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6",
  left: "M15 18l-6-6 6-6",
  right: "M9 18l6-6-6-6",
  down: "M12 5v14M19 12l-7 7-7-7",
  up: "M12 19V5M5 12l7-7 7 7",
  search: "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.35-4.35",
  zap: "M13 2 3 14h9l-1 8 10-12h-9z",
  spark: "M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z",
  phone: "M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM11 18h2",
  download: "M12 3v12M7 10l5 5 5-5M5 21h14",
  key: "M21 2l-2 2m-7.6 7.6a5.5 5.5 0 1 1-7.78 7.78 5.5 5.5 0 0 1 7.78-7.78zm0 0L15.5 7.5m0 0 3 3L22 7l-3-3m-3.5 3.5L19 4",
  logout: "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9",
  check: "M20 6 9 17l-5-5",
  card: "M2 7a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2zM2 10h20",
  tag: "M20.59 13.41 13.42 20.58a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82zM7 7h.01",
  trash: "M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6",
  edit: "M12 20h9M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z",
  shield: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z",
  users: "M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75",
  move: "M5 9l-3 3 3 3M9 5l3-3 3 3M15 19l-3 3-3-3M19 9l3 3-3 3M2 12h20M12 2v20",
  bell: "M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.73 21a2 2 0 0 1-3.46 0",
  piggy: "M19 7c-1.5-1.5-4-2-7-2-5 0-8 3-8 7 0 2 1 4 3 5v3h3v-2h4v2h3v-3c1-.6 2-1.5 2.5-2.5H21v-4h-1.5c-.2-1-.7-2-1.5-2.6zM16 10h.01",
};

function icon(name) {
  return s("svg", { class: "icon", viewBox: "0 0 24 24", "aria-hidden": "true" }, s("path", { d: ICONS[name] }));
}

/** The app icon, the same as the iPhone's: a brown circle on cream (public/icon.svg). */
function logo() {
  return s("svg", { viewBox: "0 0 64 64", "aria-hidden": "true" },
    s("rect", { width: "64", height: "64", rx: "14", fill: "#fbfaf7" }), s("circle", { cx: "32", cy: "32", r: "18.75", fill: "#8a5a12" }));
}

function toast(text) {
  const el = document.getElementById("toast");
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (el.hidden = true), 2600);
}

// ---------- API ----------

class ApiError extends Error {}

async function api(path, { method = "GET", body } = {}) {
  let r;
  try {
    r = await fetch(path, {
      method,
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
      credentials: "same-origin",
    });
  } catch {
    throw new ApiError("offline");
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(data.error || "generic");
  return data;
}

function errorText(e) {
  if (e instanceof ApiError && e.message === "offline") return t("app.offline");
  if (e?.name === "NotAllowedError") return t("errors.passkey_cancelled");
  const key = `errors.${e?.message}`;
  return t(key) === key ? t("errors.generic") : t(key);
}

async function guarded(fn) {
  try {
    await fn();
  } catch (e) {
    if (e instanceof ApiError && e.message === "unauthorized") return boot();
    toast(errorText(e));
  }
}

// ---------- dates and data ----------

function monthOf(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
const localMonth = (iso) => monthOf(new Date(iso));
function shiftMonth(ym, delta) {
  const [y, m] = ym.split("-").map(Number);
  return monthOf(new Date(y, m - 1 + delta, 1));
}
const monthDate = (ym) => new Date(`${ym}-15T12:00:00`);
const fmtMonthName = (ym) => new Intl.DateTimeFormat(region, { month: "long" }).format(monthDate(ym));
const fmtMonth = (ym) => {
  const d = monthDate(ym);
  const name = new Intl.DateTimeFormat(region, { month: "short" }).format(d).replace(".", "");
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} ${d.getFullYear()}`;
};
const fmtDateTime = (ms) => new Intl.DateTimeFormat(region, { dateStyle: "medium", timeStyle: "short" }).format(new Date(ms));
const fmtPct = (x) => new Intl.NumberFormat(region, { style: "percent", maximumFractionDigits: 0 }).format(x);
function dateInputValue(iso) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function dayLabel(iso) {
  const d = new Date(iso);
  const key = dateInputValue(iso);
  const today = new Date();
  if (key === dateInputValue(today.toISOString())) return t("month.today");
  if (key === dateInputValue(new Date(today.getTime() - 864e5).toISOString())) return t("month.yesterday");
  return new Intl.DateTimeFormat(region, { weekday: "short", day: "numeric", month: "short" }).format(d);
}
const money = (minor, cur) => formatMoney(minor, cur, region);

const live = (map) => [...map.values()].filter((r) => !r.deleted);
const liveTx = () => live(state.transactions);

// ---------- decision model and recurring expenses (public/insights.js) ----------

let insightsBy = {};
let brainCache = null;

/** Recurring list and live stats of the space in view, rebuilt only when the data changes. */
function insights() {
  if (insightsBy[state.space]) return insightsBy[state.space];
  const txs = [...state.transactions.values()];
  const out = {
    // With the person's answer: only "yes" counts as fixed (docs/design/fixed-charge-confirmation.md).
    recurring: withChoices(detectRecurring(txs, new Date()), [...state.fixed_choices.values()]),
    stats: liveStats(txs),
  };
  insightsBy[state.space] = out;
  return out;
}

/**
 * One decision model over every category the person has, personal and shared, keyed "<space>:<id>"
 * (docs/design/shared-by-category.md). A shared category needs more confidence to be assigned alone.
 */
function brain() {
  if (brainCache) return brainCache;
  const txs = keyedBySpace([...state.all.transactions.values()]);
  const cats = allLive("categories");
  const active = new Set(cats.map((c) => uidOf(c.space_id, c.id)));
  const shared = new Set(cats.filter((c) => isSharedSpace(c.space_id)).map((c) => uidOf(c.space_id, c.id)));
  brainCache = { model: trainCategoryModel(txs, active), calibration: calibrate(txs, active), shared };
  return brainCache;
}

/**
 * The model's answer for a payment: band, best category and the categories ranked by probability.
 * `spaces`, when given, limits the answer to those spaces' categories.
 */
function categoryDecision(tx, spaces = null) {
  const { model, calibration, shared } = brain();
  const d = decide(model, calibration, tx, shared);
  const pick = (uid) => {
    const c = uid ? state.all.categories.get(uid) : null;
    return c && !c.deleted && (!spaces || spaces.has(c.space_id)) ? c : null;
  };
  const best = d.band === "ask" ? null : pick(d.categoryId);
  return { ...d, best, rankedCategories: d.ranked.map((r) => pick(r.id)).filter(Boolean) };
}

function suggestCategory(merchant, spaces = null) {
  return categoryDecision({ merchant, card: null, amount_minor: null, currency: null }, spaces).best;
}

/** How a category was set: kept automatic only if it did not change; a changed automatic one is a correction. */
function categoryAutoAfter(tx, newCategory) {
  if ((tx.category_auto ?? 0) === 1) return tx.category_id === newCategory ? 1 : 2;
  return tx.category_auto ?? 0;
}

const needsReview = (tx) => !tx.deleted && (tx.needs_review || (tx.kind === "expense" && !tx.category_id));

// ---------- category look ----------

// Suggested categories, same keys and ids (`default-<key>`) on the web, the iPhone and the server.
// The first seven are on by default (PRD); the rest are suggestions the person can add.
export const CATALOG = [
  ["food", "🍽️", "#ff8a4c", "#ff5f6d", true],
  ["groceries", "🛒", "#22c58b", "#0ea5a4", true],
  ["transport", "🚗", "#4c8dff", "#6a5cff", true],
  ["home", "🏠", "#a77bff", "#d061ff", true],
  ["health", "💊", "#ff5c8a", "#ff3f5f", true],
  ["entertainment", "🎬", "#ffc23d", "#ff8f3d", true],
  ["other", "📦", "#8e97a8", "#5f6779", true],
  ["coffee", "☕", "#c08457", "#8a5a3b", false],
  ["utilities", "💡", "#facc15", "#f59e0b", false],
  ["subscriptions", "🔁", "#38bdf8", "#6366f1", false],
  ["clothing", "👕", "#f472b6", "#db2777", false],
  ["pets", "🐶", "#fb923c", "#ea580c", false],
  ["education", "📚", "#60a5fa", "#2563eb", false],
  ["travel", "✈️", "#22d3ee", "#0891b2", false],
  ["gifts", "🎁", "#f87171", "#dc2626", false],
  ["personal", "💇", "#e879f9", "#a855f7", false],
  ["kids", "🧸", "#fbbf24", "#d97706", false],
  ["sports", "🏋️", "#4ade80", "#16a34a", false],
  ["salary", "💼", "#34d399", "#059669", false],
].map(([key, glyph, from, to, on]) => ({ key, glyph, from, to, on }));
const CATALOG_BY_KEY = Object.fromEntries(CATALOG.map((c) => [c.key, c]));
const PALETTE = [["#14b8a6", "#0891b2"], ["#f97316", "#ef4444"], ["#6366f1", "#a855f7"], ["#ec4899", "#f43f5e"], ["#84cc16", "#16a34a"], ["#0ea5e9", "#2563eb"], ["#eab308", "#f97316"]];
export const COLORS = ["#ff5f6d", "#ff8a4c", "#f59e0b", "#eab308", "#22c58b", "#14b8a6", "#0ea5e9", "#4c8dff", "#6366f1", "#a855f7", "#ec4899", "#8e97a8"];
export const EMOJIS = ["🍽️", "🛒", "🚗", "🏠", "💊", "🎬", "📦", "☕", "🍔", "🍕", "🍺", "⛽", "🚌", "🅿️", "💡", "📱", "🔁", "👕", "👟", "🐶", "📚", "✈️", "🏖️", "🎁", "💇", "🧸", "🏋️", "⚽", "🎮", "🎵", "💻", "🔧", "🏥", "🦷", "💼", "💰", "🏦", "❤️", "⛪", "🌱"];

function categoryName(c) {
  if (!c) return t("categories.uncategorized");
  return c.name || t(`categories.default.${c.key}`);
}

/** Darker shade of a #rrggbb color, for the tile gradient. */
function shade(hex, f = 0.72) {
  const n = parseInt(hex.slice(1), 16);
  const c = (v) => Math.round(v * f).toString(16).padStart(2, "0");
  return `#${c(n >> 16)}${c((n >> 8) & 255)}${c(n & 255)}`;
}

function look(c) {
  if (!c) return { glyph: "?", from: "#9aa1b4", to: "#6b7389" };
  const base = c.key && CATALOG_BY_KEY[c.key];
  let from, to;
  if (c.color) [from, to] = [c.color, shade(c.color)];
  else if (base) [from, to] = [base.from, base.to];
  else {
    let n = 0;
    for (const ch of c.id) n = (n * 31 + ch.charCodeAt(0)) >>> 0;
    [from, to] = PALETTE[n % PALETTE.length];
  }
  const glyph = c.icon || base?.glyph || (categoryName(c).trim()[0] ?? "?").toUpperCase();
  return { glyph, from, to };
}

function tile(c, cls = "tile") {
  const l = look(c);
  return h("span", { class: cls, bg: `linear-gradient(135deg, ${l.from}, ${l.to})`, "aria-hidden": "true", text: l.glyph });
}

function txTile(tx) {
  if (tx.kind === "saving" || tx.kind === "withdrawal") {
    return h("span", { class: "tile", bg: "linear-gradient(135deg, #22d3ee, #0891b2)", "aria-hidden": "true" }, icon(tx.kind === "saving" ? "down" : "up"));
  }
  if (tx.kind === "income" && !tx.category_id) {
    return h("span", { class: "tile", bg: "linear-gradient(135deg, #34e0a1, #0fb57a)", "aria-hidden": "true" }, icon("down"));
  }
  return tile(state.categories.get(tx.category_id));
}

// ---------- data sync ----------

// docs/design/one-view.md: there is no selected space. Every row keeps its space; a screen draws a
// space at a time with withSpace(), and the route `#/s/<space>/…` opens any page in one space.

const ENTITIES = Object.keys(state.all);
const emptyMaps = () => Object.fromEntries(ENTITIES.map((e) => [e, new Map()]));
let bySpace = {};

const personalId = () => (state.spaces.find((sp) => sp.kind === "personal") ?? state.spaces[0])?.id ?? null;
const sharedSpaces = () => state.spaces.filter((sp) => sp.kind === "shared");
const spaceOf = (id) => state.spaces.find((sp) => sp.id === id);
const meId = () => state.spaces.flatMap((sp) => sp.members ?? []).find((m) => m.me)?.id ?? null;
/** Every live row of an entity in every space, or in one. */
const allLive = (entity, spaceId = null) => [...state.all[entity].values()].filter((r) => !r.deleted && (!spaceId || r.space_id === spaceId));

/** Rows per space; `state.<entity>` are the maps of the space in view. */
function rebuild() {
  bySpace = {};
  for (const sp of state.spaces) bySpace[sp.id] = emptyMaps();
  for (const e of ENTITIES) for (const r of state.all[e].values()) bySpace[r.space_id]?.[e].set(r.id, r);
  insightsBy = {};
  brainCache = null;
  useSpace(bySpace[state.space] ? state.space : personalId(), true);
}

/** Puts a space in view: the views read `state.<entity>` and save new rows there. */
function useSpace(id, force = false) {
  if (!force && id === state.space) return;
  state.space = id;
  const maps = bySpace[id] ?? emptyMaps();
  for (const e of ENTITIES) state[e] = maps[e];
}

/** Draws something in a space, then puts back the space that was in view. */
function withSpace(id, fn) {
  const prev = state.space;
  useSpace(id);
  try {
    return fn();
  } finally {
    useSpace(prev);
  }
}

/** A handler that runs in the space its element was drawn in. */
function inSpaceOf(fn) {
  const sp = state.space;
  return (e) => {
    useSpace(sp);
    return fn(e);
  };
}

/** A link drawn in a shared space opens there: `#/plan/sobres` becomes `#/s/<id>/plan/sobres`. */
function link(href) {
  if (typeof href !== "string" || !href.startsWith("#/") || !state.space || state.space === personalId()) return href;
  if (href.startsWith("#/s/") || href.startsWith("#/unirme") || /^#\/ajustes(\/(cuenta|espacios|iphones|conexiones|datos))?$/.test(href)) return href;
  return `#/s/${state.space}${href.slice(1)}`;
}

function applyRecords(records, spaces) {
  if (spaces) {
    state.spaces = spaces;
    // A space the person left or that was deleted disappears with its rows.
    const ids = new Set(spaces.map((sp) => sp.id));
    for (const entity of ENTITIES) for (const [k, r] of state.all[entity]) if (!ids.has(r.space_id)) state.all[entity].delete(k);
  }
  for (const [entity, rows] of Object.entries(records)) for (const r of rows) state.all[entity]?.set(`${r.space_id}:${r.id}`, r);
  rebuild();
}

async function loadAll() {
  let since = 0;
  for (const entity of ENTITIES) state.all[entity].clear();
  for (;;) {
    const r = await api(`/api/sync?since=${since}`);
    applyRecords(r.records, r.spaces);
    since = r.seq;
    if (!r.more) break;
  }
}

/** Saves a row in its space, or in the space in view when it is new. */
async function save(entity, record) {
  const r = await api("/api/sync", { method: "POST", body: { changes: { [entity]: [{ space_id: state.space, ...record, updated_at: Date.now() }] } } });
  applyRecords(r.records);
}

/** Moves an account to another space: a tombstone here, the same row there. */
async function moveTo(entity, record, spaceId) {
  const now = Date.now();
  const changes = { [entity]: [{ ...record, deleted: true, updated_at: now }, { ...record, space_id: spaceId, updated_at: now, deleted: false }] };
  const r = await api("/api/sync", { method: "POST", body: { changes } });
  applyRecords(r.records);
}

const spaceName = (sp) => (sp?.kind === "personal" ? t("spaces.personal") : (sp?.name ?? ""));
const isSharedSpace = (id) => spaceOf(id)?.kind === "shared";
/** The other members of a space, by name. */
const othersIn = (sp) => new Intl.ListFormat(region, { type: "conjunction" }).format((sp?.members ?? []).filter((m) => !m.me).map((m) => m.name ?? t("spaces.someone")));

/** «Compartidas con Ana», or «Compartidas en Casa» while nobody else is in it. */
function sharedTitle(sp) {
  const others = othersIn(sp);
  return others ? t("categories.sharedWith", { names: others }) : t("categories.sharedIn", { name: spaceName(sp) });
}

/**
 * The categories to pick from, in sections: the person's own first, then each shared space's
 * (docs/design/shared-by-category.md). With `only`, just that space's.
 */
function categorySections(only = null) {
  const byName = (a, b) => categoryName(a).localeCompare(categoryName(b), region);
  const list = only ? [spaceOf(only)].filter(Boolean) : [...state.spaces].sort((a, b) => (a.kind === "personal" ? -1 : b.kind === "personal" ? 1 : 0));
  return list
    .map((sp) => ({ title: multi() && sp.kind === "shared" ? sharedTitle(sp) : multi() && !only ? t("categories.yours") : null, shared: sp.kind === "shared", cats: allLive("categories", sp.id).sort(byName) }))
    .filter((x) => x.cats.length);
}

/**
 * Saves a movement where it lives now: in its space, or, when its pot, card or category took it to
 * another one, as a tombstone there and the same row here (docs/design/shared-by-category.md).
 */
async function saveMovement(old, row) {
  const now = Date.now();
  const moved = old && old.space_id !== row.space_id;
  const changes = { transactions: [...(moved ? [{ ...old, deleted: true, updated_at: now }] : []), { ...row, deleted: false, updated_at: now }] };
  const r = await api("/api/sync", { method: "POST", body: { changes } });
  applyRecords(r.records);
  if (moved && isSharedSpace(old.space_id) && !isSharedSpace(row.space_id)) toast(t("spaces.backToPersonal", { names: othersIn(spaceOf(old.space_id)) }));
}
const currentSpace = () => spaceOf(state.space);
const multi = () => state.spaces.length > 1;

/** Who else sees a space: «Lo ve Ana», or «Solo tú» (docs/design/one-view.md). */
function whoSees(sp) {
  const others = (sp?.members ?? []).filter((m) => !m.me).map((m) => m.name ?? t("spaces.someone"));
  return others.length ? t("spaces.seenBy", { names: new Intl.ListFormat(region, { type: "conjunction" }).format(others) }) : t("spaces.onlyYou");
}

/** The tag of a shared row in a merged list: «Casa». Nothing for the personal space. */
function spaceTag(spaceId) {
  const sp = spaceOf(spaceId);
  return multi() && sp?.kind === "shared" ? h("span", { class: "space-tag" }, icon("users"), spaceName(sp)) : null;
}

/** "Ana" under a movement of a shared space when someone else added it. */
function addedBy(tx) {
  const sp = spaceOf(tx.space_id);
  if (sp?.kind !== "shared" || !tx.created_by) return null;
  const m = sp.members.find((x) => x.id === tx.created_by);
  return m && !m.me ? (m.name ?? t("spaces.someone")) : null;
}

/** The account a movement was paid with: its own, or «Tarjeta de Ana» when it is someone else's. */
function accountLabel(tx) {
  if (!tx.account_id) return null;
  const from = tx.account_space_id || tx.space_id;
  const acc = state.all.accounts.get(`${from}:${tx.account_id}`);
  if (acc && !acc.deleted) return acc.name;
  const owner = spaceOf(tx.space_id)?.members?.find((m) => m.personal === tx.account_space_id);
  return owner ? t("spaces.cardOf", { name: owner.name ?? t("spaces.someone") }) : null;
}

/** The derived «Aporte a Casa» lines of the personal plan (docs/adr/0009-money-across-spaces.md). */
function aporteFor(month) {
  if (currentSpace()?.kind !== "personal") return [];
  const spaces = sharedSpaces().map((sp) => ({ ...sp, lines: allLive("plan_lines", sp.id), txs: allLive("transactions", sp.id) }));
  return aporteLines(spaces, meId(), month).map((l) => ({ ...l, name: t("plan.shareName", { name: l.name }) }));
}

/** The space's plan for a month; the personal one includes the aporte lines. */
function planOf(month, lines = live(state.plan_lines), yearly = live(state.yearly_expenses)) {
  return planStatus(lines, yearly, liveTx(), month, new Date(), aporteFor(month));
}

// ---------- shell ----------

const NAV = [
  ["#/", "home", "nav.month"],
  ["#/movimientos", "list", "nav.movements"],
  ["#/nuevo", "plus", "nav.add"],
  ["#/plan", "calendar", "nav.plan"],
  ["#/ajustes", "settings", "nav.settings"],
];

function shell() {
  const pending = allLive("transactions").filter(needsReview).length;
  const badge = (href) => (href === "#/movimientos" && pending ? h("span", { class: "dot num", text: String(pending) }) : null);
  const side = h(
    "nav",
    { class: "side", "aria-label": t("app.name") },
    h("div", { class: "logo" }, logo(), t("app.name")),
    NAV.filter(([href]) => href !== "#/nuevo").map(([href, ic, key]) => h("a", { href }, icon(ic), t(key), badge(href))),
    h("a", { href: "#/nuevo", class: "cta" }, icon("plus"), t("nav.add")),
  );
  const bar = h(
    "nav",
    { class: "tabbar", "aria-label": t("app.name") },
    NAV.map(([href, ic, key]) =>
      href === "#/nuevo"
        ? h("a", { href, "aria-label": t(key) }, h("span", { class: "fab" }, icon("plus")))
        : h("a", { href }, icon(ic), t(key), badge(href)),
    ),
  );
  main = h("main", { id: "main" });
  app.replaceChildren(h("div", { class: "shell" }, side, main), bar);
}

function markNav() {
  const { hash } = route();
  // docs/design/ux-journeys.md, phase 2: the review queue belongs to Movements, the money tools to Plan.
  const base = hash.startsWith("#/editar") || hash === "#/revisar"
    ? "#/movimientos"
    : hash.startsWith("#/ajustes")
      ? "#/ajustes"
      : hash.startsWith("#/plan") || hash === "#/pagos" || hash === "#/fijos"
        ? "#/plan"
        : hash;
  for (const a of document.querySelectorAll(".side a, .tabbar a")) {
    if (a.getAttribute("href") === base) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
}

function render(...content) {
  main.replaceChildren(h("div", { class: "fade-in" }, spaceBar(), ...content));
  markNav();
  window.scrollTo(0, 0);
}

/** Inside one shared space (`#/s/<id>/…`): its name, who sees it, and the way back. */
function spaceBar() {
  const sp = state.only ? spaceOf(state.only) : null;
  if (!sp) return null;
  const page = route().hash;
  const back = ["#/movimientos", "#/plan", "#/pagos"].includes(page) ? page : "#/";
  return h("div", { class: "space-bar" },
    // The same page with every space; a button, since links drawn here open in this space.
    h("button", { type: "button", class: "link-btn", onclick: () => (location.hash = back) }, icon("left"), t(back === "#/" ? "spaces.backToMonth" : "spaces.backToAll")),
    h("span", { class: "space-tag" }, icon("users"), spaceName(sp)),
    h("small", { class: "muted", text: whoSees(sp) }));
}

// ---------- auth screens ----------

function authScreen(...content) {
  app.replaceChildren(h("div", { class: "auth" }, h("div", { class: "auth-card fade-in" }, h("div", { class: "logo" }, logo(), t("app.name")), ...content)));
}

function features() {
  const f = (emoji, from, to, key) => h("div", {}, h("span", { class: "tile", bg: `linear-gradient(135deg, ${from}, ${to})`, text: emoji }), t(key));
  return h(
    "div",
    { class: "feature-list" },
    f("⚡", "#ffb547", "#ff7a45", "setup.features.applePay"),
    f("₡", "#22c58b", "#0ea5a4", "setup.features.currencies"),
    f("🔒", "#8b5cf6", "#6366f1", "setup.features.private"),
  );
}

function passkeySignup(body = {}) {
  return guarded(async () => {
    if (!supported()) throw new Error("passkey_unsupported");
    const { challengeId, options } = await api("/api/auth/register/options", { method: "POST", body });
    const response = await createPasskey(options);
    await api("/api/auth/register/verify", { method: "POST", body: { ...body, challengeId, response } });
    await boot();
  });
}

/** First person on a closed instance: the setup token creates the account. */
function viewSetup() {
  const token = h("input", { class: "input", name: "token", autocomplete: "one-time-code", required: true, placeholder: t("setup.token"), "aria-label": t("setup.token") });
  authScreen(
    h("h1", { text: t("setup.title") }),
    h("p", { text: t("setup.intro") }),
    features(),
    h(
      "form",
      {
        onsubmit: (e) => {
          e.preventDefault();
          passkeySignup({ setupToken: token.value });
        },
      },
      token,
      h("button", { class: "btn primary" }, icon("key"), t("setup.create")),
    ),
  );
}

/** "Al crear tu cuenta aceptas los términos y el aviso de privacidad", when the server publishes them. */
function legalLine(session) {
  const { privacy, terms } = session.legal ?? {};
  if (!privacy || !terms) return null;
  const link = (href, key) => h("a", { href, target: "_blank", rel: "noopener", text: t(key) });
  return h("p", { class: "legal-line" }, t("login.legalBefore"), link(terms, "login.terms"), t("login.legalAnd"), link(privacy, "login.privacy"), ".");
}

/** Sign in with a passkey, create an account (open sign-up) or use a code shown on the iPhone. */
function viewLogin(session) {
  const code = h("input", { class: "input", name: "code", autocomplete: "one-time-code", placeholder: t("login.codePlaceholder"), "aria-label": t("login.codePlaceholder") });
  authScreen(
    h("h1", { text: t("login.title") }),
    h("p", { text: t("login.subtitle") }),
    features(),
    h(
      "div",
      { class: "auth-actions" },
      h(
        "button",
        {
          class: "btn primary",
          onclick: () =>
            guarded(async () => {
              if (!supported()) throw new Error("passkey_unsupported");
              const { challengeId, options } = await api("/api/auth/login/options", { method: "POST", body: {} });
              const response = await getPasskey(options);
              await api("/api/auth/login/verify", { method: "POST", body: { challengeId, response } });
              await boot();
            }),
        },
        icon("key"),
        t("login.button"),
      ),
      session.signup === "open" ? h("button", { class: "btn large", onclick: () => passkeySignup() }, icon("plus"), t("login.signup")) : null,
      session.signup === "open" ? legalLine(session) : null,
    ),
    h(
      "section",
      { class: "auth-code" },
      h("h2", { text: t("login.codeTitle") }),
      h("p", { text: t("login.codeHelp") }),
      h(
        "form",
        {
          class: "inline-form",
          onsubmit: (e) => {
            e.preventDefault();
            guarded(async () => {
              await api("/api/auth/web-code/redeem", { method: "POST", body: { code: code.value } });
              await boot();
            });
          },
        },
        code,
        h("button", { class: "btn large" }, t("login.codeButton")),
      ),
    ),
  );
}

// ---------- summary ----------

function monthTx(ym) {
  return liveTx().filter((tx) => localMonth(tx.occurred_at) === ym);
}

function usedCurrencies() {
  const set = new Set(liveTx().map((tx) => tx.currency));
  return CURRENCIES.filter((c) => set.has(c)).concat([...set].filter((c) => !CURRENCIES.includes(c)));
}

function pickCurrency() {
  const used = usedCurrencies();
  if (state.currency && (used.includes(state.currency) || !used.length)) return state.currency;
  const spent = {};
  for (const tx of monthTx(state.month)) if (tx.kind === "expense") spent[tx.currency] = (spent[tx.currency] ?? 0) + 1;
  return Object.entries(spent).sort((a, b) => b[1] - a[1])[0]?.[0] ?? used[0] ?? "CRC";
}

/** Cumulative daily spending for a month, as an array indexed by day (0 = day 1). */
function cumulative(ym, cur) {
  const [y, m] = ym.split("-").map(Number);
  const days = new Date(y, m, 0).getDate();
  const perDay = new Array(days).fill(0);
  for (const tx of monthTx(ym)) if (tx.kind === "expense" && tx.currency === cur) perDay[new Date(tx.occurred_at).getDate() - 1] += tx.amount_minor;
  let acc = 0;
  return perDay.map((v) => (acc += v));
}

function paceChart(ym, cur) {
  const curr = cumulative(ym, cur);
  const prev = cumulative(shiftMonth(ym, -1), cur);
  const now = new Date();
  const isThis = ym === monthOf(now);
  const upto = isThis ? now.getDate() : curr.length;
  const W = 340, H = 140, P = 6;
  const max = Math.max(1, ...curr.slice(0, upto), ...prev) * 1.08;
  const days = Math.max(curr.length, prev.length);
  const x = (i) => P + (i / (days - 1)) * (W - 2 * P);
  const y = (v) => H - 18 - (v / max) * (H - 30);
  const path = (arr, n) => arr.slice(0, n).map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const curPath = path(curr, upto);
  const lastX = x(upto - 1), lastY = y(curr[upto - 1] ?? 0);
  const grid = [0.25, 0.5, 0.75].map((f) => s("line", { class: "grid-line", x1: 0, x2: W, y1: y(max * f / 1.08), y2: y(max * f / 1.08) }));
  const label = (i, anchor) => s("text", { x: x(i), y: H - 2, "text-anchor": anchor }, document.createTextNode(String(i + 1)));
  return s(
    "svg",
    { class: "chart", viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": t("month.pace") },
    s("defs", {},
      s("linearGradient", { id: "hgrad", x1: "0", x2: "1" }, s("stop", { offset: "0", "stop-color": "#ff9a3c" }), s("stop", { offset: ".6", "stop-color": "#ff4f6d" }), s("stop", { offset: "1", "stop-color": "#8b5cf6" })),
      s("linearGradient", { id: "harea", x1: "0", x2: "0", y1: "0", y2: "1" }, s("stop", { offset: "0", "stop-color": "#ff4f6d", "stop-opacity": ".28" }), s("stop", { offset: "1", "stop-color": "#ff4f6d", "stop-opacity": "0" })),
    ),
    grid,
    s("path", { class: "prev", d: path(prev, prev.length) }),
    s("path", { class: "area", d: `${curPath} L${lastX.toFixed(1)},${H - 18} L${x(0)},${H - 18} Z` }),
    s("path", { class: "cur", d: curPath }),
    s("circle", { class: "today", cx: lastX, cy: lastY, r: 5 }),
    label(0, "start"),
    label(Math.floor((days - 1) / 2), "middle"),
    label(days - 1, "end"),
  );
}

function donut(parts, total) {
  const R = 52, C = 2 * Math.PI * R;
  let offset = 0;
  const arcs = parts.map(({ value, color }) => {
    const len = (value / total) * C;
    const gap = parts.length > 1 ? Math.min(3, len / 3) : 0;
    const el = s("circle", { cx: 66, cy: 66, r: R, stroke: color, "stroke-dasharray": `${Math.max(0, len - gap)} ${C}`, "stroke-dashoffset": -offset, "stroke-linecap": "butt" });
    offset += len;
    return el;
  });
  return s("svg", { class: "donut", viewBox: "0 0 132 132", "aria-hidden": "true" }, s("circle", { class: "track", cx: 66, cy: 66, r: R }), arcs);
}

function viewMonth() {
  const cur = pickCurrency();
  state.currency = cur;
  const txs = monthTx(state.month);
  const sum = (list, kind) => list.filter((tx) => tx.kind === kind && tx.currency === cur).reduce((a, tx) => a + tx.amount_minor, 0);
  const spent = sum(txs, "expense");
  const earned = sum(txs, "income");

  // Same point of the previous month: up to today's day number when looking at the current month.
  const now = new Date();
  const prevYm = shiftMonth(state.month, -1);
  const isThis = state.month === monthOf(now);
  const prevCum = cumulative(prevYm, cur);
  const prevAt = isThis ? prevCum[Math.min(now.getDate(), prevCum.length) - 1] : prevCum[prevCum.length - 1];
  let vs;
  if (!prevAt) vs = spent ? h("span", { class: "pill" }, icon("spark"), t("month.vsNone")) : null;
  else {
    const diff = (spent - prevAt) / prevAt;
    const vars = { pct: fmtPct(Math.abs(diff)), month: fmtMonthName(prevYm) };
    vs = Math.abs(diff) < 0.005
      ? h("span", { class: "pill" }, t("month.vsSame", vars))
      : h("span", { class: "pill" }, icon(diff < 0 ? "down" : "up"), t(diff < 0 ? "month.vsLess" : "month.vsMore", vars));
  }

  const currencies = usedCurrencies();
  const curToggle =
    currencies.length > 1
      ? h(
          "span",
          { class: "cur-toggle", role: "group", "aria-label": t("month.currency") },
          currencies.map((c) => h("button", { "aria-pressed": String(c === cur), text: c, onclick: () => ((state.currency = c), viewMonth()) })),
        )
      : null;

  // «How am I doing?» (docs/design/ux-journeys.md): one sentence, what was spent against the plan,
  // and the one close number the plan page and the assistant also show.
  const projection = isThis ? projectMonth(liveTx(), insights().recurring.filter((r) => r.choice !== "no"), cur, now) : null;
  const plan = planOf(state.month).byCurrency.find((c) => c.currency === cur);
  const planned = plan && plan.level !== "none";
  const past = state.month < monthOf(now);
  const headline = planned
    ? t(`month.status.${past ? "past" : "now"}.${plan.level}`, { amount: money(Math.max(0, plan.plannedClose - plan.estimatedClose), cur) })
    : null;
  const close = planned ? plan.estimatedClose : projection && earned ? earned - projection.projected - (plan?.setAside ?? 0) : null;
  const ratio = planned && plan.plannedExpense ? spent / plan.plannedExpense : 0;
  const hero = h(
    "section",
    { class: `card hero${planned ? " tappable" : ""}`, ...(planned ? openOnClick(() => (location.hash = link("#/plan"))) : {}) },
    h("div", { class: "label" }, h("span", { text: t("month.spentIn", { month: fmtMonthName(state.month) }) }), curToggle),
    headline ? h("p", { class: `headline ${plan.level}`, text: headline }) : null,
    h("div", { class: "big num", text: money(spent, cur) }),
    planned && plan.plannedExpense
      ? h("div", { class: "hero-meter" },
          h("div", { class: "bar" }, h("i", { width: `${Math.min(100, Math.round(ratio * 100))}%` })),
          h("small", { class: "num", text: t("month.ofPlanned", { amount: money(plan.plannedExpense, cur) }) }))
      : vs,
    !planned && projection && spent ? h("p", { class: "projection num", text: t("month.projection", { amount: money(projection.projected, cur) }) }) : null,
    h(
      "div",
      { class: "hero-stats" },
      close !== null
        ? h("div", { class: "hero-stat" }, h("span", { text: t(past ? "month.closed" : "month.close") }), h("b", { class: "num", text: money(close, cur) }))
        : null,
      h("div", { class: "hero-stat" }, h("span", { text: t("month.income") }), h("b", { class: "num", text: money(earned, cur) })),
    ),
  );

  // The pace chart only once there is something to draw, this month or the one before.
  const chart = !spent && !prevCum[prevCum.length - 1] ? null : h(
    "section",
    { class: "card" },
    h("div", { class: "card-head" }, h("h2", { text: t("month.pace") })),
    paceChart(state.month, cur),
    h("div", { class: "legend" }, h("span", {}, h("i"), t("month.thisMonth")), h("span", {}, h("i", { class: "prev" }), t("month.lastMonth"))),
  );

  // Categories
  const byCat = new Map();
  for (const tx of txs) if (tx.kind === "expense" && tx.currency === cur) byCat.set(tx.category_id ?? "", (byCat.get(tx.category_id ?? "") ?? 0) + tx.amount_minor);
  const cats = [...byCat.entries()].sort((a, b) => b[1] - a[1]);
  const catCard = h(
    "section",
    { class: "card" },
    h("div", { class: "card-head" }, h("h2", { text: t("month.byCategory") })),
    cats.length
      ? [
          h(
            "div",
            { class: "donut-wrap" },
            donut(cats.map(([id, v]) => ({ value: v, color: look(state.categories.get(id)).from })), spent || 1),
            h("div", { class: "donut-center" }, h("span", { text: t("month.spentIn", { month: fmtMonthName(state.month) }) }), h("b", { class: "num", text: money(spent, cur) })),
          ),
          cats.map(([id, v]) => {
            const c = state.categories.get(id);
            const l = look(c);
            return h(
              "div",
              { class: "cat-row" },
              tile(c, "tile sm"),
              h("div", {}, h("div", { class: "name", text: categoryName(c) }), h("div", { class: "bar" }, h("i", { width: `${Math.max(2, (v / spent) * 100)}%`, bg: `linear-gradient(90deg, ${l.from}, ${l.to})` }))),
              h("div", {}, h("div", { class: "name num", text: money(v, cur) }), h("div", { class: "sub num", text: t("month.ofTotal", { pct: fmtPct(v / spent) }) })),
            );
          }),
        ]
      : h("div", { class: "empty" }, h("span", { class: "big-emoji", text: "🌾" }), h("b", { text: t("month.emptyTitle") }), t("month.empty")),
  );

  const recent = [...txs].sort((a, b) => b.occurred_at.localeCompare(a.occurred_at)).slice(0, 8);
  const recentCard = recent.length
    ? h("section", { class: "card span" }, h("div", { class: "card-head" }, h("h2", { text: t("month.recent") }), h("a", { href: "#/movimientos", text: t("month.seeAll") })), txGroups(recent))
    : null;

  render(
    h(
      "div",
      { class: "page-head" },
      h("div", {}, h("p", { class: "eyebrow", text: greeting() }), h("h1", { text: t(state.only ? "month.titleSpace" : multi() ? "month.titleYours" : "month.title", { name: spaceName(currentSpace()) }) })),
      h(
        "div",
        { class: "month-switch" },
        h("button", { class: "icon-btn", "aria-label": t("month.previous"), onclick: () => ((state.month = shiftMonth(state.month, -1)), viewMonth()) }, icon("left")),
        h("strong", { text: fmtMonth(state.month) }),
        h("button", { class: "icon-btn", "aria-label": t("month.next"), onclick: () => ((state.month = shiftMonth(state.month, 1)), viewMonth()) }, icon("right")),
      ),
    ),
    // The order follows the questions (docs/design/ux-journeys.md): how am I doing, what do I have to
    // do, where does the money go; the rest only when it has something to say.
    h("div", { class: "grid dash" }, state.only ? null : tabsNotice(), state.only ? null : startCard(), closeCard(), nudgeCard(cur), h("div", { class: "grid" }, hero, todayCard(), homeCard(), budgetsCard(cur), chart), h("div", { class: "grid" }, catCard, potsCard(), debtsCard()), recentCard),
  );
}

function dismissed(key) {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function dismiss(key) {
  try {
    localStorage.setItem(key, "1");
  } catch {
    // Per-browser convenience only.
  }
}

/**
 * One suggestion at the right moment (docs/design/onboarding.md): a fixed charge just found, an
 * envelope once there is some spending, a first savings pot once money came in.
 */
function nudgeCard(cur) {
  const ym = monthOf(new Date());
  const seenKey = (k) => `harina.nudge.${k}`;
  const card = (key, title, text, ...actions) =>
    h("section", { class: "card nudge" }, h("h2", { text: title }), h("p", { class: "muted", text }),
      h("div", { class: "nudge-actions" }, ...actions,
        h("button", { class: "btn ghost", text: t("nudge.notNow"), onclick: () => (dismiss(seenKey(key)), router()) })));
  // A charge that repeats is only a suggestion until the person says whether it is fixed.
  const fixed = insights().recurring.find((r) => r.choice === null && !dismissed(seenKey(`ask:${r.key}`)));
  if (fixed) {
    return card(`ask:${fixed.key}`, t("nudge.fixedTitle", { merchant: fixed.merchant }),
      t("nudge.fixedText", { count: fixed.count, cadence: t(CADENCE_KEY[fixed.cadence]), amount: money(fixed.amount, fixed.currency) }),
      h("button", { class: "btn", text: t("nudge.fixedYes"), onclick: () => guarded(async () => (await setFixed(fixed, "yes"), router())) }),
      h("button", { class: "btn", text: t("nudge.fixedNo"), onclick: () => guarded(async () => (await setFixed(fixed, "no"), router())) }));
  }
  const month = liveTx().filter((tx) => tx.kind === "expense" && tx.currency === cur && localMonth(tx.occurred_at) === ym);
  if (!live(state.budgets).length && month.length >= 10 && !dismissed(seenKey(`budget:${state.space}`))) {
    const by = {};
    for (const tx of month) if (tx.category_id) by[tx.category_id] = (by[tx.category_id] ?? 0) + tx.amount_minor;
    const [catId, spent] = Object.entries(by).sort((a, b) => b[1] - a[1])[0] ?? [];
    const cat = catId && state.categories.get(catId);
    if (cat) {
      const now = new Date();
      const days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
      const step = cur === "CRC" ? 500000 : 5000;
      const suggested = Math.max(step, Math.ceil((spent * days) / now.getDate() / step) * step);
      return card(`budget:${state.space}`, t("nudge.budgetTitle"), t("nudge.budgetText", { amount: money(spent, cur), category: categoryName(cat) }),
        h("button", { class: "btn primary", text: t("nudge.budgetCreate", { amount: money(suggested, cur) }), onclick: () => guarded(async () => {
          await save("budgets", { id: crypto.randomUUID(), name: categoryName(cat), amount_minor: suggested, currency: cur, category_ids: [cat.id] });
          dismiss(seenKey(`budget:${state.space}`));
          router();
        }) }));
    }
  }
  const income = liveTx().some((tx) => tx.kind === "income" && localMonth(tx.occurred_at) === ym);
  if (!live(state.pots).length && income && !dismissed(seenKey(`pot:${state.space}`))) {
    return card(`pot:${state.space}`, t("nudge.potTitle"), t("nudge.potText"), h("a", { class: "btn primary", href: "#/plan/ahorros", text: t("nudge.potCreate") }));
  }
  return null;
}

/**
 * Start list for a new person; disappears when done or dismissed. It first asks whether they use an
 * iPhone (docs/design/ux-journeys.md): Apple Pay capture is only there, so on Android or only on the
 * web the steps are typing a movement, connecting an assistant and making a plan.
 */
function startCard() {
  if (dismissed("harina.start.hidden")) return null;
  const capture = liveTx().some((tx) => tx.source === "apple_pay");
  let iphone = state.devices.length > 0 || capture ? "yes" : null;
  try {
    iphone ??= localStorage.getItem("harina.start.iphone");
  } catch {
    // private mode: ask again next time
  }
  const choose = (v) => {
    try {
      localStorage.setItem("harina.start.iphone", v);
    } catch {
      // private mode: this visit only
    }
    state.startIphone = v;
    viewMonth();
  };
  iphone ??= state.startIphone ?? null;
  // Someone who joined a shared space (phase 3) starts with their own accounts and personal plan;
  // the shared categories are already there.
  const partner = currentSpace()?.kind === "personal" && state.spaces.some((sp) => sp.kind === "shared" && (sp.members?.length ?? 0) > 1);
  const steps = [
    ...(partner
      ? [["accounts", live(state.accounts).length > 0, "#/ajustes/tarjetas"], ["plan", live(state.plan_lines).length > 0, "#/plan"]]
      : [["categories", live(state.categories).some((c) => c.updated_at > 0) || state.categories.size > 7, "#/ajustes/categorias"]]),
    ...(iphone === "no"
      ? [["first", liveTx().length > 0, "#/nuevo"], ["assistant", state.connections > 0, "#/ajustes/conexiones"], ...(partner ? [] : [["plan", live(state.plan_lines).length > 0, "#/plan"]])]
      : iphone === "yes"
        ? [["link", state.devices.length > 0, "#/ajustes/iphones"], ["capture", capture, null], ["first", liveTx().length > 0, "#/nuevo"]]
        : [["first", liveTx().length > 0, "#/nuevo"]]),
  ];
  if (steps.every(([, done]) => done)) return null;
  const doneCount = steps.filter(([, done]) => done).length;
  return h(
    "section",
    { class: "card span start" },
    h("div", { class: "card-head" },
      h("div", {}, h("h2", { text: t("start.title") }), h("p", { class: "eyebrow num", text: t("start.progress", { done: doneCount, total: steps.length }) })),
      h("button", {
        class: "link-btn",
        text: t("start.hide"),
        onclick: () => {
          try {
            localStorage.setItem("harina.start.hidden", "1");
          } catch {
            // private mode: hide for this visit only
          }
          viewMonth();
        },
      }),
    ),
    h("div", { class: "bar" }, h("i", { width: `${(doneCount / steps.length) * 100}%`, bg: "linear-gradient(90deg, #ff9a3c, #ff4f6d, #8b5cf6)" })),
    iphone
      ? null
      : h("div", { class: "ask-iphone" }, h("b", { text: t("start.iphone.question") }),
          h("div", { class: "nudge-actions" },
            h("button", { class: "btn primary", text: t("start.iphone.yes"), onclick: () => choose("yes") }),
            h("button", { class: "btn", text: t("start.iphone.no"), onclick: () => choose("no") }))),
    h(
      "ol",
      { class: "steps" },
      steps.map(([key, done, href], i) =>
        h(
          "li",
          { class: done ? "done" : "" },
          h("span", { class: "step-dot" }, done ? icon("check") : String(i + 1)),
          h("div", { class: "grow" }, h("b", { text: t(`start.${key}.title`) }), h("span", { text: t(`start.${key}.text`) })),
          !done && href ? h("a", { class: "btn", href, text: t(`start.${key}.cta`) }) : null,
        ),
      ),
    ),
  );
}

function greeting() {
  const hr = new Date().getHours();
  return t(hr < 12 ? "app.greeting.morning" : hr < 19 ? "app.greeting.afternoon" : "app.greeting.evening");
}

// ---------- recurring expenses ----------

const CADENCE_KEY = { weekly: "fixed.weekly", monthly: "fixed.monthly", yearly: "fixed.yearly" };

function whenLabel(r) {
  if (r.status === "missed") return t("fixed.missed", { date: new Intl.DateTimeFormat(region, { day: "numeric", month: "short" }).format(new Date(r.next)) });
  if (r.daysToNext <= 0) return t("fixed.today");
  if (r.daysToNext === 1) return t("fixed.tomorrow");
  if (r.daysToNext <= 7) return t("fixed.inDays", { days: r.daysToNext });
  return t("fixed.on", { date: new Intl.DateTimeFormat(region, { day: "numeric", month: "short" }).format(new Date(r.next)) });
}

/** Saves the person's answer for a detected charge, or removes it (null) so it is asked again. */
async function setFixed(r, choice) {
  const id = fixedId(r.key);
  const existing = state.fixed_choices.get(id);
  if (choice === null) {
    if (existing && !existing.deleted) await save("fixed_choices", { ...existing, deleted: true });
    return;
  }
  await save("fixed_choices", { ...(existing ?? { id }), merchant: r.merchant, currency: r.currency, choice, deleted: false });
}

function fixedRow(r, ...actions) {
  const c = state.categories.get(r.categoryId);
  return h(
    "div",
    { class: "tx fixed-row" },
    tile(c && !c.deleted ? c : null),
    h(
      "div",
      { class: "who" },
      h("b", { text: r.merchant }),
      h("span", {},
        h("span", { class: `when ${r.status}`, text: whenLabel(r) }),
        ` · ${t(CADENCE_KEY[r.cadence])}`,
        r.confidence === "likely" ? ` · ${t("fixed.likely")}` : "",
      ),
    ),
    h(
      "div",
      { class: "amt num" },
      money(r.amount, r.currency),
      r.priceChange ? h("small", { class: "up", text: t("fixed.priceUp", { from: money(r.priceChange.from, r.currency) }) }) : null,
    ),
    actions.length ? h("div", { class: "fixed-actions" }, ...actions) : null,
  );
}

/** A summary row that opens its editor on click, Enter or Space. */
const openOnClick = (open) => ({
  role: "button",
  tabindex: "0",
  "aria-label": t("form.edit"),
  onclick: open,
  onkeydown: (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      open();
    }
  },
});

/** Envelopes of this month in the summary's currency (docs/design/budgets-reminders-savings.md). */
function budgetsCard(cur) {
  // In the summary only what is at 80 % or more: plan lines with categories (the envelopes,
  // docs/design/ux-journeys.md), then the envelopes from before that no line covers.
  const txs = liveTx();
  const lines = live(state.plan_lines).filter((l) => l.month === state.month && l.currency === cur);
  const st = planStatus(lines, [], txs, state.month);
  const covered = new Set(lines.filter((l) => st.lineStatus[l.id]).flatMap((l) => ids(l.category_ids)));
  const list = [
    ...lines.filter((l) => st.lineStatus[l.id]).map((l) => ({ name: l.name, total: l.amount_minor, s: st.lineStatus[l.id], open: () => editPlanLine(l, router) })),
    ...live(state.budgets)
      .filter((b) => b.currency === cur && !ids(b.category_ids).every((id) => covered.has(id)))
      .map((b) => ({ name: b.name, total: b.amount_minor, s: budgetStatus(b, txs, state.month), open: () => editBudget(b, router) })),
  ].filter(({ s: x }) => x.level !== "ok");
  if (!list.length) return null;
  return h("section", { class: "card" },
    h("div", { class: "card-head" }, h("h2", { text: t("budgets.attention") }), h("a", { href: "#/plan/sobres", text: t("month.seeAll") })),
    list.map(({ name, total, s: x, open }) =>
      h("div", { class: `meter ${x.level} tappable`, ...openOnClick(open) },
        h("div", { class: "meter-head" }, h("b", { text: name }),
          h("span", { class: "num", text: x.left >= 0 ? t("budgets.left", { amount: money(x.left, cur) }) : t("budgets.over", { amount: money(-x.left, cur) }) })),
        h("div", { class: "bar" }, h("span", { pct: Math.min(100, Math.round(x.ratio * 100)) })),
        h("small", { class: "num", text: t("budgets.of", { spent: money(x.spent, cur), total: money(total, cur) }) }))));
}

/**
 * Phase 3 (docs/design/ux-journeys.md): in the first days of a month, how the last one closed
 * against its plan, the lines that went over, and the plan carried forward at what was spent.
 */
function closeCard() {
  const now = new Date();
  if (state.month !== monthOf(now) || now.getDate() > 10) return null;
  const prev = shiftMonth(state.month, -1);
  const key = `harina.close.${state.space}.${prev}`;
  if (dismissed(key)) return null;
  const all = live(state.plan_lines);
  const prevLines = all.filter((l) => l.month === prev);
  const st = planOf(prev, prevLines);
  const rows = st.byCurrency.filter((c) => c.level !== "none");
  if (!rows.length) return null;
  const over = prevLines.filter((l) => st.lineStatus[l.id]?.level === "over").sort((x, y) => st.lineStatus[x.id].left - st.lineStatus[y.id].left).slice(0, 3);
  const planned = all.some((l) => l.month === state.month);
  const leftover = rows.some((c) => c.estimatedClose > 0);
  return h("section", { class: "card span month-close" },
    h("div", { class: "card-head" },
      h("h2", { text: t("close.title", { month: fmtMonthName(prev) }) }),
      h("button", { class: "link-btn", text: t("close.hide"), onclick: () => (dismiss(key), viewMonth()) })),
    rows.map((c) =>
      h("div", { class: "row" },
        h("div", { class: "grow" }, h("b", { text: t(`close.level.${c.level}`) }), h("span", { class: "num", text: t("close.planned", { amount: money(c.plannedClose, c.currency) }) })),
        h("b", { class: `num ${c.level}`, text: money(c.estimatedClose, c.currency) }))),
    over.length
      ? [h("p", { class: "group-title", text: t("close.over") }),
        over.map((l) => h("div", { class: "row" }, h("span", { class: "grow", text: l.name }), h("span", { class: "num warn-text", text: t("budgets.over", { amount: money(-st.lineStatus[l.id].left, l.currency) }) })))]
      : null,
    h("div", { class: "actions-row" },
      planned ? null : h("button", {
        class: "btn primary",
        onclick: () => guarded(async () => {
          const rows2 = copyPlan(all, state.month, () => crypto.randomUUID(), st.actual);
          const r = await api("/api/sync", { method: "POST", body: { changes: { plan_lines: rows2.map((x) => ({ ...x, space_id: state.space, updated_at: Date.now() })) } } });
          applyRecords(r.records);
          toast(t("close.copied"));
          viewMonth();
        }),
      }, icon("plus"), t("close.copy", { month: fmtMonthName(state.month) })),
      leftover ? h("a", { class: "btn", href: "#/plan/ahorros", text: t("close.save") }) : null),
    planned ? null : h("small", { class: "muted", text: t("close.copyHint") }));
}

/**
 * docs/design/one-view.md: under «Tu mes», one block per shared space: its plan's close, what is due
 * there this week, and what the person put in against their aporte. It opens that space.
 */
function homeCard() {
  if (currentSpace()?.kind !== "personal" || state.only) return null;
  const shared = sharedSpaces();
  if (!shared.length) return null;
  const ym = state.month;
  const mine = aporteFor(ym);
  return h("section", { class: "card home-line" },
    shared.map((sp) => {
      const { c, due } = withSpace(sp.id, () => ({
        c: planOf(ym).byCurrency.find((x) => x.level !== "none"),
        due: live(state.reminders).filter((r) => { const x = reminderStatus(r); return x.status !== "paid" && x.days <= 7; }).length
          + live(state.yearly_expenses).filter((y) => { const x = yearlyStatus(y); return x.status !== "paid" && x.days <= 7; }).length,
      }));
      const put = mine.filter((l) => l.space_id === sp.id).map((l) => t("home.put", { paid: money(l.actual, l.currency), planned: money(l.amount_minor, l.currency) }));
      const text = [c ? t(`home.level.${c.level}`, { amount: money(c.estimatedClose, c.currency) }) : null, due ? t("home.due", { count: due }) : null, ...put].filter(Boolean).join(" · ") || t("home.nothing");
      return h("button", { type: "button", class: "row row-btn", onclick: () => (location.hash = `#/s/${sp.id}/`) },
        h("span", { class: "tile sm", bg: "linear-gradient(135deg, #22c58b, #0ea5a4)" }, icon("users")),
        h("div", { class: "grow" }, h("b", { text: spaceName(sp) }), h("span", { class: "num", text }), h("small", { class: "muted", text: whoSees(sp) })),
        h("span", { class: "go" }, icon("right")));
    }));
}

/** Phase 2: once, for people who used the old tabs. */
function tabsNotice() {
  if (dismissed("harina.tabs2") || !liveTx().some((tx) => tx.occurred_at < "2026-12-09")) return null;
  return h("section", { class: "card span notice" },
    h("p", { text: t("month.tabsMoved") }),
    h("button", { class: "link-btn", text: t("month.gotIt"), onclick: () => (dismiss("harina.tabs2"), viewMonth()) }));
}

function potsCard() {
  const list = live(state.pots);
  if (!list.length) return null;
  const txs = liveTx();
  return h("section", { class: "card" },
    h("div", { class: "card-head" }, h("h2", { text: t("pots.title") }), h("a", { href: "#/plan/ahorros", text: t("month.seeAll") })),
    list.map((p) => {
      const b = potBalance(p, txs);
      return h("div", { class: "meter ok tappable", ...openOnClick(() => editPot(p, router)) },
        h("div", { class: "meter-head" }, h("b", { text: p.name }), h("span", { class: "num", text: money(b.balance, p.currency) })),
        b.goal ? h("div", { class: "bar" }, h("span", { pct: Math.round(b.progress * 100) })) : null,
        b.goal ? h("small", { class: "num", text: t("pots.goal", { pct: Math.round(b.progress * 100), goal: money(b.goal, p.currency) }) }) : null,
        potParts(p, b));
    }));
}

/** Where a pot's money is (docs/design/pot-accounts.md): its account, or each account's part. */
function potParts(p, b) {
  const accs = potAccounts(p).map((id) => state.accounts.get(id)).filter((a) => a && !a.deleted);
  if (!accs.length) return null;
  const label = (a) => (a.owner ? t("pots.partOwner", { name: a.name, owner: a.owner }) : a.name);
  if (accs.length === 1 && !b.unassigned) return h("small", { class: "muted", text: t("pots.inAccount", { name: label(accs[0]) }) });
  return h("div", { class: "pot-parts" },
    accs.map((a) => h("small", { class: "muted num", text: `${label(a)}: ${money(b.byAccount[a.id] ?? 0, p.currency)}` })),
    b.unassigned ? h("small", { class: "muted num", text: `${t("pots.unassigned")}: ${money(b.unassigned, p.currency)}` }) : null);
}

/** The accounts of a pot that the person can still pick, in the pot's order. */
const livePotAccounts = (p) => potAccounts(p).map((id) => state.accounts.get(id)).filter((a) => a && !a.deleted);

/** A select of a pot's accounts, or null when it has one or none (then there is nothing to ask). */
function potAccountSelect(p, selected) {
  const accs = livePotAccounts(p);
  if (accs.length < 2) return null;
  return h("select", { class: "input", "aria-label": t("pots.whichAccount") },
    accs.map((a) => h("option", { value: a.id, selected: a.id === selected, text: a.owner ? t("pots.partOwner", { name: a.name, owner: a.owner }) : a.name })));
}

/** The pot account a movement goes to: the one chosen, or the pot's only account. */
function potAccountFor(p, chosen) {
  const accs = livePotAccounts(p);
  if (chosen && accs.some((a) => a.id === chosen)) return chosen;
  return accs.length === 1 ? accs[0].id : null;
}

/**
 * Everything that is paid outside Harina or charged by itself, as one list (docs/design/ux-journeys.md):
 * reminders, cards, yearly expenses and fixed charges, each with its days to go and its row.
 */
function payments() {
  // A card's cycle counts its charges in every space (docs/adr/0009-money-across-spaces.md).
  const txs = chargedTo(state.space, allLive("transactions"));
  const reminders = live(state.reminders).map((r) => {
    const st = reminderStatus(r);
    return { days: st.days, paid: st.status === "paid", amount: r.amount_minor ? { [r.currency ?? "CRC"]: r.amount_minor } : null, el: reminderRow(r, st) };
  });
  const d = new Date();
  const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const cards = live(state.accounts).filter((a) => a.kind === "card").map((a) => ({ a, c: cardCycle(a, txs) })).filter(({ c }) => c)
    .map(({ a, c }) => {
      // Phase 3: the two days after a card's cut-off, its row says what to pay and how to check the statement.
      const sinceCut = Math.round((Date.parse(today) - Date.parse(c.lastClosing)) / 86400000);
      const cut = sinceCut >= 0 && sinceCut <= 2;
      return { days: cut ? 0 : c.days, paid: false, amount: c.statement ?? c.spent, el: cut ? cardCutRow(a, c) : cardRow(a, c) };
    });
  const yearly = live(state.yearly_expenses).map((y) => {
    const st = yearlyStatus(y);
    return { days: st.days, paid: st.status === "paid", amount: { [y.currency]: y.amount_minor }, el: yearlyRow(y, st) };
  });
  const fixed = insights().recurring.filter((r) => r.choice === "yes").map((r) => ({ days: r.daysToNext, paid: false, auto: true, amount: { [r.currency]: r.amount }, el: fixedRow(r) }));
  return [...reminders, ...cards, ...yearly, ...fixed].sort((a, b) => a.days - b.days);
}

/**
 * docs/design/one-view.md: the payments of every space (or of the one in view), each drawn in its
 * space; a shared one carries its tag.
 */
function paymentsAll() {
  const ids = state.only ? [state.only] : state.spaces.map((sp) => sp.id);
  return ids.flatMap((id) => withSpace(id, () => payments().map((p) => {
    const tag = spaceTag(id);
    if (tag) p.el.querySelector(".grow")?.prepend(tag);
    return { ...p, space: id };
  }))).sort((a, b) => a.days - b.days);
}

/** «Para hoy» in the summary: up to three things to do, each one tap away (docs/design/ux-journeys.md). */
function todayCard() {
  const pending = allLive("transactions", state.only).filter(needsReview);
  const due = paymentsAll().filter((p) => !p.paid && !p.auto && p.days <= 3);
  const items = [
    pending.length
      ? h("a", { class: "inbox", href: "#/revisar" },
          h("span", { class: "tile" }, icon("inbox")),
          h("div", {}, h("b", { text: t("month.reviewTitle", { count: pending.length }) }), h("span", { text: t("month.reviewSub") })),
          h("span", { class: "go" }, icon("right")))
      : null,
    ...due.map((p) => p.el),
  ].filter(Boolean);
  const anything = liveTx().length || live(state.reminders).length || live(state.yearly_expenses).length;
  if (!items.length && !anything) return null;
  const more = items.length - 3;
  return h("section", { class: "card today" },
    h("div", { class: "card-head" }, h("h2", { text: t("today.title") }), h("a", { href: "#/pagos", text: t("payments.title") })),
    items.length ? items.slice(0, 3) : h("p", { class: "muted", text: t("today.nothing") }),
    more > 0 ? h("a", { class: "link-btn", href: "#/pagos", text: t("today.more", { count: more }) }) : null);
}

/** #/pagos: what is coming, from soonest; amounts due this week per currency on top. */
function viewPayments() {
  const all = paymentsAll();
  const open = all.filter((p) => !p.paid);
  const week = {};
  // Never one total across spaces: the week's amount is the space in view's.
  for (const p of open.filter((x) => x.days <= 7 && x.space === state.space)) for (const [c, v] of Object.entries(p.amount ?? {})) week[c] = (week[c] ?? 0) + v;
  const group = (title, list) => (list.length ? [h("p", { class: "group-title", text: title }), h("div", { class: "group" }, list.map((p) => p.el))] : []);
  render(
    h("div", { class: "page-head" }, h("div", {}, h("p", { class: "eyebrow", text: t("payments.subtitle") }), h("h1", { text: t("payments.title") }))),
    Object.keys(week).length
      ? h("section", { class: "card stat" }, h("span", { text: t("payments.thisWeek") }), h("b", { class: "num", text: amountsText(week) }))
      : null,
    all.length ? null : h("section", { class: "card empty" }, h("span", { class: "big-emoji", text: "🗓️" }), h("b", { text: t("payments.emptyTitle") }), t("payments.empty")),
    ...group(t("payments.soon"), open.filter((p) => p.days <= 7)),
    ...group(t("payments.later"), open.filter((p) => p.days > 7)),
    ...group(t("payments.paid"), all.filter((p) => p.paid)),
    h("div", { class: "actions-row" }, h("button", { class: "btn primary", onclick: () => editReminder(null, viewPayments) }, icon("plus"), t("reminders.create"))),
    h("div", { class: "chips wrap" },
      h("a", { class: "chip", href: "#/plan/recordatorios", text: t("reminders.title") }),
      h("a", { class: "chip", href: "#/plan/anuales", text: t("yearly.title") }),
      h("a", { class: "chip", href: "#/fijos", text: t("fixed.title") }),
      h("a", { class: "chip", href: "#/ajustes/tarjetas", text: t("payments.cards") })),
    h("p", { class: "eyebrow", text: t("payments.hint") }),
  );
}

function reminderRow(r, st = reminderStatus(r)) {
  const when = st.status === "paid" ? t("reminders.paid") : st.status === "late" ? t("reminders.late", { days: -st.days }) : st.status === "today" ? t("reminders.today") : st.days === 1 ? t("reminders.tomorrow") : t("reminders.inDays", { days: st.days });
  return h("div", { class: `row reminder ${st.status}` },
    h("span", { class: "tile sm", bg: "linear-gradient(135deg, #ffb547, #ff7a45)" }, icon("bell")),
    h("div", { class: "grow" }, h("b", { text: r.name }), h("span", { text: [when, r.amount_minor ? money(r.amount_minor, r.currency ?? "CRC") : null].filter(Boolean).join(" · ") })),
    st.status !== "paid" ? h("button", { class: "btn", onclick: () => payReminder(r) }, icon("check"), t("reminders.payNow")) : null);
}

/** «Ya pagué»: marks the month as paid and opens the form with the payment filled in. */
function payReminder(r) {
  guarded(async () => {
    await save("reminders", { ...r, paid_month: monthOf(new Date()) });
    state.prefill = { merchant: r.name, amount_minor: r.amount_minor ?? null, currency: r.currency ?? undefined, category_id: r.category_id ?? null, account_id: r.account_id ?? null };
    // The payment goes to the space of what was paid.
    location.hash = link("#/nuevo");
  });
}

function viewFixed() {
  const all = insights().recurring;
  const rec = all.filter((r) => r.choice === "yes");
  const ask = all.filter((r) => r.choice === null);
  const no = all.filter((r) => r.choice === "no");
  const totals = {};
  for (const r of rec) totals[r.currency] = (totals[r.currency] ?? 0) + r.monthly;
  const answer = (r, choice) => () => guarded(async () => (await setFixed(r, choice), viewFixed()));
  const button = (text, onclick) => h("button", { class: "btn", text, onclick });
  const section = (title, list, row = fixedRow, hint = null) =>
    (list.length ? h("section", { class: "card" }, h("div", { class: "card-head" }, h("h2", { text: title })), hint ? h("p", { class: "muted", text: hint }) : null, list.map((r) => row(r))) : null);
  render(
    h("div", { class: "page-head" }, h("div", {}, h("p", { class: "eyebrow", text: t("fixed.subtitle") }), h("h1", { text: t("fixed.title") }))),
    all.length
      ? [
          rec.length
            ? h(
                "div",
                { class: "grid two-up" },
                Object.entries(totals).map(([cur, v]) =>
                  h("section", { class: "card stat" }, h("span", { text: t("fixed.monthlyTotal", { currency: cur }) }), h("b", { class: "num", text: money(v, cur) }), h("small", { class: "num", text: t("fixed.yearlyTotal", { amount: money(v * 12, cur) }) })),
                ),
              )
            : null,
          h(
            "div",
            { class: "grid" },
            section(t("fixed.ask"), ask, (r) => fixedRow(r, button(t("fixed.yes"), answer(r, "yes")), button(t("fixed.no"), answer(r, "no"))), t("fixed.askHint")),
            section(t("fixed.attention"), rec.filter((r) => r.status === "missed" || r.priceChange), (r) => fixedRow(r, button(t("fixed.notFixed"), answer(r, "no")))),
            section(t("fixed.upcoming"), rec.filter((r) => r.status !== "missed" && !r.priceChange), (r) => fixedRow(r, button(t("fixed.notFixed"), answer(r, "no")))),
            section(t("fixed.rejected"), no, (r) => fixedRow(r, button(t("fixed.undo"), answer(r, null)))),
          ),
          h("p", { class: "eyebrow", text: t("fixed.how") }),
        ]
      : h("section", { class: "card empty" }, h("span", { class: "big-emoji", text: "🔁" }), h("b", { text: t("fixed.emptyTitle") }), t("fixed.empty")),
  );
}

// ---------- movements ----------

/** A movement row, drawn in its own space: its links and names are that space's. */
function txRow(tx) {
  return withSpace(tx.space_id, () => txRowIn(tx));
}

function txRowIn(tx) {
  const c = state.categories.get(tx.category_id);
  const pot = tx.pot_id ? state.pots.get(tx.pot_id) : null;
  // Income needs no category, so it does not say «Sin categoría».
  const first = tx.kind === "saving" ? t("pots.toPot", { name: pot?.name ?? "" }) : tx.kind === "withdrawal" ? t("pots.fromPot", { name: pot?.name ?? "" }) : tx.kind === "income" && !c ? t("form.income") : categoryName(c);
  const sub = [first, tx.kind === "expense" && pot ? t("pots.paidWith", { name: pot.name }) : null, accountLabel(tx), tx.account_space_id ? null : addedBy(tx)].filter(Boolean).join(" · ");
  const amount = tx.needs_review && tx.raw_amount && !tx.amount_minor
    ? h("div", { class: "amt" }, h("small", { text: t("review.fixAmount") }), tx.raw_amount)
    : h("div", { class: `amt num ${tx.kind === "income" ? "in" : ""}`, text: `${tx.kind === "income" ? "+" : ""}${money(tx.amount_minor, tx.currency)}` });
  return h(
    "a",
    { class: "tx", href: `#/editar/${tx.id}` },
    txTile(tx),
    h("div", { class: "who" }, h("b", { text: tx.merchant || tx.note || (tx.kind === "saving" || tx.kind === "withdrawal" ? t(`pots.${tx.kind}`) : categoryName(c)) }),
      h("span", {}, spaceTag(tx.space_id), tx.source === "apple_pay" ? icon("zap") : null, tx.category_auto === 1 ? h("i", { class: "auto", title: t("auto.mark"), "aria-label": t("auto.mark") }, icon("spark")) : null, sub)),
    amount,
  );
}

/** Movements by day. A day's total only when every row is of one space: spaces are never added up. */
function txGroups(txs) {
  const oneSpace = new Set(txs.map((tx) => tx.space_id)).size <= 1;
  const groups = new Map();
  for (const tx of txs) {
    const k = dateInputValue(tx.occurred_at);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(tx);
  }
  return [...groups.values()].map((list) => {
    const totals = {};
    for (const tx of list) if (tx.kind === "expense") totals[tx.currency] = (totals[tx.currency] ?? 0) + tx.amount_minor;
    return h(
      "div",
      {},
      h("div", { class: "day" }, h("span", { text: dayLabel(list[0].occurred_at) }), oneSpace ? h("span", { class: "num", text: Object.entries(totals).map(([c, v]) => money(v, c)).join(" · ") }) : null),
      list.map(txRow),
    );
  });
}

function viewMovements() {
  const filters = [
    ["all", "movements.all"],
    ["expense", "movements.expenses"],
    ["income", "movements.incomes"],
    ["apple_pay", "movements.applePay"],
    ["review", "movements.review"],
  ];
  const listBox = h("div");
  // docs/design/one-view.md: every space in one list, with «Todo», «Personal», «Casa» chips; the search looks in all.
  if (state.spaceFilter && !spaceOf(state.spaceFilter)) state.spaceFilter = null;
  const from = () => state.only ?? state.spaceFilter;
  const catOf = (tx) => state.all.categories.get(`${tx.space_id}:${tx.category_id}`);
  const draw = () => {
    const q = merchantKey(state.query);
    const txs = allLive("transactions", from())
      .filter((tx) => state.filter === "all" || (state.filter === "review" ? needsReview(tx) : tx.kind === state.filter || tx.source === state.filter))
      .filter((tx) => !q || merchantKey(`${tx.merchant ?? ""} ${tx.note ?? ""} ${categoryName(catOf(tx))}`).includes(q))
      .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at));
    listBox.replaceChildren(
      txs.length
        ? h("section", { class: "card" }, h("p", { class: "eyebrow num", text: t("movements.count", { count: txs.length }) }), txGroups(txs.slice(0, 300)))
        : h("div", { class: "card empty" }, h("span", { class: "big-emoji", text: "🔎" }), t("movements.empty")),
    );
  };
  const search = h("input", {
    type: "search",
    value: state.query,
    placeholder: t("movements.search"),
    "aria-label": t("movements.search"),
    oninput: (e) => ((state.query = e.target.value), draw()),
  });
  const chips = h(
    "div",
    { class: "chips", role: "group" },
    filters.map(([f, key]) =>
      h("button", {
        class: "chip",
        "aria-pressed": String(state.filter === f),
        text: t(key),
        onclick: (e) => {
          state.filter = f;
          for (const b of e.target.parentNode.children) b.setAttribute("aria-pressed", String(b === e.target));
          draw();
        },
      }),
    ),
  );
  const spaceChips = multi() && !state.only
    ? h("div", { class: "chips spaces-switch", role: "group", "aria-label": t("spaces.title") },
        [null, ...state.spaces.map((sp) => sp.id)].map((id) =>
          h("button", {
            class: "chip",
            "aria-pressed": String((state.spaceFilter ?? null) === id),
            onclick: (e) => {
              state.spaceFilter = id;
              for (const b of e.currentTarget.parentNode.children) b.setAttribute("aria-pressed", String(b === e.currentTarget));
              draw();
            },
          }, id && spaceOf(id).kind === "shared" ? icon("users") : null, id ? spaceName(spaceOf(id)) : t("spaces.all"))))
    : null;
  draw();
  const pending = allLive("transactions", state.only).filter(needsReview).length;
  const inbox = pending
    ? h("a", { class: "inbox", href: "#/revisar" },
        h("span", { class: "tile" }, icon("inbox")),
        h("div", {}, h("b", { text: t("month.reviewTitle", { count: pending }) }), h("span", { text: t("month.reviewSub") })),
        h("span", { class: "go" }, icon("right")))
    : null;
  render(h("div", { class: "page-head" }, h("h1", { text: t("movements.title") })), inbox, h("label", { class: "search" }, icon("search"), search), spaceChips, chips, listBox);
}

// ---------- composer ----------

/**
 * docs/design/shared-by-category.md: there is no «where does it go». A movement lives where its pot,
 * a shared card or its category is (movementSpace). The form shows every category, card and pot,
 * the shared ones in their own section.
 */
function viewForm(existing) {
  return viewFormIn(existing);
}

/** Who sees what is saved here, and the first time something goes into a shared space, a reminder. */
function sharedOnce(spaceId) {
  const sp = spaceOf(spaceId);
  const key = `harina.shared.${spaceId}`;
  if (sp?.kind !== "shared" || dismissed(key)) return true;
  const ok = confirm(t("spaces.firstShared", { who: whoSees(sp), name: spaceName(sp) }));
  if (ok) dismiss(key);
  return ok;
}

/** The space a movement can not leave: someone else's shared movement (only who paid it can take it out). */
function lockedSpace(tx) {
  if (!tx || !isSharedSpace(tx.space_id)) return null;
  const mine = tx.created_by === meId() || (tx.account_space_id && tx.account_space_id === personalId());
  return mine ? null : tx.space_id;
}

function viewFormIn(existing) {
  const pre = existing ? null : state.prefill;
  state.prefill = null;
  const { amountText: _typed, ...given } = pre ?? {};
  const home = state.only ?? personalId();
  const tx = existing ?? { id: crypto.randomUUID(), kind: "expense", currency: state.currency || "CRC", source: "manual", occurred_at: new Date().toISOString(), ...given };
  const at = existing?.space_id ?? home;
  const ref = (space, id) => (id ? { space, id } : null);
  const st = {
    kind: tx.kind,
    currency: tx.currency,
    category: ref(at, tx.category_id),
    account: ref(tx.account_space_id || at, tx.account_id),
    pot: ref(at, tx.pot_id),
    potAccount: tx.pot_account_id ?? null,
  };
  const locked = lockedSpace(existing);
  // A pot or a shared card fixes the space; then only that space's categories fit.
  const fixed = () => locked ?? st.pot?.space ?? (st.account && isSharedSpace(st.account.space) ? st.account.space : null);
  const where = () =>
    locked ?? movementSpace({ pot: st.pot?.space, account: st.account?.space, category: st.category?.space, current: existing ? at : home }, isSharedSpace);
  const potRow = () => (st.pot ? state.all.pots.get(`${st.pot.space}:${st.pot.id}`) : null);

  // With a pot in several accounts, which of them the money comes from (docs/design/pot-accounts.md).
  const potAccountField = h("label", { class: "field", hidden: true });
  const syncPotAccount = () => {
    const p = potRow();
    const sel = p ? potAccountSelect(p, st.potAccount) : null;
    if (sel) {
      st.potAccount = sel.value;
      sel.addEventListener("change", () => (st.potAccount = sel.value));
    }
    potAccountField.replaceChildren(...(sel ? [h("span", { text: t("pots.whichAccount") }), sel] : []));
    potAccountField.hidden = !sel;
  };
  syncPotAccount();

  const amount = h("input", {
    class: "amount-input num",
    inputmode: "decimal",
    autocomplete: "off",
    placeholder: t("form.amountPlaceholder"),
    value: pre?.amountText ?? ((existing && !(tx.needs_review && !tx.amount_minor)) || (pre && tx.amount_minor) ? minorToInput(tx.amount_minor, tx.currency, region) : ""),
    "aria-label": t("form.amount"),
  });
  const curBtn = h("button", {
    type: "button",
    class: "cur",
    text: st.currency,
    title: t("form.tapToChange"),
    "aria-label": t("form.currency"),
    onclick: () => {
      st.currency = CURRENCIES[(CURRENCIES.indexOf(st.currency) + 1) % CURRENCIES.length];
      curBtn.textContent = st.currency;
    },
  });
  const kindBtns = ["expense", "income"].map((k) =>
    h("button", {
      type: "button",
      class: k === "expense" ? "exp" : "inc",
      "aria-pressed": String(st.kind === k),
      text: t(`form.${k}`),
      onclick: () => {
        st.kind = k;
        for (const b of kindBtns) b.setAttribute("aria-pressed", String(b.textContent === t(`form.${k}`)));
        saveBtn.lastChild.textContent = t(k === "income" ? "form.saveIncome" : "form.saveExpense");
      },
    }),
  );
  const merchant = h("input", { class: "input", value: tx.merchant ?? "", autocomplete: "off", "aria-label": t("form.merchant") });
  const note = h("input", { class: "input", value: tx.note ?? "", "aria-label": t("form.note") });
  const date = h("input", { class: "input", type: "date", value: dateInputValue(tx.occurred_at), required: true, "aria-label": t("form.date") });

  // «Solo tú» or «Lo ve Ana», following what is picked.
  const seen = h("small", { class: "muted who-sees" });
  const drawSeen = () => {
    seen.replaceChildren(...(multi() ? [isSharedSpace(where()) ? icon("users") : null, whoSees(spaceOf(where()))].filter(Boolean) : []));
  };

  const catGrid = h("div", { class: "cat-sections", role: "group", "aria-label": t("form.category") });
  const same = (a, b) => Boolean(a && b && a.space === b.space && a.id === b.id);
  // When a pot or a shared card fixes the space, a category of another space becomes the one with its name there.
  const fitCategory = () => {
    const f = fixed();
    if (!st.category || !f || st.category.space === f) return;
    const old = state.all.categories.get(`${st.category.space}:${st.category.id}`);
    const twin = old && allLive("categories", f).find((c) => merchantKey(categoryName(c)) === merchantKey(categoryName(old)));
    st.category = twin ? { space: f, id: twin.id } : null;
    st.auto = false;
  };
  // A new expense whose merchant the history is sure about gets that category selected (✨, automatic).
  const preselect = () => {
    if (existing || st.kind !== "expense" || (st.category && !st.auto)) return;
    const f = fixed();
    const d = categoryDecision({ merchant: merchant.value, card: null, amount_minor: null, currency: st.currency }, f ? new Set([f]) : null);
    if (d.band === "act" && d.best) {
      st.category = { space: d.best.space_id, id: d.best.id };
      st.auto = true;
    } else if (st.auto) {
      st.category = null;
      st.auto = false;
    }
  };
  const drawCats = () => {
    fitCategory();
    preselect();
    const f = fixed();
    const sug = !st.category ? suggestCategory(merchant.value, f ? new Set([f]) : null) : null;
    const opt = (c) => {
      const me = { space: c.space_id, id: c.id };
      return h(
        "button",
        {
          type: "button",
          class: "cat-opt",
          "aria-pressed": String(same(st.category, me)),
          onclick: () => {
            st.category = same(st.category, me) && !st.auto ? null : me;
            st.auto = false;
            drawCats();
          },
        },
        (sug && sug.space_id === c.space_id && sug.id === c.id) || (st.auto && same(st.category, me)) ? h("span", { class: "spark" }, icon("spark"), t("form.suggestedShort")) : null,
        tile(c),
        categoryName(c),
      );
    };
    catGrid.replaceChildren(
      ...categorySections(f).map(({ title, shared, cats }) =>
        h("div", { class: "cat-section" },
          title ? h("p", { class: "eyebrow" }, shared ? icon("users") : null, title) : null,
          h("div", { class: "cat-grid" }, cats.map(opt))),
      ),
    );
    drawSeen();
  };
  merchant.addEventListener("input", drawCats);

  // Cards and pots of every space; a shared one shows the two people icon.
  const accField = h("div", { class: "field" });
  const potField = h("div", {});
  const drawMoney = () => {
    const f = locked ?? st.pot?.space ?? null;
    const accounts = state.spaces
      .filter((sp) => !f || sp.id === f || sp.id === personalId())
      .flatMap((sp) => allLive("accounts", sp.id).map((a) => ({ a, space: sp.id })));
    const foreign = st.account && !accounts.some((x) => same(st.account, { space: x.space, id: x.a.id })) ? accountLabel(tx) : null;
    accField.replaceChildren(
      ...(accounts.length || foreign
        ? [
            h("span", { text: t("form.account") }),
            h("div", { class: "chips", role: "group", "aria-label": t("form.account") },
              foreign ? h("button", { type: "button", class: "chip", "aria-pressed": "true", disabled: true }, icon("card"), foreign) : null,
              accounts.map(({ a, space }) =>
                h("button", {
                  type: "button",
                  class: "chip",
                  "aria-pressed": String(same(st.account, { space, id: a.id })),
                  onclick: () => {
                    st.account = same(st.account, { space, id: a.id }) ? null : { space, id: a.id };
                    drawMoney();
                    drawCats();
                  },
                }, icon(isSharedSpace(space) ? "users" : "card"), a.name),
              )),
          ]
        : []),
    );
    accField.hidden = !(accounts.length || foreign);
    const g = locked ?? (st.account && isSharedSpace(st.account.space) ? st.account.space : null);
    const pots = state.spaces.filter((sp) => !g || sp.id === g).flatMap((sp) => allLive("pots", sp.id));
    potField.replaceChildren(
      ...(pots.length && (st.kind === "expense" || st.pot)
        ? [
            h("label", { class: "field" }, h("span", { text: t("pots.payWith") }),
              h("select", {
                class: "input",
                onchange: (e) => {
                  const p = pots.find((x) => `${x.space_id}:${x.id}` === e.target.value);
                  st.pot = p ? { space: p.space_id, id: p.id } : null;
                  syncPotAccount();
                  drawMoney();
                  drawCats();
                },
              },
              h("option", { value: "", text: t("pots.notFromSavings") }),
              pots.map((p) => h("option", { value: `${p.space_id}:${p.id}`, selected: same(st.pot, { space: p.space_id, id: p.id }), text: isSharedSpace(p.space_id) ? `${p.name} · ${spaceName(spaceOf(p.space_id))}` : p.name })))),
          ]
        : []),
    );
  };
  drawMoney();
  drawCats();

  const saveBtn = h("button", { class: "btn primary" }, icon("check"), h("span", { text: t(st.kind === "income" ? "form.saveIncome" : "form.saveExpense") }));

  const form = h(
    "form",
    {
      class: "composer",
      onsubmit: (e) => {
        e.preventDefault();
        const minor = parseAmount(amount.value, st.currency);
        if (minor === null) {
          amount.focus();
          return toast(t("form.invalidAmount"));
        }
        const day = date.value.split("-").map(Number);
        const old = new Date(tx.occurred_at);
        const when = new Date(day[0], day[1] - 1, day[2], old.getHours(), old.getMinutes());
        const space = where();
        if (space !== tx.space_id && !sharedOnce(space)) return;
        const withPot = st.kind === "expense" || st.kind === "saving" || st.kind === "withdrawal";
        const p = withPot ? potRow() : null;
        guarded(async () => {
          await saveMovement(existing, {
            ...tx,
            space_id: space,
            kind: st.kind,
            amount_minor: minor,
            currency: st.currency,
            category_id: st.category?.space === space ? st.category.id : null,
            category_auto: !existing && st.auto && st.category ? 1 : categoryAutoAfter(tx, st.category?.id ?? null),
            account_id: st.account?.id ?? null,
            account_space_id: st.account && st.account.space !== space ? st.account.space : null,
            pot_id: p ? p.id : null,
            pot_account_id: p ? potAccountFor(p, st.potAccount) : null,
            merchant: merchant.value,
            note: note.value,
            needs_review: false,
            occurred_at: when.toISOString(),
          });
          toast(t("form.saved"));
          state.month = monthOf(when);
          state.currency = st.currency;
          if (existing) location.hash = state.back;
          else router();
        });
      },
    },
    h("section", { class: "card" },
      h("div", { class: "seg", role: "group", "aria-label": t("form.kind") }, kindBtns),
      h("div", { class: "amount-box" }, curBtn, amount, tx.raw_amount ? h("p", { class: "eyebrow", text: t("review.rawAmount", { raw: tx.raw_amount }) }) : null, seen),
      h("label", { class: "field" }, h("span", { text: t("form.merchant") }), merchant),
      h("div", { class: "field" }, h("span", { text: t("form.category") }), catGrid),
      accField,
      potField,
      potAccountField,
      h("div", { class: "two" }, h("label", { class: "field" }, h("span", { text: t("form.date") }), date), h("label", { class: "field" }, h("span", { text: t("form.note") }), note)),
      h("div", { class: "actions-row" },
        saveBtn,
        existing
          ? h("button", {
              type: "button",
              class: "btn danger ghost",
              onclick: () =>
                confirm(t("form.confirmDelete")) &&
                guarded(async () => {
                  await save("transactions", { ...tx, deleted: true });
                  location.hash = state.back;
                }),
            }, icon("trash"), t("form.delete"))
          : null,
      ),
    ),
  );
  render(h("div", { class: "page-head composer" }, h("h1", { text: t(existing ? "form.titleEdit" : "form.titleNew") })), form);
  if (!existing) amount.focus();
}

// ---------- review ----------

function viewReview() {
  const txs = allLive("transactions", state.only)
    .filter(needsReview)
    .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at));
  // Each movement is drawn in its space, with that space's categories.
  const card = (tx) => withSpace(tx.space_id, () => cardIn(tx));
  // docs/design/shared-by-category.md: any category, unless its pot, a shared card or someone
  // else's shared movement fixes the space; picking a category of another space moves it there.
  const cardIn = (tx) => {
    const cardSpace = tx.account_id ? tx.account_space_id || tx.space_id : null;
    const fixed = lockedSpace(tx) ?? (tx.pot_id ? tx.space_id : null) ?? (cardSpace && isSharedSpace(cardSpace) ? cardSpace : null);
    const cats = categorySections(fixed).flatMap((x) => x.cats);
    const d = categoryDecision(tx, fixed ? new Set([fixed]) : null);
    const sug = !tx.needs_review ? d.best : null;
    // Most likely first (the model's ranking), then the rest alphabetically.
    const options = [...d.rankedCategories, ...cats.filter((c) => !d.rankedCategories.includes(c))];
    return h(
      "section",
      { class: "card review-card" },
      h(
        "a",
        { class: "top", href: `#/editar/${tx.id}` },
        txTile(tx),
        h("div", {}, h("b", { text: tx.merchant || t("categories.uncategorized") }), h("span", {}, spaceTag(tx.space_id), [dayLabel(tx.occurred_at), tx.card].filter(Boolean).join(" · "))),
        tx.needs_review
          ? h("div", { class: "amt", text: tx.raw_amount || "?" })
          : h("div", { class: "amt num", text: money(tx.amount_minor, tx.currency) }),
      ),
      tx.needs_review
        ? h("a", { class: "btn block", href: `#/editar/${tx.id}` }, icon("edit"), t("review.fixAmount"))
        : h(
            "div",
            { class: "chips" },
            options.map((c) =>
              h(
                "button",
                {
                  class: `chip ${sug === c ? "suggest" : ""}`,
                  onclick: () => {
                    const space = fixed ?? c.space_id;
                    if (space !== tx.space_id && !sharedOnce(space)) return;
                    guarded(async () => {
                      await saveMovement(tx, {
                        ...tx,
                        space_id: space,
                        category_id: c.id,
                        category_auto: categoryAutoAfter(tx, c.id),
                        account_space_id: cardSpace && cardSpace !== space ? cardSpace : null,
                      });
                      toast(t("form.saved"));
                      viewReview();
                      refreshBadge();
                    });
                  },
                },
                sug === c ? icon("spark") : h("span", { class: "e", text: look(c).glyph }),
                categoryName(c),
                multi() && isSharedSpace(c.space_id) ? icon("users") : null,
              ),
            ),
          ),
    );
  };
  render(
    h("div", { class: "page-head" }, h("div", {}, h("p", { class: "eyebrow num", text: txs.length ? t("review.left", { count: txs.length }) : "" }), h("h1", { text: t("review.title") }))),
    txs.length
      ? [h("p", { class: "eyebrow", text: t("review.intro") }), h("div", { class: "grid" }, txs.map(card))]
      : h("section", { class: "card empty" }, h("span", { class: "big-emoji", text: "🎉" }), h("b", { text: t("review.emptyTitle") }), t("review.empty")),
  );
}

function refreshBadge() {
  const n = allLive("transactions").filter(needsReview).length;
  for (const a of document.querySelectorAll('.side a[href="#/movimientos"], .tabbar a[href="#/movimientos"]')) {
    a.querySelector(".dot")?.remove();
    if (n) a.append(h("span", { class: "dot num", text: String(n) }));
  }
}

// ---------- iPhone linking ----------

/** Deep link the iPhone camera opens: the app asks for confirmation before linking. */
function linkUrl(code) {
  return `harina://link?server=${encodeURIComponent(state.origin)}&code=${encodeURIComponent(code)}`;
}

/** QR code drawn as SVG nodes (no innerHTML), dark modules on white with a quiet zone. */
function qrSvg(text) {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  let d = "";
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + 4},${r + 4}h1v1h-1z`;
  return s("svg", { class: "qr", viewBox: `0 0 ${n + 8} ${n + 8}`, role: "img", "aria-label": t("devices.scan"), "shape-rendering": "crispEdges" },
    s("rect", { width: n + 8, height: n + 8, fill: "#fff", rx: 2 }), s("path", { d, fill: "#0d1121" }));
}

/** While a code is on screen, refresh when a new iPhone shows up. */
function pollDevices(before, onchange) {
  clearInterval(pollDevices.timer);
  const until = Date.now() + 10 * 60 * 1000;
  pollDevices.timer = setInterval(async () => {
    if (Date.now() > until || location.hash !== "#/ajustes") return clearInterval(pollDevices.timer);
    try {
      const { devices } = await api("/api/devices");
      if (devices.length > before) {
        clearInterval(pollDevices.timer);
        state.devices = devices;
        toast(t("devices.linked"));
        onchange();
      }
    } catch {
      // keep polling; the next tick may succeed
    }
  }, 3000);
}

// ---------- categories ----------

/** Suggestions from the catalog that are not active now. Adding one reuses its shared id. */
function suggestionsBox(onchange) {
  const missing = CATALOG.filter((k) => !live(state.categories).some((c) => c.key === k.key || c.id === `default-${k.key}`));
  if (!missing.length) return null;
  return h(
    "div",
    {},
    h("p", { class: "group-title", text: t("categories.suggestions") }),
    h(
      "div",
      { class: "chips wrap" },
      missing.map((k) =>
        h(
          "button",
          {
            class: "chip",
            onclick: () =>
              guarded(async () => {
                const old = state.categories.get(`default-${k.key}`);
                await save("categories", { ...(old ?? {}), id: `default-${k.key}`, key: k.key, name: null, icon: null, color: null, deleted: false });
                onchange();
              }),
          },
          h("span", { class: "e", text: k.glyph }),
          t(`categories.default.${k.key}`),
          icon("plus"),
        ),
      ),
    ),
  );
}

/** Common categories to share in a new shared space (docs/design/shared-by-category.md). */
const SHARED_SUGGESTIONS = ["groceries", "home", "utilities", "pets"];

function sharedSuggestions(sp, onchange) {
  const have = allLive("categories", sp.id);
  const missing = SHARED_SUGGESTIONS.filter((k) => !have.some((c) => c.key === k || c.id === `default-${k}` || merchantKey(categoryName(c)) === merchantKey(t(`categories.default.${k}`))));
  if (!missing.length) return null;
  return h("div", {},
    h("p", { class: "group-title", text: t("categories.suggestions") }),
    h("div", { class: "chips wrap" },
      missing.map((k) =>
        h("button", {
          class: "chip",
          onclick: () =>
            withSpace(sp.id, () =>
              guarded(async () => {
                const old = state.categories.get(`default-${k}`);
                await save("categories", { ...(old ?? {}), id: `default-${k}`, key: k, name: null, icon: null, color: null, deleted: false });
                onchange();
              })),
        }, h("span", { class: "e", text: CATALOG_BY_KEY[k].glyph }), t(`categories.default.${k}`), icon("plus")))));
}

/**
 * Shares one of the person's categories: a new shared one with the same name and look (the default,
 * decided by the owner on 2026-12-11), or this one with its past expenses.
 */
function shareSheet(c, onchange) {
  const shared = sharedSpaces();
  let to = shared[0]?.id;
  const count = allLive("transactions", personalId()).filter((x) => x.category_id === c.id && !x.pot_id).length;
  const option = (value, label, hint, checked) =>
    h("label", { class: "choice" },
      h("input", { type: "radio", name: "share-how", value, checked }),
      h("div", {}, h("b", { text: label }), h("small", { class: "muted", text: hint })));
  const who = () => othersIn(spaceOf(to)) || spaceName(spaceOf(to));
  const options = h("div", { class: "field" });
  const drawOptions = () =>
    options.replaceChildren(
      option("new", t("categories.shareNew", { name: categoryName(c) }), t("categories.shareNewHint", { names: who() }), true),
      count
        ? option("history", t(count === 1 ? "categories.shareHistoryOne" : "categories.shareHistory", { name: categoryName(c), count }), t("categories.shareHistoryHint", { names: who() }), false)
        : null,
    );
  drawOptions();
  const dialog = h("dialog", { class: "sheet" },
    h("form", {
      method: "dialog",
      onsubmit: (e) => {
        e.preventDefault();
        const history = new FormData(e.currentTarget).get("share-how") === "history";
        guarded(async () => {
          await api(`/api/categories/${encodeURIComponent(c.id)}/share`, { method: "POST", body: { to, history } });
          await loadAll();
          toast(t("categories.sharedDone", { names: who() }));
          dialog.close();
          onchange();
        });
      },
    },
      h("div", { class: "sheet-head" }, tile(c, "tile big-tile"), h("h2", { text: t("categories.shareTitle", { name: categoryName(c) }) })),
      shared.length > 1
        ? h("label", { class: "field" }, h("span", { text: t("categories.shareWhere") }),
            h("select", { class: "input", onchange: (e) => ((to = e.target.value), drawOptions()) },
              shared.map((sp) => h("option", { value: sp.id, text: spaceName(sp) }))))
        : null,
      options,
      h("div", { class: "actions-row" },
        h("button", { class: "btn primary" }, icon("users"), t("categories.share")),
        h("button", { type: "button", class: "btn ghost", text: t("app.cancel"), onclick: () => dialog.close() }))));
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}

/** Modal editor: name, emoji and color, with a live preview. `c` null creates a category. */
function editCategory(c, onchange) {
  const draft = { name: c ? categoryName(c) : "", icon: c ? look(c).glyph : "🏷️", color: c?.color ?? (c ? null : COLORS[7]) };
  const preview = h("span", { class: "tile big-tile" });
  const name = h("input", { class: "input", value: draft.name, placeholder: t("categories.newName"), "aria-label": t("categories.newName"), maxlength: "100" });
  const drawPreview = () => {
    const l = look({ ...(c ?? { id: "new" }), icon: draft.icon, color: draft.color, name: name.value || "?" });
    preview.textContent = l.glyph;
    preview.style.background = `linear-gradient(135deg, ${l.from}, ${l.to})`;
  };
  name.addEventListener("input", drawPreview);
  const custom = h("input", { class: "input emoji-input", maxlength: "16", placeholder: t("categories.customEmoji"), "aria-label": t("categories.customEmoji") });
  custom.addEventListener("input", () => {
    if (custom.value.trim()) {
      draft.icon = [...new Intl.Segmenter().segment(custom.value.trim())][0]?.segment ?? draft.icon;
      drawPreview();
    }
  });
  const emojiGrid = h(
    "div",
    { class: "emoji-grid" },
    EMOJIS.map((e) => h("button", { type: "button", class: "emoji-opt", text: e, onclick: () => ((draft.icon = e), drawPreview()) })),
  );
  const swatches = h(
    "div",
    { class: "swatches" },
    COLORS.map((col) =>
      h("button", {
        type: "button",
        class: "swatch",
        bg: col,
        "aria-label": col,
        onclick: (e) => {
          draft.color = col;
          for (const b of swatches.children) b.removeAttribute("aria-pressed");
          e.currentTarget.setAttribute("aria-pressed", "true");
          drawPreview();
        },
      }),
    ),
  );
  const dialog = h(
    "dialog",
    { class: "sheet" },
    h(
      "form",
      {
        method: "dialog",
        onsubmit: (e) => {
          e.preventDefault();
          const value = name.value.trim();
          if (!value) return name.focus();
          const keepDefaultName = c?.key && !c.name && value === categoryName(c);
          guarded(async () => {
            await save("categories", { ...(c ?? { id: crypto.randomUUID() }), name: keepDefaultName ? null : value, icon: draft.icon, color: draft.color, deleted: false });
            dialog.close();
            onchange();
          });
        },
      },
      h("div", { class: "sheet-head" }, preview, h("h2", { text: t(c ? "categories.edit" : "categories.add") })),
      h("label", { class: "field" }, h("span", { text: t("categories.newName") }), name),
      h("div", { class: "field" }, h("span", { text: t("categories.emoji") }), emojiGrid, custom),
      h("div", { class: "field" }, h("span", { text: t("categories.color") }), swatches),
      h(
        "div",
        { class: "actions-row" },
        h("button", { class: "btn primary" }, icon("check"), t("form.save")),
        c
          ? h("button", {
              type: "button",
              class: "btn danger ghost",
              onclick: () =>
                confirm(t("categories.confirmDelete", { name: categoryName(c) })) &&
                guarded(async () => {
                  await save("categories", { ...c, deleted: true });
                  dialog.close();
                  onchange();
                }),
            }, icon("trash"), t("form.delete"))
          : null,
        h("button", { type: "button", class: "btn ghost", text: t("app.cancel"), onclick: () => dialog.close() }),
      ),
    ),
  );
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  drawPreview();
  dialog.showModal();
  if (!c) name.focus();
}

/** Assistants connected over MCP: address to add, list with permissions, revoke. */
function connectionsGroup(connections, onchange) {
  const mcpUrl = `${state.origin}/mcp`;
  const fmt = (ms) => new Intl.DateTimeFormat(region, { dateStyle: "medium" }).format(new Date(ms));
  return h(
    "div",
    {},
    h("p", { class: "group-title", text: t("connections.title") }),
    h(
      "div",
      { class: "group" },
      h("div", { class: "row" },
        h("span", { class: "tile sm", bg: "linear-gradient(135deg, #ff9a3c, #ff4f6d)" }, icon("link")),
        h("div", { class: "grow" }, h("span", { text: t("connections.intro") }), h("b", { class: "mono", text: mcpUrl })),
        h("button", {
          class: "link-btn",
          text: t("connections.copy"),
          onclick: () => navigator.clipboard?.writeText(mcpUrl).then(() => toast(t("connections.copied")), () => {}),
        }),
      ),
      connections.length
        ? connections.map((c) =>
            h("div", { class: "row" },
              h("span", { class: "tile sm", bg: "linear-gradient(135deg, #8b5cf6, #6366f1)", text: (c.client_name || "?").slice(0, 1).toUpperCase() }),
              h("div", { class: "grow" },
                h("b", { text: c.client_name || t("connect.unknownClient") }),
                h("span", { text: [c.host, c.scopes.map((x) => t(x === "harina.write" ? "connections.write" : "connections.read")).join(" + "), c.last_used_at ? t("connections.lastUsed", { date: fmt(c.last_used_at) }) : t("connections.since", { date: fmt(c.created_at) })].filter(Boolean).join(" · ") }),
              ),
              h("button", {
                class: "link-btn danger",
                text: t("connections.revoke"),
                onclick: () => confirm(t("connections.confirmRevoke", { name: c.client_name || t("connect.unknownClient") })) && guarded(async () => (await api(`/api/connections/${c.id}`, { method: "DELETE" }), onchange())),
              }),
            ),
          )
        : h("div", { class: "row" }, h("span", { class: "muted", text: t("connections.empty") })),
    ),
  );
}

/** What the decision model learned, in numbers (it acts on the iPhone, where payments arrive). */
function autoCategoryGroup() {
  const { calibration } = brain();
  const { stats } = insights();
  const pct = (x) => (x === null || x === undefined ? t("auto.na") : fmtPct(x));
  const rows = [
    [t("auto.history"), calibration.cases ? t("auto.historyValue", { pct: pct(calibration.accuracy), cases: calibration.cases }) : t("auto.learning")],
    [t("auto.threshold"), calibration.threshold === null ? t("auto.notYet") : t("auto.thresholdValue", { pct: pct(calibration.threshold), coverage: pct(calibration.coverage) })],
    [t("auto.live"), stats.auto + stats.corrected ? t("auto.liveValue", { kept: stats.auto, corrected: stats.corrected, pct: pct(stats.precision) }) : t("auto.noneYet")],
  ];
  return h(
    "div",
    {},
    h("p", { class: "group-title", text: t("auto.title") }),
    h("div", { class: "group" },
      h("div", { class: "row" }, h("span", { class: "tile sm", bg: "linear-gradient(135deg, #ff9a3c, #8b5cf6)" }, icon("spark")), h("div", { class: "grow" }, h("b", { text: t("auto.title") }), h("span", { text: t("auto.intro") }))),
      rows.map(([k, v]) => h("div", { class: "row" }, h("div", { class: "grow" }, h("b", { text: k }), h("span", { text: v })))),
    ),
  );
}

// ---------- settings ----------

/** Spaces: personal and shared, members, invites, joining and leaving (docs/design/people-and-spaces.md). */
function spacesGroup(onchange) {
  const after = (r) => {
    if (r?.spaces) applyRecords({}, r.spaces);
    onchange();
  };
  const me = state.session?.user;
  const name = h("input", { class: "input", value: me?.name ?? "", placeholder: t("spaces.myName"), "aria-label": t("spaces.myName") });
  const newSpace = h("input", { class: "input", placeholder: t("spaces.newName"), "aria-label": t("spaces.newName"), required: true });
  const joinCode = h("input", { class: "input", placeholder: t("spaces.joinCode"), "aria-label": t("spaces.joinCode"), required: true });
  const inviteBox = h("div");
  const invite = (sp) =>
    guarded(async () => {
      const { code } = await api(`/api/spaces/${sp.id}/invites`, { method: "POST", body: {} });
      const link = `${state.origin}/#/unirme/${code}`;
      inviteBox.replaceChildren(
        h("div", { class: "row invite" },
          h("div", { class: "qr-box" }, qrSvg(link)),
          h("div", { class: "grow" },
            h("b", { text: t("spaces.inviteTitle", { name: spaceName(sp) }) }),
            h("span", { text: t("spaces.inviteHelp") }),
            h("p", { class: "code num", text: code }),
            h("button", { class: "btn", onclick: () => navigator.clipboard?.writeText(link).then(() => toast(t("spaces.linkCopied"))) }, t("spaces.copyLink")),
          ),
        ),
      );
    });
  return h(
    "div",
    {},
    h("p", { class: "group-title", text: t("spaces.title") }),
    h(
      "div",
      { class: "group" },
      h("form", { class: "row inline-form", onsubmit: (e) => (e.preventDefault(), guarded(async () => (await api("/api/me", { method: "PATCH", body: { name: name.value } }), (state.session.user.name = name.value), toast(t("spaces.nameSaved"))))) },
        name, h("button", { class: "btn", text: t("spaces.save") })),
      state.spaces.map((sp) =>
        h("div", { class: "row space-row" },
          h("span", { class: "tile sm", bg: sp.kind === "shared" ? "linear-gradient(135deg, #22c58b, #0ea5a4)" : "linear-gradient(135deg, #8b5cf6, #6366f1)" }, icon(sp.kind === "shared" ? "users" : "key")),
          h("div", { class: "grow" },
            h("b", { text: spaceName(sp) }),
            h("span", { text: sp.kind === "personal" ? t("spaces.personalHint") : sp.members.map((m) => (m.me ? t("spaces.you") : (m.name ?? t("spaces.someone")))).join(", ") }),
          ),
          sp.kind === "shared" ? h("button", { class: "btn", onclick: () => invite(sp) }, icon("plus"), t("spaces.invite")) : null,
          sp.kind === "shared" && sp.role === "owner"
            ? h("button", { class: "link-btn", "aria-label": t("spaces.rename"), onclick: () => {
                const n = prompt(t("spaces.rename"), sp.name);
                if (n) guarded(async () => after(await api(`/api/spaces/${sp.id}`, { method: "PATCH", body: { name: n } })));
              } }, icon("edit"))
            : null,
          sp.kind === "shared"
            ? h("button", { class: "link-btn danger", "aria-label": sp.role === "owner" ? t("spaces.delete") : t("spaces.leave"), title: sp.role === "owner" ? t("spaces.delete") : t("spaces.leave"), onclick: () => {
                if (sp.role === "owner") {
                  if (confirm(t("spaces.confirmDelete", { name: sp.name }))) guarded(async () => after(await api(`/api/spaces/${sp.id}`, { method: "DELETE" })));
                } else if (confirm(t("spaces.confirmLeave", { name: sp.name }))) {
                  guarded(async () => after(await api(`/api/spaces/${sp.id}/leave`, { method: "POST", body: {} })));
                }
              } }, icon(sp.role === "owner" ? "trash" : "logout"))
            : null,
        ),
      ),
      inviteBox,
      h("form", { class: "row inline-form", onsubmit: (e) => (e.preventDefault(), guarded(async () => {
        await api("/api/spaces", { method: "POST", body: { name: newSpace.value } });
        await loadAll();
        // A new shared space starts without categories: the next step is choosing which to share.
        toast(t("spaces.chooseCategories"));
        location.hash = "#/ajustes/categorias";
      })) }, newSpace, h("button", { class: "btn" }, icon("plus"), t("spaces.create"))),
      h("form", { class: "row inline-form", onsubmit: (e) => (e.preventDefault(), joinSpace(joinCode.value)) }, joinCode, h("button", { class: "btn", text: t("spaces.join") })),
    ),
    h("p", { class: "eyebrow", text: t("spaces.hint") }),
  );
}

async function joinSpace(code) {
  return guarded(async () => {
    const r = await api("/api/invites/accept", { method: "POST", body: { code } });
    await loadAll();
    toast(t("spaces.joined", { name: r.space.name }));
    location.hash = `#/s/${r.space.id}/`;
  });
}

/** #/unirme/CODE: an invitation link opened by someone signed in. */
function viewJoin(code) {
  render(
    h("section", { class: "card join" },
      h("span", { class: "big-emoji", text: "🏠" }),
      h("h1", { text: t("spaces.joinTitle") }),
      h("p", { text: t("spaces.joinText") }),
      h("p", { class: "code num", text: code }),
      h("button", { class: "btn primary", onclick: () => joinSpace(code) }, t("spaces.join")),
      h("a", { class: "btn block", href: "#/", text: t("spaces.notNow") }),
    ),
  );
}

// ---------- envelopes, savings, reminders and cards (docs/design/budgets-reminders-savings.md) ----------

const curSelect = (value, disabled = false) => h("select", { class: "input compact", "aria-label": t("form.currency"), disabled }, CURRENCIES.map((c) => h("option", { value: c, selected: c === value, text: c })));
const field = (label, ...content) => h("label", { class: "field" }, h("span", { text: label }), ...content);
const editBtn = (onclick) => h("button", { type: "button", class: "link-btn", "aria-label": t("form.edit"), title: t("form.edit"), onclick }, icon("edit"));
const byName = (a, b) => categoryName(a).localeCompare(categoryName(b), region);

/** Says what is missing, focuses that field and keeps the sheet open. */
function missing(key, input) {
  toast(t(key));
  input?.focus();
  return false;
}

/**
 * A modal form like the category editor: the fields, Save, Delete when editing and Cancel.
 * `onSave` returns false to keep the sheet open.
 */
function formSheet({ title, fields, onSave, onDelete = null, deleteConfirm = "" }) {
  const dialog = h(
    "dialog",
    { class: "sheet" },
    h(
      "form",
      {
        method: "dialog",
        onsubmit: (e) => {
          e.preventDefault();
          guarded(async () => {
            if ((await onSave()) !== false) dialog.close();
          });
        },
      },
      h("div", { class: "sheet-head" }, h("h2", { text: title })),
      ...fields,
      h(
        "div",
        { class: "actions-row" },
        h("button", { class: "btn primary" }, icon("check"), t("form.save")),
        onDelete
          ? h("button", {
              type: "button",
              class: "btn danger ghost",
              onclick: () =>
                confirm(deleteConfirm) &&
                guarded(async () => {
                  await onDelete();
                  dialog.close();
                }),
            }, icon("trash"), t("form.delete"))
          : null,
        h("button", { type: "button", class: "btn ghost", text: t("app.cancel"), onclick: () => dialog.close() }),
      ),
    ),
  );
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  dialog.querySelector("input")?.focus();
}

/** New or existing envelope: name, monthly limit and the categories that count. */
function editBudget(b, onchange) {
  const name = h("input", { class: "input", value: b?.name ?? "", maxlength: "100", placeholder: t("budgets.name"), "aria-label": t("budgets.nameLabel") });
  const amount = h("input", { class: "input", inputmode: "decimal", value: b ? minorToInput(b.amount_minor, b.currency, region) : "", placeholder: t("budgets.amount"), "aria-label": t("budgets.amount") });
  const cur = curSelect(b?.currency ?? (state.currency || "CRC"));
  const picked = new Set(b ? JSON.parse(b.category_ids) : []);
  const cats = live(state.categories).sort(byName);
  const chips = h("div", { class: "chips wrap", role: "group", "aria-label": t("budgets.categories") },
    cats.map((c) =>
      h("button", { type: "button", class: "chip", "aria-pressed": String(picked.has(c.id)), onclick: (e) => {
        if (picked.has(c.id)) picked.delete(c.id); else picked.add(c.id);
        e.currentTarget.setAttribute("aria-pressed", String(picked.has(c.id)));
      } }, tile(c, "tile xs"), categoryName(c))));
  formSheet({
    title: t(b ? "budgets.edit" : "budgets.new"),
    fields: [field(t("budgets.nameLabel"), name), field(t("budgets.amount"), h("div", { class: "inline-form" }, amount, cur)), field(t("budgets.categories"), chips)],
    onSave: async () => {
      // Only categories that still exist, in a stable order (the server keeps at most 20).
      const ids = cats.map((c) => c.id).filter((id) => picked.has(id));
      const minor = parseAmount(amount.value, cur.value);
      if (!name.value.trim()) return missing("budgets.needName", name);
      if (!minor) return missing("budgets.needAmount", amount);
      if (!ids.length) return missing("budgets.needCategories");
      if (ids.length > 20) return missing("budgets.tooManyCategories");
      await save("budgets", { ...(b ?? { id: crypto.randomUUID() }), name: name.value.trim(), amount_minor: minor, currency: cur.value, category_ids: ids, deleted: false });
      onchange();
    },
    onDelete: b ? async () => (await save("budgets", { ...b, deleted: true }), onchange()) : null,
    deleteConfirm: b ? t("budgets.confirmDelete", { name: b.name }) : "",
  });
}

/** New or existing savings pot. The currency stays fixed once it has movements. */
function editPot(p, onchange) {
  const used = Boolean(p) && liveTx().some((x) => x.pot_id === p.id);
  const name = h("input", { class: "input", value: p?.name ?? "", maxlength: "100", placeholder: t("pots.name"), "aria-label": t("pots.nameLabel") });
  const cur = curSelect(p?.currency ?? (state.currency || "CRC"), used);
  const goal = h("input", { class: "input", inputmode: "decimal", value: p?.goal_minor ? minorToInput(p.goal_minor, p.currency, region) : "", placeholder: t("pots.goalOptional"), "aria-label": t("pots.goalOptional") });
  const goalDate = h("input", { class: "input", type: "date", value: p?.goal_date ?? "", "aria-label": t("pots.goalDate") });
  const accounts = accountChips(p ? potAccounts(p) : []);
  formSheet({
    title: t(p ? "pots.edit" : "pots.new"),
    fields: [
      field(t("pots.nameLabel"), name),
      field(t("form.currency"), cur, used ? h("small", { class: "muted", text: t("pots.currencyLocked") }) : null),
      field(t("pots.goalOptional"), goal),
      field(t("pots.goalDate"), goalDate),
      field(t("pots.accounts"), accounts.el, h("small", { class: "muted", text: t("pots.accountHint") })),
    ],
    onSave: async () => {
      if (!name.value.trim()) return missing("pots.needName", name);
      const goalMinor = goal.value.trim() ? parseAmount(goal.value, cur.value) : null;
      if (goal.value.trim() && !goalMinor) return missing("pots.badGoal", goal);
      await save("pots", { ...(p ?? { id: crypto.randomUUID() }), name: name.value.trim(), currency: cur.value, goal_minor: goalMinor, goal_date: goalDate.value || null, account_id: accounts.get()[0] ?? null, account_ids: accounts.get(), deleted: false });
      onchange();
    },
    onDelete: p ? async () => (await save("pots", { ...p, deleted: true }), onchange()) : null,
    deleteConfirm: p ? t("pots.confirmDelete", { name: p.name }) : "",
  });
}

/** Moves money into or out of a pot. */
function movePot(p, kind, onchange) {
  const amount = h("input", { class: "input", inputmode: "decimal", placeholder: t("form.amountPlaceholder"), "aria-label": t("form.amount") });
  const which = potAccountSelect(p, null);
  formSheet({
    title: t(kind === "saving" ? "pots.depositPrompt" : "pots.withdrawPrompt", { name: p.name }),
    fields: [
      field(t("form.amount"), h("div", { class: "inline-form" }, amount, h("span", { class: "muted", text: p.currency }))),
      which ? field(t("pots.whichAccount"), which) : null,
    ].filter(Boolean),
    onSave: async () => {
      const minor = parseAmount(amount.value, p.currency);
      if (!minor) return missing("form.invalidAmount", amount);
      await save("transactions", { id: crypto.randomUUID(), kind, amount_minor: minor, currency: p.currency, pot_id: p.id, pot_account_id: potAccountFor(p, which?.value), merchant: p.name, source: "manual", occurred_at: new Date().toISOString(), space_id: p.space_id });
      onchange();
    },
  });
}

/** New or existing reminder. Editing can also undo «Ya pagué» for this month. */
function editReminder(r, onchange) {
  const month = monthOf(new Date());
  const name = h("input", { class: "input", value: r?.name ?? "", maxlength: "100", placeholder: t("reminders.name"), "aria-label": t("reminders.nameLabel") });
  const day = h("input", { class: "input", type: "number", min: 1, max: 31, value: String(r?.day_of_month ?? new Date().getDate()), "aria-label": t("reminders.day") });
  const amount = h("input", { class: "input", inputmode: "decimal", value: r?.amount_minor ? minorToInput(r.amount_minor, r.currency ?? "CRC", region) : "", placeholder: t("reminders.amountOptional"), "aria-label": t("reminders.amountOptional") });
  const cur = curSelect(r?.currency ?? (state.currency || "CRC"));
  const cat = h("select", { class: "input", "aria-label": t("form.category") },
    h("option", { value: "", text: t("form.none") }),
    live(state.categories).sort(byName).map((c) => h("option", { value: c.id, selected: c.id === r?.category_id, text: categoryName(c) })));
  const paid = r ? h("input", { type: "checkbox", checked: r.paid_month === month }) : null;
  formSheet({
    title: t(r ? "reminders.edit" : "reminders.new"),
    fields: [
      field(t("reminders.nameLabel"), name),
      field(t("reminders.day"), day),
      field(t("reminders.amountOptional"), h("div", { class: "inline-form" }, amount, cur)),
      field(t("form.category"), cat, h("small", { class: "muted", text: t("reminders.categoryHint") })),
      r ? h("label", { class: "check-row" }, paid, h("span", { text: t("reminders.paidThisMonth") })) : null,
    ],
    onSave: async () => {
      if (!name.value.trim()) return missing("reminders.needName", name);
      const d = Number(day.value);
      if (!Number.isInteger(d) || d < 1 || d > 31) return missing("reminders.invalidDay", day);
      const minor = amount.value.trim() ? parseAmount(amount.value, cur.value) : null;
      if (amount.value.trim() && !minor) return missing("form.invalidAmount", amount);
      const paidMonth = !r ? null : paid.checked ? month : r.paid_month === month ? null : r.paid_month;
      await save("reminders", { ...(r ?? { id: crypto.randomUUID() }), name: name.value.trim(), day_of_month: d, amount_minor: minor, currency: minor ? cur.value : null, category_id: cat.value || null, paid_month: paidMonth, deleted: false });
      onchange();
    },
    onDelete: r ? async () => (await save("reminders", { ...r, deleted: true }), onchange()) : null,
    deleteConfirm: r ? t("reminders.confirmDelete", { name: r.name }) : "",
  });
}

function budgetsPage(rerender) {
  // docs/design/ux-journeys.md: the envelopes are this month's plan lines with categories; the
  // envelopes made before that keep working below them.
  const txs = liveTx();
  const month = monthOf(new Date());
  const lines = live(state.plan_lines).filter((l) => l.month === month && l.kind === "expense");
  const st = planStatus(lines, [], txs, month);
  const names = (v) => ids(v).map((id) => state.categories.get(id)).filter((c) => c && !c.deleted).map(categoryName).join(", ");
  const meter = (name, x, total, cur, cats, onclick) =>
    h("button", { type: "button", class: `row row-btn meter ${x.level}`, onclick },
      h("div", { class: "grow" },
        h("div", { class: "meter-head" }, h("b", { text: name }), h("span", { class: "num", text: t("budgets.of", { spent: money(x.spent, cur), total: money(total, cur) }) })),
        h("div", { class: "bar" }, h("span", { pct: Math.min(100, Math.round(x.ratio * 100)) })),
        h("small", { text: cats })),
      h("span", { class: "go" }, icon("edit")));
  const envelopes = lines.filter((l) => st.lineStatus[l.id]);
  const old = live(state.budgets);
  return [
    h("p", { class: "group-title", text: t("budgets.inPlan", { month: fmtMonthName(month) }) }),
    h("div", { class: "group" },
      envelopes.length ? null : h("div", { class: "row" }, h("span", { class: "muted", text: t("budgets.empty") })),
      envelopes.map((l) => meter(l.name, st.lineStatus[l.id], l.amount_minor, l.currency, names(l.category_ids), () => editPlanLine(l, rerender))),
      h("div", { class: "row" }, h("button", { class: "btn block", onclick: () => editPlanLine({ kind: "expense", month, priority: 3 }, rerender, true) }, icon("plus"), t("budgets.create")))),
    old.length
      ? [h("p", { class: "group-title", text: t("budgets.older") }),
        h("div", { class: "group" }, old.map((b) => meter(b.name, budgetStatus(b, txs, month), b.amount_minor, b.currency, names(b.category_ids), () => editBudget(b, rerender))))]
      : null,
    h("p", { class: "eyebrow", text: t("budgets.hint") }),
  ];
}

function potsPage(rerender) {
  const txs = liveTx();
  const list = live(state.pots);
  const day = (iso) => new Intl.DateTimeFormat(region, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));
  return [
    h("div", { class: "group" },
      list.length ? null : h("div", { class: "row" }, h("span", { class: "muted", text: t("pots.empty") })),
      list.map((p) => {
        const b = potBalance(p, txs);
        return h("div", { class: "row meter ok" },
          h("div", { class: "grow" },
            h("div", { class: "meter-head" }, h("b", { text: p.name }), h("span", { class: "num", text: money(b.balance, p.currency) })),
            potParts(p, b),
            b.goal ? h("div", { class: "bar" }, h("span", { pct: Math.round(b.progress * 100) })) : null,
            b.goal ? h("small", { class: "num", text: t("pots.goal", { pct: Math.round(b.progress * 100), goal: money(b.goal, p.currency) }) + (p.goal_date ? ` · ${day(p.goal_date)}` : "") }) : null,
            h("div", { class: "pot-actions" },
              h("button", { class: "btn", onclick: () => movePot(p, "saving", rerender) }, icon("down"), t("pots.deposit")),
              h("button", { class: "btn", onclick: () => movePot(p, "withdrawal", rerender) }, icon("up"), t("pots.withdraw")))),
          editBtn(() => editPot(p, rerender)));
      }),
      h("div", { class: "row" }, h("button", { class: "btn block", onclick: () => editPot(null, rerender) }, icon("plus"), t("pots.create")))),
    h("p", { class: "eyebrow", text: t("pots.hint") }),
  ];
}

function remindersPage(rerender) {
  const list = live(state.reminders).map((r) => ({ r, st: reminderStatus(r) })).sort((a, b) => a.st.days - b.st.days);
  return [
    h("div", { class: "group" },
      list.length ? null : h("div", { class: "row" }, h("span", { class: "muted", text: t("reminders.empty") })),
      list.map(({ r, st }) => h("div", { class: "row-wrap" }, reminderRow(r, st), editBtn(() => editReminder(r, rerender)))),
      h("div", { class: "row" }, h("button", { class: "btn block", onclick: () => editReminder(null, rerender) }, icon("plus"), t("reminders.create")))),
    h("p", { class: "eyebrow", text: t("reminders.hint") }),
  ];
}

// ---------- monthly plan, yearly expenses, real accounts, card cycles and debts (docs/design/plan-accounts-debts.md) ----------

const PRIORITIES = [1, 2, 3, 4];
const ids = (v) => (Array.isArray(v) ? v : v ? JSON.parse(v) : []);
const balancesOf = (a) => (a?.balances ? (typeof a.balances === "string" ? JSON.parse(a.balances) : a.balances) : {});
const fmtDay = (iso) => new Intl.DateTimeFormat(region, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));
const amountsText = (map) => Object.entries(map ?? {}).filter(([, v]) => v).map(([c, v]) => money(v, c)).join(" + ");
const optAmount = (input, cur) => (input.value.trim() ? parseAmount(input.value, cur) : null);
const moneyInput = (minor, cur, label) => h("input", { class: "input", inputmode: "decimal", value: minor ? minorToInput(minor, cur, region) : "", placeholder: label, "aria-label": label });
const textInput = (value, max, label) => h("input", { class: "input", value: value ?? "", maxlength: String(max), placeholder: label, "aria-label": label });
const dayInput = (value, label) => h("input", { class: "input", type: "number", min: 1, max: 31, value: value ? String(value) : "", "aria-label": label });

/** Category chips shared by plan lines and yearly expenses; returns the element and a getter. */
function categoryChips(selected) {
  const picked = new Set(selected);
  const cats = live(state.categories).sort(byName);
  const el = h("div", { class: "chips wrap", role: "group", "aria-label": t("plan.categories") },
    cats.map((c) =>
      h("button", { type: "button", class: "chip", "aria-pressed": String(picked.has(c.id)), onclick: (e) => {
        if (picked.has(c.id)) picked.delete(c.id); else picked.add(c.id);
        e.currentTarget.setAttribute("aria-pressed", String(picked.has(c.id)));
      } }, tile(c, "tile xs"), categoryName(c))));
  return { el, get: () => cats.map((c) => c.id).filter((id) => picked.has(id)).slice(0, 20) };
}

/** Accounts to check, as chips; `get` keeps the order they were checked in (the first is the main one). */
function accountChips(selected) {
  const picked = [...selected];
  const accs = live(state.accounts).filter((a) => a.kind !== "loan" || picked.includes(a.id)).sort(byName);
  const el = h("div", { class: "chips wrap", role: "group", "aria-label": t("pots.accounts") },
    accs.map((a) =>
      h("button", { type: "button", class: "chip", "aria-pressed": String(picked.includes(a.id)), onclick: (e) => {
        const i = picked.indexOf(a.id);
        if (i >= 0) picked.splice(i, 1); else picked.push(a.id);
        e.currentTarget.setAttribute("aria-pressed", String(picked.includes(a.id)));
      } }, a.owner ? t("pots.partOwner", { name: a.name, owner: a.owner }) : a.name)));
  return { el, get: () => picked.filter((id) => accs.some((a) => a.id === id)).slice(0, 10) };
}

/** New or existing account, card, cash or loan, with the fields of its kind. */
function editAccount(a, onchange) {
  const name = textInput(a?.name, 100, t("accounts.name"));
  const card = textInput(a?.card, 100, t("accounts.cardShort"));
  const kind = h("select", { class: "input", "aria-label": t("accounts.kind") },
    ["account", "card", "cash", "loan"].map((k) => h("option", { value: k, selected: k === (a?.kind ?? "card"), text: t(`accounts.kinds.${k}`) })));
  const owner = textInput(a?.owner, 60, t("accounts.owner"));
  const note = textInput(a?.note, 500, t("accounts.note"));
  const bal = balancesOf(a);
  const crc = moneyInput(bal.CRC, "CRC", t("accounts.balanceIn", { currency: "CRC" }));
  const usd = moneyInput(bal.USD, "USD", t("accounts.balanceIn", { currency: "USD" }));
  const balanceOn = h("input", { class: "input", type: "date", value: a?.balance_on ?? "", "aria-label": t("accounts.balanceOn") });
  const closing = dayInput(a?.closing_day, t("accounts.closingDay"));
  const due = dayInput(a?.due_day, t("accounts.dueDay"));
  const loanCur = curSelect(a?.currency ?? "CRC");
  const rate = h("input", { class: "input", inputmode: "decimal", value: a?.rate_bp !== null && a?.rate_bp !== undefined ? String(a.rate_bp / 100).replace(".", region.startsWith("es") ? "," : ".") : "", placeholder: "8,14", "aria-label": t("accounts.rate") });
  const payment = moneyInput(a?.payment_minor, a?.currency ?? "CRC", t("accounts.payment"));
  const extra = moneyInput(a?.extra_minor, a?.currency ?? "CRC", t("accounts.extra"));
  const lump = moneyInput(null, a?.currency ?? "CRC", t("loans.lump"));
  const projection = h("div", { class: "loan-box" });
  const readLoan = () => {
    const cur = loanCur.value;
    const balance = optAmount(cur === "USD" ? usd : crc, cur);
    const r = Number(rate.value.replace(",", "."));
    return {
      ...a,
      currency: cur,
      balances: balance ? { [cur]: balance } : null,
      balance_on: balanceOn.value || null,
      rate_bp: Number.isFinite(r) ? Math.round(r * 100) : null,
      payment_minor: optAmount(payment, cur),
      extra_minor: optAmount(extra, cur),
    };
  };
  const showProjection = () => {
    projection.replaceChildren(...loanLines(readLoan(), optAmount(lump, loanCur.value) ?? 0));
  };
  for (const input of [crc, usd, rate, payment, extra, lump, loanCur, balanceOn]) input.addEventListener("input", showProjection);
  const groups = {
    card: h("div", { class: "kind-fields" }, field(t("accounts.closingDay"), closing), field(t("accounts.dueDay"), due), h("small", { class: "muted", text: t("accounts.cycleHint") })),
    loan: h("div", { class: "kind-fields" },
      field(t("form.currency"), loanCur),
      field(t("accounts.rate"), rate),
      field(t("accounts.payment"), payment),
      field(t("accounts.extra"), extra),
      field(t("loans.lump"), lump),
      projection),
  };
  const wallet = field(t("accounts.cardShort"), card, h("small", { class: "muted", text: t("accounts.cardHint") }));
  const sync = () => {
    wallet.hidden = kind.value === "loan";
    groups.card.hidden = kind.value !== "card";
    groups.loan.hidden = kind.value !== "loan";
    if (kind.value === "loan") showProjection();
  };
  kind.addEventListener("change", sync);
  sync();
  formSheet({
    title: t(a ? "accounts.edit" : "accounts.add"),
    fields: [
      field(t("accounts.name"), name),
      field(t("accounts.kind"), kind),
      field(t("accounts.owner"), owner),
      field(t("accounts.note"), note),
      field(t("accounts.balance"), ...[[crc, "CRC"], [usd, "USD"]].map(([input, code]) => h("div", { class: "inline-form" }, input, h("span", { class: "muted", text: code }))), h("small", { class: "muted", text: t("accounts.balanceHint") })),
      field(t("accounts.balanceOn"), balanceOn),
      groups.card,
      groups.loan,
      wallet,
    ],
    onSave: async () => {
      if (!name.value.trim()) return missing("accounts.needName", name);
      const c = optAmount(crc, "CRC");
      const u = optAmount(usd, "USD");
      if ((crc.value.trim() && c === null) || (usd.value.trim() && u === null)) return missing("form.invalidAmount", crc.value.trim() && c === null ? crc : usd);
      const day = (input) => (input.value ? Number(input.value) : null);
      for (const input of [closing, due]) {
        const d = day(input);
        if (kind.value === "card" && d !== null && (!Number.isInteger(d) || d < 1 || d > 31)) return missing("reminders.invalidDay", input);
      }
      const record = {
        ...(a ?? { id: crypto.randomUUID() }),
        name: name.value.trim(),
        card: kind.value === "loan" ? null : card.value.trim() || null,
        kind: kind.value,
        owner: owner.value.trim() || null,
        note: note.value.trim() || null,
        balances: c || u ? { ...(c ? { CRC: c } : {}), ...(u ? { USD: u } : {}) } : null,
        balance_on: balanceOn.value || null,
        closing_day: kind.value === "card" ? day(closing) : null,
        due_day: kind.value === "card" ? day(due) : null,
        currency: null,
        rate_bp: null,
        payment_minor: null,
        extra_minor: null,
        deleted: false,
      };
      if (kind.value === "loan") {
        const loan = readLoan();
        if (loan.rate_bp === null || loan.rate_bp < 0 || loan.rate_bp > 10000) return missing("loans.badRate", rate);
        Object.assign(record, { currency: loan.currency, rate_bp: loan.rate_bp, payment_minor: loan.payment_minor, extra_minor: loan.extra_minor });
      }
      await save("accounts", record);
      onchange();
    },
    onDelete: a ? async () => (await save("accounts", { ...a, deleted: true }), onchange()) : null,
    deleteConfirm: a ? t("accounts.confirmDelete", { name: a.name }) : "",
  });
}

/** What a loan's projection says, in a few lines. */
function loanLines(a, lump = 0) {
  const p = loanProjection(a, { lump });
  if (!p) return [h("small", { class: "muted", text: t("loans.needData") })];
  if (p.never) return [h("b", { class: "warn-text", text: t("loans.never") })];
  const out = [
    h("b", { text: t("loans.payoff", { month: fmtMonth(p.payoff), months: p.months }) }),
    h("small", { class: "muted num", text: t("loans.interest", { amount: money(p.interest, p.currency) }) }),
  ];
  if (p.savedMonths > 0) out.push(h("small", { class: "good-text num", text: t("loans.saves", { months: p.savedMonths, amount: money(p.savedInterest, p.currency) }) }));
  out.push(h("small", { class: "muted", text: t("loans.estimate") }));
  return out;
}

function accountSub(a) {
  const bal = amountsText(balancesOf(a));
  const parts = [a.kind ? t(`accounts.kinds.${a.kind}`) : null, a.owner, bal ? (a.balance_on ? t("accounts.asOf", { amount: bal, day: fmtDay(a.balance_on) }) : bal) : null, a.card].filter(Boolean);
  return parts.join(" · ");
}

/** Card payments due within 7 days and yearly expenses within 30, for «Próximos pagos». */
function cardRow(a, c) {
  const when = c.status === "today" ? t("reminders.today") : c.days === 1 ? t("reminders.tomorrow") : t("reminders.inDays", { days: c.days });
  const amount = c.statement ? amountsText(c.statement) : amountsText(c.spent);
  return h("div", { class: `row reminder ${c.status} tappable`, ...openOnClick(() => editAccount(a, router)) },
    h("span", { class: "tile sm", bg: "linear-gradient(135deg, #4c8dff, #6a5cff)" }, icon("card")),
    h("div", { class: "grow" },
      h("b", { text: t("cards.pay", { name: a.name }) }),
      h("span", { class: "num", text: [when, amount ? t(c.statement ? "cards.statement" : "cards.spent", { amount }) : null].filter(Boolean).join(" · ") })));
}

/** A card that just cut: what to pay by when, and how to check the statement with the assistant. */
function cardCutRow(a, c) {
  // The statement's balance when it was saved after the cut-off, or what the closed cycle spent.
  const amount = amountsText(c.statement ?? c.closed);
  return h("div", { class: "row reminder today cut" },
    h("span", { class: "tile sm", bg: "linear-gradient(135deg, #4c8dff, #6a5cff)" }, icon("card")),
    h("div", { class: "grow" },
      h("b", { text: t("cards.cut", { name: a.name }) }),
      h("span", { class: "num", text: amount ? t("cards.cutPay", { amount, date: fmtDay(c.due) }) : t("cards.cutNothing") }),
      h("details", {}, h("summary", { text: t("cards.reconcile") }), h("p", { class: "muted", text: t("cards.reconcileHow") }))));
}

function yearlyRow(y, st = yearlyStatus(y), tap = true) {
  const when = st.status === "paid" ? t("yearly.paid") : st.status === "this_month" ? t("yearly.thisMonth") : st.status === "late" ? t("yearly.late") : t("yearly.inMonth", { month: fmtMonthName(st.due.slice(0, 7)) });
  const tone = st.status === "late" ? "late" : st.status === "this_month" ? "today" : st.status;
  const due = st.status === "this_month" || st.status === "late";
  return h("div", { class: `row reminder ${tone}` },
    h("span", { class: "tile sm", bg: "linear-gradient(135deg, #22c58b, #0ea5a4)" }, icon("calendar")),
    h("div", { class: `grow${tap ? " tappable" : ""}`, ...(tap ? openOnClick(() => editYearly(y, router)) : {}) }, h("b", { text: y.name }), h("span", { class: "num", text: [when, money(y.amount_minor, y.currency), y.owner].filter(Boolean).join(" · ") })),
    due ? h("button", { class: "btn", onclick: () => payYearly(y, st) }, icon("check"), t("reminders.payNow")) : null);
}

/** «Ya pagué» on a yearly expense: checks it off for its year and opens the form filled in, as reminders do. */
function payYearly(y, st) {
  guarded(async () => {
    const year = Number(st.due.slice(0, 4));
    await save("yearly_expenses", { ...y, category_ids: ids(y.category_ids), paid_year: Math.max(year, y.paid_year ?? 0) });
    state.prefill = { merchant: y.name, amount_minor: y.amount_minor, currency: y.currency, category_id: ids(y.category_ids)[0] ?? null };
    // The payment goes to the space of what was paid.
    location.hash = link("#/nuevo");
  });
}

function debtsCard() {
  const loans = live(state.accounts).filter((a) => a.kind === "loan");
  if (!loans.length) return null;
  return h("section", { class: "card" },
    h("div", { class: "card-head" }, h("h2", { text: t("loans.title") }), h("a", { href: "#/plan/deudas", text: t("month.seeAll") })),
    loans.map((a) => {
      const p = loanProjection(a);
      const bal = balancesOf(a)[a.currency];
      return h("div", { class: "meter ok tappable", ...openOnClick(() => editAccount(a, router)) },
        h("div", { class: "meter-head" }, h("b", { text: a.name }), h("span", { class: "num", text: bal ? money(bal, a.currency) : "" })),
        h("small", { class: "num", text: !p ? t("loans.needData") : p.never ? t("loans.never") : t("loans.payoff", { month: fmtMonth(p.payoff), months: p.months }) }));
    }));
}

/** #/plan: the month's lines by income and priority, the yearly set-aside and the close. */
/**
 * #/plan. docs/design/one-view.md: «Mi plan», then one section per shared space, each with its own
 * close (spaces are never added up). Inside one space (`#/s/<id>/plan`), only that space.
 */
function viewPlan() {
  const month = state.month;
  const rerender = () => viewPlan();
  const sections = state.only || !multi()
    ? planSection(month, rerender)
    : state.spaces.flatMap((sp) => withSpace(sp.id, () => [
        h("div", { class: "space-head" },
          h("h2", { text: sp.kind === "personal" ? t("plan.mine") : spaceName(sp) }),
          h("small", { class: "muted" }, sp.kind === "shared" ? icon("users") : icon("key"), whoSees(sp))),
        ...planSection(month, rerender),
      ]));
  render(
    h("div", { class: "page-head" },
      h("div", {}, h("p", { class: "eyebrow", text: t("plan.subtitle") }), h("h1", { text: t("plan.title") })),
      h("div", { class: "month-switch" },
        h("button", { class: "icon-btn", "aria-label": t("month.previous"), onclick: () => ((state.month = shiftMonth(state.month, -1)), viewPlan()) }, icon("left")),
        h("strong", { text: fmtMonth(month) }),
        h("button", { class: "icon-btn", "aria-label": t("month.next"), onclick: () => ((state.month = shiftMonth(state.month, 1)), viewPlan()) }, icon("right")))),
    ...sections,
    h("p", { class: "eyebrow", text: t("plan.hint") }),
  );
}

/** The plan of the space in view for a month: its close, lines, links and actions. */
function planSection(month, rerender) {
  const all = live(state.plan_lines);
  const lines = all.filter((l) => l.month === month);
  const yearly = live(state.yearly_expenses);
  const st = planOf(month, all, yearly);
  const derived = aporteFor(month);
  const sp = currentSpace();
  // A shared space: each member's aporte line says what they paid (docs/adr/0009-money-across-spaces.md).
  const paid = sp?.kind === "shared" ? new Map(contributions(lines, liveTx(), sp.members, month).map((c) => [c.line.id, c])) : new Map();
  const memberName = (id) => sp?.members?.find((m) => m.id === id)?.name ?? t("spaces.someone");
  const lineRow = (l) => {
    if (l.derived) {
      // «Aporte a Casa»: edited through the shared line it comes from.
      const source = allLive("plan_lines", l.space_id).find((x) => x.id === l.source_ids[0]);
      return h("div", { class: "row plan-line" },
        h("span", { class: "tile sm", bg: "linear-gradient(135deg, #22c58b, #0ea5a4)" }, icon("users")),
        h("div", { class: "grow tappable", ...openOnClick(() => source && withSpace(l.space_id, () => editPlanLine(source, rerender))) },
          h("b", { text: l.name }),
          h("span", { class: "num", text: [t("plan.paidSoFar", { amount: money(l.actual, l.currency) }), whoSees(spaceOf(l.space_id))].join(" · ") })),
        h("b", { class: `num${l.actual > l.amount_minor ? " warn-text" : ""}`, text: money(l.amount_minor, l.currency) }));
    }
    const actual = st.actual[l.id];
    const c = paid.get(l.id);
    const check = h("input", { type: "checkbox", checked: Boolean(l.done), "aria-label": t("plan.done"), onchange: (e) => guarded(async () => (await save("plan_lines", { ...l, category_ids: ids(l.category_ids), done: e.target.checked }), rerender())) });
    return h("div", { class: `row plan-line${l.done ? " done" : ""}` },
      check,
      h("div", { class: "grow tappable", ...openOnClick(() => editPlanLine(l, rerender)) },
        h("b", { text: l.name }),
        h("span", { class: "num", text: [
          l.owner,
          c ? t("plan.memberPaid", { name: memberName(c.member_id), amount: money(c.paid, l.currency) }) : null,
          actual !== null ? t("plan.actual", { amount: money(actual, l.currency) }) : null,
        ].filter(Boolean).join(" · ") })),
      h("b", { class: `num${actual !== null && actual > l.amount_minor && l.kind === "expense" ? " warn-text" : ""}`, text: money(l.amount_minor, l.currency) }));
  };
  const shown = [...lines, ...derived];
  const section = (title, list) => (list.length ? [h("p", { class: "group-title", text: title }), h("div", { class: "group" }, list.map(lineRow))] : []);
  const prevMonth = shiftMonth(month, -1);
  const canCopy = !lines.length && all.some((l) => l.month === prevMonth);
  const me = sp?.members?.find((m) => m.me);
  return [
    planLinks(),
    h("div", { class: "grid two-up" },
      st.byCurrency.map((c) =>
        // docs/design/ux-journeys.md: the estimated close is the number; planned and «so far» explain it.
        h("section", { class: "card stat plan-stat" },
          h("span", { text: t(month < monthOf(new Date()) ? "plan.closedIn" : "plan.closeIn", { currency: c.currency }) }),
          h("b", { class: `num ${c.level}`, text: money(c.estimatedClose, c.currency) }),
          h("small", { class: "num", text: t("plan.plannedDetail", { close: money(c.plannedClose, c.currency), income: money(c.plannedIncome, c.currency), expense: money(c.plannedExpense, c.currency), aside: money(c.setAside, c.currency) }) }),
          h("small", { class: "num", text: t("plan.soFarDetail", { income: money(c.actualIncome, c.currency), spent: money(c.actualSpent, c.currency), unplanned: money(c.unplanned, c.currency) }) })))),
    canCopy ? h("section", { class: "card" }, h("p", { text: t("plan.emptyCopy", { month: fmtMonthName(prevMonth) }) }),
      h("button", { class: "btn primary", onclick: () => guarded(async () => {
        // A line that went over starts at what was really spent (docs/design/ux-journeys.md, phase 3).
        const rows = copyPlan(all, month, () => crypto.randomUUID(), planStatus(all.filter((l) => l.month === prevMonth), [], liveTx(), prevMonth).actual);
        const r = await api("/api/sync", { method: "POST", body: { changes: { plan_lines: rows.map((x) => ({ ...x, space_id: state.space, updated_at: Date.now() })) } } });
        applyRecords(r.records);
        rerender();
      }) }, icon("plus"), t("plan.copy", { month: fmtMonthName(prevMonth) }))) : null,
    !shown.length && !canCopy ? h("section", { class: "card empty" }, h("span", { class: "big-emoji", text: "🗓️" }), h("b", { text: t("plan.emptyTitle") }), t("plan.empty")) : null,
    ...section(t("plan.income"), shown.filter((l) => l.kind === "income")),
    ...PRIORITIES.flatMap((p) => section(t(`plan.priority.${p}`), shown.filter((l) => l.kind === "expense" && (l.priority ?? 4) === p))),
    yearly.length ? [h("p", { class: "group-title", text: t("yearly.title") }), h("div", { class: "group" }, h("div", { class: "row" }, h("div", { class: "grow" }, h("b", { text: t("plan.setAside") }), h("span", { text: t("plan.setAsideHint") })), h("b", { class: "num", text: Object.entries(yearlySetAside(yearly)).map(([c, v]) => money(v, c)).join(" + ") })))] : null,
    h("div", { class: "actions-row" },
      h("button", { class: "btn primary", onclick: () => editPlanLine({ kind: "expense", month }, rerender, true) }, icon("plus"), t("plan.addExpense")),
      h("button", { class: "btn", onclick: () => editPlanLine({ kind: "income", month }, rerender, true) }, icon("plus"), t("plan.addIncome")),
      // Each person's plan includes their share of a shared space: one line there, that is theirs.
      sp?.kind === "personal"
        ? sharedSpaces().filter((x) => !derived.some((l) => l.space_id === x.id)).map((x) =>
            h("button", { class: "btn", onclick: () => withSpace(x.id, () => editPlanLine({ kind: "income", month, member_id: meId(), name: t("plan.aporteName", { name: me?.name ?? t("spaces.someone") }) }, rerender, true)) }, icon("users"), t("plan.addShare", { name: spaceName(x) })))
        : null),
  ];
}

/** New or existing plan line: income or expense, amount, priority, whose, categories. */
function editPlanLine(l, onchange, isNew = false) {
  const name = textInput(l.name, 100, t("plan.name"));
  const amount = moneyInput(l.amount_minor, l.currency ?? "CRC", t("form.amount"));
  const cur = curSelect(l.currency ?? (state.currency || "CRC"));
  const kind = h("select", { class: "input", "aria-label": t("plan.kind") }, ["expense", "income"].map((k) => h("option", { value: k, selected: k === l.kind, text: t(`form.${k}`) })));
  const priority = h("select", { class: "input", "aria-label": t("plan.priorityLabel") }, PRIORITIES.map((p) => h("option", { value: String(p), selected: p === (l.priority ?? 1), text: t(`plan.priority.${p}`) })));
  const owner = textInput(l.owner, 60, t("accounts.owner"));
  const chips = categoryChips(ids(l.category_ids));
  const priorityField = field(t("plan.priorityLabel"), priority);
  // A shared space's income line can be one member's aporte (docs/adr/0009-money-across-spaces.md).
  const sp = currentSpace();
  const member = h("select", { class: "input", "aria-label": t("plan.member") },
    h("option", { value: "", text: t("plan.noMember") }),
    (sp?.members ?? []).map((m) => h("option", { value: m.id, selected: m.id === l.member_id, text: m.name ?? t("spaces.someone") })));
  const memberField = sp?.kind === "shared" ? field(t("plan.member"), member, h("small", { class: "muted", text: t("plan.memberHint") })) : null;
  const syncKind = () => {
    priorityField.hidden = kind.value !== "expense";
    if (memberField) memberField.hidden = kind.value !== "income";
  };
  kind.addEventListener("change", syncKind);
  syncKind();
  formSheet({
    title: t(isNew ? "plan.new" : "plan.edit"),
    fields: [
      field(t("plan.name"), name),
      field(t("plan.kind"), kind),
      field(t("form.amount"), h("div", { class: "inline-form" }, amount, cur)),
      priorityField,
      memberField,
      field(t("accounts.owner"), owner),
      field(t("plan.categories"), chips.el, h("small", { class: "muted", text: t("plan.categoriesHint") })),
    ],
    onSave: async () => {
      if (!name.value.trim()) return missing("plan.needName", name);
      const minor = parseAmount(amount.value, cur.value);
      if (minor === null) return missing("form.invalidAmount", amount);
      await save("plan_lines", {
        ...(isNew ? { id: crypto.randomUUID() } : l),
        month: l.month,
        kind: kind.value,
        name: name.value.trim(),
        amount_minor: minor,
        currency: cur.value,
        priority: kind.value === "expense" ? Number(priority.value) : null,
        owner: owner.value.trim() || null,
        category_ids: chips.get(),
        done: Boolean(l.done),
        member_id: memberField && kind.value === "income" ? member.value || null : (l.member_id ?? null),
        deleted: false,
      });
      onchange();
    },
    onDelete: isNew ? null : async () => (await save("plan_lines", { ...l, category_ids: ids(l.category_ids), deleted: true }), onchange()),
    deleteConfirm: isNew ? "" : t("plan.confirmDelete", { name: l.name }),
  });
}

/** New or existing yearly expense; «Pagado este año» checks it off. */
function editYearly(y, onchange) {
  const year = new Date().getFullYear();
  const name = textInput(y?.name, 100, t("yearly.name"));
  const amount = moneyInput(y?.amount_minor, y?.currency ?? "CRC", t("form.amount"));
  const cur = curSelect(y?.currency ?? (state.currency || "CRC"));
  const month = h("select", { class: "input", "aria-label": t("yearly.month") },
    Array.from({ length: 12 }, (_, i) => h("option", { value: String(i + 1), selected: i + 1 === (y?.month_of_year ?? new Date().getMonth() + 1), text: fmtMonthName(`${year}-${String(i + 1).padStart(2, "0")}`) })));
  const owner = textInput(y?.owner, 60, t("accounts.owner"));
  const chips = categoryChips(ids(y?.category_ids));
  // «Paid» is for the nearest one: this month's, the late one or the next one.
  const dueYear = (m) => Number(yearlyStatus({ month_of_year: m }).due.slice(0, 4));
  const paid = h("input", { type: "checkbox", checked: Boolean(y) && (y.paid_year ?? 0) >= dueYear(y.month_of_year) });
  formSheet({
    title: t(y ? "yearly.edit" : "yearly.new"),
    fields: [
      field(t("yearly.name"), name),
      field(t("form.amount"), h("div", { class: "inline-form" }, amount, cur)),
      field(t("yearly.month"), month),
      field(t("accounts.owner"), owner),
      field(t("plan.categories"), chips.el),
      h("label", { class: "check-row" }, paid, h("span", { text: t("yearly.paidThisYear") })),
      h("small", { class: "muted", text: t("yearly.paidHint") }),
    ],
    onSave: async () => {
      if (!name.value.trim()) return missing("yearly.needName", name);
      const minor = parseAmount(amount.value, cur.value);
      if (!minor) return missing("form.invalidAmount", amount);
      const due = dueYear(Number(month.value));
      const paidYear = paid.checked ? Math.max(due, y?.paid_year ?? 0) : (y?.paid_year ?? 0) >= due ? due - 1 : (y?.paid_year ?? null);
      await save("yearly_expenses", { ...(y ?? { id: crypto.randomUUID() }), name: name.value.trim(), amount_minor: minor, currency: cur.value, month_of_year: Number(month.value), owner: owner.value.trim() || null, category_ids: chips.get(), paid_year: paidYear, deleted: false });
      onchange();
    },
    onDelete: y ? async () => (await save("yearly_expenses", { ...y, category_ids: ids(y.category_ids), deleted: true }), onchange()) : null,
    deleteConfirm: y ? t("yearly.confirmDelete", { name: y.name }) : "",
  });
}

function yearlyPage(rerender) {
  const list = live(state.yearly_expenses).map((y) => ({ y, st: yearlyStatus(y) })).sort((a, b) => a.st.days - b.st.days);
  const aside = yearlySetAside(list.map(({ y }) => y));
  return [
    list.length ? h("section", { class: "card stat" }, h("span", { text: t("plan.setAside") }), h("b", { class: "num", text: Object.entries(aside).map(([c, v]) => money(v, c)).join(" + ") }), h("small", { text: t("plan.setAsideHint") })) : null,
    h("div", { class: "group" },
      list.length ? null : h("div", { class: "row" }, h("span", { class: "muted", text: t("yearly.empty") })),
      list.map(({ y, st }) => h("div", { class: "row-wrap" }, yearlyRow(y, st, false), editBtn(() => editYearly(y, rerender)))),
      h("div", { class: "row" }, h("button", { class: "btn block", onclick: () => editYearly(null, rerender) }, icon("plus"), t("yearly.create")))),
    h("p", { class: "eyebrow", text: t("yearly.hint") }),
  ];
}

ICONS.calendar = "M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z";

/** Settings as a short list; each area opens on its own page (#/ajustes/<area>). */
const SETTINGS_PAGES = ["cuenta", "espacios", "categorias", "tarjetas", "automatica", "iphones", "conexiones", "datos"];

/** The pages of the Plan tab (docs/design/ux-journeys.md, phase 2): title and content. */
const PLAN_PAGES = {
  sobres: ["budgets.title", (r) => budgetsPage(r)],
  ahorros: ["pots.title", (r) => potsPage(r)],
  recordatorios: ["reminders.title", (r) => remindersPage(r)],
  anuales: ["yearly.title", (r) => yearlyPage(r)],
  deudas: ["loans.title", (r) => debtsPage(r)],
};

function viewPlanPage(page) {
  const [titleKey, build] = PLAN_PAGES[page];
  render(
    h("div", { class: "page-head sub-head" }, h("a", { class: "back", href: "#/plan" }, icon("left"), t("plan.title")), h("h1", { text: t(titleKey) })),
    h("div", { class: "settings-page" }, build(() => viewPlanPage(page))),
  );
}

/** The Plan tab's other pages, under the month's plan. */
function planLinks() {
  const link = (href, ic, key) => h("a", { class: "plan-link", href }, icon(ic), h("span", { text: t(key) }));
  return h("nav", { class: "plan-links", "aria-label": t("plan.more") },
    link("#/pagos", "bell", "payments.title"),
    link("#/plan/sobres", "inbox", "budgets.title"),
    link("#/plan/ahorros", "piggy", "pots.title"),
    link("#/plan/deudas", "home", "loans.title"),
    link("#/plan/anuales", "calendar", "yearly.title"));
}

/** #/plan/deudas: loans with their balance and when they end. */
function debtsPage(rerender) {
  const loans = live(state.accounts).filter((a) => a.kind === "loan");
  return [
    h("div", { class: "group" },
      loans.length ? null : h("div", { class: "row" }, h("span", { class: "muted", text: t("loans.empty") })),
      loans.map((a) => {
        const p = loanProjection(a);
        const bal = balancesOf(a)[a.currency];
        return h("button", { type: "button", class: "row row-btn", onclick: () => editAccount(a, rerender) },
          h("div", { class: "grow" }, h("b", { text: a.name }),
            h("span", { class: "num", text: !p ? t("loans.needData") : p.never ? t("loans.never") : t("loans.payoff", { month: fmtMonth(p.payoff), months: p.months }) })),
          h("b", { class: "num", text: bal ? money(bal, a.currency) : "" }));
      }),
      h("div", { class: "row" }, h("button", { class: "btn block", onclick: () => editAccount({ kind: "loan" }, rerender) }, icon("plus"), t("loans.add")))),
    h("p", { class: "eyebrow", text: t("loans.hint") }),
  ];
}

async function viewSettings(page = null) {
  const [{ devices }, { connections }] = await Promise.all([api("/api/devices"), api("/api/connections")]);
  state.devices = devices;
  const rerender = () => guarded(() => viewSettings(page));
  const codeBox = h("div");
  const row = (left, title, sub, ...right) => h("div", { class: "row" }, left, h("div", { class: "grow" }, h("b", { text: title }), sub ? h("span", { text: sub }) : null), ...right);
  const iconTile = (name, from, to) => h("span", { class: "tile sm", bg: `linear-gradient(135deg, ${from}, ${to})` }, icon(name));
  const sub = (titleKey, ...content) =>
    render(
      h("div", { class: "page-head sub-head" },
        h("a", { class: "back", href: "#/ajustes" }, icon("left"), t("settings.title")),
        h("h1", { text: t(titleKey) })),
      h("div", { class: "settings-page" }, ...content),
    );

  if (page === "cuenta") {
    const hasPasskey = Boolean(state.session?.user?.hasPasskey);
    return sub("settings.account",
      h("div", { class: "group" },
        hasPasskey ? null : row(iconTile("key", "#ffb547", "#ff7a45"), t("passkeys.missingTitle"), t("passkeys.missing")),
        h("div", { class: "row" },
          h("button", {
            class: hasPasskey ? "btn block" : "btn primary",
            onclick: () =>
              guarded(async () => {
                const { challengeId, options } = await api("/api/auth/register/options", { method: "POST", body: {} });
                const response = await createPasskey(options);
                await api("/api/auth/register/verify", { method: "POST", body: { challengeId, response } });
                if (state.session?.user) state.session.user.hasPasskey = true;
                toast(t("passkeys.added"));
                rerender();
              }),
          }, icon("key"), t(hasPasskey ? "passkeys.add" : "passkeys.create")),
        ),
        h("div", { class: "row" },
          h("button", { class: "btn block", onclick: () => guarded(async () => (await api("/api/auth/logout", { method: "POST", body: {} }), boot())) }, icon("logout"), t("nav.logout")),
        ),
      ),
      h("p", { class: "group-title", text: t("settings.danger") }),
      h("div", { class: "group" },
        h("div", { class: "row" },
          h("button", {
            class: "btn block danger ghost",
            onclick: () => {
              if (prompt(t("account.confirmDelete")) !== t("data.confirmWord")) return;
              guarded(async () => {
                await api("/api/account/delete", { method: "POST", body: { confirm: true } });
                await boot();
              });
            },
          }, icon("trash"), t("account.delete")),
        ),
      ),
    );
  }
  if (page === "espacios") return sub("spaces.title", spacesGroup(rerender));
  // docs/design/one-view.md: categories and cards are per space, one section each.
  const perSpace = (fn) => (state.only || !multi() ? fn() : state.spaces.map((sp) => withSpace(sp.id, fn)));
  // docs/design/shared-by-category.md: one list; each of the person's categories can be shared, and
  // each shared space lists the categories it shares.
  if (page === "categorias") {
    const byName = (a, b) => categoryName(a).localeCompare(categoryName(b), region);
    const shared = sharedSpaces();
    const twin = (c, spId) => allLive("categories", spId).find((x) => x.id === c.id || merchantKey(categoryName(x)) === merchantKey(categoryName(c)));
    const catRow = (c, toggle) =>
      h("div", { class: "row cat-row" },
        h("button", { class: "row-btn", onclick: () => withSpace(c.space_id, () => editCategory(c, rerender)) },
          tile(c, "tile sm"), h("div", { class: "grow" }, h("b", { text: categoryName(c) })), h("span", { class: "go" }, icon("edit"))),
        toggle);
    const shareSwitch = (c) => {
      if (!shared.length) return null;
      const on = shared.some((sp) => twin(c, sp.id));
      return h("input", {
        type: "checkbox",
        class: "switch",
        checked: on,
        disabled: on,
        title: on ? t("categories.alsoShared") : t("categories.shareTitle", { name: categoryName(c) }),
        "aria-label": shared.length === 1 ? sharedTitle(shared[0]) : t("categories.shareTitle", { name: categoryName(c) }),
        onchange: (e) => {
          e.target.checked = false;
          shareSheet(c, rerender);
        },
      });
    };
    return sub("categories.title",
      withSpace(personalId(), () => [
        shared.length ? h("p", { class: "group-title", text: t("categories.yours") }) : null,
        h("div", { class: "group" },
          live(state.categories).sort(byName).map((c) => catRow(c, shareSwitch(c))),
          h("div", { class: "row" }, h("button", { class: "btn block", onclick: () => editCategory(null, rerender) }, icon("plus"), t("categories.add")))),
        suggestionsBox(rerender),
      ]),
      shared.map((sp) => withSpace(sp.id, () => [
        h("p", { class: "group-title" }, icon("users"), sharedTitle(sp)),
        h("div", { class: "group" },
          live(state.categories).length ? live(state.categories).sort(byName).map((c) => catRow(c, null)) : h("p", { class: "row muted", text: t("categories.sharedEmpty") }),
          h("div", { class: "row" }, h("button", { class: "btn block", onclick: inSpaceOf(() => editCategory(null, rerender)) }, icon("plus"), t("categories.addShared")))),
        sharedSuggestions(sp, rerender),
      ])),
    );
  }
  if (page === "tarjetas") {
    return sub("accounts.title", perSpace(() => [
        h("p", { class: "group-title", text: state.spaces.length > 1 ? `${t("accounts.title")} · ${spaceName(currentSpace())}` : t("accounts.title") }),
        h(
          "div",
          { class: "group" },
          live(state.accounts).map((a) =>
            row(
              iconTile(a.kind === "loan" ? "home" : "card", "#4c8dff", "#6a5cff"),
              a.name,
              accountSub(a),
              state.spaces.length > 1
                ? h(
                    "select",
                    {
                      class: "input compact",
                      "aria-label": t("spaces.cardSpace", { name: a.name }),
                      title: t("spaces.cardSpace", { name: a.name }),
                      onchange: (e) => guarded(async () => (await moveTo("accounts", a, e.target.value), rerender())),
                    },
                    state.spaces.map((sp) => h("option", { value: sp.id, selected: sp.id === a.space_id, text: spaceName(sp) })),
                  )
                : null,
              editBtn(() => editAccount(a, rerender)),
            ),
          ),
          h("div", { class: "row" }, h("button", { class: "btn block", onclick: () => editAccount(null, rerender) }, icon("plus"), t("accounts.add"))),
        ),
    ]), h("p", { class: "eyebrow", text: t("accounts.cardHint") }));
  }

  if (page === "automatica") return sub("auto.title", autoCategoryGroup());
  if (page === "conexiones") return sub("connections.title", connectionsGroup(connections, rerender));
  if (page === "iphones") {
    return sub("devices.title",
        h(
          "div",
          { class: "group" },
          row(iconTile("phone", "#ffb547", "#ff7a45"), t("devices.title"), t("devices.server", { url: state.origin })),
          devices.map((d) =>
            row(
              iconTile("phone", "#22c58b", "#0ea5a4"),
              d.name,
              t("devices.lastSeen", { date: fmtDateTime(d.last_seen_at ?? d.created_at) }),
              h("button", {
                class: "link-btn danger",
                text: t("devices.revoke"),
                onclick: () => confirm(t("devices.confirmRevoke", { name: d.name })) && guarded(async () => (await api(`/api/devices/${d.id}`, { method: "DELETE" }), rerender())),
              }),
            ),
          ),
          h(
            "div",
            { class: "row" },
            h("button", {
              class: "btn block",
              onclick: () =>
                guarded(async () => {
                  const { code, expiresAt } = await api("/api/devices/link-code", { method: "POST", body: {} });
                  const time = new Intl.DateTimeFormat(region, { timeStyle: "short" }).format(new Date(expiresAt));
                  codeBox.replaceChildren(
                    h("div", { class: "code-box" },
                      qrSvg(linkUrl(code)),
                      h("b", { text: t("devices.scan") }),
                      h("div", { class: "code", text: code }),
                      h("span", { text: t("devices.code", { time }) }),
                    ),
                  );
                  pollDevices(devices.length, rerender);
                }),
            }, icon("link"), t("devices.newCode")),
          ),
          codeBox,
        ),
        h("p", { class: "eyebrow", text: t("devices.intro") }),
    );
  }
  if (page === "datos") {
    return sub("data.title",
        h(
          "div",
          { class: "group" },
          row(iconTile("download", "#8b5cf6", "#6366f1"), t("data.exportCsv"), null, h("a", { class: "link-btn", href: "/api/export.csv", download: "harina.csv", "aria-label": t("data.exportCsv") }, icon("download"))),
          row(iconTile("download", "#8b5cf6", "#6366f1"), t("data.exportJson"), null, h("a", { class: "link-btn", href: "/api/export.json", download: "harina.json", "aria-label": t("data.exportJson") }, icon("download"))),
          row(iconTile("shield", "#22c58b", "#0ea5a4"), t("data.title"), t("data.privacy")),
        ),
      h("p", { class: "group-title", text: t("settings.danger") }),
      h("div", { class: "group" },
        h("div", { class: "row" },
          h("button", {
            class: "btn block danger ghost",
            onclick: () => {
              if (prompt(t("data.confirmDeleteAll")) !== t("data.confirmWord")) return;
              guarded(async () => {
                await api("/api/data/delete", { method: "POST", body: { confirm: true } });
                await loadAll();
                toast(t("data.deleted"));
                rerender();
              });
            },
          }, icon("trash"), t("data.deleteAll")),
        ),
      ),
    );
  }

  // The list: the account on top, then one row per area with its current state.
  const me = state.session?.user;
  const link = (href, ic, from, to, title, value) =>
    h("a", { class: "row row-btn", href }, iconTile(ic, from, to), h("div", { class: "grow" }, h("b", { text: title })), value ? h("span", { class: "value", text: value }) : null, h("span", { class: "go" }, icon("right")));
  const { stats } = insights();
  const auto = stats.auto + stats.corrected > 0 && stats.precision !== null
    ? t("settings.autoValue", { pct: Math.round(stats.precision * 100) })
    : t("settings.on");
  render(
    h("div", { class: "page-head" }, h("h1", { text: t("settings.title") })),
    h("div", { class: "settings-hub" },
      h("a", { class: "account-card", href: "#/ajustes/cuenta" },
        h("span", { class: "avatar", text: (me?.name ?? "H").slice(0, 1).toUpperCase() }),
        h("div", { class: "grow" },
          h("b", { text: me?.name || t("settings.noName") }),
          h("span", { text: me?.hasPasskey ? new URL(state.origin).host : t("passkeys.missingTitle") })),
        h("span", { class: "go" }, icon("right"))),
      h("p", { class: "group-title", text: t("settings.setup") }),
      h("div", { class: "group" },
        link("#/ajustes/espacios", "users", "#22c58b", "#0ea5a4", t("spaces.title"), state.spaces.map(spaceName).join(", ")),
        link("#/ajustes/categorias", "tag", "#ff8a4c", "#ff5f6d", t("categories.title"), String(live(state.categories).length)),
        link("#/ajustes/tarjetas", "card", "#4c8dff", "#6a5cff", t("accounts.title"), String(live(state.accounts).length)),
        link("#/ajustes/automatica", "spark", "#ffb547", "#ff7a45", t("auto.title"), auto),
      ),
      h("p", { class: "group-title", text: t("settings.devicesAndApps") }),
      h("div", { class: "group" },
        link("#/ajustes/iphones", "phone", "#22c58b", "#0ea5a4", t("devices.title"), String(devices.length)),
        link("#/ajustes/conexiones", "link", "#8b5cf6", "#6366f1", t("connections.title"), String(connections.length)),
      ),
      h("p", { class: "group-title", text: t("data.title") }),
      h("div", { class: "group" },
        link("#/ajustes/datos", "download", "#8e97a8", "#5f6779", t("settings.dataRow"), null),
        state.session?.legal?.privacy ? h("a", { class: "row row-btn", href: state.session.legal.privacy, target: "_blank", rel: "noopener" }, iconTile("shield", "#22c58b", "#0ea5a4"), h("div", { class: "grow" }, h("b", { text: t("login.privacyTitle") }))) : null,
        state.session?.legal?.terms ? h("a", { class: "row row-btn", href: state.session.legal.terms, target: "_blank", rel: "noopener" }, iconTile("shield", "#8e97a8", "#5f6779"), h("div", { class: "grow" }, h("b", { text: t("login.termsTitle") }))) : null,
      ),
    ),
  );
}

ICONS.link = "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71";

// ---------- router ----------

/** The page without its space: `#/s/<id>/plan` is `#/plan` in that space (docs/design/one-view.md). */
function route() {
  const hash = location.hash || "#/";
  const scoped = hash.match(/^#\/s\/([A-Za-z0-9_-]+)(\/.*)?$/);
  if (scoped && bySpace[scoped[1]]) return { hash: `#${scoped[2] || "/"}`, only: scoped[1] };
  return { hash: scoped ? "#/" : hash, only: null };
}

function router() {
  const { hash, only } = route();
  state.only = only;
  useSpace(only ?? personalId());
  const edit = hash.match(/^#\/editar\/(.+)$/);
  if (edit) {
    const tx = state.transactions.get(edit[1]);
    return tx && !tx.deleted ? viewForm(tx) : (location.hash = "#/");
  }
  const join = hash.match(/^#\/unirme\/([A-Za-z0-9-]{4,20})$/);
  if (join) return viewJoin(join[1]);
  if (hash === "#/nuevo") return viewForm();
  if (hash === "#/movimientos") return viewMovements();
  if (hash === "#/fijos") return viewFixed();
  if (hash === "#/pagos") return viewPayments();
  if (hash === "#/plan") return viewPlan();
  if (hash === "#/revisar") return viewReview();
  const planPage = hash.match(/^#\/plan\/([a-z]+)$/);
  if (planPage && PLAN_PAGES[planPage[1]]) return viewPlanPage(planPage[1]);
  // The money tools moved from Ajustes to Plan; old links still land.
  const moved = hash.match(/^#\/ajustes\/(sobres|ahorros|recordatorios|anuales)$/);
  if (moved) return (location.hash = `#/plan/${moved[1]}`);
  if (hash === "#/") return viewMonth();
  const settings = hash.match(/^#\/ajustes(?:\/([a-z]+))?$/);
  if (settings) return guarded(() => viewSettings(SETTINGS_PAGES.includes(settings[1]) ? settings[1] : null));
  return viewMonth();
}

function onRoute() {
  if (!main) return;
  if (!location.hash.startsWith("#/editar")) state.back = location.hash || "#/";
  refreshBadge();
  router();
}

// ---------- connecting an assistant (OAuth consent, docs/adr/0004-oauth-and-mcp.md) ----------

/** Full-screen consent page, shown before the app shell: who asks, what it can do, allow or deny. */
async function viewConsent(id) {
  if (id.startsWith("error/")) {
    const key = id === "error/request_expired" ? "connect.expired" : "connect.badRequest";
    return authScreen(h("h1", { text: t("connect.title") }), h("p", { text: t(key) }));
  }
  let info;
  try {
    info = await api(`/api/oauth/requests/${encodeURIComponent(id)}`);
  } catch (e) {
    if (e instanceof ApiError && e.message === "unauthorized") return viewLogin();
    return authScreen(h("h1", { text: t("connect.title") }), h("p", { text: t("connect.expired") }));
  }
  const name = info.client.name || t("connect.unknownClient");
  const wantsWrite = info.scopes.includes("harina.write");
  const write = h("input", { type: "checkbox", id: "write" });
  const decide = (approve) =>
    guarded(async () => {
      const { redirect } = await api("/api/oauth/decision", { method: "POST", body: { id, approve, write: approve && write.checked } });
      app.replaceChildren(h("div", { class: "auth" }, h("p", { text: t("connect.redirecting") })));
      location.assign(redirect);
    });
  authScreen(
    h("h1", { text: t("connect.title") }),
    h("p", {}, h("b", { text: t("connect.intro", { client: name }) }), h("br"), h("span", { class: "muted-host", text: t("connect.from", { host: info.client.host }) })),
    h(
      "div",
      { class: "feature-list" },
      h("div", {}, h("span", { class: "tile", bg: "linear-gradient(135deg, #22c58b, #0ea5a4)" }, icon("check")), t("connect.canRead")),
      wantsWrite ? h("label", { class: "consent-write", for: "write" }, write, h("span", { text: t("connect.canWrite") })) : null,
      h("div", {}, h("span", { class: "tile", bg: "linear-gradient(135deg, #8b5cf6, #6366f1)" }, icon("shield")), t("connect.never")),
    ),
    h("p", { class: "consent-warning", text: t("connect.warning") }),
    h("div", { class: "actions-row" },
      h("button", { class: "btn primary", onclick: () => decide(true) }, icon("check"), t("connect.allow")),
      h("button", { class: "btn ghost", onclick: () => decide(false), text: t("connect.deny") }),
    ),
  );
}

async function boot() {
  main = null;
  app.replaceChildren(h("div", { class: "auth" }, h("div", { class: "auth-card" }, h("div", { class: "logo" }, logo()), h("p", { text: t("app.loading") }))));
  let session;
  try {
    session = await api("/api/session");
  } catch (e) {
    return app.replaceChildren(h("div", { class: "auth" }, h("p", { text: errorText(e) })));
  }
  state.origin = session.origin;
  state.session = session;
  if (session.setupNeeded && session.signup !== "open") return viewSetup();
  const consent = (location.hash || "").match(/^#\/autorizar\/(.+)$/)?.[1];
  if (consent?.startsWith("error/")) return viewConsent(consent);
  if (!session.authenticated) return viewLogin(session);
  if (consent) return viewConsent(consent);
  await guarded(async () => {
    await loadAll();
    const [{ devices }, { connections }] = await Promise.all([api("/api/devices"), api("/api/connections")]);
    state.devices = devices;
    state.connections = connections.length;
  });
  shell();
  router();
}

window.addEventListener("hashchange", onRoute);
await loadLocale();
applyI18n();
boot();
