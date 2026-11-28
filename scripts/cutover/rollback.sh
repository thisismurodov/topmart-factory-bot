#!/usr/bin/env bash
# Cutover rollback: bazani cutover oldidan olingan backup'ga qaytarish.
# Repetitsiya (rehearse.sh) va production runbook AYNAN shu skriptni ishlatadi.
#
#   bash scripts/cutover/rollback.sh prepare <server-dsn> <db> <backup.dump>
#   bash scripts/cutover/rollback.sh swap    <server-dsn> <db> <yangi-db>
#
#   <server-dsn>  — baza nomisiz ulanish: postgresql://user:pw@host:port
#   <db>          — ilovalar ulanadigan baza nomi (masalan, railway)
#
# Nega joyida `pg_restore --clean` emas:
#   * --clean faqat backup'dagi obyektlarni o'chiradi — migratsiya yaratgan
#     yangi jadval/ustunlar qoladi yoki restore'ni buzadi;
#   * restore paytida maintenance trigger'lari o'chib, yozuv to'sig'i yo'qoladi.
# Buning o'rniga backup BO'SH yangi bazaga --exit-on-error --single-transaction
# bilan tiklanadi, tekshiriladi va faqat shundan keyin nomlar almashtiriladi.
# Backup maintenance-on'dan KEYIN olingan (runbook 3.4), shuning uchun tiklangan
# baza ham yozishdan yopiq holda ochiladi; yozuv faqat maintenance-off bilan ochiladi.
# Eski (muvaffaqiyatsiz) baza <db>_failed_<stamp> nomi bilan tahlil uchun qoladi.
set -euo pipefail
CMD="${1:?prepare|swap}"; BASE="${2:?server dsn}"; DB="${3:?db nomi}"
HERE="$(cd "$(dirname "$0")" && pwd)"
PSQL=(psql -X -q -At -v ON_ERROR_STOP=1)
STAMP="${STAMP:-$(date +%Y%m%d%H%M%S)}"

case "$CMD" in
prepare)
  DUMP="${4:?backup fayl}"
  NEW="${DB}_rollback_${STAMP}"
  # 1. Joriy bazada yozuv to'sig'i (idempotent): eski va yangi yozuvchilar bloklanadi.
  "${PSQL[@]}" "$BASE/$DB" -v reference="'rollback-$STAMP'" -v changed_by="'rollback'" \
    -f "$HERE/sql/maintenance-on.sql" >/dev/null
  # 2. Toza nishon: bo'sh yangi baza, birinchi xatoda to'xtaydigan bitta tranzaksiya.
  "${PSQL[@]}" "$BASE/postgres" -c "CREATE DATABASE \"$NEW\""
  pg_restore --exit-on-error --single-transaction --no-owner --no-privileges -d "$BASE/$NEW" "$DUMP"
  # 3. Tiklangan baza yozishdan yopiq bo'lishi shart.
  mode=$("${PSQL[@]}" "$BASE/$NEW" -c "SELECT mode FROM public.system_mode")
  guards=$("${PSQL[@]}" "$BASE/$NEW" -c "SELECT count(*) FROM pg_trigger WHERE tgname='zz_system_mode_guard'")
  if [[ "$mode" != maintenance || "$guards" -eq 0 ]]; then
    echo "XATO: tiklangan bazada maintenance yo'q (mode=$mode, guard=$guards) — swap qilinmaydi" >&2; exit 5
  fi
  echo "$NEW"
  ;;
swap)
  NEW="${4:?prepare chiqargan yangi baza nomi}"
  OLD="${DB}_failed_${STAMP}"
  # Yangi ulanishlarni yopish → qolganlarini uzish → nomlarni almashtirish.
  # Ilovalar ulanish satrini o'zgartirmaydi: <db> nomi endi tiklangan bazaga ishora qiladi.
  "${PSQL[@]}" "$BASE/postgres" -c "ALTER DATABASE \"$DB\" WITH ALLOW_CONNECTIONS false"
  for i in $(seq 1 20); do
    "${PSQL[@]}" "$BASE/postgres" -c "SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity
                                        WHERE datname = '$DB' AND pid <> pg_backend_pid()" >/dev/null
    if "${PSQL[@]}" "$BASE/postgres" -c "ALTER DATABASE \"$DB\" RENAME TO \"$OLD\"" 2>/dev/null; then break; fi
    [[ $i -eq 20 ]] && { echo "XATO: $DB ga ulanishlar uzilmadi — swap bekor" >&2; exit 6; }
    sleep 0.5
  done
  "${PSQL[@]}" "$BASE/postgres" -c "ALTER DATABASE \"$NEW\" RENAME TO \"$DB\""
  echo "$OLD"
  ;;
*) echo "noma'lum buyruq: $CMD" >&2; exit 64 ;;
esac
