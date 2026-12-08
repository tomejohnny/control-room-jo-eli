import { test } from "node:test";
import assert from "node:assert/strict";
import { unifiedBankHistory, BANK_HISTORY_CUTOFF } from "../src/lib/bankHistory.js";

const bank = [
  { id: 1, transaction_date: "2026-09-01", description: "Rata Cofidis", movement_type: "USCITA", amount: "23.74", category: "Prestito/Finanziamento", excluded_from_analysis: false, notes: "Storico" },
  { id: 2, transaction_date: "2026-09-03", description: "Mance", movement_type: "ENTRATA", amount: "500", category: "Mance", excluded_from_analysis: false, notes: "" },
  { id: 3, transaction_date: "2026-09-17", description: "Liquidazione carta Jo", movement_type: "USCITA", amount: "1503.95", category: "Liquidazione Carta di Credito", excluded_from_analysis: true, notes: "Sync da cash_movements id=53" },
  { id: 4, transaction_date: "2026-08-20", description: "Liquidazione agosto", movement_type: "USCITA", amount: "900", category: "Liquidazione Carta di Credito", excluded_from_analysis: true, notes: "Storico" },
];
const cash = [
  { id: 42, movement_date: "2026-09-01", description: "Saldo Iniziale Settembre (reset Control Room)", movement_type: "ENTRATA", amount: "3926", category: null },
  { id: 46, movement_date: "2026-09-01", description: "Rata 1/3 Cofidis", movement_type: "USCITA", amount: "23.74", category: "Debito / Finanziamento" },
  { id: 53, movement_date: "2026-09-17", description: "Liquidazione carta Jo", movement_type: "USCITA", amount: "1503.95", category: "Liquidazione Carta di Credito" },
  { id: 61, movement_date: "2026-09-29", description: "Bonifico Tessaro", movement_type: "ENTRATA", amount: "5587.42", category: "Compenso Tessaro" },
  { id: 126, movement_date: "2026-12-08", description: "Rettifica", movement_type: "ENTRATA", amount: "14.16", category: "Rettifica di allineamento" },
];

test("fino al cutoff legge bank_transactions, dopo legge cash_movements", () => {
  const rows = unifiedBankHistory(bank, cash);
  assert.equal(BANK_HISTORY_CUTOFF, "2026-09-03");
  assert.deepEqual(rows.map(r => r.key), ["cm-126", "cm-61", "cm-53", "bt-2", "bt-1", "bt-4"]);
});

test("le copie 'Sync da cash_movements' non compaiono: niente doppioni", () => {
  const rows = unifiedBankHistory(bank, cash);
  assert.equal(rows.filter(r => r.description === "Liquidazione carta Jo").length, 1);
  assert.equal(rows.find(r => r.description === "Liquidazione carta Jo").source, "live");
});

test("saldo iniziale e doppioni 01-03/09 di cash_movements esclusi dal taglio per data", () => {
  const rows = unifiedBankHistory(bank, cash);
  assert.ok(!rows.some(r => r.key === "cm-42"));
  assert.ok(!rows.some(r => r.key === "cm-46"));
});

test("liquidazioni carta e rettifiche restano visibili ma escluse dai totali", () => {
  const rows = unifiedBankHistory(bank, cash);
  const liq = rows.find(r => r.key === "cm-53");
  const rett = rows.find(r => r.key === "cm-126");
  assert.equal(liq.excluded, true);
  assert.equal(rett.excluded, true);
  assert.match(rett.excludedReason, /rettifica/);
  assert.equal(rows.find(r => r.key === "cm-61").excluded, false);
  assert.equal(rows.find(r => r.key === "bt-4").excluded, true);
});

test("un nuovo movimento in cash_movements compare subito, senza copia", () => {
  const rows = unifiedBankHistory(bank, [...cash, { id: 200, movement_date: "2026-12-09", description: "Nuovo", movement_type: "USCITA", amount: "10", category: "Spese Varie/Impreviste" }]);
  assert.equal(rows[0].key, "cm-200");
  assert.equal(rows[0].amount, 10);
});
