// MCP tools that change movements, categories, pots' money and accounts, as the app does
// (docs/design/mcp-everything.md).
import assert from "node:assert/strict";
import { test } from "node:test";
import { cimdSetup, connect } from "./oauth-helpers.js";

async function ready() {
  const ctx = await cimdSetup();
  const { tokens } = await connect(ctx, { write: true });
  const h = await ctx.login();
  const now = new Date().toISOString();
  await ctx.call("/api/sync", {
    method: "POST",
    headers: h,
    body: {
      changes: {
        transactions: [
          { id: "t1", kind: "expense", amount_minor: 450000, currency: "CRC", category_id: "default-food", merchant: "Soda Tapia", source: "manual", occurred_at: now, updated_at: 1 },
          { id: "t2", kind: "expense", amount_minor: 88461, currency: "USD", merchant: "PayPal Andaluz", source: "manual", needs_review: true, category_auto: 1, category_id: "default-other", occurred_at: now, updated_at: 1 },
          { id: "t3", kind: "expense", amount_minor: 7965, currency: "USD", merchant: "Sortlek", source: "manual", occurred_at: now, updated_at: 1 },
        ],
      },
    },
  });
  const rpc = (method, params = {}) => ctx.call("/mcp", { method: "POST", body: { jsonrpc: "2.0", id: 7, method, params }, headers: { Authorization: `Bearer ${tokens.access_token}` } });
  const tool = async (name, args = {}) => (await (await rpc("tools/call", { name, arguments: args })).json()).result;
  const data = async (name, args) => {
    const r = await tool(name, args);
    assert.notEqual(r.isError, true, r.content?.[0]?.text);
    return r.structuredContent;
  };
  const pull = async () => (await (await ctx.call("/api/sync?since=0", { headers: h })).json()).records;
  return { ...ctx, h, tool, data, pull };
}

test("categories: created with an emoji and color, saved again without duplicates, renamed and removed", async () => {
  const { tool, data, pull } = await ready();
  const made = await data("save_category", { name: "Viajes", emoji: "✈️", color: "#0EA5E9" });
  assert.deepEqual([made.created.name, made.created.emoji, made.created.color, made.created.suggested], ["Viajes", "✈️", "#0ea5e9", false]);
  const again = await data("save_category", { name: "viajes" });
  assert.equal(again.updated.id, made.created.id, "the same name never duplicates");
  assert.equal(again.updated.name, "Viajes", "found by name, it keeps how its name is written");
  const plain = await data("save_category", { name: "Mascotas" });
  assert.deepEqual([plain.created.emoji, plain.created.color], ["🏷️", "#4c8dff"], "a new category looks like one made in the app");
  assert.equal((await tool("save_category", { name: "X", color: "azul" })).isError, true);

  // A suggested category keeps its translated name unless it is renamed.
  const food = await data("save_category", { category: "Comida", emoji: "🍔" });
  assert.equal(food.updated.name, "Comida");
  assert.equal((await pull()).categories.find((c) => c.id === "default-food" && !c.deleted).name, null);
  const renamed = await data("save_category", { category: "Comida", name: "Comidas fuera" });
  assert.equal(renamed.updated.name, "Comidas fuera");

  const listed = (await data("list_categories")).categories.find((c) => c.name === "Viajes");
  assert.deepEqual([listed.emoji, listed.color], ["✈️", "#0ea5e9"]);

  assert.equal((await tool("save_category", { category: "Comidas fuera", remove: true, move_movements_to: "Yates" })).isError, true);
  const gone = await data("save_category", { category: "Comidas fuera", remove: true, move_movements_to: "Viajes" });
  assert.deepEqual([gone.movements_moved_to, gone.movements_moved, gone.movements_left_without_category], ["Viajes", 1, 0]);
  assert.ok(!(await data("list_categories")).categories.some((c) => c.id === "default-food"));
  assert.equal((await data("search_transactions", { category: "Viajes" })).transactions[0].id, "t1", "its movements moved first");
  const pets = await data("save_category", { category: "Mascotas", remove: true });
  assert.deepEqual([pets.movements_moved, pets.movements_left_without_category], [0, 0]);
});

test("movements: several edited at once, reviewed, moved to another space and deleted", async () => {
  const { call, h, tool, data, pull } = await ready();
  await data("save_category", { name: "Viajes" });
  const res = await data("update_transactions", {
    transactions: [
      { id: "t2", category: "Viajes", note: "Viaje de diciembre" },
      { id: "t3", category: "Viajes", amount: "80.00", date: "2026-12-01", merchant: "PayPal Sortlek" },
      { id: "nope", category: "Viajes" },
      { id: "t1", category: "Yates" },
    ],
  });
  assert.deepEqual(res.updated.map((u) => u.id), ["t2", "t3"]);
  assert.deepEqual(res.errors.map((e) => e.index), [2, 3]);
  const t3 = res.updated.find((u) => u.id === "t3");
  assert.deepEqual([t3.amount, t3.merchant, t3.category, t3.needs_review], ["80.00", "PayPal Sortlek", "Viajes", false]);
  const stored = (await pull()).transactions;
  const t2 = stored.find((t) => t.id === "t2");
  assert.deepEqual([t2.needs_review, t2.category_auto, t2.note, t2.amount_minor], [0, 2, "Viaje de diciembre", 88461], "an automatic category changed by the person is a correction");
  assert.equal(stored.find((t) => t.id === "t3").occurred_at.slice(0, 10), "2026-12-01");

  // Only what is sent changes; null clears.
  const cleared = await data("update_transactions", { transactions: [{ id: "t2", note: null }] });
  assert.deepEqual([cleared.updated[0].note, cleared.updated[0].category], [null, "Viajes"]);
  assert.equal((await tool("update_transactions", { transactions: [{ id: "t2", kind: "saving" }] })).structuredContent.errors.length, 1, "a saving needs a pot");

  // Moving to a shared space leaves a tombstone, and the categories that space lacks are cleared.
  await call("/api/spaces", { method: "POST", headers: h, body: { name: "Casa" } });
  const moved = await data("update_transactions", { transactions: [{ id: "t2", move_to_space: "Casa" }, { id: "t1", move_to_space: "Casa" }] });
  const byId = Object.fromEntries(moved.updated.map((u) => [u.id, u]));
  assert.equal(byId.t2.category, null, "Viajes is only in the personal space");
  assert.equal(byId.t1.category, null, "a new shared space starts without categories");
  const rows = (await pull()).transactions.filter((t) => t.id === "t2");
  assert.equal(rows.length, 2);
  assert.equal(rows.filter((t) => t.deleted).length, 1);
  assert.equal((await data("search_transactions", { query: "andaluz" })).total, 1);

  const del = await data("delete_transactions", { ids: ["t2", "t3", "nope"] });
  assert.deepEqual(del.deleted.map((d) => d.id).sort(), ["t2", "t3"]);
  assert.deepEqual(del.not_found, ["nope"]);
  assert.equal((await data("search_transactions", { query: "paypal" })).total, 0);
  assert.equal((await data("delete_transactions", { ids: ["t2"] })).deleted.length, 0, "deleting twice changes nothing");
});

test("a shared category decides where a movement lives (docs/design/shared-by-category.md)", async () => {
  const { call, h, tool, data, pull } = await ready();
  const casa = (await (await call("/api/spaces", { method: "POST", headers: h, body: { name: "Casa" } })).json()).id;
  assert.equal((await call("/api/categories/default-groceries/share", { method: "POST", headers: h, body: {} })).status, 200);
  const listed = (await data("list_categories")).categories.filter((c) => c.shared);
  assert.deepEqual(listed.map((c) => c.name), ["Súper (compartida)"]);

  // Adding: the personal «Súper» first; «(compartida)» picks the shared one, and it goes to Casa.
  const mine = await data("add_transaction", { amount: "1000", category: "Súper", merchant: "Pali" });
  const ours = await data("add_transaction", { amount: "2000", category: "Súper (compartida)", merchant: "Automercado" });
  const stored = (await pull()).transactions;
  assert.equal(stored.find((t) => t.id === mine.added.id).space_id !== casa, true);
  assert.equal(stored.find((t) => t.id === ours.added.id).space_id, casa);

  // Categorizing into the shared category moves the movement, card included.
  await data("save_account", { name: "Visa", card: "1234" });
  await data("update_transactions", { transactions: [{ id: "t3", account: "Visa" }] });
  const done = await data("categorize_transaction", { transaction_id: "t3", category: "Súper (compartida)" });
  assert.equal(done.categorized.category, "Súper (compartida)");
  const t3 = (await pull()).transactions.filter((t) => t.id === "t3");
  assert.deepEqual(t3.map((t) => [t.space_id === casa, Boolean(t.deleted)]).sort(), [[false, true], [true, false]]);
  assert.ok(t3.find((t) => t.space_id === casa).account_space_id, "the personal card stays, pointing to its space");
  // And back: the person who paid can pick a personal category again.
  assert.equal((await tool("categorize_transaction", { transaction_id: "t3", category: "Comida" })).isError, undefined);
  assert.equal((await pull()).transactions.find((t) => t.id === "t3" && !t.deleted).space_id !== casa, true);
});

test("pots: balance set, money in and out, expenses paid from savings, and removal", async () => {
  const { tool, data } = await ready();
  const pot = await data("save_pot", { name: "Viajes", currency: "USD", balance: "1500" });
  assert.equal(pot.created.balance, "1500.00");
  assert.equal(pot.balance_movement.kind, "saving");
  const same = await data("save_pot", { name: "Viajes", balance: "1500" });
  assert.equal(same.balance_movement, null, "the same balance twice adds nothing");

  const dep = await data("add_transaction", { kind: "saving", pot: "viajes", amount: "100" });
  assert.deepEqual([dep.added.currency, dep.added.pot, dep.added.category], ["USD", "Viajes", null], "a deposit takes the pot's currency");
  const out = await data("add_transactions", { transactions: [{ kind: "withdrawal", pot: "Viajes", amount: "50", currency: "USD", date: "2026-12-02" }] });
  assert.equal(out.added.length, 1);
  assert.equal((await tool("add_transaction", { kind: "saving", amount: "10" })).isError, true, "a saving needs its pot");
  assert.equal((await tool("add_transaction", { pot: "Viajes", amount: "10", currency: "CRC" })).isError, true, "a pot's movements are in its currency");

  const paid = await data("update_transactions", { transactions: [{ id: "t2", pot: "Viajes" }, { id: "t3", pot: "Viajes" }] });
  assert.deepEqual(paid.updated.map((u) => u.pot), ["Viajes", "Viajes"]);
  const listed = (await data("list_pots")).pots[0];
  assert.equal(listed.balance, "585.74", "1500 + 100 - 50 - 884.61 - 79.65");
  const fromPot = await data("search_transactions", { pot: "Viajes", kind: "expense" });
  assert.equal(fromPot.total, 2);

  const usd = (await data("get_month_summary")).currencies.find((c) => c.currency === "USD");
  assert.equal(usd.spent, "964.26", "moving money into a pot is not spending; paying from it is");
  assert.equal(usd.spent_from_savings, "964.26");
  assert.equal(usd.moved_to_savings, "1600.00");

  const set = await data("save_pot", { name: "Viajes", balance: "500", balance_date: "2026-12-05" });
  assert.deepEqual([set.updated.balance, set.balance_movement.kind, set.balance_movement.amount], ["500.00", "withdrawal", "85.74"]);
  const gone = await data("save_pot", { pot: "Viajes", remove: true });
  assert.equal(gone.removed.movements_kept, 6);
  assert.equal((await data("list_pots")).pots.length, 0);
});

test("pots in several accounts: each account's part, the balance of one account and movements to one of them", async () => {
  const { tool, data, pull } = await ready();
  await data("save_account", { name: "Ahorro Gabo", owner: "Gabo" });
  await data("save_account", { name: "Ahorro Abi", owner: "Abi" });
  const pot = await data("save_pot", { name: "Viajes", currency: "USD", accounts: ["Ahorro Gabo"], balance: "4888.57" });
  assert.equal(pot.balance_movement.amount, "4888.57");
  assert.deepEqual(pot.created.accounts.map((a) => [a.name, a.owner, a.balance]), [["Ahorro Gabo", "Gabo", "4888.57"]]);

  const both = await data("save_pot", { pot: "Viajes", accounts: ["Ahorro Gabo", "Ahorro Abi"] });
  assert.equal(both.updated.account, "Ahorro Gabo", "the first is the main one, for older apps");
  assert.equal((await tool("save_pot", { pot: "Viajes", balance: "100" })).isError, true, "with several accounts a balance needs its account");
  assert.equal((await tool("save_pot", { pot: "Viajes", accounts: ["Yate"] })).isError, true);
  const abi = await data("save_pot", { pot: "Viajes", balance: "1200", balance_account: "Ahorro Abi" });
  assert.deepEqual([abi.balance_movement.kind, abi.balance_movement.amount, abi.updated.balance], ["saving", "1200.00", "6088.57"]);

  // A movement goes to the account named; without one, to none when the pot has several.
  const dep = await data("add_transaction", { kind: "saving", pot: "Viajes", pot_account: "Ahorro Abi", amount: "50" });
  assert.equal(dep.added.pot_account, "Ahorro Abi");
  assert.equal((await tool("add_transaction", { kind: "saving", pot: "Viajes", pot_account: "Visa", amount: "5" })).isError, true);
  const loose = await data("add_transactions", { transactions: [{ kind: "withdrawal", pot: "Viajes", amount: "20", date: "2026-12-02" }] });
  assert.equal(loose.added[0].pot_account, null);
  const paid = await data("update_transactions", { transactions: [{ id: "t2", pot: "Viajes", pot_account: "Ahorro Gabo" }] });
  assert.equal(paid.updated[0].pot_account, "Ahorro Gabo");
  assert.equal((await pull()).transactions.find((t) => t.id === "t2").pot_account_id, both.updated.accounts[0].account_id);

  const listed = (await data("list_pots")).pots[0];
  assert.deepEqual(listed.accounts.map((a) => [a.name, a.balance]), [["Ahorro Gabo", "4003.96"], ["Ahorro Abi", "1250.00"]], "4888.57 - 884.61; 1200 + 50");
  assert.equal(listed.unassigned, "-20.00");
  assert.equal(listed.balance, "5233.96");

  // Dropping an account leaves its movements without one.
  const one = await data("save_pot", { pot: "Viajes", accounts: ["Ahorro Gabo"] });
  assert.equal(one.updated.unassigned, "1250.00", "Abi's part; the withdrawal without an account now counts for the only one");
  const none = await data("save_pot", { pot: "Viajes", account: "" });
  assert.deepEqual([none.updated.accounts, none.updated.account], [[], null]);
});

test("accounts: moved to another space and removed, keeping their movements", async () => {
  const { call, h, data, pull } = await ready();
  await data("save_account", { name: "Visa", kind: "card", closing_day: 30 });
  await data("update_transactions", { transactions: [{ id: "t1", account: "Visa" }] });
  await call("/api/spaces", { method: "POST", headers: h, body: { name: "Casa" } });
  const moved = await data("save_account", { account: "Visa", move_to_space: "Casa" });
  const casa = (await data("list_accounts")).spaces.find((s) => s.name === "Casa").id;
  assert.deepEqual([moved.updated.space_id, moved.updated.closing_day], [casa, 30]);
  assert.equal((await pull()).accounts.filter((a) => a.name === "Visa").length, 2);
  const gone = await data("save_account", { account: "Visa", remove: true });
  assert.equal(gone.removed.name, "Visa");
  assert.equal((await data("list_accounts")).accounts.length, 0);
  assert.equal((await data("search_transactions", { query: "soda" })).total, 1, "its movements stay");
});
