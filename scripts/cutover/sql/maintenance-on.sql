-- Cutover 2-qadam: yozishni to'xtatish rejimini YOQISH.
-- Ishga tushirish (faqat egasi GO bergandan keyin, prodda):
--   psql "$DB" -v ON_ERROR_STOP=1 -v reference="'cutover-YYYYMMDD'" -v changed_by="'ism'" -f maintenance-on.sql
-- Idempotent: qayta ishga tushirilsa o'zgarmaydi.
--
-- Ikki qatlam:
--   1) public.system_mode = 'maintenance' — bot, API, dashboard foydalanuvchiga
--      «Tizim yangilanmoqda» deb javob beradi (3 soniya ichida).
--   2) Har bir public/distribution jadvaliga statement-level guard trigger —
--      ilova tekshiruvini chetlab o'tgan har qanday yozuvni (eski API nusxasi,
--      eski bot, qo'lda SQL) SQLSTATE TM503 bilan rad etadi.
-- Migratsiya sessiyasi o'zini `SET topmart.cutover_writer = 'on'` bilan belgilaydi
-- va guard'dan o'tadi.
\set ON_ERROR_STOP 1
SET lock_timeout = '20s';
SET client_min_messages = warning;
BEGIN;

CREATE TABLE IF NOT EXISTS public.system_mode (
  id          smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  mode        text NOT NULL CHECK (mode IN ('active', 'maintenance')),
  message     text,
  reference   text,
  changed_by  text,
  changed_at  timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION public.system_mode_write_guard() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF current_setting('topmart.cutover_writer', true) = 'on' THEN
    RETURN NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM public.system_mode WHERE id = 1 AND mode = 'maintenance') THEN
    RAISE EXCEPTION 'SYSTEM_MAINTENANCE: tizim yangilanmoqda, % ga yozish vaqtincha yopiq', TG_TABLE_SCHEMA || '.' || TG_TABLE_NAME
      USING ERRCODE = 'TM503';
  END IF;
  RETURN NULL;
END
$fn$;

DO $do$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT n.nspname, c.relname
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relkind IN ('r', 'p')
       AND n.nspname IN ('public', 'distribution')
       AND NOT (n.nspname = 'public' AND c.relname IN ('system_mode', 'admin_sessions'))
       AND NOT c.relispartition
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS zz_system_mode_guard ON %I.%I', r.nspname, r.relname);
    EXECUTE format(
      'CREATE TRIGGER zz_system_mode_guard BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON %I.%I
         FOR EACH STATEMENT EXECUTE FUNCTION public.system_mode_write_guard()',
      r.nspname, r.relname);
  END LOOP;
END
$do$;

INSERT INTO public.system_mode (id, mode, message, reference, changed_by, changed_at)
VALUES (1, 'maintenance',
        'Tizim yangilanmoqda (yagona katalogga o''tish). Hozircha ma''lumot kiritib bo''lmaydi.',
        :reference, :changed_by, now())
ON CONFLICT (id) DO UPDATE
   SET mode = 'maintenance', message = EXCLUDED.message, reference = EXCLUDED.reference,
       changed_by = EXCLUDED.changed_by, changed_at = now();

COMMIT;

SELECT mode, reference, changed_at,
       (SELECT count(*) FROM pg_trigger WHERE tgname = 'zz_system_mode_guard') AS guarded_tables
  FROM public.system_mode;
