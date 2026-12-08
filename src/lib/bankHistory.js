// Storico C/C da un'unica fonte logica (richiesta Jo 08/12/2026).
//
// Prima la vista leggeva solo bank_transactions, che e' un caricamento
// storico da estratto conto fermo al 03/09/2026: i movimenti successivi
// esistevano solo in cash_movements (il ledger live di Cash Flow) e
// venivano ricopiati a mano / da un task giornaliero in bank_transactions
// (note "Sync da cash_movements id=N"). Due copie della stessa riga che
// potevano divergere (categorie gia' diverse, es. "Compenso Tessaro" vs
// "Entrata Lavoro Jo").
//
// Ora: fino a BANK_HISTORY_CUTOFF compreso si legge bank_transactions
// (l'estratto conto storico), dal giorno dopo si legge direttamente
// cash_movements. Le righe copiate "Sync da cash_movements" vengono
// ignorate (non cancellate): il dato vero e' quello in cash_movements.
// Il taglio per data evita anche i doppioni di 01-03/09 presenti in
// entrambe le tabelle (Cofidis, commissione SEPA, versamento mance).
export const BANK_HISTORY_CUTOFF = "2026-09-03";

const SYNC_NOTE = "Sync da cash_movements";

// Categorie cash_movements che nello storico restano visibili ma fuori dai
// totali, come excluded_from_analysis in bank_transactions: la spesa vera
// e' gia' contata riga per riga nelle carte (liquidazione / prelievo da
// carta riversato in conto), oppure non e' un movimento bancario reale
// (rettifica contabile di allineamento al saldo).
const EXCLUDED_CASH_CATEGORIES = new Set([
  "Liquidazione Carta di Credito",
  "Prelievo Carta di Credito (versato in conto)",
  "Rettifica di allineamento",
]);

const TRACKED_ELSEWHERE = "gia' tracciato altrove";
const ADJUSTMENT = "rettifica contabile, non e' un movimento del conto";

// Movimenti di apertura che non sono uscite/entrate del conto nel periodo:
// il saldo iniziale e' un riporto, non un incasso.
function isOpeningBalance(m) {
  return /^saldo iniziale/i.test(String(m.description || "").trim());
}

function isSyncCopy(row) {
  return String(row.notes || "").includes(SYNC_NOTE);
}

export function unifiedBankHistory(bankTransactions = [], cashMovements = []) {
  const historic = bankTransactions
    .filter(r => !isSyncCopy(r) && String(r.transaction_date || "") <= BANK_HISTORY_CUTOFF)
    .map(r => ({
      key: `bt-${r.id}`,
      date: r.transaction_date,
      description: r.description,
      movement_type: r.movement_type,
      amount: Number(r.amount || 0),
      category: r.category,
      excluded: Boolean(r.excluded_from_analysis),
      excludedReason: r.excluded_from_analysis ? TRACKED_ELSEWHERE : "",
      source: "storico",
    }));

  const live = cashMovements
    .filter(m => String(m.movement_date || "") > BANK_HISTORY_CUTOFF && !isOpeningBalance(m))
    .map(m => ({
      key: `cm-${m.id}`,
      date: m.movement_date,
      description: m.description,
      movement_type: m.movement_type,
      amount: Number(m.amount || 0),
      category: m.category,
      excluded: EXCLUDED_CASH_CATEGORIES.has(m.category),
      excludedReason: m.category === "Rettifica di allineamento" ? ADJUSTMENT
        : EXCLUDED_CASH_CATEGORIES.has(m.category) ? TRACKED_ELSEWHERE : "",
      source: "live",
    }));

  // Piu' recenti in alto; a parita' di data, ordine stabile per chiave.
  return [...historic, ...live].sort((a, b) =>
    String(b.date).localeCompare(String(a.date)) || a.key.localeCompare(b.key, undefined, { numeric: true })
  );
}
