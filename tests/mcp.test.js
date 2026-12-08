import assert from "node:assert/strict";
import { test } from "node:test";
import { ORIGIN } from "./helpers.js";
import { cimdSetup, connect } from "./oauth-helpers.js";

async function ready({ write = true } = {}) {
  const ctx = await cimdSetup();
  const { tokens, session } = await connect(ctx, { write });
  const h = await ctx.login();
  await ctx.call("/api/sync", {
    method: "POST",
    headers: h,
    body: {
      changes: {
        transactions: [
          { id: "t1", kind: "expense", amount_minor: 450000, currency: "CRC", category_id: "default-food", merchant: "Soda Tapia", source: "apple_pay", occurred_at: new Date().toISOString(), updated_at: 1 },
          { id: "t2", kind: "expense", amount_minor: 1899, currency: "USD", merchant: "Netflix", source: "manual", occurred_at: new Date().toISOString(), updated_at: 1 },
          { id: "t3", kind: "income", amount_minor: 100000000, currency: "CRC", merchant: "Salario", source: "manual", occurred_at: new Date().toISOString(), updated_at: 1 },
        ],
      },
    },
  });
  const rpc = (method, params = {}, headers = {}) =>
    ctx.call("/mcp", { method: "POST", body: { jsonrpc: "2.0", id: 7, method, params }, headers: { Authorization: `Bearer ${tokens.access_token}`, ...headers } });
  return { ...ctx, tokens, session, rpc };
}

test("no token: 401 with the resource metadata challenge; GET is not allowed", async () => {
  const ctx = await cimdSetup();
  const r = await ctx.call("/mcp", { method: "POST", body: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
  assert.equal(r.status, 401);
  assert.equal(r.headers.get("WWW-Authenticate"), `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp", scope="harina.read harina.write"`);
  assert.equal((await ctx.call("/mcp")).status, 405);
});

test("legacy clients: initialize, notifications, tools", async () => {
  const { rpc, call, tokens } = await ready();
  const init = await (await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "1" } })).json();
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.equal(init.result.serverInfo.name, "harina");
  const note = await call("/mcp", { method: "POST", body: { jsonrpc: "2.0", method: "notifications/initialized" }, headers: { Authorization: `Bearer ${tokens.access_token}` } });
  assert.equal(note.status, 202);
  const list = await (await rpc("tools/list", {}, { "MCP-Protocol-Version": "2025-06-18" })).json();
  assert.equal(list.result.resultType, undefined, "legacy results keep the legacy shape");
  assert.deepEqual(list.result.tools.map((t) => t.name), [
    "get_month_summary", "search_transactions", "list_recurring", "list_to_review", "list_categories", "list_accounts",
    "get_plan", "list_yearly_expenses", "list_budgets", "list_pots", "list_reminders", "get_upcoming", "simulate_loan_payment",
    "reconcile_statement", "add_transaction", "add_transactions", "set_account_balance", "categorize_transaction",
    "set_recurring", "update_transactions", "delete_transactions", "save_category",
    "save_account", "save_plan_lines", "copy_plan", "save_yearly_expenses", "save_budget", "save_pot", "save_reminder",
  ]);
  const ann = Object.fromEntries(list.result.tools.map((x) => [x.name, x.annotations]));
  assert.deepEqual([ann.save_plan_lines.idempotentHint, ann.save_plan_lines.destructiveHint], [true, true]);
  assert.deepEqual([ann.save_pot.idempotentHint, ann.save_pot.destructiveHint], [true, true]);
  assert.deepEqual([ann.delete_transactions.idempotentHint, ann.delete_transactions.destructiveHint], [true, true]);
  assert.deepEqual([ann.save_category.idempotentHint, ann.save_category.destructiveHint], [true, true]);
  assert.equal(ann.add_transaction.idempotentHint, false);
  assert.equal(list.result.tools[0].title, "Resumen del mes");
});

test("2026-07-28 clients: server/discover, version in _meta and headers", async () => {
  const { rpc } = await ready();
  const meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28" };
  const d = await (await rpc("server/discover", { _meta: meta }, { "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "server/discover" })).json();
  assert.equal(d.result.resultType, "complete");
  assert.ok(d.result.supportedVersions.includes("2026-07-28"));
  const mismatch = await rpc("tools/list", { _meta: meta }, { "MCP-Protocol-Version": "2025-06-18" });
  assert.equal(mismatch.status, 400);
  assert.equal((await mismatch.json()).error.code, -32020);
  const method = await rpc("tools/list", { _meta: meta }, { "Mcp-Method": "tools/call" });
  assert.equal((await method.json()).error.code, -32020);
  const old = await rpc("tools/list", { _meta: { "io.modelcontextprotocol/protocolVersion": "1900-01-01" } });
  const body = await old.json();
  assert.equal(body.error.code, -32022);
  assert.ok(body.error.data.supported.includes("2026-07-28"));
  const list = await (await rpc("tools/list", { _meta: meta })).json();
  assert.equal(list.result.resultType, "complete");
});

test("read tools answer from the person's data", async () => {
  const { rpc } = await ready();
  const call = async (name, args = {}) => (await (await rpc("tools/call", { name, arguments: args })).json()).result;
  const summary = (await call("get_month_summary")).structuredContent;
  const crc = summary.currencies.find((c) => c.currency === "CRC");
  assert.equal(crc.spent, "4500.00");
  assert.equal(crc.income, "1000000.00");
  assert.equal(crc.balance, "995500.00");
  assert.deepEqual(crc.by_category, [{ category: "Comida", amount: "4500.00" }]);
  assert.equal(summary.to_review, 1, "Netflix has no category");
  const found = (await call("search_transactions", { query: "soda" })).structuredContent;
  assert.equal(found.transactions[0].merchant, "Soda Tapia");
  assert.equal((await call("list_to_review")).structuredContent.to_review[0].id, "t2");
  assert.ok((await call("list_categories")).structuredContent.categories.some((c) => c.name === "Súper"));
  const bad = await call("search_transactions", { category: "Yates" });
  assert.equal(bad.isError, true);
});

test("write tools add and categorize, and sync to devices", async () => {
  const { rpc, call: http, login } = await ready();
  const tool = async (name, args) => (await (await rpc("tools/call", { name, arguments: args })).json()).result;
  const added = await tool("add_transaction", { amount: "12.500,50", currency: "CRC", merchant: "Feria", category: "súper" });
  assert.equal(added.structuredContent.added.amount, "12500.50");
  assert.equal(added.structuredContent.added.category, "Súper");
  assert.equal((await tool("add_transaction", { amount: "abc" })).isError, true);
  const cat = await tool("categorize_transaction", { transaction_id: "t2", category: "Entretenimiento" });
  assert.equal(cat.structuredContent.categorized.category, "Entretenimiento");
  const pulled = await (await http("/api/sync?since=0", { headers: await login() })).json();
  const t2 = pulled.records.transactions.find((t) => t.id === "t2");
  assert.equal(t2.category_id, "default-entertainment");
  assert.ok(pulled.records.transactions.some((t) => t.merchant === "Feria" && t.amount_minor === 1250050));
});

test("a statement is reconciled, its missing lines added once, and a deleted line stays deleted", async () => {
  const { rpc, call: http, login } = await ready();
  const tool = async (name, args) => (await (await rpc("tools/call", { name, arguments: args })).json()).result;
  const today = new Date().toISOString().slice(0, 10);
  const lines = [
    { date: today, amount: "4,500.00", description: "SODA TAPIA HEREDIA", card: "546637******5569" },
    { date: today, amount: "18.99", currency: "USD", description: "NETFLIX.COM" },
    { date: today, amount: "2,875.00", description: "MINI SUPER SOL Y LUNA", card: "546637******5569", holder: "ABIGAIL" },
    { date: today, amount: "800", description: "OXIGEN HUMAN PLAY" },
    { date: today, amount: "800", description: "OXIGEN HUMAN PLAY" },
  ];
  const first = (await tool("reconcile_statement", { lines })).structuredContent;
  assert.deepEqual(first.matched.map((m) => m.transaction_id).sort(), ["t1", "t2"]);
  assert.equal(first.missing.length, 3);
  assert.equal(first.missing[0].card, "••5569", "never the full card number");
  assert.equal(first.only_in_harina_total, 0, "the salary is income and the statement has only charges");
  const crc = first.summary.find((s) => s.currency === "CRC");
  assert.equal(crc.missing_charges, "4475.00");

  const accounts = (await tool("list_accounts", {})).structuredContent;
  assert.equal(accounts.spaces[0].kind, "personal");

  const batch = first.missing.map((m) => ({ amount: m.amount, currency: m.currency, date: m.date, merchant: m.description, card: m.card, note: m.holder ?? undefined, import_key: m.import_key }));
  batch[0].category = "Súper";
  const added = (await tool("add_transactions", { transactions: batch })).structuredContent;
  assert.equal(added.added.length, 3);
  assert.equal(added.added[0].category, "Súper");
  assert.deepEqual(added.errors, []);

  const again = (await tool("add_transactions", { transactions: batch })).structuredContent;
  assert.equal(again.added.length, 0, "adding the same lines twice never duplicates them");
  assert.deepEqual(again.skipped.map((s) => s.reason), ["already_added", "already_added", "already_added"]);

  const second = (await tool("reconcile_statement", { lines })).structuredContent;
  assert.equal(second.missing.length, 0);
  assert.equal(second.matched.length, 5);

  // The person deletes one of the added movements on a device: it is not offered again.
  const h = await login();
  const pulled = await (await http("/api/sync?since=0", { headers: h })).json();
  const oxigen = pulled.records.transactions.find((t) => t.merchant === "OXIGEN HUMAN PLAY");
  await http("/api/sync", { method: "POST", headers: h, body: { changes: { transactions: [{ ...oxigen, deleted: true, updated_at: Date.now() + 1000 }] } } });
  const third = (await tool("reconcile_statement", { lines })).structuredContent;
  assert.equal(third.deleted_before.length, 1);
  assert.equal(third.missing.length, 0);
  const retry = (await tool("add_transactions", { transactions: batch })).structuredContent;
  assert.ok(retry.skipped.some((s) => s.reason === "deleted_in_harina"));

  const bad = (await tool("add_transactions", { transactions: [{ amount: "1", date: today, import_key: "nope" }, { amount: "x", date: today }, { amount: "5", date: today, account: "Nada" }] })).structuredContent;
  assert.deepEqual(bad.errors.map((e) => e.index), [0, 1, 2]);
  const badLine = await tool("reconcile_statement", { lines: [{ date: today, amount: "1" }, { date: "ayer", amount: "1" }] });
  assert.equal(badLine.isError, true);
  assert.match(badLine.content[0].text, /^Línea 2:/);
});

test("a read-only connection lists only read tools and gets 403 insufficient_scope on writes", async () => {
  const { rpc } = await ready({ write: false });
  const list = await (await rpc("tools/list")).json();
  assert.ok(list.result.tools.every((t) => t.annotations.readOnlyHint));
  assert.ok(list.result.tools.some((t) => t.name === "reconcile_statement"), "reconciling only reads");
  const r = await rpc("tools/call", { name: "add_transaction", arguments: { amount: "1" } });
  assert.equal(r.status, 403);
  assert.equal((await rpc("tools/call", { name: "add_transactions", arguments: { transactions: [] } })).status, 403);
  assert.match(r.headers.get("WWW-Authenticate"), /error="insufficient_scope"/);
});

test("browser requests from other origins are refused", async () => {
  const { rpc } = await ready();
  assert.equal((await rpc("tools/list", {}, { Origin: "https://evil.example" })).status, 403);
});

test("a client that follows the 401 challenge gets the optional write switch on the consent page", async () => {
  // Regression: with scope="harina.read" in the challenge, Claude asked only for reading and the
  // consent page could not offer writing.
  const ctx = await cimdSetup();
  const r = await ctx.call("/mcp", { method: "POST", body: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
  const scope = r.headers.get("WWW-Authenticate").match(/scope="([^"]+)"/)[1];
  const { described, tokens } = await connect(ctx, { scope, write: false });
  assert.deepEqual(described.scopes, ["harina.read", "harina.write"], "the page shows the switch");
  assert.equal(tokens.scope, "harina.read", "and writing stays off unless the person turns it on");
});

test("the assistant reads accounts with their balances and sets a balance from a statement", async () => {
  const { rpc, call: http, login } = await ready();
  const tool = async (name, args) => (await (await rpc("tools/call", { name, arguments: args })).json()).result;
  const h = await login();
  await http("/api/sync", {
    method: "POST",
    headers: h,
    body: {
      changes: {
        accounts: [
          { id: "visa", name: "BAC Visa", card: "BAC Visa", kind: "card", owner: "Gabo", balances: { CRC: 100 }, balance_on: "2026-11-01", closing_day: 30, due_day: 10, updated_at: 1 },
          { id: "casa", name: "Hipoteca", kind: "loan", currency: "CRC", balances: { CRC: 3606000000 }, rate_bp: 814, payment_minor: 25000000, updated_at: 1 },
        ],
      },
    },
  });
  const list = (await tool("list_accounts", {})).structuredContent.accounts;
  const visa = list.find((a) => a.id === "visa");
  assert.deepEqual([visa.kind, visa.owner, visa.balances, visa.closing_day, visa.due_day], ["card", "Gabo", { CRC: "1.00" }, 30, 10]);
  const casa = list.find((a) => a.id === "casa");
  assert.deepEqual([casa.rate_percent, casa.payment], [8.14, "250000.00"]);

  const set = (await tool("set_account_balance", { account: "BAC Visa", balance_crc: "450662.71", balance_usd: "584.63", date: "2026-11-30" })).structuredContent;
  assert.deepEqual(set.updated.balances, { CRC: "450662.71", USD: "584.63" });
  assert.equal(set.updated.balance_on, "2026-11-30");
  assert.equal(set.updated.closing_day, 30, "the other fields stay");
  const usdOnly = (await tool("set_account_balance", { account: "visa", balance_usd: "0", date: "2026-12-01" })).structuredContent;
  assert.deepEqual(usdOnly.updated.balances, { CRC: "450662.71" }, "a currency left out stays; 0 clears it");
  assert.equal((await tool("set_account_balance", { account: "visa", date: "2026-12-01" })).isError, true);
  assert.equal((await tool("set_account_balance", { account: "visa", balance_crc: "abc", date: "2026-12-01" })).isError, true);
  assert.equal((await tool("set_account_balance", { account: "nope", balance_crc: "1", date: "2026-12-01" })).isError, true);
  assert.equal((await tool("set_account_balance", { account: "visa", balance_crc: "1", date: "ayer" })).isError, true);
  const pulled = await (await http("/api/sync?since=0", { headers: h })).json();
  const row = pulled.records.accounts.find((a) => a.id === "visa");
  assert.equal(row.owner, "Gabo");
  assert.equal(row.due_day, 10);
});
