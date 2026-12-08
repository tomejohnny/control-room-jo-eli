// Convenzione condivisa: se un investimento ha versamenti tracciati in
// investment_transactions, investments.current_value rappresenta il prezzo
// per quota (aggiornato via ticker o a mano) e il valore totale si calcola
// come quote_totali x prezzo. Senza versamenti tracciati, current_value resta
// il valore totale della posizione inserito manualmente (comportamento storico).

export function investmentStats(investment, investmentTransactions) {
  const txs = investmentTransactions
    .filter(t => t.investment_id === investment.id)
    .sort((a, b) => new Date(a.transaction_date) - new Date(b.transaction_date));

  if (!txs.length) {
    // Con ticker, current_value e' il prezzo per quota (aggiornato dal refresh
    // prezzi), non il valore della posizione: senza versamenti la posizione vale 0.
    const currentValue = investment.ticker ? 0 : Number(investment.current_value || 0);
    return {
      hasUnits: false,
      units: 0,
      invested: 0,
      currentValue,
      points: [],
    };
  }

  const units = txs.reduce((s, t) => s + Number(t.units || 0), 0);
  const invested = txs.reduce((s, t) => s + Number(t.amount || 0), 0);
  const currentValue = units * Number(investment.current_value || 0);

  let cumulative = 0;
  const points = txs.map(t => {
    cumulative += Number(t.amount || 0);
    return { x: t.transaction_date, y: cumulative };
  });

  return { hasUnits: true, units, invested, currentValue, points };
}

// Prossima data di esecuzione di un PAC dato il giorno del mese (1-31) e la
// data di oggi "YYYY-MM-DD": se il giorno di questo mese non e' ancora
// passato e' questo mese, altrimenti il mese successivo. Un giorno oltre la
// fine del mese (es. 31 a febbraio) cade sull'ultimo giorno del mese.
export function nextExecutionDate(day, today) {
  if (!day) return null;
  const [y, m, d] = today.split("-").map(Number);
  const clamp = (year, month) => {
    const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return Math.min(day, last);
  };
  let year = y, month = m;
  if (d > clamp(year, month)) {
    month += 1;
    if (month > 12) { month = 1; year += 1; }
  }
  const dd = clamp(year, month);
  return `${year}-${String(month).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
}

// Riepilogo di un PAC composto da una o piu' posizioni sullo stesso
// strumento (es. PAC bambine = VWCE Ambra + VWCE Bianca): somma versato,
// quote e valore; rendimento = valore - versato. Il prezzo e' quello della
// prima posizione (le posizioni di uno stesso PAC condividono il ticker).
export function pacSummary(positions, investmentTransactions, today) {
  const parts = positions.map(inv => ({ inv, stats: investmentStats(inv, investmentTransactions) }));
  const invested = parts.reduce((s, p) => s + p.stats.invested, 0);
  const units = parts.reduce((s, p) => s + p.stats.units, 0);
  const value = parts.reduce((s, p) => s + p.stats.currentValue, 0);
  const profit = value - invested;
  const first = positions[0] || {};
  const monthly = positions.reduce((s, inv) => s + Number(inv.monthly_contribution || 0), 0);
  return {
    parts,
    invested,
    units,
    price: Number(first.current_value || 0),
    priceUpdatedAt: first.last_update || null,
    value,
    profit,
    profitPct: invested > 0 ? profit / invested : null,
    monthly,
    nextDate: nextExecutionDate(first.execution_day, today),
  };
}
