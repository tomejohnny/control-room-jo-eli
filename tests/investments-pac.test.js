import { test } from "node:test";
import assert from "node:assert/strict";
import { nextExecutionDate, pacSummary } from "../src/lib/investments.js";

test("prossimo versamento: questo mese se il giorno non e' passato, altrimenti il prossimo", () => {
  assert.equal(nextExecutionDate(16, "2026-12-08"), "2026-12-16");
  assert.equal(nextExecutionDate(2, "2026-12-08"), "2027-01-02");
  assert.equal(nextExecutionDate(16, "2026-12-16"), "2026-12-16");
  assert.equal(nextExecutionDate(31, "2027-02-10"), "2027-02-28");
  assert.equal(nextExecutionDate(null, "2026-12-08"), null);
});

test("PAC bambine: somma le due posizioni sullo stesso ETF (dati reali 08/12/2026)", () => {
  const inv = [
    { id: 1, ticker: "VWCE.DE", current_value: 167.18, monthly_contribution: 17, execution_day: 2, last_update: "2026-12-08" },
    { id: 2, ticker: "VWCE.DE", current_value: 167.18, monthly_contribution: 17, execution_day: 2, last_update: "2026-12-08" },
  ];
  const tx = [
    { investment_id: 1, transaction_date: "2026-09-02", amount: 399.9, units: 2.399808 },
    { investment_id: 1, transaction_date: "2026-10-08", amount: 17, units: 0.100012 },
    { investment_id: 1, transaction_date: "2026-11-02", amount: 17, units: 0.10115 },
    { investment_id: 1, transaction_date: "2026-12-02", amount: 17, units: 0.10115 },
    { investment_id: 2, transaction_date: "2026-09-02", amount: 399.91, units: 2.399808 },
    { investment_id: 2, transaction_date: "2026-10-08", amount: 17, units: 0.100012 },
    { investment_id: 2, transaction_date: "2026-11-02", amount: 17, units: 0.10115 },
    { investment_id: 2, transaction_date: "2026-12-02", amount: 17, units: 0.10115 },
  ];
  const s = pacSummary(inv, tx, "2026-12-08");
  assert.equal(s.invested.toFixed(2), "901.81");
  assert.equal(s.units.toFixed(6), "5.404240");
  assert.equal(s.value.toFixed(2), (5.40424 * 167.18).toFixed(2));
  assert.equal(s.monthly, 34);
  assert.equal(s.nextDate, "2027-01-02");
  assert.equal(s.parts.length, 2);
});

test("PAC senza versamenti: valore 0, rendimento % non calcolabile", () => {
  const s = pacSummary([{ id: 9, ticker: "X", current_value: 10, execution_day: 5 }], [], "2026-12-08");
  assert.equal(s.value, 0);
  assert.equal(s.profitPct, null);
});
