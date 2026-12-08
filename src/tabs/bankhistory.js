import { getState } from "../lib/store.js";
import { money, escapeHtml } from "../lib/format.js";
import { unifiedBankHistory } from "../lib/bankHistory.js";

// Vista di sola lettura sul conto corrente: bank_transactions (estratto
// conto storico, fino al 03/09/2026) + cash_movements (ledger live di Cash
// Flow, dal 04/09/2026) letti come un'unica fonte - vedi lib/bankHistory.js.
// Niente insert/update/delete, solo consultazione con filtri e totali.
//
// Le righe escluse (liquidazioni carta, prelievo da carta riversato in
// conto, rettifiche di allineamento) restano visibili in elenco ma fuori
// dai totali - stesso pattern gia' usato in cards.js per Klarna/CapCut, per
// non contare la stessa spesa due volte.

function allRows() {
  const { bankTransactions, cashMovements } = getState();
  return unifiedBankHistory(bankTransactions, cashMovements);
}

function filteredRows() {
  const search = document.getElementById("bh-search").value.trim().toLowerCase();
  const month = document.getElementById("bh-month").value;
  const type = document.getElementById("bh-type").value;
  const category = document.getElementById("bh-category").value;
  return allRows().filter(row => {
    const text = `${row.description || ""} ${row.category || ""}`.toLowerCase();
    const matchesSearch = !search || text.includes(search);
    const matchesMonth = !month || String(row.date || "").startsWith(month);
    const matchesType = !type || row.movement_type === type;
    const matchesCategory = !category || row.category === category;
    return matchesSearch && matchesMonth && matchesType && matchesCategory;
  });
}

function renderCategoryOptions() {
  const select = document.getElementById("bh-category");
  if (!select) return;
  const current = select.value;
  const categories = [...new Set(allRows().map(r => r.category).filter(Boolean))].sort();
  select.innerHTML = `<option value="">Tutte le categorie</option>${categories.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("")}`;
  select.value = current;
}

export function render() {
  renderCategoryOptions();
  const rows = filteredRows();
  const tbody = document.getElementById("bh-table-body");
  const mobile = document.getElementById("bh-mobile");
  tbody.innerHTML = "";
  mobile.innerHTML = "";

  if (!rows.length) tbody.innerHTML = `<tr><td colspan="4" class="empty-state">Nessun movimento per questi filtri.</td></tr>`;

  let income = 0, expense = 0;
  rows.forEach(tx => {
    const isIncome = tx.movement_type === "ENTRATA";
    const colorClass = isIncome ? "text-green" : "text-red";
    const sign = isIncome ? "+ " : "- ";
    if (!tx.excluded) {
      if (isIncome) income += Number(tx.amount || 0); else expense += Number(tx.amount || 0);
    }
    const excludedNote = tx.excluded
      ? ` <span class="hint">(escluso dal totale - ${escapeHtml(tx.excludedReason)})</span>`
      : "";

    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${escapeHtml(tx.date)}</td>
      <td><strong>${escapeHtml(tx.description)}</strong>${excludedNote}</td>
      <td>${escapeHtml(tx.category || "-")}</td>
      <td class="amount ${colorClass}" style="text-align:right">${sign}${money(tx.amount)}</td>`;
    tbody.appendChild(tr);

    const card = document.createElement("div");
    card.className = "m-card";
    card.innerHTML = `
      <div class="m-card-header">
        <span class="m-card-title">${escapeHtml(tx.description)}</span>
        <span class="m-card-amount ${colorClass}">${sign}${money(tx.amount)}</span>
      </div>
      <div style="font-size:0.75rem;color:var(--text-muted)">${escapeHtml(tx.date)}${tx.category ? " - " + escapeHtml(tx.category) : ""}</div>
      ${tx.excluded ? `<div class="hint">Escluso dal totale - ${escapeHtml(tx.excludedReason)}</div>` : ""}`;
    mobile.appendChild(card);
  });

  document.getElementById("bh-summary").innerHTML =
    `<span><b>Entrate:</b> ${money(income)}</span> <span><b>Uscite:</b> ${money(expense)}</span> <span><b>Netto:</b> ${money(income - expense)}</span> <span><b>Movimenti:</b> ${rows.length}</span>`;
}

export function initBankHistory() {
  ["bh-search", "bh-month", "bh-type", "bh-category"].forEach(id => document.getElementById(id).addEventListener("input", render));
  document.getElementById("bh-reset").addEventListener("click", () => {
    ["bh-search", "bh-month", "bh-type", "bh-category"].forEach(id => (document.getElementById(id).value = ""));
    render();
  });
}
