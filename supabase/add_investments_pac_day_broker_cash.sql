-- Sezione Investimenti unificata (richiesta Jo 08/12/2026).
--
-- execution_day: giorno del mese in cui il broker esegue il PAC, per
-- mostrare "prossimo versamento" (PAC Jo NASDAQ 100 il 16, PAC bambine
-- VWCE il 2). Nullable: un investimento senza PAC non ha giorno.
--
-- broker_cash_available / broker_cash_updated_at: liquidita' non investita
-- disponibile sul conto broker, aggiornata a mano dal pannello (nessuna
-- API Trade Republic). Vive sulla riga del PAC Trade Republic (id 3): il
-- conto Trade Republic di Jo ospita tutti e tre i PAC, ma non esiste una
-- tabella "conti broker" e per un solo conto non vale la pena crearla.
-- Non entra in nessun KPI (Saldo Cassa, Patrimonio Netto) finche' Jo non
-- decide diversamente.
alter table public.investments
  add column if not exists execution_day smallint check (execution_day between 1 and 31),
  add column if not exists broker_cash_available numeric,
  add column if not exists broker_cash_updated_at date;

update public.investments set execution_day = 16 where id = 3;
update public.investments set execution_day = 2 where id in (1, 2);
update public.investments
  set broker_cash_available = 65.76, broker_cash_updated_at = '2026-12-08'
  where id = 3;
