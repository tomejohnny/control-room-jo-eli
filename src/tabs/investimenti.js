import { getState, loadAll } from "../lib/store.js";
import { insertRow, updateRow, deleteRow } from "../lib/db.js";
import { money, escapeHtml, todayIso } from "../lib/format.js";
import { openModal, closeModal } from "../lib/modal.js";
import { toast, toastError } from "../lib/ui.js";
import { notifyDataChanged } from "../lib/bus.js";
import { confirmDialog } from "../lib/confirm.js";
import { lineChart } from "../lib/charts.js";
import { fetchLivePrice } from "../lib/marketprice.js";
import { investmentStats, pacSummary } from "../lib/investments.js";

// Sezione unica "Investimenti" (richiesta Jo 08/12/2026): sostituisce i
// tab "Ambra & Bianca" e "Capex & PAC". Due PAC indipendenti, stesse
// funzioni per entrambi (prezzo live, prezzo manuale, versamenti).
//
// Le posizioni si legano per id, non per nome: i fondi delle bambine sono
// gia' stati rinominati una volta (V80A -> VWCE, 31/08/2026) e un match per
// nome si sarebbe rotto in silenzio. L'id in Supabase resta stabile.
const PAC_GROUPS = [
  { key: "jo", title: "PAC Jo", instrument: "NASDAQ 100", ids: [3], labels: { 3: "Jo" } },
  { key: "bambine", title: "PAC Ambra & Bianca", instrument: "VWCE FTSE All-World", ids: [1, 2], labels: { 1: "Ambra", 2: "Bianca" } },
];
// La liquidita' del conto Trade Republic vive sulla riga del PAC Jo (id 3):
// vedi supabase/add_investments_pac_day_broker_cash.sql.
const BROKER_CASH_ID = 3;
const GROUPED_IDS = new Set(PAC_GROUPS.flatMap(g => g.ids));

let editingId = null;
let activeDepositId = null;

function findInvestment(id) {
  return getState().investments.find(inv => Number(inv.id) === Number(id));
}

function groupPositions(group) {
  return group.ids.map(findInvestment).filter(Boolean);
}

function fmtDate(iso) {
  if (!iso) return "-";
  const [y, m, d] = String(iso).slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
}

function fmtPct(value) {
  if (value == null) return "-";
  const sign = value > 0 ? "+" : "";
  return `${sign}${(value * 100).toFixed(2).replace(".", ",")}%`;
}

function profitColor(value) {
  return value >= 0 ? "var(--accent-green)" : "var(--accent-red)";
}

function tile(title, value, sub = "", color = "") {
  return `<div class="inv-tile">
    <div class="kpi-title">${title}</div>
    <div class="inv-tile-value"${color ? ` style="color:${color}"` : ""}>${value}</div>
    ${sub ? `<div class="kpi-sub">${sub}</div>` : ""}
  </div>`;
}

// Versato cumulato di tutte le posizioni del PAC, per il grafico.
function cumulativePoints(ids, investmentTransactions) {
  const txs = investmentTransactions
    .filter(t => ids.includes(Number(t.investment_id)))
    .sort((a, b) => String(a.transaction_date).localeCompare(String(b.transaction_date)));
  let cumulative = 0;
  return txs.map(t => {
    cumulative += Number(t.amount || 0);
    return { x: t.transaction_date, y: cumulative };
  });
}

function renderBrokerCash(summaries) {
  const el = document.getElementById("inv-broker-cash");
  const holder = findInvestment(BROKER_CASH_ID);
  if (!holder) {
    el.innerHTML = "";
    return;
  }
  const cash = holder.broker_cash_available;
  const hasCash = cash != null && cash !== "";

  // Prossimi versamenti di ogni PAC: quanto serve sul conto broker perche'
  // vengano eseguiti, confrontato con la liquidita' dichiarata.
  const upcoming = summaries
    .filter(s => s.summary.nextDate && s.summary.monthly > 0)
    .sort((a, b) => a.summary.nextDate.localeCompare(b.summary.nextDate));
  // In ordine di data: la liquidita' copre i versamenti finche' basta.
  let coverage = "";
  if (hasCash && upcoming.length) {
    let remaining = Number(cash);
    const lines = upcoming.map(s => {
      const label = `${money(s.summary.monthly)} il ${fmtDate(s.summary.nextDate)} (${escapeHtml(s.group.title)})`;
      if (remaining + 0.005 >= s.summary.monthly) {
        remaining -= s.summary.monthly;
        return `<div class="kpi-sub">✓ Coperto: ${label}</div>`;
      }
      const gap = s.summary.monthly - Math.max(0, remaining);
      remaining = 0;
      return `<div class="kpi-sub" style="color:var(--accent-amber)">⚠ Da coprire: ${label} — mancano ${money(gap)} sul conto broker</div>`;
    });
    coverage = lines.join("");
  }

  el.innerHTML = `
    <div class="inv-broker-row">
      <div>
        <div class="kpi-title">Liquidità disponibile Trade Republic</div>
        <div class="inv-tile-value">${hasCash ? money(cash) : "Non impostata"}</div>
        <div class="kpi-sub">${holder.broker_cash_updated_at ? `Aggiornata al ${fmtDate(holder.broker_cash_updated_at)} (inserita a mano)` : "Inserisci il valore dall'app Trade Republic"}</div>
      </div>
      <button class="btn btn-ghost" style="padding:4px 10px;font-size:0.7rem" id="inv-broker-cash-edit">Aggiorna</button>
    </div>
    ${coverage}`;
  document.getElementById("inv-broker-cash-edit").addEventListener("click", openBrokerCashModal);
}

function renderPac(group) {
  const positions = groupPositions(group);
  const panel = document.createElement("div");
  panel.className = "inv-pac";
  if (!positions.length) {
    panel.innerHTML = `<div class="m-card-title">${escapeHtml(group.title)}</div><div class="empty-state">Investimento non presente in Supabase.</div>`;
    return { panel, summary: null };
  }

  const { investmentTransactions } = getState();
  const s = pacSummary(positions, investmentTransactions, todayIso());
  const first = positions[0];
  const ticker = first.ticker || "";
  const multi = positions.length > 1;

  const perPosition = multi
    ? `<table class="inv-positions">
        <thead><tr><th>Posizione</th><th>Versato</th><th>Quote</th><th>Valore</th><th>Rendimento</th><th></th></tr></thead>
        <tbody>${s.parts.map(({ inv, stats }) => {
          const profit = stats.currentValue - stats.invested;
          const pct = stats.invested > 0 ? profit / stats.invested : null;
          return `<tr>
            <td><strong>${escapeHtml(group.labels[inv.id] || inv.name)}</strong></td>
            <td data-label="Versato">${money(stats.invested)}</td>
            <td data-label="Quote">${stats.units.toFixed(4)}</td>
            <td data-label="Valore">${money(stats.currentValue)}</td>
            <td data-label="Rendimento" style="color:${profitColor(profit)}">${money(profit)} (${fmtPct(pct)})</td>
            <td style="text-align:right;white-space:nowrap">
              <button class="btn btn-green" style="padding:2px 7px;font-size:0.62rem" data-deposit="${inv.id}">+ Versamento</button>
              <button class="btn btn-ghost" style="padding:2px 7px;font-size:0.62rem" data-edit="${inv.id}">Modifica</button>
            </td>
          </tr>`;
        }).join("")}</tbody>
      </table>`
    : "";

  const singleActions = multi
    ? ""
    : `<button class="btn btn-green" style="padding:4px 9px;font-size:0.68rem" data-deposit="${first.id}">+ Versamento</button>
       <button class="btn btn-ghost" style="padding:4px 9px;font-size:0.68rem" data-edit="${first.id}">Modifica</button>`;

  panel.innerHTML = `
    <div class="inv-pac-header">
      <div>
        <div class="m-card-title">${escapeHtml(group.title)} · ${escapeHtml(group.instrument)}</div>
        <div class="kpi-sub">${escapeHtml(ticker)}${first.provider ? " · " + escapeHtml(first.provider) : ""} · ${money(s.monthly)}/mese${multi ? ` (${positions.map(p => money(p.monthly_contribution || 0) + " " + escapeHtml(group.labels[p.id] || p.name)).join(" + ")})` : ""}</div>
      </div>
      <div class="inv-pac-actions">
        ${ticker ? `<button class="btn btn-green" style="padding:4px 9px;font-size:0.68rem" data-refresh="${group.key}">Aggiorna Prezzo</button>` : ""}
        <button class="btn btn-ghost" style="padding:4px 9px;font-size:0.68rem" data-manual="${group.key}">Prezzo Manuale</button>
        ${singleActions}
      </div>
    </div>
    <div class="inv-tiles">
      ${tile("Versato", money(s.invested))}
      ${tile("Quote", s.units.toFixed(4))}
      ${tile("Prezzo per quota", money(s.price), s.priceUpdatedAt ? `Agg. ${fmtDate(s.priceUpdatedAt)}` : "")}
      ${tile("Valore", money(s.value))}
      ${tile("Rendimento", money(s.profit), fmtPct(s.profitPct), profitColor(s.profit))}
      ${tile("Prossimo versamento", s.nextDate ? fmtDate(s.nextDate) : "-", s.nextDate ? money(s.monthly) : "Giorno PAC non impostato")}
    </div>
    ${perPosition}
    <div style="margin-top:8px">${lineChart({ points: cumulativePoints(group.ids, investmentTransactions), height: 130, refValue: s.value, refLabel: "Valore stimato oggi" })}</div>`;
  return { panel, summary: s };
}

function renderOthers() {
  const rows = getState().investments.filter(inv => !GROUPED_IDS.has(Number(inv.id)));
  const wrap = document.getElementById("inv-others-wrap");
  const container = document.getElementById("inv-others-container");
  container.innerHTML = "";
  wrap.hidden = !rows.length;

  rows.forEach(inv => {
    const stats = investmentStats(inv, getState().investmentTransactions);
    const profit = stats.hasUnits ? stats.currentValue - stats.invested : null;
    const card = document.createElement("div");
    card.className = "m-card";
    card.innerHTML = `
      <div class="m-card-header">
        <span class="m-card-title">${escapeHtml(inv.name)}${inv.provider ? `<div style="font-size:0.65rem;color:var(--text-muted);font-weight:400">${escapeHtml(inv.provider)}</div>` : ""}</span>
        <span class="m-card-amount text-green">${money(stats.currentValue)}</span>
      </div>
      <div style="font-size:0.75rem;color:var(--text-muted)">${stats.hasUnits
        ? `Quote: ${stats.units.toFixed(4)} | Prezzo/quota: ${money(inv.current_value)} | Versato: ${money(stats.invested)}`
        : `Stato: ${escapeHtml(inv.status || "-")}${inv.monthly_contribution ? " | PAC: " + money(inv.monthly_contribution) + "/mese" : ""}`}</div>
      ${profit != null ? `<div class="m-card-details"><span>Rendimento: <strong style="color:${profitColor(profit)}">${money(profit)}</strong></span></div>` : ""}
      <div class="m-card-details" style="flex-wrap:wrap;gap:6px">
        ${inv.ticker ? `<button class="btn btn-green" style="padding:3px 8px;font-size:0.65rem" data-refresh-one="${inv.id}">Aggiorna Prezzo</button>` : ""}
        ${inv.ticker ? `<button class="btn" style="padding:3px 8px;font-size:0.65rem" data-deposit="${inv.id}">+ Versamento</button>` : ""}
        <button class="btn btn-ghost" style="padding:3px 8px;font-size:0.65rem" data-edit="${inv.id}">Modifica</button>
        <button class="btn btn-red" style="padding:3px 8px;font-size:0.65rem" data-delete="${inv.id}">Elimina</button>
      </div>`;
    container.appendChild(card);
  });
}

export function render() {
  const container = document.getElementById("inv-pac-container");
  if (!container) return;
  container.innerHTML = "";
  const summaries = [];
  PAC_GROUPS.forEach(group => {
    const { panel, summary } = renderPac(group);
    container.appendChild(panel);
    if (summary) summaries.push({ group, summary });
  });
  renderBrokerCash(summaries);
  renderOthers();

  const view = document.getElementById("view-investimenti");
  view.querySelectorAll("[data-refresh]").forEach(el => el.addEventListener("click", () => onRefreshGroup(el.dataset.refresh)));
  view.querySelectorAll("[data-manual]").forEach(el => el.addEventListener("click", () => onManualPrice(el.dataset.manual)));
  view.querySelectorAll("[data-refresh-one]").forEach(el => el.addEventListener("click", () => onRefreshOne(el.dataset.refreshOne)));
  view.querySelectorAll("[data-deposit]").forEach(el => el.addEventListener("click", () => onOpenDeposit(el.dataset.deposit)));
  view.querySelectorAll("[data-edit]").forEach(el => el.addEventListener("click", () => onEdit(el.dataset.edit)));
  view.querySelectorAll("[data-delete]").forEach(el => el.addEventListener("click", () => onDelete(el.dataset.delete)));
}

async function savePrice(positions, price) {
  const now = new Date().toISOString();
  await Promise.all(positions.map(inv => updateRow("investments", inv.id, { current_value: price, last_update: now })));
  await loadAll();
  notifyDataChanged();
}

// Le posizioni di uno stesso PAC condividono il ticker: un solo prezzo,
// scritto su tutte (come faceva il vecchio tab Ambra & Bianca).
async function onRefreshGroup(key) {
  const group = PAC_GROUPS.find(g => g.key === key);
  const positions = group ? groupPositions(group) : [];
  const ticker = positions[0]?.ticker;
  if (!ticker) return;
  try {
    const price = await fetchLivePrice(ticker);
    await savePrice(positions, price);
    toast(`Prezzo ${ticker} aggiornato: ${money(price)}`, "success");
  } catch (err) {
    toastError(err);
  }
}

async function onRefreshOne(id) {
  const inv = findInvestment(id);
  if (!inv?.ticker) return;
  try {
    const price = await fetchLivePrice(inv.ticker);
    await savePrice([inv], price);
    toast(`Prezzo aggiornato: ${money(price)}`, "success");
  } catch (err) {
    toastError(err);
  }
}

async function onManualPrice(key) {
  const group = PAC_GROUPS.find(g => g.key === key);
  const positions = group ? groupPositions(group) : [];
  if (!positions.length) return;
  const input = prompt(`Prezzo attuale per quota (${positions[0].ticker || group.instrument}):`, positions[0].current_value || "");
  if (input == null) return;
  const price = Number(String(input).replace(",", "."));
  if (!Number.isFinite(price) || price <= 0) return toast("Prezzo non valido.", "error");
  try {
    await savePrice(positions, price);
    toast("Prezzo aggiornato", "success");
  } catch (err) {
    toastError(err);
  }
}

function openBrokerCashModal() {
  const holder = findInvestment(BROKER_CASH_ID);
  document.getElementById("bc-amount").value = holder?.broker_cash_available ?? "";
  document.getElementById("bc-date").value = todayIso();
  openModal("brokerCashModal");
}

async function onBrokerCashSubmit(event) {
  event.preventDefault();
  const amount = Number(document.getElementById("bc-amount").value);
  const date = document.getElementById("bc-date").value;
  if (!Number.isFinite(amount) || amount < 0 || !date) return toast("Inserisci importo e data validi.", "error");
  try {
    await updateRow("investments", BROKER_CASH_ID, { broker_cash_available: amount, broker_cash_updated_at: date });
    closeModal("brokerCashModal");
    await loadAll();
    notifyDataChanged();
    toast("Liquidità Trade Republic aggiornata", "success");
  } catch (err) {
    toastError(err);
  }
}

function onOpenDeposit(id) {
  const inv = findInvestment(id);
  if (!inv) return;
  activeDepositId = inv.id;
  const group = PAC_GROUPS.find(g => g.ids.includes(Number(inv.id)));
  const label = group ? `${group.title}${group.ids.length > 1 ? " — " + group.labels[inv.id] : ""}` : inv.name;
  document.getElementById("capexDepositTitle").textContent = "Nuovo Versamento — " + label;
  document.getElementById("capex-deposit-form").reset();
  document.getElementById("cxd-amount").value = inv.monthly_contribution || "";
  document.getElementById("cxd-date").value = todayIso();
  openModal("capexDepositModal");
}

async function onDepositSubmit(event) {
  event.preventDefault();
  const inv = findInvestment(activeDepositId);
  if (!inv) return toast("Investimento non trovato.", "error");
  const amount = Number(document.getElementById("cxd-amount").value);
  const date = document.getElementById("cxd-date").value || todayIso();
  const unitsInput = document.getElementById("cxd-units").value;
  if (!Number.isFinite(amount) || amount <= 0) return toast("Inserisci un importo valido.", "error");
  // Le quote reali le da' il broker; se non indicate si stimano col prezzo
  // attuale (comportamento precedente dei due tab).
  let units = unitsInput ? Number(unitsInput) : null;
  if (units == null) {
    const price = Number(inv.current_value || 0);
    if (!price) return toast("Imposta prima un prezzo valido o indica le quote acquistate.", "error");
    units = amount / price;
  }
  if (!Number.isFinite(units) || units <= 0) return toast("Quote non valide.", "error");
  try {
    await insertRow("investment_transactions", { investment_id: inv.id, amount, units, transaction_date: date });
    closeModal("capexDepositModal");
    await loadAll();
    notifyDataChanged();
    toast("Versamento registrato", "success");
  } catch (err) {
    toastError(err);
  }
}

function resetForm() {
  editingId = null;
  document.getElementById("capex-form").reset();
  document.getElementById("cx-value-label").textContent = "Valore Attuale (€)";
}

function onEdit(id) {
  const inv = findInvestment(id);
  if (!inv) return;
  editingId = inv.id;
  const stats = investmentStats(inv, getState().investmentTransactions);
  document.getElementById("cx-name").value = inv.name;
  document.getElementById("cx-provider").value = inv.provider || "";
  document.getElementById("cx-ticker").value = inv.ticker || "";
  document.getElementById("cx-value").value = inv.current_value;
  document.getElementById("cx-contribution").value = inv.monthly_contribution || "";
  document.getElementById("cx-day").value = inv.execution_day || "";
  document.getElementById("cx-status").value = inv.status || "active";
  document.getElementById("cx-value-label").textContent = stats.hasUnits || inv.ticker ? "Prezzo per Quota (€)" : "Valore Attuale (€)";
  openModal("capexModal");
}

async function onDelete(id) {
  if (!(await confirmDialog("Eliminare questo investimento?"))) return;
  try {
    await deleteRow("investments", id);
    await loadAll();
    notifyDataChanged();
    toast("Investimento eliminato");
  } catch (err) {
    toastError(err);
  }
}

async function onSubmit(event) {
  event.preventDefault();
  const contribution = document.getElementById("cx-contribution").value;
  const day = document.getElementById("cx-day").value;
  const payload = {
    name: document.getElementById("cx-name").value.trim(),
    provider: document.getElementById("cx-provider").value.trim() || null,
    ticker: document.getElementById("cx-ticker").value.trim() || null,
    current_value: Number(document.getElementById("cx-value").value) || 0,
    monthly_contribution: contribution ? Number(contribution) : null,
    execution_day: day ? Number(day) : null,
    status: document.getElementById("cx-status").value,
  };
  if (!payload.name) return toast("Inserisci un nome per l'investimento.", "error");
  try {
    // asset_type solo alla creazione: in modifica non si sovrascrive (prima
    // "Modifica" da Capex & PAC lo forzava a "pac" su qualunque riga).
    if (editingId) await updateRow("investments", editingId, payload);
    else await insertRow("investments", { ...payload, asset_type: "pac" });
    closeModal("capexModal");
    resetForm();
    await loadAll();
    notifyDataChanged();
    toast("Investimento salvato", "success");
  } catch (err) {
    toastError(err);
  }
}

export function initInvestimenti() {
  document.getElementById("capex-form").addEventListener("submit", onSubmit);
  document.getElementById("capex-deposit-form").addEventListener("submit", onDepositSubmit);
  document.getElementById("broker-cash-form").addEventListener("submit", onBrokerCashSubmit);
  document.querySelector('[data-open-modal="capexModal"]').addEventListener("click", resetForm);
}
