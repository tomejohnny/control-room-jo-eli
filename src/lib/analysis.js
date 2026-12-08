// "Dove Va il Denaro": la stessa fotografia gia' pubblicata come dashboard
// statica (artifact Claude del 02/09/2026, richiesta da Jo il 01/09/2026)
// ma calcolata live sui dati veri di Supabase invece di restare la foto del
// giorno in cui e' stata fatta - "metterei live 'dove va il denaro della
// famiglia'" (Jo, 02/09/2026).
//
// Principi anti-doppio-conteggio (identici alla versione statica):
//  - fixed_expenses categoria "Investimenti" e' risparmio, non spesa - non
//    entra nel totale spese (la sua fotografia e' pacStatus, sotto).
//  - deadlines categoria "Carta di Credito" e' un aggregato per metodo di
//    pagamento, non una spesa a se' - il dettaglio vero delle spese fatte
//    con carta si vede in cardCategoryBreakdown, dal ciclo carta chiuso.
//  - deadlines categoria "Abbonamento" (es. CapCut) e' gia' ammortizzata
//    dentro la corrispondente voce di Accantonamento Mensilizzato - esclusa
//    qui per non contarla due volte.
//  - card_transactions: si usa solo l'ultimo ciclo CHIUSO (dati verificati
//    completi), non quello aperto/parziale ancora in corso, e si escludono
//    le righe excluded_from_cycle (gia' tracciate altrove) - lo fa gia'
//    groupTransactionsByCycle().

import { isSameMonth } from "./format.js";
import { groupTransactionsByCycle } from "./cardtransactions.js";
import { monthlyEquivalentAmount } from "./finance.js";

const EXCLUDED_DEADLINE_CATEGORIES = new Set(["Carta di Credito", "Abbonamento"]);

// Le categorie "Debito" e "Debito / <nome>" (fixed_expenses e deadlines)
// vengono raggruppate sotto un'unica famiglia "Debiti", ma restano
// distinguibili per sottocategoria - cosi' un nuovo debito one-off futuro
// (es. una rateazione Compass per la piscina, gia' vista nei dati reali)
// si etichetta da solo senza bisogno di toccare questo file.
function displayCategory(rawCategory) {
  const cat = String(rawCategory || "Non categorizzato").trim();
  if (cat === "Debito") return "Debiti";
  if (cat.startsWith("Debito /")) return "Debiti - " + cat.slice("Debito /".length).trim();
  if (cat.startsWith("Debito")) return "Debiti - " + cat.slice("Debito".length).replace(/^[\s/]+/, "").trim();
  return cat;
}

// Periodo budget del mese di riferimento se esiste, altrimenti il piu'
// recente (cosi' un mese senza budget copiato non resta vuoto).
function budgetPeriodFor(budgets, ref) {
  const refPeriod = `${ref.getFullYear()}-${String(ref.getMonth() + 1).padStart(2, "0")}`;
  const periods = [...new Set(budgets.map(b => b.period))].sort();
  return periods.includes(refPeriod) ? refPeriod : periods[periods.length - 1];
}

function sumTier(budgets, tier, period) {
  return budgets
    .filter(b => b.tier === tier && b.period === period)
    .reduce((s, b) => s + Number(b.planned_amount || 0), 0);
}

function fmtCycleDate(d) {
  return d.toLocaleDateString("it-IT", { day: "numeric", month: "short" });
}

const FISCO = "Fisco";
export const FISCO_ACCRUAL_LABEL = "Fisco (accantonamento 1/12)";

function isSuspended(d) {
  return d.status === "Sospesa" || d.status === "SOSPESA";
}

function isoDay(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function toRows(items) {
  const byCategory = {};
  items.forEach(({ category, amount }) => {
    byCategory[category] = (byCategory[category] || 0) + amount;
  });
  const rows = Object.entries(byCategory)
    .map(([category, amount]) => ({ category, amount }))
    .filter(r => r.amount > 0)
    .sort((a, b) => b.amount - a.amount);
  return { rows, total: rows.reduce((s, r) => s + r.amount, 0) };
}

// Fotografia della spesa del mese "ref", divisa in due (richiesta Jo
// 08/12/2026: il vecchio "Spesa totale del mese" sommava il ricorrente alle
// scadenze una tantum del mese - a dicembre 14.179,07 di cui 7.935,10 di
// Fisco - e la quota Fisco cambiava radicalmente da un mese all'altro):
//
//  - RICORRENTE (il "mese tipo"): spese fisse mensilizzate, budget Variabile
//    Stimato e Accantonamento Mensilizzato del periodo del mese, piu' il
//    Fisco come accantonamento mensile = carico fiscale registrato in
//    scadenziario per i 12 mesi da ref in poi / 12.
//  - SCADENZE DEL MESE (una tantum): le deadlines del mese, Fisco escluso
//    (e' gia' nel ricorrente come 1/12, contarlo anche qui sarebbe doppio).
//
// Escluse da entrambe: scadenze Sospese (congelate per scelta, non escono
// dal conto) e gia_in_liquidazione_carta (es. Klarna: la spesa e' gia' sulle
// carte e arriva con la liquidazione del ciclo). Restano escluse, come
// prima, le categorie "Carta di Credito" e "Abbonamento".
export function monthlyBreakdown(state, ref = new Date()) {
  const { fixedExpenses = [], budgets = [], deadlines = [] } = state;

  const counted = deadlines.filter(d =>
    !EXCLUDED_DEADLINE_CATEGORIES.has(d.category) && !isSuspended(d) && !d.gia_in_liquidazione_carta
  );

  // Carico fiscale dei prossimi 12 mesi (dal primo del mese di ref).
  const from = isoDay(new Date(ref.getFullYear(), ref.getMonth(), 1));
  const to = isoDay(new Date(ref.getFullYear(), ref.getMonth() + 12, 1));
  const fiscoNext12 = counted
    .filter(d => d.category === FISCO && String(d.due_date) >= from && String(d.due_date) < to)
    .reduce((s, d) => s + Number(d.amount || 0), 0);
  const fiscoAccrual = fiscoNext12 / 12;

  const recurringItems = [];
  fixedExpenses
    .filter(f => f.active !== false && f.category !== "Investimenti")
    .forEach(f => recurringItems.push({ category: displayCategory(f.category), amount: monthlyEquivalentAmount(f.amount, f.frequency) }));

  const period = budgetPeriodFor(budgets, ref);
  const variabileTotal = sumTier(budgets, "Variabile Stimato", period);
  if (variabileTotal > 0) recurringItems.push({ category: "Variabile Stimato", amount: variabileTotal });
  const accantTotal = sumTier(budgets, "Accantonamento Mensilizzato", period);
  if (accantTotal > 0) recurringItems.push({ category: "Accantonamento Mensilizzato", amount: accantTotal });
  if (fiscoAccrual > 0) recurringItems.push({ category: FISCO_ACCRUAL_LABEL, amount: fiscoAccrual });

  const monthDeadlines = counted.filter(d => isSameMonth(d.due_date, ref));
  const oneOffItems = monthDeadlines
    .filter(d => d.category !== FISCO)
    .map(d => ({ category: displayCategory(d.category), amount: Number(d.amount || 0) }));

  const recurring = toRows(recurringItems);
  const oneOff = toRows(oneOffItems);
  const all = toRows([...recurringItems, ...oneOffItems]);

  // Solo informativo: quanto Fisco esce davvero dal conto questo mese
  // (gia' rappresentato nel ricorrente come accantonamento).
  const fiscoDueThisMonth = monthDeadlines
    .filter(d => d.category === FISCO)
    .reduce((s, d) => s + Number(d.amount || 0), 0);

  const excludedThisMonth = deadlines.filter(d => isSameMonth(d.due_date, ref) && !EXCLUDED_DEADLINE_CATEGORIES.has(d.category));
  const suspendedThisMonth = excludedThisMonth.filter(isSuspended).reduce((s, d) => s + Number(d.amount || 0), 0);
  const onCardThisMonth = excludedThisMonth
    .filter(d => !isSuspended(d) && d.gia_in_liquidazione_carta)
    .reduce((s, d) => s + Number(d.amount || 0), 0);

  return {
    ref,
    period,
    rows: all.rows,
    total: all.total,
    recurringRows: recurring.rows,
    recurringTotal: recurring.total,
    oneOffRows: oneOff.rows,
    oneOffTotal: oneOff.total,
    fiscoAccrual,
    fiscoNext12,
    fiscoDueThisMonth,
    suspendedThisMonth,
    onCardThisMonth,
    overlaps: fixedBudgetOverlaps(fixedExpenses, budgets, period),
  };
}

// Regola (Jo, 08/12/2026, dopo la mensa contata due volte): una voce e' o
// spesa fissa o budget stimato, mai entrambe. Segnala le categorie presenti
// sia in fixed_expenses attive sia nel budget del periodo con importo > 0.
export function fixedBudgetOverlaps(fixedExpenses, budgets, period) {
  const fixedByCat = {};
  fixedExpenses
    .filter(f => f.active !== false && f.category)
    .forEach(f => {
      const key = String(f.category).trim().toLowerCase();
      fixedByCat[key] = (fixedByCat[key] || 0) + monthlyEquivalentAmount(f.amount, f.frequency);
    });
  return budgets
    .filter(b => b.period === period && Number(b.planned_amount || 0) > 0)
    .filter(b => fixedByCat[String(b.category || "").trim().toLowerCase()] != null)
    .map(b => ({
      category: b.category,
      tier: b.tier,
      budget: Number(b.planned_amount || 0),
      fixed: fixedByCat[String(b.category).trim().toLowerCase()],
    }));
}

// Lo stesso totale, senza Fisco - il margine su cui la famiglia puo'
// davvero intervenire (le tasse dovute non sono negoziabili giorno per
// giorno, il resto in parte si').
export function recurringMargin(breakdown) {
  const rows = breakdown.rows.filter(r => !String(r.category).startsWith(FISCO));
  const total = rows.reduce((s, r) => s + r.amount, 0);
  return { rows, total };
}

// Dove va davvero la spesa con le carte: Jo + Eli, solo l'ultimo ciclo
// CHIUSO (29 del mese - 28 del successivo), combinati in un'unica
// fotografia per categoria.
export function cardCategoryBreakdown(state, ref = new Date()) {
  const persons = ["Jo", "Eli"];
  const byCategory = {};
  let total = 0;
  let cycleLabel = "";

  persons.forEach(person => {
    const groups = groupTransactionsByCycle(state.cardTransactions || [], person, ref, 2);
    const closed = groups[1];
    if (!closed) return;
    total += closed.total;
    if (!cycleLabel) {
      cycleLabel = `${fmtCycleDate(closed.cycleStart)} - ${fmtCycleDate(closed.cycleEnd)}`;
    }
    Object.entries(closed.byCategory).forEach(([cat, amount]) => {
      byCategory[cat] = (byCategory[cat] || 0) + amount;
    });
  });

  const rows = Object.entries(byCategory)
    .map(([category, amount]) => ({ category, amount }))
    .sort((a, b) => b.amount - a.amount);

  return { rows, total, cycleLabel };
}

// Piani di accumulo: pianificato (investments.monthly_contribution) vs.
// versato questo mese (somma investment_transactions dello stesso mese di
// ref, per investment_id). Generico su tutti gli investimenti con un PAC
// mensile impostato, cosi' un nuovo PAC futuro compare da solo.
export function pacStatus(state, ref = new Date()) {
  const { investments = [], investmentTransactions = [] } = state;
  return investments
    .filter(inv => Number(inv.monthly_contribution || 0) > 0)
    .map(inv => {
      const planned = Number(inv.monthly_contribution || 0);
      const versato = investmentTransactions
        .filter(t => t.investment_id === inv.id && isSameMonth(t.transaction_date, ref))
        .reduce((s, t) => s + Number(t.amount || 0), 0);
      return {
        name: inv.name,
        planned,
        versato,
        pct: planned > 0 ? Math.min(versato / planned, 1) : 0,
        complete: versato >= planned && planned > 0,
      };
    });
}

// Dettaglio Accantonamento Mensilizzato del periodo piu' recente: quanto
// pianificato per voce (planned_amount) e quanto effettivamente accantonato
// (actual_amount - colonna gia' presente nello schema ma non ancora
// popolata da nessuno: i totali tornano onestamente a 0 finche' Jo/Eli non
// iniziano a usarla, non e' un bug).
export function accantonamentoDetail(state) {
  const { budgets = [] } = state;
  const all = budgets.filter(b => b.tier === "Accantonamento Mensilizzato");
  const periods = [...new Set(all.map(b => b.period))].sort();
  const latestPeriod = periods[periods.length - 1] || null;

  const rows = all
    .filter(b => b.period === latestPeriod)
    .map(b => ({
      label: (b.notes || "").replace(/^\[[^\]]+\]\s*/, "").split(" - ")[0] || b.category,
      category: b.category,
      planned: Number(b.planned_amount || 0),
      actual: Number(b.actual_amount || 0),
    }))
    .sort((a, b) => b.planned - a.planned);

  const plannedTotal = rows.reduce((s, r) => s + r.planned, 0);
  const actualTotal = rows.reduce((s, r) => s + r.actual, 0);

  return { period: latestPeriod, rows, plannedTotal, actualTotal };
}
