#!/usr/bin/env bash
# Yagona tizimga cutover — prod nusxasida to'liq repetitsiya.
#
#   bash scripts/cutover/rehearse.sh backups/cutover-rehearsal/prod-YYYYMMDD.dump
#
# Prod bazaga ulanmaydi: faqat oldindan olingan read-only dump'ni lokal PG18
# klasterga tiklaydi. Har bir qadam vaqti $OUT/timings.tsv ga yoziladi.
# Natijalar: .local/state/cutover/<run>/ (JSON) va docs/cutover/ (Markdown).
#
# Migratsiya qadami `scripts/cutover/migrate.sh <dsn>` mavjud bo'lsa bajariladi
# (#282/#283 qo'shadi; skript o'zi `PGOPTIONS='-c topmart.cutover_writer=on'`
# bilan yozishi kerak). Mavjud bo'lmasa — SKIPPED deb yoziladi.
#
# Natija (exit code):
#   0 — CUTOVER-READY: migratsiya bor, hech qanday FAIL/PENDING/SKIPPED yo'q;
#   1 — NO-GO: kamida bitta FAIL (buyruq xatosi, qoldiq farqi, qabul sharti);
#   2 — FAQAT INFRATUZILMA: FAIL yo'q, lekin migratsiya yoki qabul shartlari
#       hali baholanmagan (PENDING/SKIPPED/BASELINE). Bu GO uchun asos EMAS.
set -uo pipefail
DUMP="${1:?dump fayl yo-li kerak}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
HERE="$ROOT/scripts/cutover"
# shellcheck source=lib.sh
source "$HERE/lib.sh"

RUN="$(date +%Y%m%d-%H%M%S)"
OUT="$ROOT/.local/state/cutover/$RUN"; mkdir -p "$OUT" "$ROOT/docs/cutover"
export TIMINGS="$OUT/timings.tsv"; : > "$TIMINGS"
RESULTS="$OUT/checks.tsv"; : > "$RESULTS"
DSN="$(clone_dsn clone)"
PSQL=(psql -X -q -At -v ON_ERROR_STOP=1)
TOOLS=(python3 "$HERE/cutover_tools.py")
API_PORT="${API_PORT:-$(python3 -c "import socket;s=socket.socket();s.bind(('127.0.0.1',0));print(s.getsockname()[1])")}"

check() { # check <name> <PASS|FAIL|SKIPPED> <detail>
  printf '%s\t%s\t%s\n' "$1" "$2" "$3" >> "$RESULTS"; echo "  [$2] $1 — $3"; }
as_app()    { "${PSQL[@]}" "$DSN" -c "$1" 2>&1; }
as_writer() { PGOPTIONS="-c topmart.cutover_writer=on" "${PSQL[@]}" "$DSN" -c "$1" 2>&1; }
# crit <name> <cmd...> — muhim qadam: nolga teng bo'lmagan exit kodi FAIL deb yoziladi.
crit() { local n="$1"; shift; step_time "$n" "$@"; local rc=$?
  [[ $rc -ne 0 ]] && check "$n" FAIL "buyruq xato bilan tugadi (rc=$rc)"; return $rc; }
MIGRATION=0
# Reconciliation/qabul asosi: to'liq qayta boshlash bo'lsa — reset tugagandagi fingerprint.
PRE_FP="$OUT/fp-0-before.json"

trap '[[ -n "${API_PID:-}" ]] && kill "$API_PID" 2>/dev/null; stop_local_cluster' EXIT

echo "== 0. Lokal klon (prod dump'dan) =="
step_time "0_cluster_start" start_local_cluster || exit 1
step_time "0_restore_prod_dump" bash -c "createdb -h 127.0.0.1 -p $CLONE_PORT -U postgres clone && \
  pg_restore -h 127.0.0.1 -p $CLONE_PORT -U postgres -d clone --no-owner --no-privileges -j 4 '$DUMP'" || exit 1

echo "== 1. Oldingi holat fingerprinti =="
crit "1_fingerprint_before" "${TOOLS[@]}" fingerprint --dsn "$DSN" --out "$OUT/fp-0-before.json"

echo "== 2. Yozishni to'xtatish (maintenance-on) =="
crit "2_maintenance_on" "${PSQL[@]}" "$DSN" -v reference="'rehearsal-$RUN'" -v changed_by="'rehearsal'" \
  -f "$HERE/sql/maintenance-on.sql" > "$OUT/maintenance-on.txt"
GUARDED=$(as_app "SELECT count(*) FROM pg_trigger WHERE tgname='zz_system_mode_guard'")
r=$(as_app "UPDATE public.products SET name = name WHERE id = -1")
[[ "$r" == *SYSTEM_MAINTENANCE* ]] && check "app_write_blocked_public" PASS "products UPDATE rad etildi ($GUARDED jadval himoyada)" \
  || check "app_write_blocked_public" FAIL "$r"
r=$(as_app "DELETE FROM distribution.dokonlar WHERE false")
[[ "$r" == *SYSTEM_MAINTENANCE* ]] && check "app_write_blocked_distribution" PASS "distribution.dokonlar DELETE rad etildi" \
  || check "app_write_blocked_distribution" FAIL "$r"
r=$(as_writer "UPDATE public.products SET name = name WHERE id = -1")
[[ -z "$r" ]] && check "cutover_writer_allowed" PASS "migratsiya sessiyasi guard'dan o'tadi" || check "cutover_writer_allowed" FAIL "$r"
r=$(as_app "SELECT mode FROM public.system_mode")
[[ "$r" == maintenance ]] && check "system_mode_flag" PASS "system_mode=maintenance" || check "system_mode_flag" FAIL "$r"

echo "== 3. Oxirgi backup va tekshirilgan restore =="
crit "3_backup" pg_dump -h 127.0.0.1 -p "$CLONE_PORT" -U postgres -d clone -Fc -f "$OUT/pre-migration.dump"
crit "3_restore_verify" bash -c "createdb -h 127.0.0.1 -p $CLONE_PORT -U postgres restore_check && \
  pg_restore -h 127.0.0.1 -p $CLONE_PORT -U postgres -d restore_check --no-owner --no-privileges --exit-on-error '$OUT/pre-migration.dump'"
"${TOOLS[@]}" fingerprint --dsn "$DSN" --out "$OUT/fp-1-premigration.json"
"${TOOLS[@]}" fingerprint --dsn "$(clone_dsn restore_check)" --out "$OUT/fp-1-restore.json"
if d=$("${TOOLS[@]}" diff --pre "$OUT/fp-1-premigration.json" --post "$OUT/fp-1-restore.json"); then
  check "backup_restore_identical" PASS "$(python3 -c "import json;print(len(json.load(open('$OUT/fp-1-restore.json'))['tables']))") jadval, satr soni+md5 bir xil"
else check "backup_restore_identical" FAIL "$d"; fi
dropdb -h 127.0.0.1 -p "$CLONE_PORT" -U postgres restore_check
d=$("${TOOLS[@]}" diff --pre "$OUT/fp-0-before.json" --post "$OUT/fp-1-premigration.json")
[[ $? -eq 0 ]] && check "maintenance_changes_no_data" PASS "maintenance-on hech bir ma'lumotni o'zgartirmadi" \
  || check "maintenance_changes_no_data" FAIL "$d"

echo "== 4. Migratsiya (ikki marta) =="
if [[ -x "$HERE/migrate.sh" ]]; then
  MIGRATION=1
  # Har ikkala ishga tushirish ham rc=0 bilan tugashi shart: xato bilan tugagan,
  # hech narsa o'zgartirmagan migratsiya "no-op" deb o'tib ketmasin.
  MIG_ARGS=(--backup-dir "$OUT/migration-backup" --report-dir "$OUT/migration-report")
  step_time "4_migration_run1" "$HERE/migrate.sh" "$DSN" "${MIG_ARGS[@]}" > "$OUT/migration-run1.txt" 2>&1; rc1=$?
  # #291: darvozada (exit 3) to'liq qayta boshlash — sanalmagan qoldiq nolga, OPEN elementlar
  # aniq nomli identifikatorga yopiladi; keyin migratsiya davom etadi. FULL_RESET=0 — o'chirish.
  if [[ $rc1 -eq 3 && "${FULL_RESET:-1}" == 1 && -f "$HERE/full_reset.py" ]]; then
    check "migration_gate_stop" PASS "$(grep "^TO'XTADI:" "$OUT/migration-run1.txt")"
    if crit "4_full_reset" python3 "$HERE/full_reset.py" --dsn "$DSN" --commit --report-dir "$OUT/full-reset" \
         > "$OUT/full-reset.txt" 2>&1; then
      check "full_reset" PASS "$(grep "^{" "$OUT/full-reset.txt" | tail -1 | cut -c1-400)"
      "${TOOLS[@]}" fingerprint --dsn "$DSN" --out "$OUT/fp-2-reset.json"
      # Reset qoldiq va harakatlarni ataylab o'zgartiradi; sotuv/partiya/ish haqi tarixi esa o'zgarmasligi shart.
      d=$(python3 -c "
import json,sys; a=json.load(open('$OUT/fp-0-before.json'))['history']; b=json.load(open('$OUT/fp-2-reset.json'))['history']
ch=[k for k in a if k not in ('movements_by_type_month','inventory_by_location') and a[k]!=b.get(k)]; print(ch or ''); sys.exit(1 if ch else 0)")
      [[ $? -eq 0 ]] && check "full_reset_history_unchanged" PASS "sotuv, partiya va ish haqi hisobotlari o'zgarmadi" \
        || check "full_reset_history_unchanged" FAIL "$d"
      PRE_FP="$OUT/fp-2-reset.json"
      step_time "4_migration_run1b" "$HERE/migrate.sh" "$DSN" "${MIG_ARGS[@]}" > "$OUT/migration-run1b.txt" 2>&1; rc1=$?
      cat "$OUT/migration-run1b.txt" >> "$OUT/migration-run1.txt"
    else rc1=1; fi
  fi
  if [[ $rc1 -eq 0 ]]; then
    check "migration_run1" PASS "rc=0"
    "${TOOLS[@]}" fingerprint --dsn "$DSN" --out "$OUT/fp-2-run1.json"
    if crit "4_migration_run2" "$HERE/migrate.sh" "$DSN" "${MIG_ARGS[@]}" > "$OUT/migration-run2.txt" 2>&1; then
      "${TOOLS[@]}" fingerprint --dsn "$DSN" --out "$OUT/fp-2-run2.json"
      if d=$("${TOOLS[@]}" diff --pre "$OUT/fp-2-run1.json" --post "$OUT/fp-2-run2.json"); then
        check "migration_rerun_noop" PASS "2-ishga tushirish rc=0 va hech narsani o'zgartirmadi"
      else check "migration_rerun_noop" FAIL "$d"; fi
    else check "migration_rerun_noop" FAIL "2-ishga tushirish xato bilan tugadi"; fi
  else
    check "4_migration_run1" FAIL "buyruq xato bilan tugadi (rc=$rc1)"
    if grep -q "^TO'XTADI:" "$OUT/migration-run1.txt"; then
      check "migration_review_open" FAIL "$(grep "^TO'XTADI:" "$OUT/migration-run1.txt" | tail -1) — ro'yxat: $OUT/migration-run1.txt"
    fi
    check "migration_rerun_noop" FAIL "1-ishga tushirish xato bilan tugadi — qayta ishga tushirish tekshirilmadi"
  fi
else
  check "migration_run" SKIPPED "scripts/cutover/migrate.sh hali yo'q — #282/#283 yaratadi"
  check "migration_rerun_noop" SKIPPED "migratsiya skripti yo'q"
fi

echo "== 5. Reconciliation =="
step_time "5_reconciliation" "${TOOLS[@]}" reconcile --dsn "$DSN" --pre "$PRE_FP" \
  --out "$OUT/reconciliation.json" --out-md "$ROOT/docs/cutover/reconciliation-rehearsal.md" \
  --title "Reconciliation hisoboti — repetitsiya $RUN"
case $? in
  0) check "reconcile_inventory" PASS "joy × mahsulot qoldig'i oldin/keyin bir xil" ;;
  4) check "reconcile_inventory" FAIL "joy × mahsulot qoldig'ida farq bor — $OUT/reconciliation.json" ;;
  *) check "reconcile_inventory" FAIL "reconciliation buyrug'i xato bilan tugadi" ;;
esac
EVIDENCE=()
[[ -n "${CUTOVER_APP_EVIDENCE:-}" && -s "$CUTOVER_APP_EVIDENCE" ]] && EVIDENCE=(--evidence "$CUTOVER_APP_EVIDENCE")
"${TOOLS[@]}" acceptance --dsn "$DSN" --pre "$PRE_FP" --out "$OUT/acceptance.json" "${EVIDENCE[@]}"
[[ -s "$OUT/acceptance.json" ]] || check "acceptance_run" FAIL "qabul tekshiruvi natija bermadi"

echo "== 6. Smoke: API klon bazada, maintenance yoqilgan =="
(cd "$ROOT/artifacts/api-server" && step_time "6_api_build" node ./build.mjs > "$OUT/api-build.log" 2>&1)
SMOKE_PW="rehearsal-$RUN"
HASH=$(cd "$ROOT/artifacts/api-server" && node -e "console.log(require('bcryptjs').hashSync(process.argv[1], 8))" "$SMOKE_PW")
as_writer "INSERT INTO admin_users (username, password_hash, role) VALUES ('cutover_rehearsal', '$HASH', 'admin')" >/dev/null
T0=$(date +%s.%N)
( cd "$ROOT/artifacts/api-server" && exec env -u RAILWAY_DATABASE_URL DATABASE_URL="$DSN" PORT="$API_PORT" NODE_ENV=production \
    node ./dist/index.mjs > "$OUT/api-smoke.log" 2>&1 ) &
API_PID=$!
API="http://127.0.0.1:$API_PORT/api"
for _ in $(seq 1 120); do curl -sf "$API/healthz" >/dev/null 2>&1 && break; kill -0 $API_PID 2>/dev/null || break; sleep 0.5; done
printf '%s\t%.2f\t%s\n' "6_api_boot_under_maintenance" "$(echo "$(date +%s.%N) - $T0" | bc)" "0" >> "$TIMINGS"
if curl -sf "$API/healthz" >/dev/null; then
  check "api_boots_under_maintenance" PASS "API initDb maintenance yoqilgan bazada muvaffaqiyatli ishga tushdi"
  MODE=$(curl -s "$API/system/mode")
  [[ "$MODE" == *'"mode":"maintenance"'* ]] && check "api_system_mode" PASS "$MODE" || check "api_system_mode" FAIL "$MODE"
  TOKEN=$(curl -s -X POST "$API/auth/login" -H 'content-type: application/json' \
    -d "{\"username\":\"cutover_rehearsal\",\"password\":\"$SMOKE_PW\"}" | python3 -c "import sys,json;print(json.load(sys.stdin).get('token',''))")
  [[ -n "$TOKEN" ]] && check "api_login_during_maintenance" PASS "kirish ishlaydi (admin_sessions guard'dan tashqari)" \
    || check "api_login_during_maintenance" FAIL "token olinmadi"
  AUTH=(-H "Authorization: Bearer $TOKEN")
  code=$(curl -s -o "$OUT/post.json" -w '%{http_code}' -X POST "$API/customers" "${AUTH[@]}" -H 'content-type: application/json' -d '{"name":"x"}')
  [[ "$code" == 503 ]] && grep -q SYSTEM_MAINTENANCE "$OUT/post.json" \
    && check "api_write_503" PASS "POST /customers → 503 SYSTEM_MAINTENANCE" || check "api_write_503" FAIL "HTTP $code $(cat "$OUT/post.json")"
  # Bot / API / SQL bir xil raqam (8.5 #5): bir xil manbadan uch xil o'qish.
  api_raw=$(curl -s "$API/raw-materials" "${AUTH[@]}" | python3 -c "import sys,json;print(len(json.load(sys.stdin)))")
  sql_raw=$(as_app "SELECT count(*) FROM public.raw_materials")
  [[ "$api_raw" == "$sql_raw" ]] && check "api_vs_sql_raw_materials" PASS "$api_raw = $sql_raw" || check "api_vs_sql_raw_materials" FAIL "API $api_raw, SQL $sql_raw"
  api_prod=$(curl -s "$API/products" "${AUTH[@]}" | python3 -c "import sys,json;print(len(json.load(sys.stdin)))")
  sql_prod=$(as_app "SELECT count(*) FROM public.products")
  [[ "$api_prod" == "$sql_prod" ]] && check "api_vs_sql_products" PASS "$api_prod = $sql_prod" || check "api_vs_sql_products" FAIL "API $api_prod, SQL $sql_prod"
  # Konteyner/ayvon qoldig'i: dashboard "Ombor" sahifasi va to'g'ridan SQL.
  api_c=$(curl -s "$API/ombor/containers" "${AUTH[@]}" | python3 -c "
import sys,json; from decimal import Decimal as D; d=json.load(sys.stdin); d=d.get('containers',d) if isinstance(d,dict) else d
print(len(d), round(sum(D(str(x.get('total_weight_kg') or x.get('totalWeightKg') or 0)) for x in d), 2))")
  sql_c=$(as_app "SELECT count(DISTINCT w.id) || ' ' || round(COALESCE(SUM(i.weight_kg) FILTER (WHERE i.weight_kg > 0), 0), 2)
                    FROM public.warehouses w LEFT JOIN public.inventory i ON i.warehouse_id = w.id
                   WHERE w.location_type IN ('container','ayvon')")
  check "api_vs_sql_containers" "$([[ "$api_c" == "$sql_c" ]] && echo PASS || echo FAIL)" "joylar soni va jami kg: API $api_c, SQL $sql_c"
else
  check "api_boots_under_maintenance" FAIL "API ishga tushmadi: $(grep -m1 -i 'error\|SYSTEM_MAINTENANCE' "$OUT/api-smoke.log" | cut -c1-300)"
fi
kill "$API_PID" 2>/dev/null; wait "$API_PID" 2>/dev/null; API_PID=

# Yangi bot relizlari maintenance paytida ishga tushadi: init_db guard'dan o'tishi shart.
r=$(cd "$ROOT/artifacts/telegram-bot" && env -u RAILWAY_DATABASE_URL DATABASE_URL="$DSN" TELEGRAM_BOT_TOKEN=x \
    timeout 120 python3 -c "from bot.database import init_db; init_db(); print('OK')" 2>&1 | tail -1)
[[ "$r" == OK ]] && check "warehouse_bot_init_under_maintenance" PASS "ombor boti init_db o'tdi" || check "warehouse_bot_init_under_maintenance" FAIL "$r"
r=$(cd "$ROOT/artifacts/distribution-bot" && env -u RAILWAY_DATABASE_URL DATABASE_URL="$DSN" \
    timeout 120 python3 -c "from database import init_db; init_db(); print('OK')" 2>&1 | tail -1)
[[ "$r" == OK ]] && check "distribution_bot_init_under_maintenance" PASS "agent boti init_db o'tdi" || check "distribution_bot_init_under_maintenance" FAIL "$r"
r=$(as_app "UPDATE public.products SET name = name WHERE id = -1")
[[ "$r" == *SYSTEM_MAINTENANCE* ]] && check "init_exemption_not_leaked" PASS "init'dan keyin ham oddiy sessiya bloklangan" \
  || check "init_exemption_not_leaked" FAIL "$r"

# Ikkala bot o'qiydigan rejim funksiyasi (Telegram'ga ulanmasdan).
r=$(cd "$ROOT/artifacts/telegram-bot" && env -u RAILWAY_DATABASE_URL DATABASE_URL="$DSN" TELEGRAM_BOT_TOKEN=x \
    python3 -c "from bot.system_mode import read_system_mode as f; print(f()['mode'])" 2>&1 | tail -1)
[[ "$r" == maintenance ]] && check "warehouse_bot_sees_maintenance" PASS "ombor boti rejimni o'qidi" || check "warehouse_bot_sees_maintenance" FAIL "$r"
r=$(cd "$ROOT/artifacts/distribution-bot" && env -u RAILWAY_DATABASE_URL DATABASE_URL="$DSN" \
    python3 -c "from system_mode import read_system_mode as f; print(f()['mode'])" 2>&1 | tail -1)
[[ "$r" == maintenance ]] && check "distribution_bot_sees_maintenance" PASS "agent boti rejimni o'qidi" || check "distribution_bot_sees_maintenance" FAIL "$r"

echo "== 7. Yozishni qayta ochish (maintenance-off) =="
step_time "7_maintenance_off" "${PSQL[@]}" "$DSN" -v reference="'rehearsal-$RUN'" -v changed_by="'rehearsal'" \
  -f "$HERE/sql/maintenance-off.sql" > "$OUT/maintenance-off.txt"
r=$(as_app "UPDATE public.products SET name = name WHERE id = -1")
[[ -z "$r" ]] && check "app_write_after_off" PASS "yozish qayta ochildi, guard trigger qolmadi" || check "app_write_after_off" FAIL "$r"

echo "== 8. Rollback repetitsiyasi (production bilan AYNAN bir xil: scripts/cutover/rollback.sh) =="
# Migratsiya qoldig'ini taqlid qilamiz: backup'da yo'q obyekt rollbackdan keyin qolmasligi kerak.
as_writer "CREATE TABLE IF NOT EXISTS public.cutover_rollback_probe (id int)" >/dev/null
# Rollback paytida bazaga ulanib turgan "eski yozuvchi" — swap uni uzishi kerak.
( "${PSQL[@]}" "$DSN" -c "SELECT pg_sleep(120)" >/dev/null 2>&1 ) & SLEEPER=$!
BASE="postgresql://postgres@127.0.0.1:$CLONE_PORT"
export STAMP="$(date +%Y%m%d%H%M%S)"
T0=$(date +%s.%N)
NEWDB=$(bash "$HERE/rollback.sh" prepare "$BASE" clone "$OUT/pre-migration.dump" 2>"$OUT/rollback-prepare.err"); rc=$?
printf '%s\t%.2f\t%s\n' "8_rollback_prepare" "$(echo "$(date +%s.%N) - $T0" | bc)" "$rc" >> "$TIMINGS"
if [[ $rc -ne 0 ]]; then
  check "rollback_prepare" FAIL "rc=$rc $(head -c 300 "$OUT/rollback-prepare.err")"
else
  r=$(as_app "UPDATE public.products SET name = name WHERE id = -1")
  [[ "$r" == *SYSTEM_MAINTENANCE* ]] && check "rollback_current_db_frozen" PASS "rollback boshida joriy baza yozishdan yopildi" \
    || check "rollback_current_db_frozen" FAIL "$r"
  "${TOOLS[@]}" fingerprint --dsn "$(clone_dsn "$NEWDB")" --out "$OUT/fp-3-rollback-candidate.json"
  if d=$("${TOOLS[@]}" diff --pre "$OUT/fp-1-premigration.json" --post "$OUT/fp-3-rollback-candidate.json"); then
    check "rollback_candidate_identical" PASS "tiklangan nomzod baza backup bilan bir xil (swapdan oldin)"
  else check "rollback_candidate_identical" FAIL "$d"; fi
  T0=$(date +%s.%N)
  OLDDB=$(bash "$HERE/rollback.sh" swap "$BASE" clone "$NEWDB" 2>"$OUT/rollback-swap.err"); rc=$?
  printf '%s\t%.2f\t%s\n' "8_rollback_swap" "$(echo "$(date +%s.%N) - $T0" | bc)" "$rc" >> "$TIMINGS"
  if [[ $rc -ne 0 ]]; then check "rollback_swap" FAIL "rc=$rc $(head -c 300 "$OUT/rollback-swap.err")"
  else
    wait "$SLEEPER" 2>/dev/null; kill -0 "$SLEEPER" 2>/dev/null && check "rollback_swap_disconnects" FAIL "eski ulanish uzilmadi" \
      || check "rollback_swap_disconnects" PASS "ulanib turgan eski sessiya uzildi, swap $OLDDB → $NEWDB"
    "${TOOLS[@]}" fingerprint --dsn "$DSN" --out "$OUT/fp-3-rollback.json"
    if d=$("${TOOLS[@]}" diff --pre "$OUT/fp-1-premigration.json" --post "$OUT/fp-3-rollback.json"); then
      check "rollback_restores_premigration" PASS "rollbackdan keyin barcha jadvallar va tarixiy hisobotlar backup bilan bir xil"
    else check "rollback_restores_premigration" FAIL "$d"; fi
    r=$(as_app "SELECT to_regclass('public.cutover_rollback_probe') IS NULL")
    [[ "$r" == t ]] && check "rollback_drops_migration_objects" PASS "migratsiya yaratgan obyekt rollbackdan keyin yo'q" \
      || check "rollback_drops_migration_objects" FAIL "public.cutover_rollback_probe qolib ketdi"
    r=$(as_app "UPDATE public.products SET name = name WHERE id = -1")
    [[ "$r" == *SYSTEM_MAINTENANCE* ]] && check "rollback_keeps_write_freeze" PASS "tiklangan baza maintenance holatida ochildi" \
      || check "rollback_keeps_write_freeze" FAIL "tiklangan bazada yozuv to'sig'i yo'q: $r"
    crit "8_rollback_maintenance_off" "${PSQL[@]}" "$DSN" -v reference="'rollback-$RUN'" -v changed_by="'rehearsal'" \
      -f "$HERE/sql/maintenance-off.sql" > /dev/null
    r=$(as_app "UPDATE public.products SET name = name WHERE id = -1")
    [[ -z "$r" ]] && check "rollback_reopen_writes" PASS "maintenance-off'dan keyin yozuv ochildi" || check "rollback_reopen_writes" FAIL "$r"
  fi
fi
kill "$SLEEPER" 2>/dev/null

echo "== 9. Qabul shartlari (8.5) =="
python3 - "$OUT/acceptance.json" "$RESULTS" "$MIGRATION" <<'PY' >> "$RESULTS"
import json, sys
acc = json.load(open(sys.argv[1])) if open(sys.argv[1]).read().strip() else []
checks = {}
for line in open(sys.argv[2]):
    n, st, *_ = line.rstrip("\n").split("\t") + [""]
    checks[n] = st
migration = sys.argv[3] == "1"
for a in acc:
    st, detail = a["status"], a["detail"]
    if st == "SEE_SMOKE":
        sm = [v for k, v in checks.items() if k.startswith("api_vs_sql_")]
        st = "PASS" if sm and all(v == "PASS" for v in sm) else "FAIL"
        detail = "smoke: API = SQL (xomashyo, mahsulot, konteyner kg)"
    # Eslatma: migration_rerun_noop qabul sharti 2/7 uchun dalil EMAS — ular faqat
    # ilova replay/harakatlar soni testi dalili (--evidence) bilan PASS bo'ladi.
    # Migratsiyasiz (infratuzilma) repetitsiyada joriy bazadagi FAIL — bu boshlang'ich
    # holat (BASELINE), cutover natijasi emas; migratsiya bor bo'lsa — haqiqiy FAIL.
    if st == "FAIL" and not migration:
        st = "BASELINE"
        detail = "migratsiyadan OLDINGI holat: " + detail
    print(f"acceptance_{a['n']}\t{st}\t{a['title']} — {detail}")
PY
tail -n 7 "$RESULTS" | sed 's/^/  /'

echo; echo "== Vaqtlar (s) =="; cat "$TIMINGS"
echo; echo "Natijalar: $OUT"
FAILS=$(awk -F'\t' '$2=="FAIL"' "$RESULTS" | wc -l)
OPEN=$(awk -F'\t' '$2=="PENDING"||$2=="SKIPPED"||$2=="BASELINE"' "$RESULTS" | wc -l)
echo "FAIL: $FAILS; baholanmagan (PENDING/SKIPPED/BASELINE): $OPEN"
if (( FAILS > 0 )); then echo "NATIJA: NO-GO"; echo NO-GO > "$OUT/verdict"; exit 1; fi
if (( OPEN > 0 || MIGRATION == 0 )); then
  echo "NATIJA: FAQAT INFRATUZILMA — cutover uchun tayyor EMAS (GO so'rash mumkin emas)"
  echo INFRA-ONLY > "$OUT/verdict"; exit 2
fi
echo "NATIJA: CUTOVER-READY"; echo CUTOVER-READY > "$OUT/verdict"; exit 0
