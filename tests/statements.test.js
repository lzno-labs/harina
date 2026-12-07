import assert from "node:assert/strict";
import { test } from "node:test";
import { importKeys, LineError, maskCard, normalizeLines, reconcile, similarity } from "../src/statements.js";

const tx = (id, day, amount_minor, merchant, extra = {}) => ({ id, day, amount_minor, merchant, currency: "CRC", kind: "expense", ...extra });

test("lines are checked and normalized", () => {
  const [a, b] = normalizeLines(
    [
      { date: "2026-11-09", amount: "33,266.00", description: "BOMBA CASAQUE HEREDIA", card: "546637******5569" },
      { date: "2026-11-16", amount: "-727.31", currency: "USD", description: "EXPEDIA" },
    ],
    "CRC",
  );
  assert.equal(a.minor, 3326600);
  assert.equal(a.kind, "expense");
  assert.equal(a.card, "••5569", "never the full card number");
  assert.equal(b.kind, "income", "a negative amount is a credit");
  assert.equal(b.minor, 72731);
  assert.throws(() => normalizeLines([{ date: "9/11/26", amount: "1" }], "CRC"), (e) => e instanceof LineError && e.index === 0 && e.key === "mcp.errors.date");
  assert.throws(() => normalizeLines([{ date: "2026-11-09", amount: "1", currency: "EUR" }], "CRC"), (e) => e.key === "mcp.errors.currency");
  assert.throws(() => normalizeLines([], "CRC"), (e) => e.index === null);
});

test("card numbers keep only the last four digits", () => {
  assert.equal(maskCard("5466 3712 3456 5569"), "••5569");
  assert.equal(maskCard("MC 5569"), "MC 5569");
  assert.equal(maskCard(""), null);
});

test("merchant similarity ignores case, accents and the bank's suffixes", () => {
  assert.equal(similarity("AUTO MERCADO SAN FRANCHER", "Auto Mercado"), 1);
  assert.equal(similarity("TAQUERIA FATIMA_ HER", "Taquería Fátima"), 1);
  assert.equal(similarity("PIZZA HUT", "Walmart"), 0);
});

test("import keys are stable and tell identical lines apart", async () => {
  const lines = normalizeLines(
    [
      { date: "2026-11-02", amount: "800", description: "OXIGEN" },
      { date: "2026-11-02", amount: "800", description: "OXIGEN" },
    ],
    "CRC",
  );
  const [k1, k2] = await importKeys(lines);
  assert.notEqual(k1, k2);
  assert.match(k1, /^[a-f0-9]{40}$/);
  assert.deepEqual(await importKeys(lines), [k1, k2]);
});

test("reconcile pairs by amount and date, flags other amounts, and lists the rest", async () => {
  const lines = normalizeLines(
    [
      { date: "2026-11-14", amount: "7,650.00", description: "AUTO MERCADO SAN FRANCHER" },
      { date: "2026-11-14", amount: "3,300.00", description: "TAQUERIA FATIMA" },
      { date: "2026-11-19", amount: "33,200.00", description: "OLA OLA CEVICHITO" },
      { date: "2026-11-28", amount: "800", description: "OXIGEN" },
      { date: "2026-11-28", amount: "800", description: "OXIGEN" },
    ],
    "CRC",
  );
  const keys = await importKeys(lines);
  const txs = [
    tx("w1", "2026-11-13", 765000, "Auto Mercado"), // a day earlier in Wallet
    tx("w2", "2026-11-19", 3000000, "Ola Ola Cevichito"), // typed without the tip
    tx("w3", "2026-11-28", 80000, "Oxigen"),
    tx("w4", "2026-11-20", 500000, "Efectivo feria"), // cash, not on the card
    tx("w5", "2026-11-14", 330000, "Taquería", { currency: "USD" }), // other currency
    tx("w6", "2026-12-20", 100000, "Later"), // outside the statement's dates
  ];
  const { byLine, unexplained, period } = reconcile(lines, keys, txs, new Map());
  assert.equal(byLine.get(0).status, "matched");
  assert.equal(byLine.get(0).tx.id, "w1");
  assert.equal(byLine.get(1).status, "missing", "never pairs across currencies");
  assert.equal(byLine.get(2).status, "possible");
  assert.equal(byLine.get(2).tx.id, "w2");
  assert.equal(byLine.get(3).status, "matched");
  assert.equal(byLine.get(4).status, "missing", "one movement explains one line only");
  assert.deepEqual(unexplained.map((t) => t.id), ["w4"]);
  assert.deepEqual(period, { from: "2026-11-14", to: "2026-11-28" });
});

test("lines added before are found by their key, and deleted ones are not offered again", async () => {
  const lines = normalizeLines([{ date: "2026-11-05", amount: "193,745.00", description: "PAGO DE MARCHAMOS" }, { date: "2026-11-06", amount: "7,200", description: "NOVEX" }], "CRC");
  const keys = await importKeys(lines);
  const edited = tx(`st-${keys[0]}`, "2026-11-01", 19000000, "Marchamo carro"); // the person changed it
  const imported = new Map([
    [edited.id, edited],
    [`st-${keys[1]}`, { id: `st-${keys[1]}`, deleted: 1 }],
  ]);
  const { byLine } = reconcile(lines, keys, [edited], imported);
  assert.equal(byLine.get(0).status, "matched");
  assert.equal(byLine.get(0).how, "imported");
  assert.equal(byLine.get(1).status, "deleted");
});
