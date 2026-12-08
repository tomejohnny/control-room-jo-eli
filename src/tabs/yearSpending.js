// Sezione "Spese dell'anno" di Dove Va il Denaro (richiesta Jo 08/12/2026).
// Calcolo in ../lib/yearSpending.js; qui solo la resa e la modifica del
// raggruppamento categoria -> voce -> gruppo (tabella
// expense_category_groups), cosi' Jo sposta una categoria senza codice.

import { getState } from "../lib/store.js";
import { insertRow, updateRow } from "../lib/db.js";
import { money, escapeHtml } from "../lib/format.js";
import { toast, toastError } from "../lib/ui.js";
import { yearSpending, SPENDING_GROUPS } from "../lib/yearSpending.js";

const SECTION_ID = "year-spending-section";
const GROUP_LETTER = { "Impegni fissi": "A", "Vita quotidiana": "B", "Scelte discrezionali": "C", "Senza etichetta": "D" };

let editing = false;

const pctText = p => `${p.toFixed(1).replace(".", ",")}%`;

function monthLabel(key, style = "long") {
  const [y, m] = key.split("-").map(Number);
  const s = new Date(y, m - 1, 1).toLocaleDateString("it-IT", { month: style });
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function itDate(iso) {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

function closedRangeLabel(r) {
  if (!r.closedMonths) return "";
  const last = r.monthly.filter(m => !m.partial).pop();
  return r.closedMonths === 1 ? monthLabel(last.month, "short") : `${monthLabel(r.monthly[0].month, "short").toLowerCase()}–${monthLabel(last.month, "short").toLowerCase()}`;
}

function kpis(r) {
  const range = closedRangeLabel(r);
  return `
    <div class="grid-kpi" style="margin-bottom:16px">
      <div class="kpi-card">
        <div class="kpi-title">Spese ${r.year}</div>
        <div class="kpi-value">${money(r.totalSpend)}</div>
        <div class="kpi-sub">Conto ${money(r.accountSpend)} + carte ${money(r.cardSpend)}</div>
      </div>
      <div class="kpi-card green">
        <div class="kpi-title">Entrate ${r.year}</div>
        <div class="kpi-value text-green">${money(r.totalIncome)}</div>
        <div class="kpi-sub">${r.incomeSources.map(s => `${escapeHtml(s.label)} ${money(s.amount)}`).join(" · ")}</div>
      </div>
      <div class="kpi-card ${r.balance < 0 ? "red" : "green"}">
        <div class="kpi-title">Entrate − spese</div>
        <div class="kpi-value ${r.balance < 0 ? "text-red" : "text-green"}">${money(r.balance)}</div>
        <div class="kpi-sub">Investito su Trade Republic ${money(r.excluded.investments)} (non contato)</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-title">Media mensile${range ? ` ${escapeHtml(range)}` : ""}</div>
        <div class="kpi-value">${r.closedMonths ? money(r.avgSpend) : "-"}</div>
        <div class="kpi-sub">${r.closedMonths ? `Entrate ${money(r.avgIncome)}/mese · mese in corso escluso (incompleto)` : "Nessun mese chiuso"}</div>
      </div>
    </div>`;
}

function ranking(r) {
  const range = closedRangeLabel(r);
  return `
    <table class="ys-table">
      <thead><tr><th>Voce</th><th class="num">Totale</th><th class="num">% spese</th><th class="num">Media/mese${range ? ` (${escapeHtml(range)})` : ""}</th></tr></thead>
      <tbody>
        ${r.groups.map(g => `
          <tr class="ys-group-row">
            <td>${GROUP_LETTER[g.gruppo]}. ${escapeHtml(g.gruppo)}</td>
            <td class="num" data-label="Totale">${money(g.amount)}</td>
            <td class="num" data-label="%">${pctText(g.pct)}</td>
            <td class="num" data-label="Media/mese">${money(g.monthlyAvg)}</td>
          </tr>
          ${g.rows.length ? g.rows.map(v => `
            <tr>
              <td class="ys-voce">
                <span>${escapeHtml(v.voce)}</span>
                <span class="ys-bar"><span style="width:${Math.max(0, Math.min(100, v.pct)).toFixed(2)}%"></span></span>
              </td>
              <td class="num" data-label="Totale">${money(v.amount)}</td>
              <td class="num" data-label="%">${pctText(v.pct)}</td>
              <td class="num" data-label="Media/mese">${money(v.monthlyAvg)}</td>
            </tr>`).join("") : `<tr><td colspan="4" class="hint">Nessuna spesa in questo gruppo.</td></tr>`}
        `).join("")}
        <tr class="ys-total-row">
          <td>Totale spese</td>
          <td class="num" data-label="Totale">${money(r.totalSpend)}</td>
          <td class="num" data-label="%">100,0%</td>
          <td class="num" data-label="Media/mese">${r.closedMonths ? money(r.avgSpend) : "-"}</td>
        </tr>
      </tbody>
    </table>`;
}

function monthlyTable(r) {
  const range = closedRangeLabel(r);
  const sum = key => r.monthly.reduce((s, m) => s + m[key], 0);
  return `
    <table class="ys-table">
      <thead><tr><th>Mese</th><th class="num">Spese</th><th class="num">di cui conto</th><th class="num">di cui carte</th><th class="num">Entrate</th><th class="num">Differenza</th></tr></thead>
      <tbody>
        ${r.monthly.map(m => `
          <tr${m.partial ? ` class="ys-partial"` : ""}>
            <td>${escapeHtml(monthLabel(m.month))}${m.partial ? ` <span class="hint">(in corso, fino al ${escapeHtml(itDate(r.to).slice(0, 5))})</span>` : ""}</td>
            <td class="num" data-label="Spese">${money(m.spend)}</td>
            <td class="num" data-label="Conto">${money(m.account)}</td>
            <td class="num" data-label="Carte">${money(m.cards)}</td>
            <td class="num" data-label="Entrate">${money(m.income)}</td>
            <td class="num ${m.diff < 0 ? "text-red" : "text-green"}" data-label="Differenza">${money(m.diff)}</td>
          </tr>`).join("")}
        <tr class="ys-total-row">
          <td>Totale ${r.year}</td>
          <td class="num" data-label="Spese">${money(r.totalSpend)}</td>
          <td class="num" data-label="Conto">${money(sum("account"))}</td>
          <td class="num" data-label="Carte">${money(sum("cards"))}</td>
          <td class="num" data-label="Entrate">${money(r.totalIncome)}</td>
          <td class="num ${r.balance < 0 ? "text-red" : "text-green"}" data-label="Differenza">${money(r.balance)}</td>
        </tr>
        ${r.closedMonths ? `
        <tr class="ys-avg-row">
          <td>Media ${escapeHtml(range)}</td>
          <td class="num" data-label="Spese">${money(r.avgSpend)}</td>
          <td class="num" data-label="Conto"></td>
          <td class="num" data-label="Carte"></td>
          <td class="num" data-label="Entrate">${money(r.avgIncome)}</td>
          <td class="num ${r.avgIncome - r.avgSpend < 0 ? "text-red" : "text-green"}" data-label="Differenza">${money(r.avgIncome - r.avgSpend)}</td>
        </tr>` : ""}
      </tbody>
    </table>`;
}

function categoryTable(r) {
  const voci = [...new Set([...(getState().expenseCategoryGroups || []).map(g => g.voce), ...r.categories.map(c => c.voce)])].sort((a, b) => a.localeCompare(b));
  const cell = c => editing
    ? `<td data-label="Voce"><input class="ys-edit" list="ys-voci" data-category="${escapeHtml(c.category)}" data-field="voce" value="${escapeHtml(c.voce)}"></td>
       <td data-label="Gruppo"><select class="ys-edit" data-category="${escapeHtml(c.category)}" data-field="gruppo">
         ${SPENDING_GROUPS.map(g => `<option value="${escapeHtml(g)}"${g === c.gruppo ? " selected" : ""}>${GROUP_LETTER[g]}. ${escapeHtml(g)}</option>`).join("")}
       </select></td>`
    : `<td data-label="Voce">${escapeHtml(c.voce)}${c.mapped ? "" : ` <span class="text-amber" title="Categoria non presente nel raggruppamento">⚠</span>`}</td>
       <td data-label="Gruppo">${GROUP_LETTER[c.gruppo]}. ${escapeHtml(c.gruppo)}</td>`;
  return `
    ${editing ? `<datalist id="ys-voci">${voci.map(v => `<option value="${escapeHtml(v)}"></option>`).join("")}</datalist>` : ""}
    <table class="ys-table">
      <thead><tr><th>Categoria originale</th><th>Voce</th><th>Gruppo</th><th class="num">Conto</th><th class="num">Carte</th><th class="num">Totale</th></tr></thead>
      <tbody>
        ${r.categories.map(c => `
          <tr>
            <td>${escapeHtml(c.category || "(senza categoria)")}</td>
            ${cell(c)}
            <td class="num" data-label="Conto">${c.account ? money(c.account) : "-"}</td>
            <td class="num" data-label="Carte">${c.cards ? money(c.cards) : "-"}</td>
            <td class="num" data-label="Totale"><strong>${money(c.amount)}</strong></td>
          </tr>`).join("")}
      </tbody>
    </table>`;
}

function methodNote(r) {
  const x = r.excluded;
  const parts = [
    x.cardLiquidations ? `liquidazioni delle carte pagate dal conto ${money(x.cardLiquidations)} (la spesa vera e' gia' nelle righe carte)` : "",
    x.cardCashToAccount ? `contante prelevato con la carta e versato in conto ${money(x.cardCashToAccount)} (della carta resta solo la commissione del prelievo)` : "",
    x.adjustments ? `rettifiche di allineamento al saldo ${money(x.adjustments)}` : "",
    x.otherAccount ? `altri movimenti del conto segnati come esclusi ${money(x.otherAccount)}` : "",
    "il saldo iniziale del 01/09 (e' un riporto, non un movimento)",
  ].filter(Boolean);
  return `
    <div class="ys-note">
      <p><strong>Periodo:</strong> dal 01/01 al ${escapeHtml(itDate(r.to))}, conto e carte. Il conto e' letto come lo Storico C/C: estratto conto fino al 03/09, poi i movimenti del Cash Flow.</p>
      <p><strong>Spese</strong> = uscite del conto + tutti gli acquisti con le carte di Jo ed Eli per data di acquisto, commissioni comprese. Sono incluse anche le righe carte escluse dal ciclo (${money(x.cardOutOfCycleCounted)}: rate Klarna, abbonamenti, spese poi rimborsate), perche' sono comunque soldi usciti${x.cardCashAmount ? `; fa eccezione il prelievo di contante con la carta versato in conto (${money(x.cardCashAmount)}), di cui si conta solo la commissione` : ""}.</p>
      <p><strong>Non contate, per non contarle due volte:</strong> ${parts.join("; ")}.</p>
      <p><strong>A parte:</strong> trasferimenti a Investimenti (Trade Republic) ${money(x.investments)}: sono risparmio, non spesa.${x.nettedIncome ? ` Interessi/commissioni accreditati sul conto (${money(x.nettedIncome)}) sono sottratti alle commissioni invece di contare come entrata.` : ""}</p>
      <p><strong>Entrate</strong> = accrediti sul conto non esclusi. <strong>Media mensile</strong> = mesi chiusi; il mese in corso e' escluso perche' incompleto.</p>
      <p><strong>Raggruppamento:</strong> ogni categoria originale appartiene a una voce e a un gruppo (A Impegni fissi, B Vita quotidiana, C Scelte discrezionali, D Senza etichetta). Si cambia con "Modifica raggruppamento" nel dettaglio qui sopra. Una categoria nuova, non ancora raggruppata, finisce in "Non classificato" e viene segnalata.</p>
    </div>`;
}

function sectionHtml() {
  const r = yearSpending(getState(), new Date());
  return `
    <h3 style="font-size:0.85rem;margin:26px 0 10px;color:var(--text-muted)">6. Spese dell'anno ${r.year}</h3>
    <p class="hint">Tutte le uscite reali della famiglia, conto e carte, dal 1° gennaio a oggi. Calcolate in tempo reale dalle stesse tabelle dello Storico C/C e delle Carte.</p>
    ${kpis(r)}
    ${r.unmapped.length ? `<div class="analysis-warning">⚠ Categorie non ancora raggruppate (contate in "Non classificato"): ${r.unmapped.map(c => `<strong>${escapeHtml(c || "(senza categoria)")}</strong>`).join(", ")}. Assegnale con "Modifica raggruppamento" nel dettaglio per categoria.</div>` : ""}

    <h4 class="analysis-subtitle">Classifica per voce</h4>
    ${ranking(r)}

    <h4 class="analysis-subtitle">Mese per mese</h4>
    ${monthlyTable(r)}

    <div class="ys-detail-header">
      <h4 class="analysis-subtitle">Dettaglio per categoria originale</h4>
      <button class="btn btn-sm ${editing ? "btn-green" : "btn-ghost"}" data-ys-action="toggle-edit">${editing ? "✓ Fatto" : "✎ Modifica raggruppamento"}</button>
    </div>
    ${editing ? `<p class="hint">Cambia voce o gruppo di una categoria: si salva subito e vale per conto e carte. Per creare una voce nuova basta scriverla.</p>` : ""}
    ${categoryTable(r)}

    <h4 class="analysis-subtitle">Metodo ed esclusioni</h4>
    ${methodNote(r)}`;
}

export function renderYearSpendingSection() {
  const el = document.getElementById(SECTION_ID);
  if (!el) return;
  el.innerHTML = sectionHtml();
  if (el.dataset.bound) return;
  el.dataset.bound = "1";

  el.addEventListener("click", e => {
    if (!e.target.closest("[data-ys-action='toggle-edit']")) return;
    editing = !editing;
    renderYearSpendingSection();
  });

  el.addEventListener("change", async e => {
    const input = e.target.closest(".ys-edit");
    if (!input) return;
    const category = input.dataset.category;
    const state = getState();
    const groups = state.expenseCategoryGroups || (state.expenseCategoryGroups = []);
    const existing = groups.find(g => g.category === category);
    const row = el.querySelectorAll(`.ys-edit[data-category="${CSS.escape(category)}"]`);
    const values = Object.fromEntries([...row].map(i => [i.dataset.field, i.value.trim()]));
    if (!values.voce) {
      toast("La voce non puo' essere vuota", "error");
      input.value = existing?.voce || "";
      return;
    }
    try {
      const saved = existing
        ? await updateRow("expense_category_groups", existing.id, { voce: values.voce, gruppo: values.gruppo })
        : await insertRow("expense_category_groups", { category, voce: values.voce, gruppo: values.gruppo });
      const i = groups.findIndex(g => g.category === category);
      if (i >= 0) groups[i] = saved; else groups.push(saved);
      toast(`"${category}" → ${saved.voce} (${saved.gruppo})`, "success");
      renderYearSpendingSection();
    } catch (err) {
      toastError(err);
    }
  });
}

export function yearSpendingPlaceholder() {
  return `<div id="${SECTION_ID}"></div>`;
}
