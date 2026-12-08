// "Carica movimenti" (richiesta Jo 08/12/2026): logica pura, senza DOM ne'
// Supabase, cosi' e' testabile in node. La UI e' in ../tabs/importer.js.
//
// Destinazioni (mai bank_transactions, archivio fino al 03/09):
//  - "conto"  -> cash_movements (segno dell'importo = ENTRATA/USCITA)
//  - "Jo"/"Eli" -> card_transactions della persona (importo positivo = spesa)

import { isDeadlinePending } from "./deadline-status.js";

export const TARGETS = {
  conto: { table: "cash_movements", label: "Conto corrente" },
  Jo: { table: "card_transactions", label: "Carta Jo" },
  Eli: { table: "card_transactions", label: "Carta Eli" },
};
export const UNCATEGORIZED = "Da categorizzare";

const round2 = n => Math.round(Number(n) * 100) / 100;
const cents = n => Math.round(Number(n || 0) * 100);

// ---------- Parsing ----------

// Importi all'italiana e non: "1.234,56", "-1.234,56", "1234.56", "€ 12,30",
// "12,30-", "(12,30)", "+500". Ritorna un numero con 2 decimali o null.
export function parseAmount(value) {
  let s = String(value ?? "").trim();
  if (!s) return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1); }
  s = s.replace(/€|eur(o)?/gi, "").replace(/\s/g, "");
  if (s.endsWith("-")) { negative = true; s = s.slice(0, -1); }
  if (s.startsWith("-")) { negative = !negative; s = s.slice(1); }
  else if (s.startsWith("+")) s = s.slice(1);
  if (!/^[\d.,]+$/.test(s) || !/\d/.test(s)) return null;
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  if (lastComma >= 0 && lastDot >= 0) {
    // il separatore che compare per ultimo e' quello dei decimali
    s = lastComma > lastDot ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else if (lastComma >= 0) {
    if ((s.match(/,/g) || []).length > 1) return null;
    s = s.replace(",", ".");
  } else if (lastDot >= 0) {
    // "1.234" o "1.234.567" = migliaia; "12.30" = decimali
    if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, "");
    else if ((s.match(/\./g) || []).length > 1) return null;
  }
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return round2(negative ? -n : n);
}

// Date gg/mm/aaaa (anche gg-mm-aaaa, gg.mm.aaaa, gg/mm/aa) o aaaa-mm-gg.
export function parseDate(value) {
  const s = String(value ?? "").trim();
  let y, m, d;
  let match = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (match) [, y, m, d] = match;
  else {
    match = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/);
    if (!match) return null;
    [, d, m, y] = match;
    if (y.length === 2) y = `20${y}`;
  }
  const yi = Number(y), mi = Number(m), di = Number(d);
  const date = new Date(Date.UTC(yi, mi - 1, di));
  if (date.getUTCFullYear() !== yi || date.getUTCMonth() !== mi - 1 || date.getUTCDate() !== di) return null;
  return `${yi}-${String(mi).padStart(2, "0")}-${String(di).padStart(2, "0")}`;
}

function detectDelimiter(lines) {
  const sample = lines.slice(0, 10).join("\n");
  if (sample.includes("\t")) return "\t";
  if (sample.includes(";")) return ";";
  return ",";
}

function splitLine(line, delimiter) {
  const cells = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') { cur += '"'; i++; }
      else quoted = !quoted;
    } else if (ch === delimiter && !quoted) {
      cells.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

// Con la virgola come separatore un importo italiano non tra virgolette
// ("12,50") viene spezzato in due celle: le ricucio quando una cella di sole
// cifre e' seguita da una di esattamente 2 cifre.
function rejoinCommaAmounts(cells) {
  const out = [];
  for (let i = 0; i < cells.length; i++) {
    if (/^[-+]?[\d.]+$/.test(cells[i]) && /^\d{2}-?$/.test(cells[i + 1] ?? "") && i + 1 === cells.length - 1) {
      out.push(`${cells[i]},${cells[i + 1]}`);
      i++;
    } else out.push(cells[i]);
  }
  return out;
}

export function splitRows(text) {
  const lines = String(text || "").split(/\r?\n/).map(l => l.replace(/ /g, " ")).filter(l => l.trim());
  if (!lines.length) return { delimiter: ",", rows: [] };
  const delimiter = detectDelimiter(lines);
  const rows = lines.map(l => {
    const cells = splitLine(l, delimiter);
    return delimiter === "," ? rejoinCommaAmounts(cells) : cells;
  });
  return { delimiter, rows };
}

const HEADER_HINTS = {
  date: /^(data( (operazione|contabile|acquisto|movimento))?|date|giorno)$/i,
  valueDate: /^data (valuta|disponibile)$/i,
  description: /(descri|causale|operazione|esercente|dettagli|beneficiario|movimento)/i,
  amount: /^(importo|amount|importo (eur|euro|€)|totale)$/i,
  debit: /^(dare|uscite|addebiti|addebito|importo dare)$/i,
  credit: /^(avere|entrate|accrediti|accredito|importo avere)$/i,
  fees: /^(commissioni|commissione|fees|spese)$/i,
};

// Colonne: se la prima riga e' un'intestazione riconoscibile la uso; se no
// le deduco dai dati (prima cella-data, ultima cella-importo, il resto e'
// descrizione). recognized=false = la UI deve far scegliere le colonne.
export function detectColumns(rows) {
  const first = rows[0] || [];
  const isHeader = first.length > 1 && !first.some(c => parseDate(c)) && first.some(c => /[a-z]/i.test(c));
  if (isHeader) {
    const find = key => first.findIndex(c => HEADER_HINTS[key].test(c.trim()));
    const map = { date: find("date"), description: find("description"), amount: find("amount"), debit: find("debit"), credit: find("credit"), fees: find("fees") };
    if (map.date < 0) map.date = find("valueDate");
    const recognized = map.date >= 0 && map.description >= 0 && (map.amount >= 0 || map.debit >= 0 || map.credit >= 0);
    return { header: true, map, recognized, columns: first.map((c, i) => c || `Colonna ${i + 1}`) };
  }
  const width = Math.max(...rows.map(r => r.length));
  const data = rows.slice(0, 20);
  const share = (i, test) => data.filter(r => test(r[i] ?? "")).length / Math.max(1, data.length);
  let date = -1, amount = -1;
  for (let i = 0; i < width; i++) if (date < 0 && share(i, parseDate) >= 0.8) date = i;
  for (let i = width - 1; i >= 0; i--) if (i !== date && amount < 0 && share(i, v => parseAmount(v) !== null) >= 0.8) amount = i;
  let description = -1;
  for (let i = 0; i < width; i++) if (i !== date && i !== amount && description < 0 && share(i, v => /[a-z]/i.test(v)) >= 0.5) description = i;
  const map = { date, description, amount, debit: -1, credit: -1, fees: -1 };
  return { header: false, map, recognized: date >= 0 && amount >= 0 && description >= 0, columns: Array.from({ length: width }, (_, i) => `Colonna ${i + 1}`) };
}

// Righe grezze -> righe candidate { date, description, amount (con segno
// come nel file), fees, error }.
export function extractRows(rows, { header, map }) {
  const body = header ? rows.slice(1) : rows;
  return body.map((cells, index) => {
    const get = i => (i >= 0 ? cells[i] ?? "" : "");
    const date = parseDate(get(map.date));
    const description = map.description >= 0
      ? get(map.description)
      : cells.filter((_, i) => i !== map.date && i !== map.amount).join(" ");
    let amount = null;
    if (map.amount >= 0) amount = parseAmount(get(map.amount));
    if (amount === null && (map.debit >= 0 || map.credit >= 0)) {
      const debit = parseAmount(get(map.debit));
      const credit = parseAmount(get(map.credit));
      if (debit) amount = -Math.abs(debit);
      else if (credit) amount = Math.abs(credit);
    }
    const fees = map.fees >= 0 ? Math.abs(parseAmount(get(map.fees)) || 0) : 0;
    const error = !date ? "data non riconosciuta" : amount === null ? "importo non riconosciuto" : !String(description).trim() ? "descrizione vuota" : "";
    return { line: index + 1, date, description: String(description).trim(), amount, fees, error };
  });
}

// ---------- Regole ----------

export function sortRules(rules) {
  return [...rules]
    .filter(r => r.active !== false && String(r.keyword || "").trim())
    .sort((a, b) => (Number(a.priority ?? 100) - Number(b.priority ?? 100)) || String(b.keyword).length - String(a.keyword).length);
}

// kind = "ENTRATA" | "USCITA": una regola con movement_type scatta solo su quel
// tipo (PRELIEVO = categoria di spesa: mai su un'entrata). Senza kind valgono
// solo le regole senza tipo.
export function matchRule(description, rules, target, kind = null) {
  const scope = target === "conto" ? "conto" : "carte";
  const text = String(description || "").toUpperCase();
  return sortRules(rules).find(r =>
    (r.applies_to === "tutti" || r.applies_to === scope) &&
    (!r.movement_type || r.movement_type === kind) &&
    text.includes(String(r.keyword).toUpperCase().trim())
  ) || null;
}

// Tipo di una riga di anteprima: conto = ENTRATA/USCITA scelto; carte = dal
// segno (positivo = spesa, negativo = storno/rimborso).
export function rowKind(row, target) {
  if (target === "conto") return row.movement_type || null;
  return Number(row.amount) < 0 ? "ENTRATA" : "USCITA";
}

function ruleFields(rule, target) {
  const category = rule?.category || UNCATEGORIZED;
  const out = {
    category,
    autoCategory: category,
    ruleId: rule?.id ?? null,
    feeIncluded: rule?.fee_included != null ? Number(rule.fee_included) : 0,
  };
  if (target === "conto") out.subject = rule?.subject || "Famiglia";
  else out.excluded_from_cycle = rule ? Boolean(rule.excluded_from_cycle) : false;
  return out;
}

// Dopo un cambio di tipo/segno in anteprima: se la categoria e' ancora quella
// messa dalla regola (o "Da categorizzare"), riapplica le regole al nuovo
// tipo. Una categoria scritta a mano da Jo non viene toccata.
export function recategorize(row, rules, target) {
  if (row.error) return row;
  const current = String(row.category || "").trim() || UNCATEGORIZED;
  if (current !== row.autoCategory && current !== UNCATEGORIZED) return row;
  const rule = matchRule(row.description, rules, target, rowKind(row, target));
  return { ...row, ...ruleFields(rule, target) };
}

// ---------- Anteprima ----------

// Righe candidate -> righe di anteprima pronte da modificare. Per il conto
// il segno decide ENTRATA/USCITA e l'importo diventa positivo; per le carte
// l'importo resta con segno (positivo = spesa, negativo = storno/rimborso),
// invertito se flipCardSign (estratti che riportano le spese in negativo).
export function buildPreview(candidates, { target, rules = [], flipCardSign = false }) {
  return candidates.map(c => {
    const raw = c.amount ?? 0;
    const base = {
      line: c.line,
      date: c.date,
      description: c.description,
      fees: round2(c.fees || 0),
      error: c.error,
      include: !c.error,
      dupLevel: null,
      duplicateOf: null,
      possibleDuplicateOf: null,
      match: null,
    };
    const row = target === "conto"
      ? { ...base, amount: round2(Math.abs(raw)), movement_type: raw < 0 ? "USCITA" : "ENTRATA", subject: "Famiglia", excluded_from_cycle: false }
      : { ...base, amount: round2(flipCardSign ? -raw : raw), movement_type: null, subject: target, excluded_from_cycle: false };
    const rule = c.error ? null : matchRule(c.description, rules, target, rowKind(row, target));
    return { ...row, ...ruleFields(rule, target), ...(target === "conto" ? {} : { subject: target }) };
  });
}

// Le carte esportate dalla banca spesso riportano le spese in negativo: se la
// maggioranza degli importi e' negativa conviene invertire.
export function suggestFlipCardSign(candidates) {
  const valid = candidates.filter(c => !c.error && c.amount);
  return valid.length > 0 && valid.filter(c => c.amount < 0).length > valid.length / 2;
}

// ---------- Duplicati ----------

const STOP = new Set(["della", "delle", "dello", "degli", "del", "per", "con", "rif", "ita", "irl", "lux", "nld", "deu", "fra", "gbr", "usa", "spa", "srl", "sas", "the", "and"]);

export function descWords(text) {
  return String(text || "")
    .toLowerCase()
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .split(/[^a-z0-9]+/)
    .filter(w => w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w));
}

export function similarDescriptions(a, b) {
  const na = String(a || "").trim().toLowerCase();
  const nb = String(b || "").trim().toLowerCase();
  if (!na || !nb || na === nb || na.includes(nb) || nb.includes(na)) return true;
  const wa = new Set(descWords(a));
  const wb = new Set(descWords(b));
  if (!wa.size || !wb.size) return false;
  const shared = [...wa].filter(w => wb.has(w));
  return shared.some(w => w.length >= 5) || shared.length / Math.min(wa.size, wb.size) >= 0.5;
}

function existingRowsFor(target, state) {
  if (target === "conto") {
    return (state.cashMovements || []).map(m => ({ id: m.id, date: m.movement_date, amount: Number(m.amount || 0), sign: m.movement_type === "USCITA" ? -1 : 1, description: m.description, category: m.category || "" }));
  }
  // carte: l'importo e' gia' con segno (negativo = storno), basta confrontarlo
  return (state.cardTransactions || []).filter(t => t.person === target).map(t => ({ id: t.id, date: t.purchase_date, amount: Number(t.amount || 0), sign: 1, description: t.description, category: t.category || "" }));
}

// Due livelli:
//  - "presente": stessa data, stesso importo, stesso segno, descrizione simile
//    (per le carte stessa persona). Esclusa di default.
//  - "possibile": stessa data, importo e segno ma descrizione diversa (il
//    testo dell'estratto non sempre coincide con quello gia' registrato).
//    Esclusa di default: Jo la spunta se e' davvero un movimento diverso.
// Prima si assegnano tutti i "presente", poi i "possibile" sulle righe
// esistenti rimaste. Ogni riga esistente copre una sola riga incollata: due
// commissioni identiche nello stesso giorno restano due movimenti distinti.
// Se il livello di una riga cambia (es. Jo corregge data o tipo), "Registra"
// torna al default del nuovo livello; se non cambia, la scelta di Jo resta.
export function markDuplicates(preview, target, state) {
  const used = new Set();
  const existing = existingRowsFor(target, state);
  const sameKey = (e, row) =>
    !used.has(e.id) &&
    e.date === row.date &&
    cents(e.amount) === cents(row.amount) &&
    e.sign === (target === "conto" ? (row.movement_type === "USCITA" ? -1 : 1) : 1);

  const found = preview.map(() => null);
  preview.forEach((row, i) => {
    if (row.error) return;
    const e = existing.find(x => sameKey(x, row) && similarDescriptions(x.description, row.description));
    if (e) { used.add(e.id); found[i] = { level: "presente", e }; }
  });
  preview.forEach((row, i) => {
    if (row.error || found[i]) return;
    const e = existing.find(x => sameKey(x, row));
    if (e) { used.add(e.id); found[i] = { level: "possibile", e }; }
  });

  return preview.map((row, i) => {
    const f = found[i];
    const level = f?.level ?? null;
    const changed = level !== (row.dupLevel ?? null) || (f && f.e.id !== (row.duplicateOf ?? row.possibleDuplicateOf));
    const include = row.error ? false : changed ? !level : row.include;
    return {
      ...row,
      include,
      dupLevel: level,
      duplicateOf: level === "presente" ? f.e.id : null,
      possibleDuplicateOf: level === "possibile" ? f.e.id : null,
      match: f ? { id: f.e.id, date: f.e.date, description: f.e.description, category: f.e.category, amount: f.e.amount } : null,
    };
  });
}

// ---------- Registrazione ----------

export function newBatchId(now = new Date()) {
  const p = n => String(n).padStart(2, "0");
  const rand = Math.random().toString(36).slice(2, 6);
  return `imp-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}-${rand}`;
}

export function validateRow(row, target) {
  if (!parseDate(row.date)) return "data non valida";
  if (!String(row.description || "").trim()) return "descrizione vuota";
  const amount = Number(row.amount);
  if (!Number.isFinite(amount)) return "importo non valido";
  if (target === "conto" && amount < 0) return "importo negativo: usa il tipo ENTRATA/USCITA";
  if (target === "conto" && !["ENTRATA", "USCITA"].includes(row.movement_type)) return "tipo mancante";
  return "";
}

export function toPayload(row, target, batch, noteDate) {
  const note = `Caricato con "Carica movimenti" il ${noteDate} (lotto ${batch}).`;
  if (target === "conto") {
    return {
      movement_date: row.date,
      description: String(row.description).trim(),
      subject: row.subject || "Famiglia",
      movement_type: row.movement_type,
      category: String(row.category || "").trim() || UNCATEGORIZED,
      amount: round2(row.amount),
      account: null,
      status: "Registrato",
      notes: note,
      import_batch: batch,
    };
  }
  return {
    person: target,
    purchase_date: row.date,
    description: String(row.description).trim(),
    amount: round2(row.amount),
    fees: round2(row.fees || 0),
    category: String(row.category || "").trim() || UNCATEGORIZED,
    excluded_from_cycle: Boolean(row.excluded_from_cycle),
    notes: note,
    import_batch: batch,
  };
}

export function batchSummary(preview, target) {
  const included = preview.filter(r => r.include && !r.error);
  let income = 0, expense = 0;
  for (const r of included) {
    const c = cents(r.amount) + (target === "conto" ? 0 : cents(r.fees));
    if (target === "conto" ? r.movement_type === "ENTRATA" : c < 0) income += Math.abs(c);
    else expense += Math.abs(c);
  }
  return {
    toRegister: included.length,
    fresh: preview.filter(r => !r.error && !r.dupLevel).length,
    duplicates: preview.filter(r => r.dupLevel === "presente").length,
    possibleDuplicates: preview.filter(r => r.dupLevel === "possibile").length,
    possibleIncluded: included.filter(r => r.dupLevel === "possibile").length,
    errors: preview.filter(r => r.error).length,
    uncategorized: included.filter(r => (r.category || UNCATEGORIZED) === UNCATEGORIZED).length,
    income: income / 100,
    expense: expense / 100,
    // effetto sul saldo del conto (le carte non toccano il saldo finche' non si liquidano)
    balanceDelta: target === "conto" ? (income - expense) / 100 : 0,
  };
}

// Ultimo lotto caricato (il piu' recente per created_at tra conto e carte).
export function lastBatch(state) {
  const rows = [
    ...(state.cashMovements || []).filter(r => r.import_batch).map(r => ({ batch: r.import_batch, at: r.created_at, table: "cash_movements" })),
    ...(state.cardTransactions || []).filter(r => r.import_batch).map(r => ({ batch: r.import_batch, at: r.created_at, table: "card_transactions" })),
  ];
  if (!rows.length) return null;
  rows.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  const batch = rows[0].batch;
  const mine = rows.filter(r => r.batch === batch);
  return { batch, at: mine.map(r => r.at).sort()[0], count: mine.length, tables: [...new Set(mine.map(r => r.table))] };
}

// ---------- Effetti a cascata proposti (solo con conferma) ----------

const dayDiff = (a, b) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86400000);
const amountMatches = (expected, row) => {
  const e = cents(expected);
  const a = cents(Math.abs(row.amount)) + (row.fees ? cents(row.fees) : 0);
  return e === a || (row.feeIncluded ? e === a - cents(row.feeIncluded) : false);
};

// Scadenze aperte con stesso importo (anche al netto della commissione della
// regola, es. rata mutuo + 2,50) e data entro +/- 5 giorni. Ogni scadenza e
// ogni movimento al massimo una volta.
export function proposeDeadlineMatches(registered, deadlines, target, days = 5) {
  const used = new Set();
  const out = [];
  for (const row of registered) {
    if (target === "conto" && row.movement_type !== "USCITA") continue;
    if (target !== "conto" && Number(row.amount) <= 0) continue;
    const d = (deadlines || []).find(x =>
      !used.has(x.id) && isDeadlinePending(x) && x.due_date &&
      Math.abs(dayDiff(row.date, x.due_date)) <= days && amountMatches(x.amount, row)
    );
    if (!d) continue;
    used.add(d.id);
    out.push({
      deadlineId: d.id,
      title: d.title,
      dueDate: d.due_date,
      amount: Number(d.amount),
      movement: { date: row.date, description: row.description, amount: row.amount },
      before: { status: d.status ?? null, gia_in_liquidazione_carta: Boolean(d.gia_in_liquidazione_carta) },
      after: { status: "Completato", gia_in_liquidazione_carta: target === "conto" ? Boolean(d.gia_in_liquidazione_carta) : true },
    });
  }
  return out;
}

// Spese fisse a rate (cartella AER, AVE...): attive, categoria Debito, stesso
// importo e stessa categoria o descrizione simile. La proposta aggiunge una
// nota "rata pagata" (il numero di rate non e' un campo strutturato).
export function proposeInstallmentUpdates(registered, fixedExpenses, target, noteDate, batch) {
  const used = new Set();
  const out = [];
  for (const row of registered) {
    if (target === "conto" && row.movement_type !== "USCITA") continue;
    const f = (fixedExpenses || []).find(x =>
      !used.has(x.id) && x.active !== false && /^debito/i.test(String(x.category || "")) &&
      amountMatches(x.amount, row) &&
      (String(x.category).trim() === String(row.category || "").trim() || similarDescriptions(x.description, row.description))
    );
    if (!f) continue;
    used.add(f.id);
    const via = target === "conto" ? "dal conto" : `con carta ${target}`;
    const appended = ` | ${noteDate} (Carica movimenti, lotto ${batch}): rata pagata il ${row.date.split("-").reverse().join("/")} ${via}, ${Number(row.amount).toFixed(2).replace(".", ",")}.`;
    out.push({ fixedId: f.id, description: f.description, amount: Number(f.amount), movement: { date: row.date, description: row.description, amount: row.amount }, appended });
  }
  return out;
}
