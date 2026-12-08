// "Spese dell'anno" (richiesta Jo 08/12/2026, regola dal riepilogo
// "Controllo spese 2026" verificato in SQL/Python: spese 92.830,46,
// entrate 88.940,00 al 08/12/2026).
//
// Tutte le uscite reali della famiglia, conto + carte, dal 1 gennaio a oggi:
//  - Conto: la stessa fonte dello Storico C/C (unifiedBankHistory:
//    bank_transactions fino al 03/09, cash_movements dopo). Fuori le righe
//    gia' escluse li' (liquidazioni carta, prelievo carta versato in conto,
//    rettifiche, saldo iniziale) e i trasferimenti a Investimenti, che sono
//    risparmio e si mostrano a parte.
//  - Carte: tutte le righe card_transactions per data di acquisto, importo
//    + commissioni, anche quelle escluse dal ciclo (sono comunque soldi
//    usciti). Unica eccezione: il prelievo di contante da carta escluso dal
//    ciclo e' stato versato in conto (e' gia' spesa li', come Prelievo
//    Bancomat dal conto o altro): se ne conta solo la commissione.
//  - Una ENTRATA sul conto con categoria Commissioni Bancarie (es. 0,28 di
//    interessi attivi) e' uno storno: si sottrae alle commissioni invece di
//    contare come entrata.
//
// Raggruppamento categoria -> voce -> gruppo: tabella
// expense_category_groups, modificabile da Jo. Una categoria assente dalla
// tabella va in "Non classificato" / "Senza etichetta" ed e' segnalata.

import { unifiedBankHistory } from "./bankHistory.js";

export const SPENDING_GROUPS = ["Impegni fissi", "Vita quotidiana", "Scelte discrezionali", "Senza etichetta"];
export const UNMAPPED_VOCE = "Non classificato";
export const UNMAPPED_GROUP = "Senza etichetta";

const INVESTMENT_PREFIX = "Trasferimento a Investimenti";
const NETTED_INCOME_CATEGORIES = new Set(["Commissioni Bancarie"]);
const CASH_WITHDRAWAL = "Prelievo Bancomat";

// Fonti di entrata come nel riepilogo (Lavoro Jo / Lavoro Elisa / Assegno
// Unico / altre): solo etichette di lettura, i totali non dipendono da qui.
const INCOME_SOURCES = [
  { label: "Lavoro Jo", test: c => /lavoro jo|compenso tessaro/i.test(c) },
  { label: "Lavoro Elisa", test: c => /lavoro eli|reddito professionale/i.test(c) },
  { label: "Assegno Unico", test: c => /assegno unico/i.test(c) },
];

const cents = v => Math.round(Number(v || 0) * 100);
const euros = c => c / 100;
const monthKey = d => String(d || "").slice(0, 7);

function isoDate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function incomeSource(category) {
  const c = String(category || "");
  return (INCOME_SOURCES.find(s => s.test(c)) || { label: "Altre" }).label;
}

export function yearSpending(state, ref = new Date(), year = ref.getFullYear()) {
  const from = `${year}-01-01`;
  const to = year === ref.getFullYear() ? isoDate(ref) : `${year}-12-31`;
  const inYear = d => d >= from && d <= to;

  const mapping = new Map((state.expenseCategoryGroups || []).map(r => [String(r.category).trim(), r]));
  const classify = category => {
    const m = mapping.get(String(category || "").trim());
    return m ? { voce: m.voce, gruppo: m.gruppo, mapped: true } : { voce: UNMAPPED_VOCE, gruppo: UNMAPPED_GROUP, mapped: false };
  };

  // Movimenti di spesa normalizzati: { date, category, source, c (centesimi, + = uscita) }
  const spend = [];
  const income = [];
  const excluded = { cardLiquidations: 0, cardCashToAccount: 0, adjustments: 0, otherAccount: 0, investments: 0, nettedIncome: 0, cardCashAmount: 0, cardOutOfCycle: 0 };

  for (const r of unifiedBankHistory(state.bankTransactions || [], state.cashMovements || [])) {
    const date = String(r.date || "");
    if (!inYear(date)) continue;
    const c = cents(r.amount);
    const cat = String(r.category || "").trim();
    if (r.excluded) {
      if (cat === "Liquidazione Carta di Credito") excluded.cardLiquidations += c;
      else if (cat === "Prelievo Carta di Credito (versato in conto)") excluded.cardCashToAccount += c;
      else if (cat === "Rettifica di allineamento") excluded.adjustments += c;
      else excluded.otherAccount += c;
      continue;
    }
    if (r.movement_type === "ENTRATA") {
      if (NETTED_INCOME_CATEGORIES.has(cat)) {
        spend.push({ date, category: cat, source: "conto", c: -c });
        excluded.nettedIncome += c;
      } else {
        income.push({ date, category: cat, c });
      }
      continue;
    }
    if (cat.startsWith(INVESTMENT_PREFIX)) {
      excluded.investments += c;
      continue;
    }
    spend.push({ date, category: cat, source: "conto", c });
  }

  for (const t of state.cardTransactions || []) {
    const date = String(t.purchase_date || "");
    if (!inYear(date)) continue;
    const cat = String(t.category || "").trim();
    const amount = cents(t.amount);
    const fees = cents(t.fees);
    if (t.excluded_from_cycle) excluded.cardOutOfCycle += amount + fees;
    if (t.excluded_from_cycle && cat === CASH_WITHDRAWAL) {
      // contante versato in conto: conta solo il costo del prelievo
      excluded.cardCashAmount += amount;
      spend.push({ date, category: cat, source: "carte", c: fees });
      continue;
    }
    spend.push({ date, category: cat, source: "carte", c: amount + fees });
  }

  // Mesi: tutti quelli dell'anno fino a "to"; chiusi = prima del mese di "to"
  const lastMonth = Number(to.slice(5, 7));
  const months = Array.from({ length: lastMonth }, (_, i) => `${year}-${String(i + 1).padStart(2, "0")}`);
  const currentMonth = year === ref.getFullYear() ? monthKey(to) : null;
  const closedMonths = months.filter(m => m !== currentMonth);
  const closedSet = new Set(closedMonths);
  const nClosed = closedMonths.length;

  const totalSpend = spend.reduce((s, x) => s + x.c, 0);
  const totalIncome = income.reduce((s, x) => s + x.c, 0);
  const accountSpend = spend.filter(x => x.source === "conto").reduce((s, x) => s + x.c, 0);
  const cardSpend = totalSpend - accountSpend;
  const closedSpend = spend.filter(x => closedSet.has(monthKey(x.date))).reduce((s, x) => s + x.c, 0);
  const closedIncome = income.filter(x => closedSet.has(monthKey(x.date))).reduce((s, x) => s + x.c, 0);
  const pct = c => (totalSpend ? (c / totalSpend) * 100 : 0);
  const avg = c => (nClosed ? euros(c) / nClosed : 0);

  // 1) Classifica per voce dentro i quattro gruppi
  const voci = new Map();
  for (const x of spend) {
    const { voce, gruppo } = classify(x.category);
    const key = `${gruppo}|${voce}`;
    const v = voci.get(key) || { voce, gruppo, c: 0, closed: 0 };
    v.c += x.c;
    if (closedSet.has(monthKey(x.date))) v.closed += x.c;
    voci.set(key, v);
  }
  const groups = SPENDING_GROUPS.map(gruppo => {
    const rows = [...voci.values()]
      .filter(v => v.gruppo === gruppo)
      .sort((a, b) => b.c - a.c || a.voce.localeCompare(b.voce))
      .map(v => ({ voce: v.voce, amount: euros(v.c), pct: pct(v.c), monthlyAvg: avg(v.closed) }));
    const gc = [...voci.values()].filter(v => v.gruppo === gruppo).reduce((s, v) => s + v.c, 0);
    const gClosed = [...voci.values()].filter(v => v.gruppo === gruppo).reduce((s, v) => s + v.closed, 0);
    return { gruppo, amount: euros(gc), pct: pct(gc), monthlyAvg: avg(gClosed), rows };
  });

  // 2) Mese per mese
  const monthly = months.map(m => {
    const s = spend.filter(x => monthKey(x.date) === m);
    const sc = s.reduce((t, x) => t + x.c, 0);
    const ac = s.filter(x => x.source === "conto").reduce((t, x) => t + x.c, 0);
    const ic = income.filter(x => monthKey(x.date) === m).reduce((t, x) => t + x.c, 0);
    return { month: m, spend: euros(sc), account: euros(ac), cards: euros(sc - ac), income: euros(ic), diff: euros(ic - sc), partial: m === currentMonth };
  });

  // 3) Dettaglio per categoria originale, quota conto / carte
  const cats = new Map();
  for (const x of spend) {
    const c = cats.get(x.category) || { category: x.category, account: 0, cards: 0 };
    if (x.source === "conto") c.account += x.c; else c.cards += x.c;
    cats.set(x.category, c);
  }
  const categories = [...cats.values()]
    .map(c => ({ category: c.category, ...classify(c.category), account: euros(c.account), cards: euros(c.cards), amount: euros(c.account + c.cards) }))
    .sort((a, b) => b.amount - a.amount || a.category.localeCompare(b.category));

  const incomeBySource = new Map();
  for (const x of income) {
    const label = incomeSource(x.category);
    incomeBySource.set(label, (incomeBySource.get(label) || 0) + x.c);
  }

  return {
    year,
    from,
    to,
    totalSpend: euros(totalSpend),
    accountSpend: euros(accountSpend),
    cardSpend: euros(cardSpend),
    totalIncome: euros(totalIncome),
    balance: euros(totalIncome - totalSpend),
    closedMonths: nClosed,
    avgSpend: avg(closedSpend),
    avgIncome: avg(closedIncome),
    groups,
    monthly,
    categories,
    unmapped: categories.filter(c => !c.mapped).map(c => c.category),
    incomeSources: ["Lavoro Jo", "Lavoro Elisa", "Assegno Unico", "Altre"]
      .filter(l => incomeBySource.has(l))
      .map(l => ({ label: l, amount: euros(incomeBySource.get(l)) })),
    // Righe carte escluse dal ciclo effettivamente contate nelle spese: tutte
    // tranne l'importo dei prelievi di contante versati in conto (di quelli
    // resta solo la commissione).
    excluded: Object.fromEntries(Object.entries({ ...excluded, cardOutOfCycleCounted: excluded.cardOutOfCycle - excluded.cardCashAmount }).map(([k, v]) => [k, euros(v)])),
  };
}
