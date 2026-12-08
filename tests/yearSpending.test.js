import { test } from "node:test";
import assert from "node:assert/strict";
import { yearSpending } from "../src/lib/yearSpending.js";

const groups = [
  { id: 1, category: "Mutuo Casa", voce: "Mutuo casa", gruppo: "Impegni fissi" },
  { id: 2, category: "Commissioni Bancarie", voce: "Commissioni e bolli", gruppo: "Vita quotidiana" },
  { id: 3, category: "Commissioni Bancarie e Bollo", voce: "Commissioni e bolli", gruppo: "Vita quotidiana" },
  { id: 4, category: "Alimentari & Casa", voce: "Alimentari e spesa", gruppo: "Vita quotidiana" },
  { id: 5, category: "Prelievo Bancomat", voce: "Contanti prelevati", gruppo: "Senza etichetta" },
  { id: 6, category: "Abbigliamento", voce: "Abbigliamento", gruppo: "Scelte discrezionali" },
];

const state = {
  expenseCategoryGroups: groups,
  bankTransactions: [
    { id: 1, transaction_date: "2026-01-05", movement_type: "ENTRATA", amount: "0.28", category: "Commissioni Bancarie", excluded_from_analysis: false, notes: "" },
    { id: 2, transaction_date: "2026-01-08", movement_type: "ENTRATA", amount: "6000", category: "Entrata Lavoro Jo", excluded_from_analysis: false, notes: "" },
    { id: 3, transaction_date: "2026-01-15", movement_type: "USCITA", amount: "2479.36", category: "Mutuo Casa", excluded_from_analysis: false, notes: "" },
    { id: 4, transaction_date: "2026-01-15", movement_type: "USCITA", amount: "2665.43", category: "Liquidazione Carta di Credito", excluded_from_analysis: true, notes: "" },
    { id: 5, transaction_date: "2026-01-20", movement_type: "USCITA", amount: "40.60", category: "Commissioni Bancarie", excluded_from_analysis: false, notes: "" },
    { id: 6, transaction_date: "2026-09-02", movement_type: "USCITA", amount: "800", category: "Trasferimento a Investimenti (Trade Republic)", excluded_from_analysis: false, notes: "" },
    // copia di cash_movements dopo il taglio: ignorata
    { id: 7, transaction_date: "2026-10-06", movement_type: "ENTRATA", amount: "5583.50", category: "Entrata Lavoro Jo", excluded_from_analysis: false, notes: "Sync da cash_movements id=60" },
  ],
  cashMovements: [
    { id: 42, movement_date: "2026-09-01", description: "Saldo Iniziale Settembre", movement_type: "ENTRATA", amount: "3926", category: null },
    { id: 58, movement_date: "2026-09-30", description: "Versamento contante", movement_type: "ENTRATA", amount: "500", category: "Prelievo Carta di Credito (versato in conto)" },
    { id: 60, movement_date: "2026-10-06", description: "Bonifico Tessaro", movement_type: "ENTRATA", amount: "5583.50", category: "Compenso Tessaro" },
    { id: 61, movement_date: "2026-10-15", description: "Rata mutuo", movement_type: "USCITA", amount: "2551.64", category: "Mutuo Casa" },
    { id: 62, movement_date: "2026-11-02", description: "Spesa nuova categoria", movement_type: "USCITA", amount: "10", category: "Categoria Nuova" },
    { id: 126, movement_date: "2026-12-08", description: "Rettifica", movement_type: "ENTRATA", amount: "14.16", category: "Rettifica di allineamento" },
  ],
  cardTransactions: [
    { id: 1, purchase_date: "2026-01-03", amount: "100", fees: "0", category: "Alimentari & Casa", excluded_from_cycle: false },
    { id: 2, purchase_date: "2026-02-02", amount: "50", fees: "1.5", category: "Abbigliamento", excluded_from_cycle: false },
    // esclusa dal ciclo ma soldi usciti: si conta
    { id: 3, purchase_date: "2026-03-02", amount: "20", fees: "0", category: "Abbigliamento", excluded_from_cycle: true },
    // prelievo da carta versato in conto: solo la commissione
    { id: 4, purchase_date: "2026-09-29", amount: "300", fees: "12", category: "Prelievo Bancomat", excluded_from_cycle: true },
    // prelievo normale (contante speso): tutto
    { id: 5, purchase_date: "2026-11-10", amount: "340", fees: "13.6", category: "Prelievo Bancomat", excluded_from_cycle: false },
    { id: 6, purchase_date: "2026-12-05", amount: "30", fees: "0", category: "Alimentari & Casa", excluded_from_cycle: false },
    // anno precedente e futuro: fuori
    { id: 7, purchase_date: "2025-12-30", amount: "99", fees: "0", category: "Alimentari & Casa", excluded_from_cycle: false },
    { id: 8, purchase_date: "2026-12-20", amount: "99", fees: "0", category: "Alimentari & Casa", excluded_from_cycle: false },
  ],
};

const REF = new Date(2026, 11, 8);

test("totali: conto + carte con esclusioni, entrate senza la commissione nettata", () => {
  const r = yearSpending(state, REF);
  // conto: 2479.36 + 40.60 - 0.28 + 2551.64 + 10 = 5081.32
  assert.equal(r.accountSpend, 5081.32);
  // carte: 100 + 51.5 + 20 + 12 + 353.6 + 30 = 567.10
  assert.equal(r.cardSpend, 567.1);
  assert.equal(r.totalSpend, 5648.42);
  // entrate: 6000 + 5583.50 (cash_movements, non la copia Sync)
  assert.equal(r.totalIncome, 11583.5);
  assert.equal(r.balance, 11583.5 - 5648.42);
});

test("esclusioni riportate per la nota", () => {
  const { excluded } = yearSpending(state, REF);
  assert.equal(excluded.cardLiquidations, 2665.43);
  assert.equal(excluded.cardCashToAccount, 500);
  assert.equal(excluded.adjustments, 14.16);
  assert.equal(excluded.investments, 800);
  assert.equal(excluded.nettedIncome, 0.28);
  assert.equal(excluded.cardCashAmount, 300);
  assert.equal(excluded.cardOutOfCycle, 332);
  // contate davvero: 332 - 300 di contante versato in conto (resta la commissione 12)
  assert.equal(excluded.cardOutOfCycleCounted, 32);
});

test("classifica per gruppo e voce; categoria non mappata in Non classificato", () => {
  const r = yearSpending(state, REF);
  assert.deepEqual(r.groups.map(g => g.gruppo), ["Impegni fissi", "Vita quotidiana", "Scelte discrezionali", "Senza etichetta"]);
  const fissi = r.groups[0];
  assert.equal(fissi.amount, 5031);
  const vita = r.groups[1];
  assert.deepEqual(vita.rows.map(v => [v.voce, v.amount]), [["Alimentari e spesa", 130], ["Commissioni e bolli", 40.32]]);
  const senza = r.groups[3];
  assert.deepEqual(senza.rows.map(v => [v.voce, v.amount]), [["Contanti prelevati", 365.6], ["Non classificato", 10]]);
  assert.deepEqual(r.unmapped, ["Categoria Nuova"]);
  const pctSum = r.groups.reduce((s, g) => s + g.pct, 0);
  assert.ok(Math.abs(pctSum - 100) < 1e-9);
});

test("media mensile sui mesi chiusi: il mese in corso e' escluso", () => {
  const r = yearSpending(state, REF);
  assert.equal(r.closedMonths, 11);
  // dicembre: solo 30 di carte
  assert.equal(r.monthly[11].spend, 30);
  assert.equal(r.monthly[11].partial, true);
  assert.equal(Number(r.avgSpend.toFixed(2)), Number(((5648.42 - 30) / 11).toFixed(2)));
  const fissi = r.groups[0];
  assert.equal(Number(fissi.monthlyAvg.toFixed(2)), Number((5031 / 11).toFixed(2)));
});

test("mese per mese: quota conto/carte e differenza", () => {
  const r = yearSpending(state, REF);
  const jan = r.monthly[0];
  assert.equal(jan.account, 2519.68);
  assert.equal(jan.cards, 100);
  assert.equal(jan.income, 6000);
  assert.equal(jan.diff, 6000 - 2619.68);
  const sep = r.monthly[8];
  assert.equal(sep.spend, 12);
  assert.equal(sep.income, 0);
});

test("dettaglio categoria con quota conto e carte; spostare la categoria cambia voce e gruppo", () => {
  const r = yearSpending(state, REF);
  const prel = r.categories.find(c => c.category === "Prelievo Bancomat");
  assert.deepEqual([prel.account, prel.cards, prel.amount], [0, 365.6, 365.6]);
  const moved = yearSpending({ ...state, expenseCategoryGroups: groups.map(g => g.category === "Abbigliamento" ? { ...g, voce: "Vestiti", gruppo: "Vita quotidiana" } : g) }, REF);
  assert.equal(moved.groups[2].amount, 0);
  assert.ok(moved.groups[1].rows.some(v => v.voce === "Vestiti" && v.amount === 71.5));
  assert.equal(moved.totalSpend, 5648.42);
});
