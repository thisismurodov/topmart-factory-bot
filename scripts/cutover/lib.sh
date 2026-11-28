# shellcheck shell=bash
# Cutover repetitsiyasi uchun umumiy yordamchilar.
# Lokal PG18 klaster: faqat 127.0.0.1:${CLONE_PORT}, fsync=off (faqat repetitsiya).
# Muhim: Replit sandbox tool-chaqiruvi tugaganda fon jarayonlarini o'ldiradi —
# klasterni ishga tushirish, ishlatish va to'xtatish BITTA buyruq ichida bo'lsin.

PG18_BIN="${PG18_BIN:-$(ls -d /nix/store/*-postgresql-18*/bin 2>/dev/null | grep -v -- '-dev\|-lib\|-doc\|-man' | head -1)}"
[ -x "$PG18_BIN/pg_dump" ] || { echo "PG18 binaries topilmadi (PG18_BIN)"; exit 1; }
export PATH="$PG18_BIN:$PATH"

CLONE_ROOT="${CLONE_ROOT:-/tmp/cutover-pg}"
CLONE_PORT="${CLONE_PORT:-55432}"

# Replit muhitidagi PG* o'zgaruvchilari lokal ulanishlarni boshqa bazaga
# yo'naltirib yubormasligi uchun tozalanadi (PGDATABASE=heliumdb kabi).
unset PGHOST PGPORT PGUSER PGPASSWORD PGDATABASE PGSSLMODE

clone_dsn() { echo "postgresql://postgres@127.0.0.1:${CLONE_PORT}/${1:-clone}"; }

start_local_cluster() {
  rm -rf "$CLONE_ROOT"; mkdir -p "$CLONE_ROOT"
  initdb -D "$CLONE_ROOT/data" -U postgres -A trust >/dev/null
  pg_ctl -D "$CLONE_ROOT/data" -l "$CLONE_ROOT/server.log" -w \
    -o "-c listen_addresses=127.0.0.1 -c port=${CLONE_PORT} -c unix_socket_directories=${CLONE_ROOT} -c fsync=off -c max_connections=60" \
    start >/dev/null
}

stop_local_cluster() {
  pg_ctl -D "$CLONE_ROOT/data" -m fast stop >/dev/null 2>&1 || true
}

# step_time <name> <command...>  — buyruq vaqtini o'lchab $TIMINGS faylga yozadi.
step_time() {
  local name="$1"; shift
  local t0 t1 rc
  t0=$(date +%s.%N)
  "$@"; rc=$?
  t1=$(date +%s.%N)
  printf '%s\t%.2f\t%s\n' "$name" "$(echo "$t1 - $t0" | bc)" "$rc" >> "${TIMINGS:-/dev/null}"
  echo "  ⏱ $name: $(printf '%.2f' "$(echo "$t1 - $t0" | bc)") s (rc=$rc)"
  return $rc
}
