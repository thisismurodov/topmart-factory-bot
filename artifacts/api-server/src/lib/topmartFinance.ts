import type { PoolClient } from "pg";
import { inventorySourceVia } from "./stockSource";
import { readFinanceDocuments } from "./topmartFinanceDocuments";

export function financeDates(from: unknown, to: unknown) {
  const valid = (v: unknown): v is string => typeof v === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v)) &&
    new Date(v).toISOString().slice(0, 10) === v;
  if (!valid(from) || !valid(to) || from > to)
    throw new Error("Sana oralig‘i noto‘g‘ri");
  return { from, to };
}

type Detail = { reference: string; date: string; label: string; value: string; unit: string };
type Value = { value: string; currency: string };
export type Metric = {
  id: string; title: string; status: "recorded" | "partial" | "unavailable";
  scope: "period" | "current"; formula: string; source: string; note: string;
  values: Value[]; details: Detail[];
};

/** Caller owns a read-only repeatable-read transaction. No costing rebuilds,
 * initialization, inventory inference or financial writes belong here. */
export async function readTopmartFinance(client: Pick<PoolClient, "query">, from: string, to: string) {
  const config = await client.query(`SELECT customer_id,central_warehouse_id
    FROM distribution.topmart_config WHERE id=1`);
  if (config.rows.length !== 1) throw new Error("Top Mart sozlamasi topilmadi");
  const c = config.rows[0];
  const { inv } = await inventorySourceVia(client);
  const metrics: Metric[] = [];
  const add = (m: Metric) => metrics.push(m);
  // Keep raw decimal values in SQL/string form, never add money with JS floats.
  const sales = await client.query(`SELECT s.id::text reference,
    s.created_at::text date,COALESCE(d.nomi,'Noma’lum do‘kon') label,
    s.jami_summa::text value,'UZS' unit,
    SUM(s.jami_summa::numeric) OVER ()::text total
    FROM distribution.savdolar s LEFT JOIN distribution.dokonlar d ON d.id=s.dokon_id
    WHERE COALESCE(s.status,'active') IN ('active','posted')
    AND substring(s.created_at,1,10) BETWEEN $1 AND $2 ORDER BY s.created_at,s.id`, [from, to]);
  add({id:"revenue",title:"Qayd etilgan savdo tushumi",status:"recorded",scope:"period",
    formula:"Davrdagi active/posted savdolar jami summasi",source:"distribution.savdolar",
    note:"Bu pul tushumi yoki foyda emas. Eski vaqt yozuvlari bazada saqlangan kalendar sana bo‘yicha olinadi; tasdiqlangan audit natijasi emas.",
    values:[{currency:"UZS",value:sales.rows[0]?.total ?? "0"}],details:sales.rows});
  const collections = await client.query(`SELECT p.id::text reference,p.created_at::text date,
    COALESCE(d.nomi,'Noma’lum do‘kon') label,p.summa::text value,'UZS' unit,
    SUM(p.summa::numeric) OVER ()::text total FROM distribution.pul_olish p
    LEFT JOIN distribution.dokonlar d ON d.id=p.dokon_id
    WHERE substring(p.created_at,1,10) BETWEEN $1 AND $2 ORDER BY p.created_at,p.id`,[from,to]);
  add({id:"collections",title:"Qayd etilgan pul yig‘imlari",status:"partial",scope:"period",
    formula:"Davrdagi pul_olish.summa yig‘indisi",source:"distribution.pul_olish",
    note:"Faqat pul olish yozuvlari. Naqd savdo, avans ishlatilishi va yig‘imlar to‘liq bog‘lanmagan; jami haqiqiy tushum deb qabul qilmang.",
    values:[{currency:"UZS",value:collections.rows[0]?.total ?? "0"}],details:collections.rows});
  const debts = await client.query(`SELECT n.id::text reference,n.created_at::text date,
    COALESCE(d.nomi,'Noma’lum do‘kon') label,n.qoldiq::text value,'UZS' unit,
    SUM(n.qoldiq::numeric) OVER ()::text total FROM distribution.nasiya n
    LEFT JOIN distribution.dokonlar d ON d.id=n.dokon_id
    WHERE n.qoldiq>0 ORDER BY n.created_at,n.id`);
  add({id:"receivables",title:"Mijozlarning joriy qarzi",status:"recorded",scope:"current",
    formula:"Musbat nasiya.qoldiq yig‘indisi",source:"distribution.nasiya",
    note:"Bugungi qoldiq; tanlangan davr oxiridagi qarz emas. Muddat mavjud bo‘lmasa muddati o‘tgan deb belgilanmaydi. Avans alohida.",
    values:[{currency:"UZS",value:debts.rows[0]?.total ?? "0"}],details:debts.rows});
  const supplier = await client.query(`SELECT s.id::text reference,s.created_at::text date,
    'Diyor: kirim '||s.total_amount::text||'; to‘langan deb qayd etilgan '||
      COALESCE(s.paid_amount,0)::text label,
    GREATEST(0,CASE WHEN s.debt_amount>0 THEN s.debt_amount
      ELSE s.total_amount-COALESCE(s.paid_amount,0) END)::text value,
    COALESCE(s.currency,'Noma’lum') unit
    FROM sales s WHERE s.customer_id=$1 AND s.topmart_warehouse_id IN ($2, (SELECT old.id FROM warehouses old JOIN warehouses current_wh ON current_wh.id=$2 AND current_wh.name='C-08' WHERE old.name='C-03'))
    ORDER BY s.created_at,s.id`,[c.customer_id,c.central_warehouse_id]);
  // Reuse the legacy effective-debt rule, without converting currencies or
  // pretending that paid_amount proves a documented cash disbursement.
  const payable = await client.query(`SELECT COALESCE(currency,'Noma’lum') currency,
    SUM(GREATEST(0,CASE WHEN debt_amount>0 THEN debt_amount ELSE
      total_amount-COALESCE(paid_amount,0) END))::text value
    FROM sales WHERE customer_id=$1 AND topmart_warehouse_id IN ($2, (SELECT old.id FROM warehouses old JOIN warehouses current_wh ON current_wh.id=$2 AND current_wh.name='C-08' WHERE old.name='C-03'))
    GROUP BY currency ORDER BY currency`,[c.customer_id,c.central_warehouse_id]);
  add({id:"diyor",title:"Diyor oldidagi qayd etilgan qarz",status:"partial",scope:"current",
    formula:"Har kirim bo‘yicha saqlangan qarz; aks holda max(0, jami − qayd etilgan to‘lov)",
    source:"sales + distribution.topmart_config; mavjud debts qoidasi",
    note:"Joriy holat. paid_amount alohida to‘lov hujjati bilan bir xil emas; to‘lov tarixining to‘liqligi tasdiqlanmagan. Valyutalar qo‘shilmaydi.",
    values:payable.rows,details:supplier.rows});
  const payments = await client.query(`SELECT p.id::text reference,p.created_at::text date,
    'Diyor kirimi #'||s.id::text label,p.amount::text value,p.currency unit
    FROM sale_payments p JOIN sales s ON s.id=p.sale_id
    WHERE s.customer_id=$1 AND s.topmart_warehouse_id IN ($2, (SELECT old.id FROM warehouses old JOIN warehouses current_wh ON current_wh.id=$2 AND current_wh.name='C-08' WHERE old.name='C-03'))
      AND p.created_at >= ($3::date::timestamp AT TIME ZONE 'Asia/Tashkent')
      AND p.created_at < (($4::date+1)::timestamp AT TIME ZONE 'Asia/Tashkent')
    ORDER BY p.created_at,p.id`,[c.customer_id,c.central_warehouse_id,from,to]);
  add({id:"diyorPayments",title:"Diyorga to‘lov hujjatlari",status:"partial",scope:"period",
    formula:"Tanlangan davrdagi sale_payments yozuvlari",source:"sale_payments → sales → topmart_config",
    note:"Dastlabki kirimda qayd etilgan to‘lovlar bu tarixda bo‘lmasligi mumkin. Hujjat yo‘qligi to‘lov bo‘lmaganini isbotlamaydi.",
    values:[],details:payments.rows});
  const advances = await client.query(`SELECT b.id::text reference,'' date,
    COALESCE(d.nomi,'Noma’lum do‘kon') label,b.balans::text value,'UZS' unit,
    SUM(b.balans::numeric) OVER ()::text total FROM distribution.mijoz_balans b
    LEFT JOIN distribution.dokonlar d ON d.id=b.dokon_id WHERE b.balans>0 ORDER BY b.id`);
  add({id:"advances",title:"Mijozlarning qayd etilgan avansi",status:"recorded",scope:"current",
    formula:"Musbat mijoz_balans.balans yig‘indisi",source:"distribution.mijoz_balans",
    note:"Avans yangi savdo yoki foyda emas; qarzdan yashirin ayirilmaydi.",
    values:[{currency:"UZS",value:advances.rows[0]?.total ?? "0"}],details:advances.rows});
  const stock = await client.query(`SELECT i.id::text reference,i.updated_at::text date,
    w.name||' / '||i.product label,
    i.quantity::text||' dona; '||COALESCE(i.weight_kg,0)::text||' kg' value,'' unit
    FROM ${inv} i JOIN warehouses w ON w.id=i.warehouse_id
    WHERE (i.warehouse_id=$1 OR EXISTS(SELECT 1 FROM distribution.vehicle_handoffs h
      WHERE h.source_warehouse_id IN ($1, (SELECT old.id FROM warehouses old JOIN warehouses current_wh ON current_wh.id=$1 AND current_wh.name='C-08' WHERE old.name='C-03')) AND h.vehicle_warehouse_id=i.warehouse_id
      AND h.status='stock_transferred'))
      AND (i.quantity<>0 OR COALESCE(i.weight_kg,0)<>0)
    ORDER BY w.name,i.product`,[c.central_warehouse_id]);
  add({id:"inventory",title:"Ombor aktivlarining tannarx qiymati",status:"unavailable",scope:"current",
    formula:"Har bir qolgan partiya miqdori × tasdiqlangan kirim tannarxi",
    source:"inventory; topmart_config; stock_transferred vehicle_handoffs",
    note:"C-08 va undan yuk olgan mashinalar qoldig‘i quyida. Tarixiy tannarx qamrovi to‘liq emas; joriy katalog narxi ishlatilmaydi. Transfer aktivlarni ko‘paytirmaydi.",
    values:[],details:stock.rows});
  for (const [id,title,formula,source,note] of [
    ["cashReceived","Haqiqatan kelib tushgan jami pul","Yangi pul kirimlari; avans ishlatilishi va takror yozuvlarsiz","pul_olish; savdolar; mijoz_balans","Naqd savdo, avans va pul yig‘imlari orasidagi bog‘lanish to‘liq emas. Qayd etilgan yig‘imlar bu ko‘rsatkichning o‘rnini bosmaydi."],
    ["cash","Top Mart pul mablag‘lari","Boshlang‘ich qoldiq + tasdiqlangan kirim − chiqim","pul_olish; sale_payments","Kassa/bank boshlang‘ich qoldiqlari va to‘liq pul harakatlari mavjud emas."],
    ["otherPayables","Boshqa yetkazib beruvchilar qarzi","Xarid majburiyati − to‘lovlar","topmart_external_purchase_receipts","Xarid qiymati bor, ammo to‘langan/to‘lanmaganini ajratuvchi to‘liq tarix yo‘q."],
    ["expenses","Operatsion xarajatlar","Tasdiqlangan Top Mart operatsion xarajatlari","Alohida Top Mart xarajat manbasi aniqlanmagan","Diyor maoshi va ishlab chiqarish xarajatlari bu yerga qo‘shilmaydi."],
    ["delivery","Delivery xarajatlari","Tasdiqlangan delivery xarajatlari","Moliyaviy xarajat manbasi mavjud emas","Marshrut borligi xarajat summasini isbotlamaydi."],
    ["cogs","Sotilgan mahsulotlar tannarxi","Sotuvga ajratilgan kirim partiyalarining tannarxi","topmart_external_cost_allocations; sale_items; vehicle_sale_allocations","Tashqi xaridlar uchun qisman taqsimot bor. Barcha Diyor va tashqi savdolar qamrovi tasdiqlanmagan; joriy narxdan taxmin qilinmaydi."],
    ["grossProfit","Yalpi foyda","Savdo tushumi − to‘liq tasdiqlangan sotuv tannarxi","savdolar; kirim tannarxi taqsimotlari","Tannarx qamrovi yetarli emas."],
    ["netProfit","Sof operatsion foyda","Yalpi foyda − delivery − komissiya − boshqa operatsion xarajatlar","Tasdiqlangan tannarx va Top Mart xarajatlari","Tannarx hamda xarajatlar to‘liq bo‘lmagani uchun tasdiqlangan foyda ko‘rsatilmaydi."],
  ]) add({id,title,formula,source,note,status:"unavailable",
    scope:["cash","otherPayables"].includes(id)?"current":"period",values:[],details:[]});
  const documents = await readFinanceDocuments(client, c, from, to);
  const paymentMetric = metrics.find(m => m.id === "diyorPayments")!;
  paymentMetric.values = documents.payments;
  metrics.push(...documents.metrics);
  return {from,to,asOf:new Date().toISOString(),metrics};
}
