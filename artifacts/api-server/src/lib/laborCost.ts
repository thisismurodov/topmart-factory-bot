/**
 * Mahsulotning 1 o'lchov birligi (kg yoki dona) uchun MAOSH STAVKASI — barcha foyda/marja
 * hisoblarida (mahsulotlar ro'yxati, hisobotlar, bosh sahifa) bitta manba.
 *
 * - ROLE_BASED_KG + bo'lim (line_id) + bo'limda rollar sozlangan: bo'lim rollari stavkalari
 *   yig'indisi; «product_rate_pooled» rol uchun mahsulotning o'z stavkasi (products.rate) olinadi
 *   (Kurtka, Reja ip). Masalan Shlanka 1 «pooled» 2500/kg.
 * - Aks holda (PRODUCT_RATE, bo'limsiz yoki rollarsiz bo'lim): products.rate.
 *
 * Bot maoshni ham shunday to'laydi: pooled → jami birlik × bo'lim stavkasi,
 * product_rate_pooled → Σ(birlik × mahsulot stavkasi).
 */
export function laborRateSql(alias = "p"): string {
  return `(CASE
      WHEN ${alias}.payroll_method = 'ROLE_BASED_KG' AND ${alias}.line_id IS NOT NULL
           AND EXISTS (SELECT 1 FROM line_role_config lrc WHERE lrc.line_id = ${alias}.line_id)
      THEN COALESCE((SELECT SUM(CASE WHEN lrc.pay_mode IN ('product_rate_pooled', 'product_rate_individual')
                                     THEN COALESCE(${alias}.rate, 0) ELSE lrc.rate END)
                       FROM line_role_config lrc WHERE lrc.line_id = ${alias}.line_id), 0)
      ELSE COALESCE(${alias}.rate, 0)
    END)`;
}

/**
 * 1 birlik mahsulot (1 kg yoki 1 dona) MAOSH XARAJATI, UZS.
 * kg mahsulot yoki maoshi kg da hisoblanadigan dona mahsulot (Shlanka CF: dona sotiladi,
 * partiya kg bilan) → stavka × og'irlik; qolgan dona → stavka.
 */
export function laborCostSql(alias = "p"): string {
  return `(${laborRateSql(alias)}
    * CASE WHEN ${alias}.rate_type = 'kg'
                OR (${alias}.payroll_method = 'ROLE_BASED_KG' AND ${alias}.unit_type = 'kg')
           THEN COALESCE(NULLIF(${alias}.weight, 0), 1) ELSE 1 END)`;
}
