import type { PoolClient } from "pg";
import type { Metric } from "./topmartFinance";

/** Documentary views only. Never rebuild FIFO, infer payments or write balances. */
export async function readFinanceDocuments(
  client: Pick<PoolClient, "query">,
  config: { customer_id: number; central_warehouse_id: number },
  from: string, to: string,
) {
  const args = [config.customer_id, config.central_warehouse_id, from, to];
  const diyor = await client.query(`
    SELECT s.id::text reference,s.created_at::text date,
      'Diyor kirim hujjati #'||s.id label,s.total_amount::text value,
      COALESCE(s.currency,'Noma’lum') unit,
      SUM(s.total_amount) OVER(PARTITION BY s.currency)::text total
    FROM sales s WHERE s.customer_id=$1 AND s.topmart_warehouse_id IN ($2, (SELECT old.id FROM warehouses old JOIN warehouses current_wh ON current_wh.id=$2 AND current_wh.name='C-08' WHERE old.name='C-03'))
      AND s.created_at >= ($3::date::timestamp AT TIME ZONE 'Asia/Tashkent')
      AND s.created_at < (($4::date+1)::timestamp AT TIME ZONE 'Asia/Tashkent')
    ORDER BY s.created_at,s.id`, args);
  const external = await client.query(`
    SELECT r.id::text reference,r.received_at::text date,
      r.reference||' / '||r.supplier||' / '||r.product_name||
      ' / harakat #'||r.stock_movement_id label,
      r.total_cost::text value,'UZS' unit,SUM(r.total_cost) OVER()::text total
    FROM distribution.topmart_external_purchase_receipts r
    WHERE r.c03_warehouse_id IN ($1, (SELECT old.id FROM warehouses old JOIN warehouses current_wh ON current_wh.id=$1 AND current_wh.name='C-08' WHERE old.name='C-03'))
      AND r.received_at >= ($2::date::timestamp AT TIME ZONE 'Asia/Tashkent')
      AND r.received_at < (($3::date+1)::timestamp AT TIME ZONE 'Asia/Tashkent')
    ORDER BY r.received_at,r.id`,[config.central_warehouse_id,from,to]);
  const payments = await client.query(`
    SELECT p.currency,SUM(p.amount)::text value FROM sale_payments p
    JOIN sales s ON s.id=p.sale_id
    WHERE s.customer_id=$1 AND s.topmart_warehouse_id IN ($2, (SELECT old.id FROM warehouses old JOIN warehouses current_wh ON current_wh.id=$2 AND current_wh.name='C-08' WHERE old.name='C-03'))
      AND p.created_at >= ($3::date::timestamp AT TIME ZONE 'Asia/Tashkent')
      AND p.created_at < (($4::date+1)::timestamp AT TIME ZONE 'Asia/Tashkent')
    GROUP BY p.currency ORDER BY p.currency`,args);
  const costs = await client.query(`
    SELECT a.id::text reference,s.created_at::text date,
      'Savdo #'||s.id||' / satr #'||st.id||' / kirim #'||r.id||
      ' ('||r.reference||') / '||r.product_name||
      ' / ajratilgan miqdor: '||a.allocated_quantity label,
      a.allocated_cost::text value,'UZS' unit,
      SUM(a.allocated_cost) OVER()::text total
    FROM distribution.topmart_external_cost_allocations a
    JOIN distribution.topmart_external_purchase_receipts r
      ON r.id=a.receipt_id AND r.product_id=a.product_id
    JOIN distribution.savdo_tafsilot st ON st.id=a.savdo_tafsilot_id AND st.savdo_id=a.savdo_id
    JOIN distribution.savdolar s ON s.id=st.savdo_id
    WHERE r.c03_warehouse_id IN ($1, (SELECT old.id FROM warehouses old JOIN warehouses current_wh ON current_wh.id=$1 AND current_wh.name='C-08' WHERE old.name='C-03')) AND COALESCE(s.status,'active') IN ('active','posted')
      AND substring(s.created_at,1,10) BETWEEN $2 AND $3
    ORDER BY s.created_at,s.id,st.id,a.id`,[config.central_warehouse_id,from,to]);
  const totals = (rows: {unit:string;total:string}[]) =>
    [...new Map(rows.map(r=>[r.unit,{currency:r.unit,value:r.total}])).values()];
  const reconciliation = await client.query(`
    SELECT 'nasiya:'||n.id reference,n.created_at::text date,
      COALESCE(d.nomi,'Noma’lum do‘kon')||' / joriy qarz (davrga bog‘liq emas)' label,
      n.qoldiq::text value,'UZS' unit FROM distribution.nasiya n
      LEFT JOIN distribution.dokonlar d ON d.id=n.dokon_id WHERE n.qoldiq>0
    UNION ALL
    SELECT 'avans:'||b.id,''::text,
      COALESCE(d.nomi,'Noma’lum do‘kon')||' / joriy avans (davrga bog‘liq emas)',
      b.balans::text,'UZS' FROM distribution.mijoz_balans b
      LEFT JOIN distribution.dokonlar d ON d.id=b.dokon_id WHERE b.balans>0
    UNION ALL
    SELECT 'yigim:'||p.id,p.created_at::text,
      COALESCE(d.nomi,'Noma’lum do‘kon')||' / davrdagi pul yig‘imi',
      p.summa::text,'UZS' FROM distribution.pul_olish p
      LEFT JOIN distribution.dokonlar d ON d.id=p.dokon_id
      WHERE substring(p.created_at,1,10) BETWEEN $1 AND $2
    ORDER BY label,reference`,[from,to]);
  const metrics: Metric[] = [
    {id:"diyorPurchases",title:"Diyordan qayd etilgan xaridlar",scope:"period",status:"partial",
      formula:"Top Mart mijoziga va markaziy omboriga bog‘langan kirim hujjatlari jami",
      source:"sales → distribution.topmart_config",
      note:"Diyor daromadi Top Mart uchun xarid hisoblanadi. Bu to‘lov yoki sotilgan tovar tannarxi emas. Tarixiy hujjatlar to‘liqligi tasdiqlanmagan; valyutalar alohida.",
      values:totals(diyor.rows),details:diyor.rows},
    {id:"externalPurchases",title:"Tashqi xarid hujjatlari",scope:"period",status:"recorded",
      formula:"Davrdagi markaziy ombor kirimlarining total_cost yig‘indisi",
      source:"distribution.topmart_external_purchase_receipts",
      note:"UZSdagi xarid hujjatlari; to‘langan summa yoki yetkazib beruvchi qarzi emas. Harakat raqami tafsilotda. Hujjatlar tarixining to‘liqligi audit qilinmagan.",
      values:totals(external.rows),details:external.rows},
    {id:"documentedExternalCost",title:"Hujjatga bog‘langan tashqi sotuv tannarxi",scope:"period",
      status:costs.rows.length ? "partial" : "unavailable",
      formula:"Faol sotuv satriga va asl kirimga bog‘langan mavjud allocated_cost yig‘indisi",
      source:"topmart_external_cost_allocations → topmart_external_purchase_receipts; savdo_tafsilot → savdolar",
      note:"Faqat mavjud taqsimot hujjatlari. Umumiy tannarx emas: Diyor tovarlari, yetishmayotgan taqsimotlar va qaytarishlar qamrovi tasdiqlanmagan. Shu summadan umumiy foyda hisoblanmaydi.",
      values:totals(costs.rows),details:costs.rows},
    {id:"reconciliation",title:"Qarz, avans va yig‘imlarni solishtirish",scope:"current",
      status:"unavailable",formula:"Hujjatlarni alohida ko‘rsatish; joriy qarzdan davr yig‘imi ayirilmaydi",
      source:"distribution.nasiya; distribution.mijoz_balans; distribution.pul_olish",
      note:"Tafsilotlarda joriy qarz/avans va tanlangan davr yig‘imlari alohida belgilangan. To‘lov–qarz–avans bog‘lanishi va boshlang‘ich qoldiq to‘liq tasdiqlanmagan: solishtirish natijasi hamda farq hisoblanmaydi. Bularni qo‘shib jami pul deb qabul qilmang.",
      values:[],details:reconciliation.rows},
  ];
  return {metrics,payments:payments.rows};
}
