#!/usr/bin/env bash
# Yagona katalog migratsiyasi (#282). rehearse.sh avtomatik topadi.
#   scripts/cutover/migrate.sh "$DSN" [qo'shimcha migrate_catalog.py run argumentlari]
# Loopback bo'lmagan bazada faqat `--production` + CUTOVER_GO_REFERENCE bilan ishlaydi.
# Exit: 0 tayyor/allaqachon bajarilgan; 3 qo'lda tekshirish ro'yxati bo'sh emas; 4 tasdiqlash xatosi.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
DSN="${1:?DSN kerak}"; shift
# shellcheck source=lib.sh
source "$HERE/lib.sh"
exec python3 "$HERE/migrate_catalog.py" run --dsn "$DSN" "$@"
