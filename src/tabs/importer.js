// "Carica movimenti" (richiesta Jo 08/12/2026): incolla o CSV -> anteprima
// modificabile -> registrazione in un solo lotto in cash_movements o
// card_transactions (le stesse tabelle dei form di Cash Flow e Carte, quindi
// tutte le sezioni si aggiornano dal normale loadAll + notifyDataChanged).
// Logica pura in ../lib/importMovements.js.

import { getState, loadAll } from "../lib/store.js";
import { supabase } from "../supabase.js";
import { insertRow, updateRow, logAudit } from "../lib/db.js";
import { money, escapeHtml, todayIso } from "../lib/format.js";
import { openModal } from "../lib/modal.js";
import { toast, toastError } from "../lib/ui.js";
import { notifyDataChanged } from "../lib/bus.js";
import { confirmDialog } from "../lib/confirm.js";
import { bankBalance } from "../lib/finance.js";
import { CARD_CATEGORIES } from "../lib/categories.js";
import {
  TARGETS, UNCATEGORIZED, splitRows, detectColumns, extractRows, buildPreview, markDuplicates,
  recategorize, suggestFlipCardSign, validateRow, toPayload, batchSummary, newBatchId, lastBatch,
  proposeDeadlineMatches, proposeInstallmentUpdates, parseAmount,
} from "../lib/importMovements.js";

const SUBJECTS = ["Famiglia", "Jo", "Eli"];
const COLUMN_FIELDS = [
  ["date", "Data"], ["description", "Descrizione"], ["amount", "Importo (con segno)"],
  ["debit", "Dare / uscite"], ["credit", "Avere / entrate"], ["fees", "Commissioni"],
];

const ui = {
  target: "conto",
  split: null,      // { rows }
  cols: null,       // { header, map, recognized, columns }
  candidates: [],
  preview: [],
  flip: false,
  result: null,     // dopo la registrazione
};

const $ = id => document.getElementById(id);
const itDate = iso => String(iso || "").split("-").reverse().join("/");

function categoryOptions() {
  const s = getState();
  const set = new Set([
    UNCATEGORIZED, ...CARD_CATEGORIES,
    ...(s.cashMovements || []).map(m => m.category),
    ...(s.cardTransactions || []).map(t => t.category),
    ...(s.importRules || []).map(r => r.category),
  ].filter(Boolean));
  return [...set].sort((a, b) => a.localeCompare(b));
}

function renderLastBatch() {
  const last = lastBatch(getState());
  $("imp-last-batch").textContent = last
    ? `Ultimo lotto: ${last.count} righe, ${new Date(last.at).toLocaleString("it-IT", { dateStyle: "short", timeStyle: "short" })}`
    : "Nessun caricamento da annullare";
  $("imp-undo").disabled = !last;
}

// ---------- Lettura ----------

function readInput() {
  ui.target = $("imp-target").value;
  ui.result = null;
  $("imp-result").innerHTML = "";
  ui.split = splitRows($("imp-text").value);
  if (!ui.split.rows.length) {
    toast("Incolla almeno una riga o carica un file.", "error");
    return;
  }
  ui.cols = detectColumns(ui.split.rows);
  rebuild(true);
}

function rebuild(resetFlip) {
  ui.candidates = extractRows(ui.split.rows, ui.cols);
  if (resetFlip) ui.flip = ui.target !== "conto" && suggestFlipCardSign(ui.candidates);
  const preview = buildPreview(ui.candidates, { target: ui.target, rules: getState().importRules || [], flipCardSign: ui.flip });
  ui.preview = markDuplicates(preview, ui.target, getState());
  renderColumns();
  renderPreview();
}

function renderColumns() {
  const { cols } = ui;
  const show = !cols.recognized || ui.candidates.some(c => c.error);
  if (!show) {
    $("imp-columns").innerHTML = `<p class="hint">Colonne riconosciute automaticamente${cols.header ? " dall'intestazione" : ""}. <a href="#" id="imp-show-cols">Cambia colonne</a></p>`;
    $("imp-show-cols").addEventListener("click", e => { e.preventDefault(); renderColumnsForm(); });
    return;
  }
  renderColumnsForm();
}

function renderColumnsForm() {
  const { cols } = ui;
  const opts = sel => `<option value="-1"${sel === -1 ? " selected" : ""}>—</option>` +
    cols.columns.map((c, i) => `<option value="${i}"${sel === i ? " selected" : ""}>${escapeHtml(c)}${cols.header ? "" : ` (es. "${escapeHtml(String(ui.split.rows[0][i] ?? "").slice(0, 24))}")`}</option>`).join("");
  $("imp-columns").innerHTML = `
    <div class="imp-box">
      <strong>Scegli le colonne</strong>${cols.recognized ? "" : ` <span class="text-amber">— formato non riconosciuto automaticamente</span>`}
      <div class="imp-cols-grid">
        ${COLUMN_FIELDS.map(([key, label]) => `<label>${label}<select data-col="${key}">${opts(cols.map[key])}</select></label>`).join("")}
        <label class="imp-check"><input type="checkbox" id="imp-has-header"${cols.header ? " checked" : ""}> La prima riga e' un'intestazione</label>
      </div>
    </div>`;
  $("imp-columns").querySelectorAll("[data-col]").forEach(sel => sel.addEventListener("change", () => {
    ui.cols.map[sel.dataset.col] = Number(sel.value);
    rebuild(false);
    renderColumnsForm();
  }));
  $("imp-has-header").addEventListener("change", e => {
    ui.cols.header = e.target.checked;
    rebuild(false);
    renderColumnsForm();
  });
}

// ---------- Anteprima ----------

function rowHtml(r, i) {
  const conto = ui.target === "conto";
  const uncat = !r.error && (r.category || UNCATEGORIZED) === UNCATEGORIZED;
  const cls = [r.error ? "imp-err" : "", r.dupLevel === "presente" ? "imp-dup" : "", r.dupLevel === "possibile" ? "imp-possible" : "", uncat ? "imp-uncat" : ""].join(" ");
  const badge = r.error ? `<span class="badge" style="background:var(--accent-red)">${escapeHtml(r.error)}</span>`
    : r.dupLevel === "presente" ? `<span class="badge" style="background:var(--text-muted)">gia' presente</span>`
    : r.dupLevel === "possibile" ? `<span class="badge" style="background:var(--accent-blue)">possibile doppione</span>` : "";
  const uncatBadge = uncat ? `<span class="badge" style="background:var(--accent-amber)">da categorizzare</span>` : "";
  const matchLine = r.match ? `<div class="imp-match">${r.dupLevel === "possibile" ? "Stessa data e importo di" : "Gia' registrato come"} #${r.match.id}: "${escapeHtml(r.match.description)}" · ${escapeHtml(r.match.category || "senza categoria")}${r.dupLevel === "possibile" ? " — spunta Registra solo se e' un movimento diverso" : ""}</div>` : "";
  return `
    <tr class="${cls}" data-i="${i}">
      <td data-label="Registra"><input type="checkbox" data-f="include"${r.include ? " checked" : ""}${r.error ? " disabled" : ""}></td>
      <td data-label="Data"><input type="date" data-f="date" value="${escapeHtml(r.date || "")}"></td>
      <td data-label="Descrizione" class="imp-desc"><input type="text" data-f="description" value="${escapeHtml(r.description)}">${badge}${uncatBadge}${matchLine}</td>
      <td data-label="Importo"><input type="number" step="0.01" data-f="amount" value="${r.amount ?? ""}" class="imp-num"></td>
      ${conto
        ? `<td data-label="Tipo"><select data-f="movement_type"><option value="USCITA"${r.movement_type === "USCITA" ? " selected" : ""}>USCITA</option><option value="ENTRATA"${r.movement_type === "ENTRATA" ? " selected" : ""}>ENTRATA</option></select></td>`
        : `<td data-label="Commissioni"><input type="number" step="0.01" data-f="fees" value="${r.fees || 0}" class="imp-num"></td>`}
      <td data-label="Categoria"><input type="text" list="imp-categories" data-f="category" value="${escapeHtml(r.category || "")}"></td>
      ${conto
        ? `<td data-label="Soggetto"><select data-f="subject">${SUBJECTS.map(s => `<option${s === r.subject ? " selected" : ""}>${s}</option>`).join("")}</select></td>`
        : `<td data-label="Escludi dal ciclo"><input type="checkbox" data-f="excluded_from_cycle"${r.excluded_from_cycle ? " checked" : ""}></td>`}
    </tr>`;
}

function summaryHtml() {
  const s = batchSummary(ui.preview, ui.target);
  const label = TARGETS[ui.target].label;
  return `<div class="imp-counts"><span>Nuove: <strong>${s.fresh}</strong></span><span>Gia' presenti: <strong>${s.duplicates}</strong></span><span>Possibili doppioni: <strong>${s.possibleDuplicates}</strong>${s.possibleDuplicates ? ` (spuntati ${s.possibleIncluded})` : ""}</span>${s.errors ? `<span class="text-red">Non lette: <strong>${s.errors}</strong></span>` : ""}</div>` +
    `Da registrare in <strong>${escapeHtml(label)}</strong>: <strong>${s.toRegister}</strong> righe · da categorizzare: ${s.uncategorized} · entrate ${money(s.income)} · uscite ${money(s.expense)}${ui.target === "conto" ? ` · effetto sul saldo ${money(s.balanceDelta)}` : ""}`;
}

function renderPreview() {
  const conto = ui.target === "conto";
  if (!ui.preview.length) { $("imp-preview").innerHTML = ""; return; }
  $("imp-preview").innerHTML = `
    <datalist id="imp-categories">${categoryOptions().map(c => `<option value="${escapeHtml(c)}"></option>`).join("")}</datalist>
    <div class="imp-box">
      <div id="imp-summary" class="imp-summary">${summaryHtml()}</div>
      ${conto ? "" : `<label class="imp-check"><input type="checkbox" id="imp-flip"${ui.flip ? " checked" : ""}> Inverti il segno (l'estratto riporta le spese in negativo)</label>`}
      <div class="imp-table-wrap">
        <table class="imp-table">
          <thead><tr><th>✓</th><th>Data</th><th>Descrizione</th><th>Importo</th><th>${conto ? "Tipo" : "Comm."}</th><th>Categoria</th><th>${conto ? "Soggetto" : "Escl. ciclo"}</th></tr></thead>
          <tbody>${ui.preview.map(rowHtml).join("")}</tbody>
        </table>
      </div>
      <div class="imp-actions">
        ${conto ? `<div class="form-group" style="margin:0"><label>Saldo disponibile reale della banca, con fido (opz.)</label><input type="text" id="imp-real-balance" inputmode="decimal" placeholder="es. 2.812,50"></div>` : `<span></span>`}
        <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end">
          <button type="button" class="btn btn-ghost" id="imp-reapply">Riapplica regole</button>
          <button type="button" class="btn btn-green" id="imp-register">Registra</button>
        </div>
      </div>
    </div>`;

  const tbody = $("imp-preview").querySelector("tbody");
  const onField = e => {
    const el = e.target.closest("[data-f]");
    if (!el) return;
    const tr = el.closest("tr");
    const r = ui.preview[Number(tr.dataset.i)];
    const f = el.dataset.f;
    if (el.type === "checkbox") r[f] = el.checked;
    else if (f === "amount" || f === "fees") r[f] = el.value === "" ? null : Number(el.value);
    else r[f] = el.value;
    if (f === "category") tr.classList.toggle("imp-uncat", !String(r.category || "").trim() || r.category === UNCATEGORIZED);
    $("imp-summary").innerHTML = summaryHtml();
  };
  // Data, importo, tipo e descrizione decidono regola (per tipo) e doppioni:
  // a modifica conclusa ricalcola e ridisegna le righe.
  const KEY_FIELDS = new Set(["date", "amount", "movement_type", "description"]);
  const onKeyChange = e => {
    const el = e.target.closest("[data-f]");
    if (!el || !KEY_FIELDS.has(el.dataset.f)) return;
    const i = Number(el.closest("tr").dataset.i);
    if (el.dataset.f !== "date") ui.preview[i] = recategorize(ui.preview[i], getState().importRules || [], ui.target);
    ui.preview = markDuplicates(ui.preview, ui.target, getState());
    tbody.innerHTML = ui.preview.map(rowHtml).join("");
    $("imp-summary").innerHTML = summaryHtml();
  };
  tbody.addEventListener("change", onField);
  tbody.addEventListener("change", onKeyChange);
  tbody.addEventListener("input", e => { if (e.target.matches("input[type=text], input[type=number]")) onField(e); });
  $("imp-flip")?.addEventListener("change", e => { ui.flip = e.target.checked; rebuild(false); });
  $("imp-reapply").addEventListener("click", () => rebuild(false));
  $("imp-register").addEventListener("click", onRegister);
}

// ---------- Registrazione ----------

async function onRegister() {
  const target = ui.target;
  const rows = ui.preview.filter(r => r.include && !r.error);
  if (!rows.length) return toast("Nessuna riga da registrare.", "error");
  const invalid = rows.map(r => [r, validateRow(r, target)]).filter(([, e]) => e);
  if (invalid.length) {
    const [r, e] = invalid[0];
    return toast(`Riga ${r.line}: ${e}`, "error");
  }
  const realRaw = $("imp-real-balance")?.value.trim() || "";
  const realBalance = realRaw ? parseAmount(realRaw) : null;
  if (realRaw && realBalance === null) return toast("Saldo reale non valido.", "error");

  const s = batchSummary(ui.preview, target);
  if (!(await confirmDialog(`Registrare ${rows.length} movimenti in ${TARGETS[target].label}? Entrate ${money(s.income)}, uscite ${money(s.expense)}.`, { title: "Carica movimenti" }))) return;

  const table = TARGETS[target].table;
  const batch = newBatchId();
  const noteDate = itDate(todayIso());
  const created_by = (await supabase.auth.getUser()).data?.user?.id ?? null;
  const payloads = rows.map(r => ({ ...toPayload(r, target, batch, noteDate), created_by }));
  const balanceBefore = bankBalance(getState().cashMovements);

  try {
    // Un solo INSERT multi-riga = una sola transazione: se una riga e'
    // rifiutata non viene salvato nulla.
    const { data, error } = await supabase.from(table).insert(payloads).select("id");
    if (error) throw error;
    await logAudit("import", table, batch, {
      batch, target, rows: data.length, ids: data.map(d => d.id),
      duplicates_skipped: s.duplicates, possible_duplicates: s.possibleDuplicates, possible_duplicates_registered: s.possibleIncluded, uncategorized: s.uncategorized, income: s.income, expense: s.expense,
    });
    await loadAll();
    notifyDataChanged();
    const balanceAfter = bankBalance(getState().cashMovements);
    ui.result = {
      batch, target, summary: s, registered: rows, balanceBefore, balanceAfter, realBalance,
      deadlines: proposeDeadlineMatches(rows, getState().deadlines, target),
      installments: proposeInstallmentUpdates(rows, getState().fixedExpenses, target, noteDate, batch),
    };
    ui.preview = [];
    renderPreview();
    renderResult();
    renderLastBatch();
    toast(`${data.length} movimenti registrati (lotto ${batch})`, "success");
  } catch (err) {
    toastError(err);
  }
}

function renderResult() {
  const r = ui.result;
  if (!r) { $("imp-result").innerHTML = ""; return; }
  const diff = r.realBalance != null ? Math.round((r.realBalance - r.balanceAfter) * 100) / 100 : null;
  $("imp-result").innerHTML = `
    <div class="imp-box imp-done">
      <strong>✓ Lotto ${escapeHtml(r.batch)} registrato in ${escapeHtml(TARGETS[r.target].label)}</strong>
      <div>Righe registrate: <strong>${r.registered.length}</strong> · gia' presenti saltate: ${r.summary.duplicates} · possibili doppioni: ${r.summary.possibleDuplicates} (registrati ${r.summary.possibleIncluded}) · da categorizzare: ${r.summary.uncategorized} · entrate ${money(r.summary.income)} · uscite ${money(r.summary.expense)}</div>
      ${r.target === "conto" ? `<div>Saldo calcolato: ${money(r.balanceBefore)} → <strong>${money(r.balanceAfter)}</strong> (${money(r.balanceAfter - r.balanceBefore)})</div>` : `<div class="hint">I movimenti carta non cambiano il saldo del conto finche' non arriva la liquidazione.</div>`}
      ${diff == null ? "" : diff === 0
        ? `<div class="text-green">Quadratura: il saldo calcolato coincide con quello della banca.</div>`
        : `<div class="text-amber">Quadratura: saldo banca ${money(r.realBalance)}, differenza <strong>${money(diff)}</strong>. Nessuna rettifica automatica: controlla prima se manca un movimento.</div>
           <button type="button" class="btn btn-sm btn-amber" id="imp-adjust">Registra rettifica di allineamento di ${money(diff)}</button>`}
    </div>
    ${proposalsHtml(r)}`;
  $("imp-adjust")?.addEventListener("click", () => onAdjust(diff));
  $("imp-apply")?.addEventListener("click", onApplyFollowups);
}

function proposalsHtml(r) {
  if (!r.deadlines.length && !r.installments.length) return "";
  return `
    <div class="imp-box">
      <strong>Da confermare</strong> <span class="hint">(nessun cambio senza il tuo ok)</span>
      ${r.deadlines.map((p, i) => `
        <label class="imp-check"><input type="checkbox" data-dl="${i}" checked>
          Scadenza <strong>${escapeHtml(p.title)}</strong> (${itDate(p.dueDate)}, ${money(p.amount)}) → <strong>Completato</strong>${p.after.gia_in_liquidazione_carta && !p.before.gia_in_liquidazione_carta ? " e <strong>gia' in liquidazione carta</strong>" : ""}
          <span class="hint">— pagata con "${escapeHtml(p.movement.description)}" del ${itDate(p.movement.date)}</span></label>`).join("")}
      ${r.installments.map((p, i) => `
        <label class="imp-check"><input type="checkbox" data-fx="${i}" checked>
          Spesa fissa a rate <strong>${escapeHtml(p.description)}</strong> (${money(p.amount)}): annota rata pagata il ${itDate(p.movement.date)}</label>`).join("")}
      <button type="button" class="btn btn-sm btn-green" id="imp-apply" style="margin-top:6px">Applica selezionate</button>
    </div>`;
}

async function onApplyFollowups() {
  const r = ui.result;
  const dls = [...document.querySelectorAll("[data-dl]:checked")].map(el => r.deadlines[Number(el.dataset.dl)]);
  const fxs = [...document.querySelectorAll("[data-fx]:checked")].map(el => r.installments[Number(el.dataset.fx)]);
  if (!dls.length && !fxs.length) return toast("Nessuna proposta selezionata.");
  try {
    for (const p of dls) {
      // prima il "prima" in audit_log: e' quello che l'annullamento ripristina
      await logAudit("import_followup", "deadlines", p.deadlineId, { batch: r.batch, table: "deadlines", record_id: p.deadlineId, before: p.before, after: p.after });
      await updateRow("deadlines", p.deadlineId, p.after);
    }
    for (const p of fxs) {
      const f = getState().fixedExpenses.find(x => x.id === p.fixedId);
      await logAudit("import_followup", "fixed_expenses", p.fixedId, { batch: r.batch, table: "fixed_expenses", record_id: p.fixedId, appended: p.appended });
      await updateRow("fixed_expenses", p.fixedId, { notes: `${f?.notes || ""}${p.appended}` });
    }
    r.deadlines = r.deadlines.filter(p => !dls.includes(p));
    r.installments = r.installments.filter(p => !fxs.includes(p));
    await loadAll();
    notifyDataChanged();
    renderResult();
    toast(`Aggiornate ${dls.length} scadenze e ${fxs.length} spese fisse`, "success");
  } catch (err) {
    toastError(err);
  }
}

async function onAdjust(diff) {
  const r = ui.result;
  if (!(await confirmDialog(`Registrare una "Rettifica di allineamento" di ${money(diff)} nel conto? Resta esclusa dai totali dello Storico C/C e si annulla insieme al lotto.`, { title: "Rettifica" }))) return;
  try {
    const today = todayIso();
    await insertRow("cash_movements", {
      movement_date: today,
      description: `Rettifica di allineamento al saldo disponibile reale del ${itDate(today)}`,
      subject: "Famiglia",
      movement_type: diff > 0 ? "ENTRATA" : "USCITA",
      category: "Rettifica di allineamento",
      amount: Math.abs(diff),
      account: null,
      status: "Registrato",
      notes: `Saldo banca ${money(r.realBalance)} vs app ${money(r.balanceAfter)} dopo il lotto ${r.batch}. Da stornare se emerge il movimento mancante.`,
      import_batch: r.batch,
    });
    await loadAll();
    notifyDataChanged();
    r.balanceAfter = bankBalance(getState().cashMovements);
    renderResult();
    toast("Rettifica registrata", "success");
  } catch (err) {
    toastError(err);
  }
}

// ---------- Annullamento ----------

async function onUndo() {
  const last = lastBatch(getState());
  if (!last) return;
  if (!(await confirmDialog(`Annullare l'ultimo caricamento (${last.count} righe del lotto ${last.batch})? Verranno cancellate solo le righe di quel lotto e ripristinate le scadenze/spese fisse confermate dopo.`, { title: "Annulla caricamento" }))) return;
  try {
    const { data, error } = await supabase.rpc("undo_import_batch", { p_batch: last.batch });
    if (error) throw error;
    await loadAll();
    notifyDataChanged();
    if (ui.result?.batch === last.batch) { ui.result = null; renderResult(); }
    renderLastBatch();
    toast(`Lotto annullato: ${data.cash_movements + data.card_transactions} righe rimosse, ${data.followups_reverted} conferme ripristinate`, "success");
  } catch (err) {
    toastError(err);
  }
}

// ---------- Regole ----------

const typeOptions = sel => [["", "entrambi"], ["USCITA", "solo uscite"], ["ENTRATA", "solo entrate"]]
  .map(([v, l]) => `<option value="${v}"${(sel || "") === v ? " selected" : ""}>${l}</option>`).join("");

function renderRules() {
  const rules = [...(getState().importRules || [])].sort((a, b) =>
    a.applies_to.localeCompare(b.applies_to) || Number(a.priority) - Number(b.priority) || a.keyword.localeCompare(b.keyword));
  $("imp-rules").innerHTML = `
    <p class="hint">Se la descrizione contiene la parola chiave, la riga prende categoria, soggetto ed "escluso dal ciclo" della regola. "Tipo" limita la regola alle uscite o alle entrate (per le carte: uscita = spesa, entrata = storno). Vince la priorita' piu' bassa, poi la parola piu' lunga. "Comm. inclusa" = commissione gia' dentro l'addebito (es. mutuo e prestito +2,50), usata solo per riconoscere la rata nelle scadenze.</p>
    <div class="imp-table-wrap">
      <table class="imp-table imp-rules-table">
        <thead><tr><th>Parola chiave</th><th>Ambito</th><th>Tipo</th><th>Categoria</th><th>Soggetto</th><th>Escl. ciclo</th><th>Comm. inclusa</th><th>Priorita'</th><th>Attiva</th></tr></thead>
        <tbody>
          <tr class="imp-new-rule">
            <td><input type="text" data-new="keyword" placeholder="es. NETFLIX"></td>
            <td><select data-new="applies_to"><option value="carte">carte</option><option value="conto">conto</option><option value="tutti">tutti</option></select></td>
            <td><select data-new="movement_type">${typeOptions(null)}</select></td>
            <td><input type="text" list="imp-categories-rules" data-new="category" placeholder="Categoria"></td>
            <td><select data-new="subject"><option value="">—</option>${SUBJECTS.map(s => `<option>${s}</option>`).join("")}</select></td>
            <td><input type="checkbox" data-new="excluded_from_cycle"></td>
            <td><input type="number" step="0.01" data-new="fee_included" class="imp-num"></td>
            <td><input type="number" data-new="priority" value="50" class="imp-num"></td>
            <td><button type="button" class="btn btn-sm btn-green" id="imp-add-rule">Aggiungi</button></td>
          </tr>
          ${rules.map(r => `
            <tr data-rule="${r.id}"${r.active ? "" : ` class="imp-off"`}>
              <td><input type="text" data-r="keyword" value="${escapeHtml(r.keyword)}"></td>
              <td><select data-r="applies_to">${["carte", "conto", "tutti"].map(a => `<option${a === r.applies_to ? " selected" : ""}>${a}</option>`).join("")}</select></td>
              <td><select data-r="movement_type">${typeOptions(r.movement_type)}</select></td>
              <td><input type="text" list="imp-categories-rules" data-r="category" value="${escapeHtml(r.category)}"></td>
              <td><select data-r="subject"><option value="">—</option>${SUBJECTS.map(s => `<option${s === r.subject ? " selected" : ""}>${s}</option>`).join("")}</select></td>
              <td><input type="checkbox" data-r="excluded_from_cycle"${r.excluded_from_cycle ? " checked" : ""}></td>
              <td><input type="number" step="0.01" data-r="fee_included" value="${r.fee_included ?? ""}" class="imp-num"></td>
              <td><input type="number" data-r="priority" value="${r.priority}" class="imp-num"></td>
              <td><input type="checkbox" data-r="active"${r.active ? " checked" : ""}></td>
            </tr>`).join("")}
        </tbody>
      </table>
    </div>
    <datalist id="imp-categories-rules">${categoryOptions().map(c => `<option value="${escapeHtml(c)}"></option>`).join("")}</datalist>`;

  const valueOf = el => el.type === "checkbox" ? el.checked
    : el.dataset.r === "fee_included" || el.dataset.new === "fee_included" ? (el.value === "" ? null : Number(el.value))
    : el.dataset.r === "priority" || el.dataset.new === "priority" ? Number(el.value || 100)
    : ["subject", "movement_type"].includes(el.dataset.r || el.dataset.new) ? (el.value || null)
    : el.value.trim();

  $("imp-rules").querySelector("tbody").addEventListener("change", async e => {
    const el = e.target.closest("[data-r]");
    if (!el) return;
    const id = Number(el.closest("tr").dataset.rule);
    const value = valueOf(el);
    if ((el.dataset.r === "keyword" || el.dataset.r === "category") && !value) return toast("Parola chiave e categoria non possono essere vuote.", "error");
    try {
      const saved = await updateRow("import_rules", id, { [el.dataset.r]: value });
      const rules = getState().importRules;
      rules[rules.findIndex(r => r.id === id)] = saved;
      el.closest("tr").classList.toggle("imp-off", !saved.active);
      toast("Regola salvata", "success");
    } catch (err) {
      toastError(err);
    }
  });
  $("imp-add-rule").addEventListener("click", async () => {
    const row = Object.fromEntries([...document.querySelectorAll("[data-new]")].map(el => [el.dataset.new, valueOf(el)]));
    if (!row.keyword || !row.category) return toast("Parola chiave e categoria sono obbligatorie.", "error");
    try {
      const saved = await insertRow("import_rules", { ...row, keyword: row.keyword.toUpperCase(), active: true });
      getState().importRules.push(saved);
      renderRules();
      toast("Regola aggiunta", "success");
    } catch (err) {
      toastError(err);
    }
  });
}

// ---------- Init ----------

export function openImporter(target = "conto") {
  $("imp-target").value = target;
  ui.target = target;
  renderLastBatch();
  renderRules();
  openModal("importModal");
}

export function initImporter() {
  document.querySelectorAll("[data-import-target]").forEach(btn =>
    btn.addEventListener("click", () => openImporter(btn.dataset.importTarget)));
  $("imp-parse").addEventListener("click", readInput);
  $("imp-clear").addEventListener("click", () => {
    $("imp-text").value = "";
    $("imp-file").value = "";
    ui.preview = [];
    ui.result = null;
    $("imp-columns").innerHTML = "";
    renderPreview();
    renderResult();
  });
  $("imp-target").addEventListener("change", () => {
    ui.target = $("imp-target").value;
    if (ui.split?.rows.length) rebuild(true);
  });
  $("imp-file").addEventListener("change", async e => {
    const file = e.target.files[0];
    if (!file) return;
    $("imp-text").value = await file.text();
    readInput();
  });
  $("imp-undo").addEventListener("click", onUndo);
}
