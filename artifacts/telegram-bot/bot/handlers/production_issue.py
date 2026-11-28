"""«➖ Chiqim» → maqsad tanlash va «Ishlab chiqarish» oqimi (#283, faqat cutoverdan keyin).

Konteyner → mahsulot → profil ruxsatlari bo'yicha maqsad tugmalari:
  🏭 Ishlab chiqarish (can_be_used_in_production) / 💰 Sotuv (can_be_sold) / 🔄 Ko‘chirish.
Ishlab chiqarish: tayyor mahsulot (ID-retsept) → qoldiq tekshiruvi (retseptdan OLDIN;
DM-001 mashina va C-03 hisobga olinmaydi) → TO‘XTATISH yoki BERISH (+ sabab) → retsept,
standart, me'yorlar → bo'lim (faqat xodim biriktirilganlari) → kg + qop → tasdiq →
bitta TRANSFER konteyner → bo'lim joyi (production_order_id bilan).

Har bir klaviatura o'z tokeni bilan: eskirgan tugma boshqa tanlovga tushmaydi. Ruxsat va
qoldiq serverda (production_ledger) qayta tekshiriladi.
"""
from __future__ import annotations

import secrets
from decimal import Decimal, InvalidOperation

from telegram import InlineKeyboardButton, InlineKeyboardMarkup, Update
from telegram.ext import ContextTypes

from ..database import get_user_role
from ..production_ledger import (
    REASON_CODES, REASON_LABELS, LedgerError, cancel_production_order, issue_to_production,
    lines_with_workers, outputs_for_component, product_profile, purpose_options, recipe_for,
    stock_check, stock_for_warehouse,
)

# Holatlar inventory.py dagi range() bilan to'qnashmasligi uchun 100+.
(PR_PURPOSE, PR_OUTPUT, PR_DECIDE, PR_REASON, PR_NOTE, PR_LINE, PR_KG, PR_BAGS, PR_CONFIRM) = range(100, 109)
INV_MAIN = 0

PURPOSE_LABELS = {"PRODUCTION": "🏭 Ishlab chiqarish", "SALE": "💰 Sotuv", "TRANSFER": "🔄 Ko‘chirish"}


def _fmt(v) -> str:
    s = f"{float(v):,.3f}".replace(",", " ").rstrip("0").rstrip(".")
    return s or "0"


def _st(ctx) -> dict:
    return ctx.user_data.setdefault("prod_issue", {})


def _kb(prefix: str, tok: str, items: list[tuple[str, str]], cancel: bool = True) -> InlineKeyboardMarkup:
    rows = [[InlineKeyboardButton(label, callback_data=f"{prefix}:{tok}:{val}")] for val, label in items]
    if cancel:
        rows.append([InlineKeyboardButton("❌ Bekor", callback_data=f"{prefix}:{tok}:cancel")])
    return InlineKeyboardMarkup(rows)


def _take(q_data: str, prefix: str, ctx) -> str | None:
    """'{prefix}:{token}:{qiymat}' — token joriy klaviaturaniki bo'lsagina qiymat qaytadi."""
    parts = (q_data or "").split(":", 2)
    st = _st(ctx)
    if len(parts) != 3 or parts[0] != prefix or parts[1] != st.get("tok"):
        return None
    return parts[2]


def _new_tok(ctx) -> str:
    tok = secrets.token_hex(3)
    _st(ctx)["tok"] = tok
    return tok


def _actor(update: Update) -> str:
    user = get_user_role(update.effective_chat.id)
    return user["worker_name"] if user else str(update.effective_chat.id)


# ── 1. Maqsad tugmalari (inventory.chiqim_product_cb chaqiradi) ─────────────────
async def show_purposes(q, ctx, warehouse_id: int, warehouse_name: str, product_id: int) -> int:
    row = next((r for r in stock_for_warehouse(warehouse_id) if int(r["product_id"]) == product_id), None)
    if not row:
        await q.edit_message_text("⚠️ Bu joyda mahsulot qolmagan. Qaytadan boshlang.")
        return INV_MAIN
    opts = purpose_options(product_id)
    ctx.user_data["prod_issue"] = {
        "wh_id": warehouse_id, "wh_name": warehouse_name, "pid": product_id, "pname": row["product"],
        "unit": row["unit_type"], "avail_kg": str(row["weight_kg"]), "avail_q": str(row["quantity"]),
        "key": f"bot-porder:{secrets.token_hex(10)}",
    }
    if not opts:
        await q.edit_message_text("⚠️ Mahsulot faol emas — chiqim qilinmaydi.")
        return INV_MAIN
    tok = _new_tok(ctx)
    await q.edit_message_text(
        f"📦 {row['product']}\n🏬 {warehouse_name}: {_fmt(row['weight_kg'])} kg · {_fmt(row['quantity'])} dona/qop\n\n"
        "Chiqim maqsadini tanlang:",
        reply_markup=_kb("cpur", tok, [(o, PURPOSE_LABELS[o]) for o in opts]),
    )
    return PR_PURPOSE


async def purpose_cb(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    q = update.callback_query
    await q.answer()
    val = _take(q.data, "cpur", ctx)
    if val is None:
        await q.edit_message_text("⚠️ Tugma eskirgan. Chiqimni qaytadan boshlang.")
        return INV_MAIN
    if val == "cancel":
        await q.edit_message_text("❌ Bekor.")
        return INV_MAIN
    st = _st(ctx)
    if val not in purpose_options(st["pid"]):  # ruxsat tugma ko'rsatilgandan keyin o'chirilgan bo'lishi mumkin
        await q.edit_message_text("❌ Bu maqsad uchun profil ruxsati yo‘q. Ombor o‘zgarmadi.")
        return INV_MAIN
    if val == "SALE":
        await q.edit_message_text(
            "💰 Sotuv mavjud savdo jarayoni orqali rasmiylashtiriladi: asosiy menyu → «🛒 Savdo».\n"
            "Ombor bu yerda o‘zgarmadi.")
        return INV_MAIN
    if val == "TRANSFER":
        from .inventory import start_transfer_from_chiqim
        return await start_transfer_from_chiqim(q, ctx, st["wh_id"], st["wh_name"], st["pname"])
    outs = outputs_for_component(st["pid"])
    if not outs:
        await q.edit_message_text("⚠️ Bu xomashyo hech bir mahsulot retseptida yo‘q. Admin retseptni kiritsin.")
        return INV_MAIN
    st["outputs"] = [{"id": int(o["id"]), "name": o["name"], "unit": o["unit_type"]} for o in outs]
    tok = _new_tok(ctx)
    await q.edit_message_text(
        f"🏭 {st['pname']} — qaysi mahsulot ishlab chiqariladi?",
        reply_markup=_kb("pro", tok, [(str(i), o["name"]) for i, o in enumerate(st["outputs"])]),
    )
    return PR_OUTPUT


# ── 2. Tayyor mahsulot → qoldiq tekshiruvi (retseptdan oldin) ──────────────────
async def output_cb(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    q = update.callback_query
    await q.answer()
    val = _take(q.data, "pro", ctx)
    st = _st(ctx)
    if val is None or (val != "cancel" and (not val.isdigit() or int(val) >= len(st.get("outputs", [])))):
        await q.edit_message_text("⚠️ Tugma eskirgan. Chiqimni qaytadan boshlang.")
        return INV_MAIN
    if val == "cancel":
        await q.edit_message_text("❌ Bekor.")
        return INV_MAIN
    out = st["outputs"][int(val)]
    st["output"] = out
    sc = stock_check(out["id"])
    if sc["total"] <= 0:
        await q.edit_message_text(f"📦 {out['name']}: omborlarda qoldiq yo‘q.")
        return await _show_recipe_and_lines(q.message.reply_text, ctx)
    unit = sc["unit"]
    lines = [f"  • {r['warehouse']}: {_fmt(r['weight_kg'] if unit == 'kg' else r['quantity'])} {unit}"
             for r in sc["rows"]]
    st["stock_total"] = str(sc["total"])
    tok = _new_tok(ctx)
    await q.edit_message_text(
        f"📦 {out['name']} — qoldiq (DM-001 va C-03 hisobga olinmagan):\n" + "\n".join(lines)
        + f"\nJami: {_fmt(sc['total'])} {unit}\n\n"
        "Ushbu mahsulot omborda mavjud. Ishlab chiqarishni davom ettirmoqchimisiz?",
        reply_markup=_kb("prd", tok, [("STOP", "⛔ JARAYONNI TO‘XTATISH"),
                                      ("GO", "✅ ISHLAB CHIQARISHGA BERISH")], cancel=False),
    )
    return PR_DECIDE


async def decide_cb(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    q = update.callback_query
    await q.answer()
    val = _take(q.data, "prd", ctx)
    st = _st(ctx)
    if val not in ("STOP", "GO"):
        await q.edit_message_text("⚠️ Tugma eskirgan. Chiqimni qaytadan boshlang.")
        return INV_MAIN
    if val == "STOP":
        try:
            order = cancel_production_order(component_id=st["pid"], output_id=st["output"]["id"],
                                            source_wh=st["wh_id"], idempotency_key=st["key"],
                                            created_by=_actor(update))
        except LedgerError as e:
            await q.edit_message_text(f"❌ {e}")
            return INV_MAIN
        await q.edit_message_text(
            f"⛔ Jarayon to‘xtatildi. Topshiriq #{order['id']} bekor qilindi — ombor o‘zgarmadi.")
        return INV_MAIN
    tok = _new_tok(ctx)
    await q.edit_message_text(
        "Sababni tanlang:",
        reply_markup=_kb("prr", tok, [(c, REASON_LABELS[c]) for c in REASON_CODES]),
    )
    return PR_REASON


async def reason_cb(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    q = update.callback_query
    await q.answer()
    val = _take(q.data, "prr", ctx)
    st = _st(ctx)
    if val is None or (val != "cancel" and val not in REASON_CODES):
        await q.edit_message_text("⚠️ Tugma eskirgan. Chiqimni qaytadan boshlang.")
        return INV_MAIN
    if val == "cancel":
        await q.edit_message_text("❌ Bekor.")
        return INV_MAIN
    st["reason"] = val
    st["tok"] = None
    if val == "OTHER":
        await q.edit_message_text("✍️ Sababni yozing (izoh majburiy):")
        return PR_NOTE
    await q.edit_message_text(f"Sabab: {REASON_LABELS[val]}")
    return await _show_recipe_and_lines(q.message.reply_text, ctx)


async def note_msg(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    text = (update.message.text or "").strip()
    if not text:
        await update.message.reply_text("⚠️ Izoh bo‘sh bo‘lmasin. Sababni yozing:")
        return PR_NOTE
    _st(ctx)["note"] = text[:500]
    return await _show_recipe_and_lines(update.message.reply_text, ctx)


# ── 3. Retsept, standart, me'yor → bo'lim ──────────────────────────────────────
async def _show_recipe_and_lines(send, ctx) -> int:
    st = _st(ctx)
    out = st["output"]
    prof = product_profile(out["id"]) or {}
    rec = recipe_for(out["id"])
    base = "1 kg" if out["unit"] == "kg" else "1 dona"
    rtext = "\n".join(f"  • {r['name']}: {_fmt(r['qty_per_unit'])} {r['unit']} / {base}" for r in rec) or "  —"
    norms = []
    if prof.get("standard_text"):
        norms.append(f"Standart: {prof['standard_text']}")
    if prof.get("technical_requirements"):
        norms.append(f"Texnik talablar: {prof['technical_requirements']}")
    if prof.get("norm_output_per_input"):
        norms.append(f"Me’yor: 1 birlik xomashyodan {_fmt(prof['norm_output_per_input'])} {out['unit']}")
    if prof.get("unit_weight_kg"):
        norms.append(f"1 dona vazni: {_fmt(prof['unit_weight_kg'])} kg")
    if prof.get("waste_pct") is not None:
        norms.append(f"Kutilgan chiqindi: {_fmt(prof['waste_pct'])}%")
    lines = lines_with_workers()
    st["lines"] = [{"id": int(l["id"]), "name": l["name"], "workers": list(l["workers"])} for l in lines]
    msg = (f"🧾 Retsept — {out['name']}:\n{rtext}\n" + ("\n".join(norms) + "\n" if norms else "")
           + "\n🏭 Bo‘limni tanlang (faqat xodim biriktirilganlar):")
    if not lines:
        await send(msg.rsplit("\n", 1)[0] + "\n\n⚠️ Xodim biriktirilgan bo‘lim yo‘q. Ombor o‘zgarmadi.")
        return INV_MAIN
    tok = _new_tok(ctx)
    await send(msg, reply_markup=_kb("prl", tok, [(str(i), l["name"]) for i, l in enumerate(st["lines"])]))
    return PR_LINE


async def line_cb(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    q = update.callback_query
    await q.answer()
    val = _take(q.data, "prl", ctx)
    st = _st(ctx)
    if val is None or (val != "cancel" and (not val.isdigit() or int(val) >= len(st.get("lines", [])))):
        await q.edit_message_text("⚠️ Tugma eskirgan. Chiqimni qaytadan boshlang.")
        return INV_MAIN
    if val == "cancel":
        await q.edit_message_text("❌ Bekor.")
        return INV_MAIN
    line = st["lines"][int(val)]
    st["line"] = line
    st["tok"] = None
    workers = ", ".join(line["workers"])
    if st["unit"] == "kg":
        prompt = f"⚖️ Necha kg beriladi? (bor: {_fmt(st['avail_kg'])} kg)"
    else:
        prompt = f"📊 Necha dona beriladi? (bor: {_fmt(st['avail_q'])} dona)"
    await q.edit_message_text(f"🏭 Bo‘lim: {line['name']}\n👷 Xodimlar: {workers}\n\n{prompt}")
    return PR_KG


def _parse_pos(text: str) -> Decimal | None:
    try:
        v = Decimal((text or "").strip().replace(",", "."))
    except InvalidOperation:
        return None
    return v if v.is_finite() and v > 0 else None


async def kg_msg(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    st = _st(ctx)
    v = _parse_pos(update.message.text)
    avail = Decimal(st["avail_kg"] if st["unit"] == "kg" else st["avail_q"])
    if v is None:
        await update.message.reply_text("⚠️ Musbat son kiriting:")
        return PR_KG
    if v > avail:
        await update.message.reply_text(f"⚠️ Joyda faqat {_fmt(avail)} bor. Qaytadan kiriting:")
        return PR_KG
    st["amount"] = str(v)
    if st["unit"] == "kg":
        await update.message.reply_text(f"🧺 Necha qop/o‘ram? (bor: {_fmt(st['avail_q'])}; yo‘q bo‘lsa 0)")
        return PR_BAGS
    st["bags"] = 0
    return await _confirm(update.message.reply_text, ctx)


async def bags_msg(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    st = _st(ctx)
    text = (update.message.text or "").strip()
    if not text.isdigit():
        await update.message.reply_text("⚠️ Qop sonini butun son bilan kiriting (0 yoki musbat):")
        return PR_BAGS
    bags = int(text)
    if Decimal(bags) > Decimal(st["avail_q"]):
        await update.message.reply_text(f"⚠️ Joyda faqat {_fmt(st['avail_q'])} qop bor. Qaytadan kiriting:")
        return PR_BAGS
    st["bags"] = bags
    return await _confirm(update.message.reply_text, ctx)


async def _confirm(send, ctx) -> int:
    st = _st(ctx)
    amt = (f"{_fmt(st['amount'])} kg · {st['bags']} qop" if st["unit"] == "kg"
           else f"{_fmt(st['amount'])} dona")
    reason = REASON_LABELS.get(st.get("reason") or "", "—")
    if st.get("note"):
        reason += f" ({st['note']})"
    tok = _new_tok(ctx)
    await send(
        "✅ Tasdiqlang — ishlab chiqarishga chiqim:\n\n"
        f"📦 {st['pname']}: {amt}\n🏬 {st['wh_name']} → 🏭 {st['line']['name']}\n"
        f"🎯 Mahsulot: {st['output']['name']}\n📝 Sabab: {reason}",
        reply_markup=_kb("prc", tok, [("yes", "✅ Tasdiqlash")]),
    )
    return PR_CONFIRM


async def confirm_cb(update: Update, ctx: ContextTypes.DEFAULT_TYPE) -> int:
    q = update.callback_query
    await q.answer()
    val = _take(q.data, "prc", ctx)
    st = _st(ctx)
    if val is None and st.get("done_order"):
        return INV_MAIN  # ikkinchi bosish: natija allaqachon ko'rsatilgan
    if val != "yes":
        await q.edit_message_text("❌ Bekor." if val == "cancel" else "⚠️ Tugma eskirgan.")
        return INV_MAIN
    kg = st["unit"] == "kg"
    try:
        order = issue_to_production(
            component_id=st["pid"], output_id=st["output"]["id"], source_wh=st["wh_id"],
            line_id=st["line"]["id"], weight_kg=st["amount"] if kg else 0, bags=st.get("bags", 0),
            quantity=0 if kg else st["amount"], reason_code=st.get("reason"), note=st.get("note"),
            idempotency_key=st["key"], created_by=_actor(update))
    except LedgerError as e:
        await q.edit_message_text(f"❌ Bajarilmadi: {e}\nOmbor o‘zgarmadi.")
        return INV_MAIN
    st["done_order"] = order["id"]
    amt = f"{_fmt(st['amount'])} kg · {st.get('bags', 0)} qop" if kg else f"{_fmt(st['amount'])} dona"
    head = "ℹ️ Bu chiqim avval bajarilgan." if order.get("replayed") else "✅ Ishlab chiqarishga berildi!"
    await q.edit_message_text(
        f"{head}\n\nTopshiriq #{order['id']}\n📦 {st['pname']} — {amt}\n"
        f"🏬 {st['wh_name']} → 🏭 {st['line']['name']}\n🎯 {st['output']['name']}")
    return INV_MAIN


def production_states() -> dict:
    from telegram.ext import CallbackQueryHandler, MessageHandler, filters as f
    return {
        PR_PURPOSE: [CallbackQueryHandler(purpose_cb, pattern=r"^cpur:")],
        PR_OUTPUT:  [CallbackQueryHandler(output_cb, pattern=r"^pro:")],
        PR_DECIDE:  [CallbackQueryHandler(decide_cb, pattern=r"^prd:")],
        PR_REASON:  [CallbackQueryHandler(reason_cb, pattern=r"^prr:")],
        PR_NOTE:    [MessageHandler(f.TEXT & ~f.COMMAND, note_msg)],
        PR_LINE:    [CallbackQueryHandler(line_cb, pattern=r"^prl:")],
        PR_KG:      [MessageHandler(f.TEXT & ~f.COMMAND, kg_msg)],
        PR_BAGS:    [MessageHandler(f.TEXT & ~f.COMMAND, bags_msg)],
        PR_CONFIRM: [CallbackQueryHandler(confirm_cb, pattern=r"^prc:")],
    }
