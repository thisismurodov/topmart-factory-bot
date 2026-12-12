import os

# ── Seed data (DB bo'sh bo'lsa shu bilan to'ldiriladi) ────────────────────────

SEED_WORKERS = [
    {"name": "Aziza",   "prefix": "AZ", "phone": "", "role": "worker"},
    {"name": "Gullola", "prefix": "GL", "phone": "", "role": "worker"},
    {"name": "Shohida", "prefix": "SH", "phone": "", "role": "worker"},
]

SEED_PRODUCTS = [
    {"name": "Oq 4 kg",      "rate_type": "kg",   "rate": 1500},
    {"name": "Oq 5 kg",      "rate_type": "kg",   "rate": 1500},
    {"name": "Oq 6 kg",      "rate_type": "kg",   "rate": 1500},
    {"name": "Tulpor",       "rate_type": "dona",  "rate": 100},
    {"name": "Shakar",       "rate_type": "dona",  "rate": 100},
    {"name": "Strupa Oq",    "rate_type": "dona",  "rate": 100},
    {"name": "Strupa Sariq", "rate_type": "dona",  "rate": 100},
    {"name": "Shroki 3.5",   "rate_type": "dona",  "rate": 100},
]

# Yagona doimiy admin chat ID (o'zgartirilmaydi)
SUPERADMIN_CHAT_ID = 1261052681

DATABASE_URL = os.environ["DATABASE_URL"]

# ── AI yordamchisi (Node API /ai/* endpointlari) ─────────────────────────────
# API_BASE_URL — Node API'ning manzili (oxirida /api bilan).
#   Replit dev: http://localhost:80/api  ·  Railway: API servisining public URL'i + /api
# AI_INTERNAL_KEY — bot ↔ API o'rtasidagi maxfiy kalit (API'dagi bilan bir xil bo'lishi shart).
API_BASE_URL    = os.environ.get("API_BASE_URL", "http://localhost:80/api")
AI_INTERNAL_KEY = os.environ.get("AI_INTERNAL_KEY", "")
# VEHICLE_DISTRIBUTION_BOT_KEY — dedicated key for the vehicle-distribution
# handoff endpoints (x-vehicle-distribution-bot-key header). NEVER reuse
# AI_INTERNAL_KEY for vehicle calls. Left empty by default; deployment sets it.
VEHICLE_DISTRIBUTION_BOT_KEY = os.environ.get("VEHICLE_DISTRIBUTION_BOT_KEY", "")
# WAREHOUSE_BOT_KEY — dedicated transport credential for Top Mart external
# purchase receipt calls. It must never fall back to AI_INTERNAL_KEY.
WAREHOUSE_BOT_KEY = os.environ.get("WAREHOUSE_BOT_KEY", "")
# OMBOR_APP_URL — ombor Mini App (artifacts/ombor) manzili. «📱 Ilovani ochish»
# inline web_app tugmasi shu manzilni ochadi. Railway'da env bilan o'rnatiladi;
# Replit dev muhitida REPLIT_DEV_DOMAIN'dan avtomatik olinadi. Bo'sh bo'lsa
# tugma bosilganda "sozlanmagan" xabari chiqadi.
OMBOR_APP_URL = os.environ.get("OMBOR_APP_URL", "").strip()
if not OMBOR_APP_URL:
    _dev_domain = os.environ.get("REPLIT_DEV_DOMAIN", "").strip()
    if _dev_domain:
        OMBOR_APP_URL = f"https://{_dev_domain}/ombor/"
# AI_HOUR — kunlik AI tahlil yuboriladigan soat (0-23, Asia/Tashkent). Standart: 20.
try:
    AI_HOUR = int(os.environ.get("AI_HOUR", "20"))
    if not 0 <= AI_HOUR <= 23:
        AI_HOUR = 20
except ValueError:
    AI_HOUR = 20


def normalize_phone(raw: str) -> str:
    digits = "".join(c for c in raw if c.isdigit())
    if digits.startswith("998") and len(digits) == 12:
        return digits
    if len(digits) == 9:
        return "998" + digits
    return digits


def calc_earnings(
    product: str,
    quantity: int,
    weight_kg: float,
    method: str | None = None,
    worker_role: str | None = None,
    worker_name: str | None = None,
) -> float:
    from .database import (
        get_products, get_product_method,
        product_line_is_config, get_line_staffed_role_rate_sum,
        get_line_role_rate_strict,
    )
    if method is None:
        method = get_product_method(product)
    # ROLE_BASED_KG + config liniya:
    #  • Partiyani kiritgan ishchi liniya roliga ega bo'lsa — FAQAT o'sha rol
    #    stavkasini ko'rsatamiz (mas. ishlab chiqaruvchi: birlik × 1125).
    #    Boshqa rollar (pochkalash, ip o'rovchi…) o'z haqini alohida oladi.
    #  • Operator/admin (liniya ishchisi emas) kiritsa — 0 chiqib qolmasligi
    #    uchun butun liniyaning ishchili rollar stavkalari yig'indisini ko'rsatamiz.
    # Mahsulot stavkali rol products.rate dan oladi; haqiqiy to'lov kun
    # yopilganda line_role_config bo'yicha hisoblanadi (bu faqat ko'rsatish uchun).
    if method == "ROLE_BASED_KG" and product_line_is_config(product):
        units = float(quantity)
        for name, rate_type, _r in get_products():
            if name == product:
                units = weight_kg if rate_type == "kg" else float(quantity)
                break
        if worker_name:
            _role, role_rate = get_line_role_rate_strict(worker_name, product)
            if _role is not None:
                return units * role_rate
        return units * get_line_staffed_role_rate_sum(product)
    # PRODUCT_RATE va config'siz ROLE_BASED_KG (legacy producer): products.rate dan.
    for name, rate_type, rate in get_products():
        if name == product:
            if rate_type == "kg":
                return weight_kg * rate
            return float(quantity) * rate
    return float(quantity) * 100
