import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseAmount, parseDate, splitRows, detectColumns, extractRows, buildPreview, markDuplicates,
  matchRule, toPayload, batchSummary, lastBatch, proposeDeadlineMatches, proposeInstallmentUpdates,
  suggestFlipCardSign, validateRow, similarDescriptions, recategorize,
} from "../src/lib/importMovements.js";

const RULES = [
  { id: 1, keyword: "COMMISSION", applies_to: "conto", category: "Commissioni Bancarie", subject: "Famiglia", excluded_from_cycle: false, priority: 10 },
  { id: 2, keyword: "*012/031792", applies_to: "conto", category: "Mutuo Casa", subject: "Famiglia", fee_included: 2.5, priority: 20 },
  { id: 3, keyword: "RISCOSSIONE", applies_to: "conto", category: "Debito / Cartella Esattoriale", subject: "Eli", priority: 50 },
  { id: 4, keyword: "KLARNA", applies_to: "carte", category: "Debito / Klarna (tracciato altrove)", excluded_from_cycle: true, priority: 10 },
  { id: 5, keyword: "AMAZON MUSIC", applies_to: "carte", category: "Abbonamento (tracciato altrove)", excluded_from_cycle: true, priority: 20 },
  { id: 6, keyword: "AMAZON", applies_to: "carte", category: "Spese Varie/Impreviste", priority: 90 },
  { id: 7, keyword: "LIDL", applies_to: "carte", category: "Alimentari & Casa", priority: 50 },
  { id: 8, keyword: "RISCOSSIONE", applies_to: "carte", category: "Debito / Cartella Esattoriale", priority: 30 },
  { id: 9, keyword: "SPENTA", applies_to: "tutti", category: "X", priority: 1, active: false },
];

test("importi all'italiana, negativi e formati misti", () => {
  assert.equal(parseAmount("1.234,56"), 1234.56);
  assert.equal(parseAmount("-1.234,56"), -1234.56);
  assert.equal(parseAmount("€ 12,30"), 12.3);
  assert.equal(parseAmount("12,30-"), -12.3);
  assert.equal(parseAmount("(45,00)"), -45);
  assert.equal(parseAmount("+500"), 500);
  assert.equal(parseAmount("1234.56"), 1234.56);
  assert.equal(parseAmount("1.234"), 1234);
  assert.equal(parseAmount("2.551,64"), 2551.64);
  assert.equal(parseAmount("abc"), null);
  assert.equal(parseAmount(""), null);
  assert.equal(parseAmount("0,1"), 0.1);
});

test("date gg/mm/aaaa e varianti, date impossibili rifiutate", () => {
  assert.equal(parseDate("08/12/2026"), "2026-12-08");
  assert.equal(parseDate("8/1/26"), "2026-01-08");
  assert.equal(parseDate("08-12-2026"), "2026-12-08");
  assert.equal(parseDate("08.12.2026"), "2026-12-08");
  assert.equal(parseDate("2026-12-08"), "2026-12-08");
  assert.equal(parseDate("31/02/2026"), null);
  assert.equal(parseDate("ciao"), null);
});

test("incolla con ; tab o virgola, senza intestazione: colonne dedotte", () => {
  for (const sep of [";", "\t"]) {
    const { rows } = splitRows(`08/12/2026${sep}LIDL 1263 SACILE${sep}1.234,56\n07/12/2026${sep}KLARNA* PAGOPA${sep}-45,10`);
    const cols = detectColumns(rows);
    assert.equal(cols.recognized, true);
    const c = extractRows(rows, cols);
    assert.deepEqual(c.map(r => [r.date, r.description, r.amount]), [["2026-12-08", "LIDL 1263 SACILE", 1234.56], ["2026-12-07", "KLARNA* PAGOPA", -45.1]]);
  }
  // virgola come separatore con importo italiano non quotato
  const { rows } = splitRows("08/12/2026,ALDI,12,50\n09/12/2026,\"EMISFERO, SACILE\",\"1.234,56\"");
  const c = extractRows(rows, detectColumns(rows));
  assert.deepEqual(c.map(r => [r.description, r.amount]), [["ALDI", 12.5], ["EMISFERO, SACILE", 1234.56]]);
});

test("CSV con intestazione Dare/Avere della banca", () => {
  const { rows } = splitRows("Data operazione;Data valuta;Descrizione;Dare;Avere\n13/11/2026;13/11/2026;Addebito rata mutuo *012/031792/096;2.551,64;\n05/11/2026;05/11/2026;Bonifico Tessaro;;5.926,81");
  const cols = detectColumns(rows);
  assert.equal(cols.header, true);
  assert.equal(cols.recognized, true);
  const c = extractRows(rows, cols);
  assert.deepEqual(c.map(r => r.amount), [-2551.64, 5926.81]);
});

test("formato non riconosciuto: recognized=false, righe con errore", () => {
  const { rows } = splitRows("ciao;mondo\nfoo;bar");
  assert.equal(detectColumns(rows).recognized, false);
  const bad = extractRows(splitRows("32/13/2026;x;10").rows, { header: false, map: { date: 0, description: 1, amount: 2, debit: -1, credit: -1, fees: -1 } });
  assert.equal(bad[0].error, "data non riconosciuta");
});

test("regole: priorita', parola piu' lunga, ambito conto/carte, regole spente ignorate", () => {
  assert.equal(matchRule("AMAZON MUSIC*1D60 MILAN", RULES, "Jo").category, "Abbonamento (tracciato altrove)");
  assert.equal(matchRule("AMAZON* BB37U6WP4", RULES, "Jo").category, "Spese Varie/Impreviste");
  assert.equal(matchRule("Commissioni pagoPA Agenzia delle Entrate - Riscossione", RULES, "conto").category, "Commissioni Bancarie");
  assert.equal(matchRule("pagoPA Agenzia delle Entrate-Riscossione", RULES, "conto").subject, "Eli");
  assert.equal(matchRule("LIDL", RULES, "conto"), null);
  assert.equal(matchRule("SPENTA", RULES, "conto"), null);
});

test("anteprima conto: segno -> tipo, mutuo con commissione 2,50 riconosciuta, senza regola = Da categorizzare", () => {
  const { rows } = splitRows("15/12/2026;Addebito rata mutuo *012/031792/097;-2.551,64\n10/12/2026;Bonifico misterioso;300,00");
  const p = buildPreview(extractRows(rows, detectColumns(rows)), { target: "conto", rules: RULES });
  assert.deepEqual([p[0].movement_type, p[0].amount, p[0].category, p[0].feeIncluded], ["USCITA", 2551.64, "Mutuo Casa", 2.5]);
  assert.deepEqual([p[1].movement_type, p[1].amount, p[1].category, p[1].subject], ["ENTRATA", 300, "Da categorizzare", "Famiglia"]);
});

test("anteprima carte: Klarna escluso dal ciclo, segno invertibile", () => {
  const { rows } = splitRows("01/12/2026;KLARNA* PAGOPA PARIS;-17,05\n02/12/2026;LIDL SACILE;-40,00\n03/12/2026;Rimborso;5,00");
  const c = extractRows(rows, detectColumns(rows));
  assert.equal(suggestFlipCardSign(c), true);
  const p = buildPreview(c, { target: "Eli", rules: RULES, flipCardSign: true });
  assert.deepEqual(p.map(r => [r.amount, r.category, r.excluded_from_cycle, r.subject]), [
    [17.05, "Debito / Klarna (tracciato altrove)", true, "Eli"],
    [40, "Alimentari & Casa", false, "Eli"],
    [-5, "Da categorizzare", false, "Eli"],
  ]);
});

const STATE = {
  cashMovements: [
    { id: 10, movement_date: "2026-11-30", description: "Comm. richiesta incasso SEPA B2C", movement_type: "USCITA", amount: "1.25" },
    { id: 11, movement_date: "2026-11-30", description: "Comm. richiesta incasso SEPA B2C", movement_type: "USCITA", amount: "1.25" },
    { id: 12, movement_date: "2026-11-16", description: "Addebito rata mutuo *012/031792/096 (scad. 15/11/2026)", movement_type: "USCITA", amount: "2551.64" },
  ],
  cardTransactions: [
    { id: 20, person: "Jo", purchase_date: "2026-12-02", description: "LIDL 1263 SACILE ITA", amount: "40" },
  ],
};

test("duplicati: stessa data/importo/descrizione simile esclusi; ogni riga esistente copre una sola riga", () => {
  const { rows } = splitRows("30/11/2026;Comm. richiesta incasso SEPA B2C;-1,25\n30/11/2026;Comm. richiesta incasso SEPA B2C;-1,25\n30/11/2026;Comm. richiesta incasso SEPA B2C;-1,25\n16/11/2026;Addebito rata mutuo *012/031792/096 Scad.:15/11/2026 Cap.: 1.582,88;-2.551,64");
  const p = markDuplicates(buildPreview(extractRows(rows, detectColumns(rows)), { target: "conto", rules: RULES }), "conto", STATE);
  assert.deepEqual(p.map(r => r.duplicateOf), [10, 11, null, 12]);
  assert.deepEqual(p.map(r => r.include), [false, false, true, false]);
});

test("duplicati carte: stessa persona soltanto", () => {
  const { rows } = splitRows("02/12/2026;LIDL 1263 SACILE;40,00");
  const c = extractRows(rows, detectColumns(rows));
  assert.equal(markDuplicates(buildPreview(c, { target: "Jo", rules: RULES }), "Jo", STATE)[0].duplicateOf, 20);
  assert.equal(markDuplicates(buildPreview(c, { target: "Eli", rules: RULES }), "Eli", STATE)[0].duplicateOf, null);
});

test("ricaricare lo stesso elenco dopo la registrazione = 0 righe nuove", () => {
  const text = "05/12/2026;LIDL SACILE;-23,40\n06/12/2026;AMAZON MUSIC*X;-10,99\n06/12/2026;AMAZON MUSIC*X;-10,99";
  const { rows } = splitRows(text);
  const p1 = markDuplicates(buildPreview(extractRows(rows, detectColumns(rows)), { target: "Eli", rules: RULES, flipCardSign: true }), "Eli", STATE);
  assert.equal(p1.filter(r => r.include).length, 3);
  const inserted = p1.map((r, i) => ({ id: 100 + i, ...toPayload(r, "Eli", "imp-1", "08/12/2026") }));
  const after = { ...STATE, cardTransactions: [...STATE.cardTransactions, ...inserted] };
  const p2 = markDuplicates(buildPreview(extractRows(rows, detectColumns(rows)), { target: "Eli", rules: RULES, flipCardSign: true }), "Eli", after);
  assert.equal(p2.filter(r => r.include).length, 0);
  assert.equal(batchSummary(p2, "Eli").duplicates, 3);
});

test("payload: due decimali, lotto, tabelle giuste, nessun campo di bank_transactions", () => {
  const conto = toPayload({ date: "2026-12-08", description: " Bonifico ", amount: 1234.555, movement_type: "ENTRATA", category: "", subject: "Jo" }, "conto", "imp-x", "08/12/2026");
  assert.equal(conto.amount, 1234.56);
  assert.equal(conto.category, "Da categorizzare");
  assert.equal(conto.import_batch, "imp-x");
  assert.equal(conto.status, "Registrato");
  assert.ok(!("transaction_date" in conto));
  const carta = toPayload({ date: "2026-12-08", description: "KLARNA", amount: 17.05, fees: 0, category: "Debito / Klarna (tracciato altrove)", excluded_from_cycle: true }, "Jo", "imp-x", "08/12/2026");
  assert.deepEqual([carta.person, carta.purchase_date, carta.excluded_from_cycle, carta.import_batch], ["Jo", "2026-12-08", true, "imp-x"]);
  assert.equal(validateRow({ date: "2026-12-08", description: "x", amount: -1, movement_type: "USCITA" }, "conto"), "importo negativo: usa il tipo ENTRATA/USCITA");
});

test("riepilogo lotto: entrate, uscite, effetto sul saldo", () => {
  const p = [
    { include: true, amount: 500, movement_type: "ENTRATA", category: "Compenso Tessaro" },
    { include: true, amount: 120.5, movement_type: "USCITA", category: "Da categorizzare" },
    { include: false, dupLevel: "presente", duplicateOf: 3, amount: 9, movement_type: "USCITA" },
    { include: true, dupLevel: "possibile", possibleDuplicateOf: 4, amount: 10, movement_type: "USCITA", category: "Fisco" },
  ];
  assert.deepEqual(batchSummary(p, "conto"), { toRegister: 3, fresh: 2, duplicates: 1, possibleDuplicates: 1, possibleIncluded: 1, errors: 0, uncategorized: 1, income: 500, expense: 130.5, balanceDelta: 369.5 });
});

test("ultimo lotto per annullamento: solo le righe di quel lotto", () => {
  const state = {
    cashMovements: [
      { id: 1, import_batch: "imp-A", created_at: "2026-12-08T10:00:00Z" },
      { id: 2, import_batch: null, created_at: "2026-12-08T12:00:00Z" },
      { id: 3, import_batch: "imp-B", created_at: "2026-12-08T11:00:00Z" },
    ],
    cardTransactions: [{ id: 4, import_batch: "imp-B", created_at: "2026-12-08T11:00:01Z" }],
  };
  assert.deepEqual(lastBatch(state), { batch: "imp-B", at: "2026-12-08T11:00:00Z", count: 2, tables: ["card_transactions", "cash_movements"] });
  assert.equal(lastBatch({ cashMovements: [{ id: 2 }], cardTransactions: [] }), null);
});

test("scadenze: importo uguale (anche + 2,50 di commissione) e data entro 5 giorni; carta -> gia_in_liquidazione_carta", () => {
  const deadlines = [
    { id: 1, title: "Rata mutuo", due_date: "2026-12-15", amount: 2549.14, status: "DA PAGARE" },
    { id: 2, title: "Klarna", due_date: "2026-12-01", amount: 17.05, status: "DA PAGARE", gia_in_liquidazione_carta: false },
    { id: 3, title: "Gia' pagata", due_date: "2026-12-01", amount: 17.05, status: "Completato" },
    { id: 4, title: "Lontana", due_date: "2026-12-30", amount: 40, status: "DA PAGARE" },
  ];
  const conto = proposeDeadlineMatches([{ date: "2026-12-16", description: "rata mutuo", amount: 2551.64, movement_type: "USCITA", feeIncluded: 2.5 }], deadlines, "conto");
  assert.deepEqual(conto.map(p => [p.deadlineId, p.after.status]), [[1, "Completato"]]);
  const carta = proposeDeadlineMatches([{ date: "2026-12-03", description: "KLARNA", amount: 17.05, fees: 0 }, { date: "2026-12-02", description: "LIDL", amount: 40, fees: 0 }], deadlines, "Jo");
  assert.deepEqual(carta.map(p => [p.deadlineId, p.after.gia_in_liquidazione_carta, p.before.status]), [[2, true, "DA PAGARE"]]);
});

test("spese fisse a rate: AER/AVE riconosciute per importo e categoria, nota rata pagata", () => {
  const fixed = [
    { id: 45, description: "Cartella Esattoriale AE - Rateazione", category: "Debito / Cartella Esattoriale", amount: 156.8, active: true },
    { id: 54, description: "AVE Treviso - Rateizzazione AER", category: "Debito / Cartella Esattoriale", amount: 119.92, active: true },
    { id: 31, description: "Mutuo Casa", category: "Debito / Immobiliare", amount: 2549.14, active: true },
  ];
  const rows = [
    { date: "2026-12-08", description: "AGENZIA ENTRATE RISCOSSIONE", amount: 156.8, fees: 0, category: "Debito / Cartella Esattoriale" },
    { date: "2026-12-07", description: "AGENZIA ENTRATE RISCOSSIONE", amount: 119.92, fees: 0, category: "Debito / Cartella Esattoriale" },
    { date: "2026-12-07", description: "LIDL", amount: 119.92, fees: 0, category: "Alimentari & Casa" },
  ];
  const p = proposeInstallmentUpdates(rows, fixed, "Eli", "08/12/2026", "imp-x");
  assert.deepEqual(p.map(x => x.fixedId), [45, 54]);
  assert.match(p[0].appended, /rata pagata il 08\/12\/2026 con carta Eli, 156,80/);
});

test("descrizioni simili", () => {
  assert.equal(similarDescriptions("Addebito rata mutuo *012/031792/096 (scad. 15/11/2026)", "Addebito rata mutuo *012/031792/096 Scad.:15/11/2026"), true);
  assert.equal(similarDescriptions("LIDL 1263 SACILE ITA", "LIDL SACILE"), true);
  assert.equal(similarDescriptions("Bonifico Tessaro", "Pagamento Enel"), false);
});

// ---------- Rifiniture 08/12/2026: doppioni possibili e regole per tipo ----------

const TYPED_RULES = [
  ...RULES,
  { id: 30, keyword: "PRELIEVO", applies_to: "conto", movement_type: "USCITA", category: "Prelievo Bancomat", subject: "Famiglia", priority: 70 },
  { id: 31, keyword: "TESSARO", applies_to: "conto", movement_type: "ENTRATA", category: "Compenso Tessaro", subject: "Jo", priority: 40 },
  { id: 32, keyword: "STORNO TEST", applies_to: "carte", movement_type: "ENTRATA", category: "Rimborso", priority: 5 },
];
const STATE2 = {
  cashMovements: [
    ...STATE.cashMovements,
    { id: 58, movement_date: "2026-09-30", description: "Versamento contante allo sportello", movement_type: "ENTRATA", amount: "500", category: "Prelievo Carta di Credito (versato in conto)" },
  ],
  cardTransactions: [
    ...STATE.cardTransactions,
    { id: 21, person: "Eli", purchase_date: "2026-12-03", description: "ZARA PORDENONE", amount: "59.90", category: "Abbigliamento" },
  ],
};
const previewOf = (text, target, state = STATE2, rules = TYPED_RULES, flipCardSign = false) => {
  const { rows } = splitRows(text);
  return markDuplicates(buildPreview(extractRows(rows, detectColumns(rows)), { target, rules, flipCardSign }), target, state);
};

test("possibile doppione conto: stessa data/importo/segno, descrizione diversa -> non spuntato, con il movimento esistente", () => {
  const p = previewOf("30/09/2026;Prelievo carta di credito versato in conto;500,00", "conto");
  assert.equal(p[0].dupLevel, "possibile");
  assert.equal(p[0].possibleDuplicateOf, 58);
  assert.equal(p[0].duplicateOf, null);
  assert.equal(p[0].include, false);
  assert.deepEqual([p[0].match.id, p[0].match.description], [58, "Versamento contante allo sportello"]);
  const s = batchSummary(p, "conto");
  assert.deepEqual([s.fresh, s.duplicates, s.possibleDuplicates, s.toRegister], [0, 0, 1, 0]);
  // Jo la spunta: viene contata da registrare
  const s2 = batchSummary([{ ...p[0], include: true }], "conto");
  assert.deepEqual([s2.toRegister, s2.possibleIncluded], [1, 1]);
});

test("possibile doppione: segno diverso o data diversa -> nessun doppione", () => {
  assert.equal(previewOf("30/09/2026;Prelievo carta di credito versato in conto;-500,00", "conto")[0].dupLevel, null);
  assert.equal(previewOf("29/09/2026;Prelievo carta di credito versato in conto;500,00", "conto")[0].dupLevel, null);
});

test("gia' presente ha la precedenza sul possibile; ogni riga esistente si usa una volta", () => {
  // la seconda riga e' simile all'esistente (gia' presente); la prima, diversa, non puo' riusarla
  const p = previewOf("30/09/2026;Bonifico qualunque;500,00\n30/09/2026;Versamento contante sportello;500,00", "conto");
  assert.deepEqual(p.map(r => r.dupLevel), [null, "presente"]);
  assert.deepEqual(p.map(r => r.include), [true, false]);
  const s = batchSummary(p, "conto");
  assert.deepEqual([s.fresh, s.duplicates, s.possibleDuplicates], [1, 1, 0]);
});

test("riga identica a una gia' presente resta 'gia' presente'", () => {
  const p = previewOf("30/11/2026;Comm. richiesta incasso SEPA B2C;-1,25", "conto");
  assert.deepEqual([p[0].dupLevel, p[0].duplicateOf, p[0].include], ["presente", 10, false]);
});

test("possibile doppione carte: stessa persona, data e importo, descrizione diversa", () => {
  const p = previewOf("03/12/2026;PAYPAL *ZALANDO;59,90", "Eli");
  assert.deepEqual([p[0].dupLevel, p[0].possibleDuplicateOf, p[0].include, p[0].match.description], ["possibile", 21, false, "ZARA PORDENONE"]);
  // altra persona: nessun doppione
  assert.equal(previewOf("03/12/2026;PAYPAL *ZALANDO;59,90", "Jo")[0].dupLevel, null);
  // storno (segno opposto): nessun doppione
  assert.equal(previewOf("03/12/2026;PAYPAL *ZALANDO;-59,90", "Eli")[0].dupLevel, null);
});

test("markDuplicates rilanciato: la scelta di Jo resta se il livello non cambia, torna al default se cambia", () => {
  const p = previewOf("30/09/2026;Prelievo carta di credito versato in conto;500,00", "conto");
  const ticked = [{ ...p[0], include: true }];
  assert.equal(markDuplicates(ticked, "conto", STATE2)[0].include, true);
  const moved = [{ ...ticked[0], date: "2026-10-01" }];
  const r = markDuplicates(moved, "conto", STATE2)[0];
  assert.deepEqual([r.dupLevel, r.include, r.match], [null, true, null]);
});

test("regola per tipo: PRELIEVO solo sulle uscite", () => {
  const entrata = previewOf("30/09/2026;Prelievo carta di credito versato in conto;500,00", "conto")[0];
  assert.equal(entrata.movement_type, "ENTRATA");
  assert.notEqual(entrata.category, "Prelievo Bancomat");
  assert.equal(entrata.category, "Da categorizzare");
  const uscita = previewOf("09/12/2026;PRELIEVO BANCOMAT;-100,00", "conto")[0];
  assert.deepEqual([uscita.movement_type, uscita.category, uscita.dupLevel, uscita.include], ["USCITA", "Prelievo Bancomat", null, true]);
  assert.equal(matchRule("PRELIEVO BANCOMAT", TYPED_RULES, "conto", "ENTRATA"), null);
  assert.equal(matchRule("PRELIEVO BANCOMAT", TYPED_RULES, "conto", "USCITA").id, 30);
});

test("regola per tipo: TESSARO solo sulle entrate; regole senza tipo valgono per entrambi", () => {
  assert.equal(previewOf("10/12/2026;Bonifico Tessaro S.p.A.;3.000,00", "conto")[0].category, "Compenso Tessaro");
  assert.equal(previewOf("10/12/2026;Addebito Tessaro rimborso;-30,00", "conto")[0].category, "Da categorizzare");
  assert.equal(matchRule("COMMISSIONI", TYPED_RULES, "conto", "ENTRATA").id, 1);
  assert.equal(matchRule("COMMISSIONI", TYPED_RULES, "conto", "USCITA").id, 1);
});

test("regola per tipo sulle carte: dal segno (negativo = storno = ENTRATA)", () => {
  assert.equal(previewOf("05/12/2026;STORNO TEST AMAZON;-10,00", "Jo")[0].category, "Rimborso");
  assert.equal(previewOf("05/12/2026;STORNO TEST AMAZON;10,00", "Jo")[0].category, "Spese Varie/Impreviste");
});

test("cambio di tipo in anteprima: la regola si riapplica, la categoria scritta a mano no", () => {
  const p = previewOf("09/12/2026;PRELIEVO BANCOMAT;-100,00", "conto");
  const asIncome = recategorize({ ...p[0], movement_type: "ENTRATA" }, TYPED_RULES, "conto");
  assert.equal(asIncome.category, "Da categorizzare");
  const back = recategorize({ ...asIncome, movement_type: "USCITA" }, TYPED_RULES, "conto");
  assert.equal(back.category, "Prelievo Bancomat");
  const manual = recategorize({ ...p[0], category: "Contanti", movement_type: "ENTRATA" }, TYPED_RULES, "conto");
  assert.equal(manual.category, "Contanti");
});
