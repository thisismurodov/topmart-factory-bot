-- Cutover 7-qadam (yoki rollback oxiri): yozishni QAYTA OCHISH.
--   psql "$DB" -v ON_ERROR_STOP=1 -v reference="'cutover-YYYYMMDD'" -v changed_by="'ism'" -f maintenance-off.sql
-- Guard triggerlar olib tashlanadi; system_mode jadvali 'active' holatda qoladi
-- (keyingi cutoverlar uchun va tarix sifatida). Idempotent.
\set ON_ERROR_STOP 1
SET lock_timeout = '20s';
SET client_min_messages = warning;
BEGIN;

DO $do$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT n.nspname, c.relname
      FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE t.tgname = 'zz_system_mode_guard'
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS zz_system_mode_guard ON %I.%I', r.nspname, r.relname);
  END LOOP;
END
$do$;

UPDATE public.system_mode
   SET mode = 'active', message = NULL, reference = :reference, changed_by = :changed_by, changed_at = now()
 WHERE id = 1;

COMMIT;

SELECT mode, reference, changed_at,
       (SELECT count(*) FROM pg_trigger WHERE tgname = 'zz_system_mode_guard') AS guarded_tables
  FROM public.system_mode;
