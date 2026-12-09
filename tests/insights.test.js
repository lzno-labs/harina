import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { calibrate, decide, detectRecurring, liveStats, predict, priceChange, projectMonth, trainCategoryModel } from "../public/insights.js";
import { NOW, QUERIES, expected, history } from "../scripts/gen-insights-fixture.js";

const txs = history();
const active = new Set(txs.map((t) => t.category_id).filter(Boolean));
const now = new Date(NOW);

test("the fixture shared with the Swift tests matches this implementation", () => {
  const fixture = JSON.parse(readFileSync("tests/fixtures/insights.json", "utf8"));
  assert.deepEqual(fixture.transactions, txs, "regenerate with: TZ=UTC node scripts/gen-insights-fixture.js");
  const got = JSON.parse(JSON.stringify(expected(txs, now)));
  for (const k of ["accuracy", "precision", "coverage"]) if (got.calibration[k] !== null) got.calibration[k] = Number(got.calibration[k].toFixed(6));
  assert.deepEqual(got, fixture.expected);
});

test("known merchants are categorized automatically; new ones are only suggested or asked", () => {
  const model = trainCategoryModel(txs, active);
  const cal = calibrate(txs, active);
  assert.ok(cal.threshold !== null && cal.cases >= 20);
  const [auto, upper, soda, uber, newBranch, unknown] = QUERIES.map((q) => decide(model, cal, q));
  assert.deepEqual([auto.band, auto.categoryId], ["act", "default-groceries"]);
  assert.equal(upper.band, "act", "case and accents do not matter");
  assert.deepEqual([soda.categoryId, uber.categoryId], ["default-food", "default-transport"]);
  assert.deepEqual([newBranch.band, newBranch.categoryId], ["suggest", "default-groceries"], "a word in common is a hint, not a certainty");
  assert.equal(unknown.band, "ask", "no merchant signal: the prior alone is not a suggestion");
});

test("automatic answers never train the model; corrections do", () => {
  const model = trainCategoryModel(txs, active);
  // "Soda Tapia" was auto-labeled as groceries once (category_auto 1): ignored.
  assert.equal(predict(model, QUERIES[2]).ranked[0].id, "default-food");
  assert.deepEqual(liveStats(txs), { auto: 2, corrected: 1, precision: 2 / 3 });
});

test("inconsistent labels make the threshold stricter or switch automation off", () => {
  const noisy = txs.map((t, i) => (t.merchant === "Soda Tapia" && i % 3 === 0 ? { ...t, category_id: "default-entertainment" } : t));
  const cal = calibrate(noisy, active);
  const clean = calibrate(txs, active);
  assert.ok(cal.accuracy < clean.accuracy);
  assert.ok(cal.threshold === null || cal.threshold >= clean.threshold);
  const model = trainCategoryModel(noisy, active);
  assert.notEqual(decide(model, cal, QUERIES[2]).band, "act", "a merchant you categorize two ways is not automated");
});

test("too little history: nothing is automatic yet", () => {
  const few = txs.slice(0, 15);
  assert.equal(calibrate(few, active).threshold, null);
});

test("recurring expenses: cadence, status, price change; irregular and ended ones are left out", () => {
  const rec = detectRecurring(txs, now);
  const by = Object.fromEntries(rec.map((r) => [r.key, r]));
  assert.deepEqual(Object.keys(by).sort(), [
    "cloudflare dominio|USD",
    "feria del agricultor escazu|CRC",
    "gimnasio smart fit|CRC",
    "ice electricidad|CRC",
    "netflix com|USD",
    "spotify|USD",
  ]);
  assert.equal(by["netflix com|USD"].cadence, "monthly");
  assert.equal(by["netflix com|USD"].status, "soon");
  assert.equal(by["feria del agricultor escazu|CRC"].cadence, "weekly");
  assert.equal(by["cloudflare dominio|USD"].cadence, "yearly");
  assert.equal(by["cloudflare dominio|USD"].confidence, "likely");
  assert.equal(by["gimnasio smart fit|CRC"].status, "missed");
  assert.deepEqual(by["spotify|USD"].priceChange, { from: 699, to: 799 });
  assert.equal(by["ice electricidad|CRC"].priceChange, null, "a bill that varies every month is not a price change");
  assert.ok(!("uber|CRC" in by) && !("automercado escazu|CRC" in by) && !("hbo max|USD" in by));
});

test("price change only for a stable price that changed in the last two charges", () => {
  assert.deepEqual(priceChange([699, 699, 699, 799]), { from: 699, to: 799 });
  assert.deepEqual(priceChange([699, 699, 799, 799]), { from: 699, to: 799 });
  assert.equal(priceChange([699, 799, 799, 799]), null, "old news");
  assert.equal(priceChange([2600, 2800, 2700, 2900]), null);
  assert.equal(priceChange([500, 500]), null);
});

test("month projection adds fixed charges still due and variable spending at the current pace", () => {
  const rec = detectRecurring(txs, now);
  const p = projectMonth(txs, rec, "USD", now);
  // Spotify (7.99) already charged; Netflix (15.49) and the domain (14.20) still due.
  assert.deepEqual([p.spent, p.fixedRemaining, p.projected], [799, 1549 + 1420, 799 + 1549 + 1420]);
  const crc = projectMonth(txs, rec, "CRC", now);
  assert.ok(crc.projected > crc.spent + crc.fixedRemaining);
  assert.equal(projectMonth(txs, rec, "CRC", new Date("2026-11-02T12:00:00Z")), null, "too early in the month");
});

// ---------- money across spaces (docs/adr/0009-money-across-spaces.md) ----------

import { aporteLines, chargedTo, contributions, paidBy, planStatus, suggestSpace } from "../public/insights.js";

const members = [{ id: "u-ana", personal: "p-ana" }, { id: "u-luis", personal: "p-luis" }];
const casaTx = (over) => ({ id: over.id, space_id: "casa", kind: "expense", amount_minor: 1000, currency: "CRC", occurred_at: "2026-12-05T12:00:00Z", created_by: "u-ana", ...over });

test("a shared movement is paid by the card's owner, by whoever added it, or by nobody", () => {
  assert.equal(paidBy(casaTx({ id: "a", account_id: "visa", account_space_id: "p-luis" }), members), "u-luis");
  assert.equal(paidBy(casaTx({ id: "b" }), members), "u-ana");
  assert.equal(paidBy(casaTx({ id: "c", account_id: "cuenta-casa" }), members), null);
});

test("the aporte line of a personal plan is the member's shared line, with what they paid", () => {
  const lines = [
    { id: "l1", month: "2026-12", kind: "income", member_id: "u-luis", amount_minor: 5000, currency: "CRC" },
    { id: "l2", month: "2026-12", kind: "income", member_id: "u-ana", amount_minor: 7000, currency: "CRC" },
    { id: "l3", month: "2026-11", kind: "income", member_id: "u-luis", amount_minor: 9999, currency: "CRC" },
  ];
  const txs = [
    casaTx({ id: "a", account_id: "visa", account_space_id: "p-luis", amount_minor: 1500 }),
    casaTx({ id: "b", kind: "saving", created_by: "u-luis", amount_minor: 500 }),
    casaTx({ id: "c", amount_minor: 4000 }),
    casaTx({ id: "d", created_by: "u-luis", occurred_at: "2026-11-30T12:00:00Z" }),
  ];
  const spaces = [{ id: "casa", kind: "shared", name: "Casa", members, lines, txs }, { id: "p-luis", kind: "personal", lines: [], txs: [] }];
  const [line] = aporteLines(spaces, "u-luis", "2026-12");
  assert.equal(line.amount_minor, 5000);
  assert.equal(line.actual, 2000);
  assert.deepEqual(line.source_ids, ["l1"]);
  assert.deepEqual(contributions(lines, txs, members, "2026-12").map((c) => [c.member_id, c.paid]), [["u-luis", 2000], ["u-ana", 4000]]);
  // In the personal close: planned 5000 (or more if more was paid), and the paid part counts as spent.
  const st = planStatus([{ id: "sal", month: "2026-12", kind: "income", amount_minor: 10000, currency: "CRC" }], [], [], "2026-12", new Date("2026-12-10T12:00:00"), [line]);
  const crc = st.byCurrency[0];
  assert.equal(crc.estimatedClose, 5000);
  assert.equal(crc.actualSpent, 2000);
  assert.equal(st.actual[line.id], 2000);
});

test("a card's movements include those of other spaces charged to it; the merchant's last space is suggested", () => {
  const all = [
    { id: "1", space_id: "p-luis", account_id: "visa", merchant: "Super", occurred_at: "2026-12-01T10:00:00Z" },
    casaTx({ id: "2", account_id: "visa", account_space_id: "p-luis", merchant: "Súper", occurred_at: "2026-12-03T10:00:00Z" }),
    casaTx({ id: "3", account_id: "cuenta-casa" }),
  ];
  assert.deepEqual(chargedTo("p-luis", all).map((t) => t.id), ["1", "2"]);
  assert.equal(suggestSpace(all, "SUPER"), "casa");
  assert.equal(suggestSpace(all, "Farmacia"), null);
});
