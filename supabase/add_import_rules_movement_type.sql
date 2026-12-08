-- Regole "Carica movimenti": limite per tipo di movimento (08/12/2026).
-- movement_type null = la regola vale per entrate e uscite; 'USCITA' o
-- 'ENTRATA' = scatta solo su quel tipo. Per le carte il tipo si ricava dal
-- segno: importo positivo = spesa (USCITA), negativo = storno/rimborso (ENTRATA).
-- Motivo: PRELIEVO (categoria di spesa) scattava anche sulle entrate, per
-- esempio sul versamento in conto di un prelievo carta.

alter table public.import_rules
  add column if not exists movement_type text
  check (movement_type in ('ENTRATA', 'USCITA'));

comment on column public.import_rules.movement_type is
  'null = entrate e uscite; ENTRATA/USCITA = la regola scatta solo su quel tipo';

-- Regole conto che producono categorie di spesa: solo uscite.
update public.import_rules set movement_type = 'USCITA', updated_at = now()
where applies_to = 'conto' and keyword in (
  'COMM. RICHIESTA INCASSO SEPA', '*012/031792', '*012/036275',
  'CARTA DEL CREDITO COOPERATIVO', 'LIQUIDAZIONE CARTA', 'TRADE REPUBLIC',
  'COFIDIS', 'COMPASS', 'F24', 'RISCOSSIONE',
  'ASSIMOCO', 'E.ON', 'ENEL ENERGIA', 'EOLO', 'FASTWEB', 'WIND TRE', 'PRELIEVO'
);

-- Regole conto che producono categorie di entrata: solo entrate.
update public.import_rules set movement_type = 'ENTRATA', updated_at = now()
where applies_to = 'conto' and keyword in ('TESSARO', 'ASSEGNO UNICO', 'GESTORE SERVIZI ENERGETICI');

-- Restano su entrambi i tipi: COMMISSION e INTERESSI E COMPETENZE
-- (Commissioni Bancarie: un accredito di interessi/commissioni in "Spese
-- dell'anno" viene sottratto alle commissioni, non contato come entrata) e
-- tutte le regole carte (uno storno prende la stessa categoria della spesa
-- e la compensa).
