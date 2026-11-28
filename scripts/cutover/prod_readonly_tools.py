"""cutover_tools.py ni prod bazada FAQAT o'qish rejimida ishga tushirish.

cutover_tools._conn sessiyani doim readonly=True + autocommit bilan ochadi;
bu o'ram faqat lokal-host tekshiruvini (_assert_local) o'chiradi va faqat
o'qiydigan buyruqlarga ruxsat beradi: fingerprint, acceptance.
  python3 prod_readonly_tools.py fingerprint --dsn "$DSN" --out fp.json
"""
import sys

import cutover_tools as t

if len(sys.argv) < 2 or sys.argv[1] not in ("fingerprint", "acceptance"):
    sys.exit("faqat: fingerprint | acceptance")
t._assert_local = lambda dsn: None
t.main()
