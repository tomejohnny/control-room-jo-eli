import { test } from "node:test";
import assert from "node:assert/strict";
import { isDeadlinePending } from "../src/lib/deadline-status.js";

test("isDeadlinePending: true for a normal open deadline", () => {
  assert.equal(isDeadlinePending({ status: "Critico" }), true);
  assert.equal(isDeadlinePending({ status: "Media" }), true);
  assert.equal(isDeadlinePending({ status: "" }), true);
  assert.equal(isDeadlinePending({}), true);
});

test("isDeadlinePending: false for Completato", () => {
  assert.equal(isDeadlinePending({ status: "Completato" }), false);
});

test("isDeadlinePending: false for Sospesa, both casings used in the data", () => {
  // Regressione 31/08/2026: le rate F24 di Jo sono state trovate con status
  // sia "Sospesa" che "SOSPESA" a seconda di chi le aveva scritte - il
  // criterio deve escludere entrambe.
  assert.equal(isDeadlinePending({ status: "Sospesa" }), false);
  assert.equal(isDeadlinePending({ status: "SOSPESA" }), false);
});

import { scadenziarioVisible, scadenziarioBadges } from "../src/lib/deadline-status.js";
import { monthEndMargin } from "../src/lib/finance.js";

const SAMPLE = [
  { id: 1, status: "Completato", due_date: "2026-09-30", amount: 100 },
  { id: 2, status: "DA PAGARE", due_date: "2026-12-20", amount: 50 },
  { id: 3, status: "DA PAGARE", due_date: "2026-10-20", amount: 30 },
  { id: 4, status: "SOSPESA", due_date: "2026-11-16", amount: 2969 },
  { id: 5, status: "", due_date: "2026-09-19", amount: 5482.95 },
];

test("scadenziarioVisible: di default nasconde solo le Completato", () => {
  assert.deepEqual(scadenziarioVisible(SAMPLE, false).map(d => d.id), [2, 3, 4, 5]);
});

test("scadenziarioVisible: con 'Mostra storico' le mostra tutte", () => {
  assert.deepEqual(scadenziarioVisible(SAMPLE, true).map(d => d.id), [1, 2, 3, 4, 5]);
});

test("scadenziarioVisible: uno stato inatteso non sparisce dalla vista", () => {
  assert.equal(scadenziarioVisible([{ status: "Pianificato" }], false).length, 1);
});

test("scadenziarioBadges: etichette per stato e scadenza", () => {
  const today = "2026-12-08";
  const texts = (d) => scadenziarioBadges(d, today).map(b => b.text);
  assert.deepEqual(texts(SAMPLE[1]), ["DA PAGARE"]);               // futura
  assert.deepEqual(texts(SAMPLE[2]), ["DA PAGARE", "Scaduta"]);    // passata e da pagare
  assert.deepEqual(texts(SAMPLE[3]), ["Sospesa"]);                 // sospesa, anche se passata
  assert.deepEqual(texts({ status: "Sospesa", due_date: "2026-01-01" }), ["Sospesa"]);
  assert.deepEqual(texts(SAMPLE[4]), ["Da classificare"]);         // status vuoto
  assert.deepEqual(texts({ due_date: "2026-01-01" }), ["Da classificare"]); // status assente
  assert.deepEqual(texts(SAMPLE[0]), ["Completato"]);
  assert.deepEqual(texts({ status: "DA PAGARE", due_date: today }), ["DA PAGARE"]); // scade oggi: non ancora scaduta
});

test("la vista non cambia il Margine Fine Mese: il calcolo usa tutte le scadenze, non quelle visibili", () => {
  const cash = [{ movement_type: "ENTRATA", amount: 1000, status: "Registrato" }];
  const ref = new Date("2026-10-15");
  const prima = monthEndMargin(cash, SAMPLE, [], ref);
  scadenziarioVisible(SAMPLE, false); // la vista filtra una copia, non i dati
  assert.equal(monthEndMargin(cash, SAMPLE, [], ref), prima);
  assert.equal(SAMPLE.length, 5);
  assert.equal(prima, 970); // solo id 3 (DA PAGARE, ottobre) riduce il margine
});
