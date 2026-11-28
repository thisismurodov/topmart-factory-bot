"""ombor-sales.test.ts uchun bot harness: bot api_client savdo/nasiya chaqiruvlari.

  python3 ombor_sales_harness.py <funksiya> '<json kwargs>'
API_BASE_URL + WAREHOUSE_BOT_KEY test serveriga qaraydi. Natija stdout oxirgi qatorida JSON.
"""
import json
import os
import sys

sys.path.insert(0, os.environ["BOT_DIR"])

from bot import api_client  # noqa: E402


def create_sale(payload, chat_id):
    ok, body, status = api_client.create_sale(payload, chat_id)
    return {"ok": ok, "body": body, "status": status, "definite": api_client.is_definite_reject(status)}


def add_sale_payment(sale_id, amount, operation_key, chat_id):
    ok, body, status = api_client.add_sale_payment(sale_id, amount, operation_key, chat_id)
    return {"ok": ok, "body": body, "status": status, "definite": api_client.is_definite_reject(status)}


def classify(status):
    return {"definite": api_client.is_definite_reject(status)}


FUNCS = {"create_sale": create_sale, "add_sale_payment": add_sale_payment, "classify": classify}

if __name__ == "__main__":
    fn = FUNCS[sys.argv[1]]
    kwargs = json.loads(sys.argv[2]) if len(sys.argv) > 2 else {}
    print(json.dumps({"result": fn(**kwargs)}, default=str))
