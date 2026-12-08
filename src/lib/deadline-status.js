// Criterio unico e condiviso di "scadenza ancora da considerare per la cassa
// e per le urgenze": esclude sia le scadenze gia' Completato sia quelle
// Sospesa (congelate di proposito, es. le rate F24 di Jo - il debito resta
// reale ma per scelta non viene versato in questo ciclo, quindi non deve
// gonfiare la pressione mostrata a chi guarda l'app).
//
// Prima del 31/08/2026 questa stessa regola viveva come tre copie quasi
// identiche in alerts.js (getUrgentDeadlines), finance.js (monthEndMargin,
// quarterlyTreasury) e risk.js (pannello priorita' alta) - copie che si erano
// gia' disallineate una volta lo stesso giorno (risk.js e finance.js sono
// stati corretti separatamente, in momenti diversi, perche' nessuno dei due
// importava dall'altro). Centralizzata qui una volta per tutte: chi la
// importa non puo' piu' dimenticare un'esclusione che gli altri gia' hanno.
export function isDeadlinePending(d) {
  return d.status !== "Completato" && d.status !== "Sospesa" && d.status !== "SOSPESA";
}

// Sotto: solo VISUALIZZAZIONE dello Scadenziario (richiesta Jo 08/12/2026).
// Non usate da nessun calcolo: Margine Fine Mese, Treasury, alert e Risk
// restano su isDeadlinePending() sopra, invariato.

// Di default si nascondono solo le Completato: qualunque altro stato
// (DA PAGARE, SOSPESA, vuoto, o uno stato nuovo/inatteso) resta visibile,
// cosi' nessuna scadenza aperta puo' sparire dalla vista per un valore
// di status non previsto.
export function scadenziarioVisible(deadlines, showHistory) {
  return showHistory ? deadlines : deadlines.filter(d => d.status !== "Completato");
}

// Etichette da mostrare per una scadenza; today in formato "YYYY-MM-DD".
// "Scaduta" solo per le scadenze ancora da pagare: una Sospesa e' ferma per
// scelta e una senza stato va prima classificata, quindi per quelle conta
// l'etichetta dedicata.
export function scadenziarioBadges(d, today) {
  const status = String(d.status ?? "").trim();
  if (status === "Completato") return [{ text: "Completato", tone: "green" }];
  if (status === "Sospesa" || status === "SOSPESA") return [{ text: "Sospesa", tone: "muted" }];
  if (status === "") return [{ text: "Da classificare", tone: "amber" }];
  const badges = [{ text: status, tone: status === "Critico" ? "red" : status === "In Scadenza" ? "amber" : "blue" }];
  if (d.due_date && d.due_date < today) badges.push({ text: "Scaduta", tone: "red" });
  return badges;
}
