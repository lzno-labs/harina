// Confirming detected recurring charges as fixed or not (docs/design/fixed-charge-confirmation.md).
import assert from "node:assert/strict";
import { test } from "node:test";
import { detectRecurring, fixedId, withChoices } from "../public/insights.js";
import { cimdSetup, connect } from "./oauth-helpers.js";

const DAY = 86_400_000;
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();
const charge = (id, merchant, amount, days, currency = "CRC") => ({
  id, kind: "expense", amount_minor: amount, currency, merchant, source: "manual", occurred_at: ago(days), updated_at: 1,
});

test("the answer's id comes from the detection key and fits the sync id rules", () => {
  assert.equal(fixedId("eco carwash|CRC"), "eco-carwash_CRC");
  const long = fixedId(`${"a ".repeat(50).trim()}|USD`);
  assert.ok(long.length <= 64 && long.endsWith("_USD") && /^[A-Za-z0-9_-]+$/.test(long));
});

test("detected charges carry the person's answer; a deleted answer is no answer", () => {
  const txs = [charge("a", "Netflix", 5490, 61), charge("b", "Netflix", 5490, 31), charge("c", "Netflix", 5490, 1),
    charge("d", "Eco Carwash", 7700, 40), charge("e", "Eco Carwash", 7700, 10)];
  const rec = detectRecurring(txs, new Date());
  assert.equal(rec.length, 2);
  const out = withChoices(rec, [
    { id: "netflix_CRC", choice: "yes" },
    { id: "eco-carwash_CRC", choice: "no", deleted: 1 },
  ]);
  assert.deepEqual(Object.fromEntries(out.map((r) => [r.merchant, r.choice])), { Netflix: "yes", "Eco Carwash": null });
});

async function ready() {
  const ctx = await cimdSetup();
  const { tokens } = await connect(ctx, { write: true });
  const h = await ctx.login();
  const sync = (changes) => ctx.call("/api/sync", { method: "POST", headers: h, body: { changes } });
  await sync({
    transactions: [charge("a", "Netflix", 549000, 61), charge("b", "Netflix", 549000, 31), charge("c", "Netflix", 549000, 1),
      charge("d", "Eco Carwash", 770000, 40), charge("e", "Eco Carwash", 770000, 10)],
  });
  const rpc = (method, params = {}) => ctx.call("/mcp", { method: "POST", body: { jsonrpc: "2.0", id: 7, method, params }, headers: { Authorization: `Bearer ${tokens.access_token}` } });
  const tool = async (name, args = {}) => (await (await rpc("tools/call", { name, arguments: args })).json()).result;
  const data = async (name, args) => {
    const r = await tool(name, args);
    assert.notEqual(r.isError, true, r.content?.[0]?.text);
    return r.structuredContent;
  };
  const pull = async () => (await (await ctx.call("/api/sync?since=0", { headers: h })).json()).records;
  return { ...ctx, h, sync, tool, data, pull };
}

test("answers sync, export and are refused when malformed", async () => {
  const { sync, call, h, pull } = await ready();
  assert.equal((await sync({ fixed_choices: [{ id: "netflix_CRC", merchant: "Netflix", currency: "CRC", choice: "yes", updated_at: Date.now() }] })).status, 200);
  for (const bad of [
    { fixed_choices: [{ id: "x_CRC", currency: "CRC", choice: "maybe", updated_at: Date.now() }] },
    { fixed_choices: [{ id: "x_CRC", merchant: "x", choice: "no", updated_at: Date.now() }] },
  ]) assert.equal((await sync(bad)).status, 400, JSON.stringify(bad));
  assert.deepEqual((await pull()).fixed_choices.map((c) => [c.id, c.choice]), [["netflix_CRC", "yes"]]);
  const exported = await (await call("/api/export.json", { headers: h })).json();
  assert.equal(exported.fixed_choices[0].merchant, "Netflix");
});

test("the assistant lists the answers, saves one, undoes it, and the summary still works", async () => {
  const { tool, data, pull } = await ready();
  const first = await data("list_recurring");
  assert.deepEqual(first.recurring.map((r) => r.fixed), [null, null]);
  assert.equal(first.pending_count, 2);

  assert.deepEqual((await data("set_recurring", { merchant: "netflix", fixed: true })).saved, [{ merchant: "Netflix", currency: "CRC", fixed: true }]);
  await data("set_recurring", { merchant: "Eco Carwash", fixed: false });
  await data("set_recurring", { merchant: "Eco Carwash", fixed: false });
  const answers = (await pull()).fixed_choices;
  assert.deepEqual(answers.map((c) => [c.id, c.choice]).sort(), [["eco-carwash_CRC", "no"], ["netflix_CRC", "yes"]], "the same answer twice never duplicates");

  const listed = await data("list_recurring");
  assert.deepEqual(Object.fromEntries(listed.recurring.map((r) => [r.merchant, r.fixed])), { Netflix: true, "Eco Carwash": false });
  assert.equal(listed.pending_count, 0);

  await data("set_recurring", { merchant: "Eco Carwash", fixed: null });
  const undone = await data("list_recurring");
  assert.equal(undone.recurring.find((r) => r.merchant === "Eco Carwash").fixed, null);

  assert.ok((await data("get_month_summary")).currencies.length);

  const missing = await tool("set_recurring", { merchant: "Panadería", fixed: true });
  assert.equal(missing.isError, true);
  const wrongCurrency = await tool("set_recurring", { merchant: "Netflix", currency: "USD", fixed: true });
  assert.equal(wrongCurrency.isError, true);
});

test("a read-only connection cannot answer", async () => {
  const ctx = await cimdSetup();
  const { tokens } = await connect(ctx, { write: false });
  const res = await (await ctx.call("/mcp", { method: "POST", body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "set_recurring", arguments: { merchant: "x", fixed: true } } }, headers: { Authorization: `Bearer ${tokens.access_token}` } })).json();
  assert.ok(res.error || res.result?.isError);
});
