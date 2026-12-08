function getCampaignPeriodMetrics(db, campaign, comboIds = []) {
  const scopedComboIds = [...new Set(comboIds.filter(Boolean))];
  const campaignId = campaign.id || null;
  const entitlementScope = scopedComboIds.length
    ? `AND (campaign_id = ? OR combo_id IN (${scopedComboIds.map(() => '?').join(', ')}))`
    : 'AND (campaign_id = ? OR campaign_id IS NULL)';
  const deliveryScope = scopedComboIds.length
    ? `AND (d.campaign_id = ? OR de.campaign_id = ? OR de.combo_id IN (${scopedComboIds.map(() => '?').join(', ')}))`
    : 'AND (d.campaign_id = ? OR de.campaign_id = ? OR (d.campaign_id IS NULL AND de.campaign_id IS NULL))';
  const entitlementParams = [
    campaign.start_date,
    campaign.end_date,
    campaignId,
    ...scopedComboIds
  ];

  const entitlements = db.prepare(`
    SELECT
      COUNT(DISTINCT worker_id) AS total_entitlements,
      COUNT(DISTINCT CASE WHEN status = 'claimed' THEN worker_id END) AS claimed_count,
      COUNT(DISTINCT CASE WHEN status = 'pending' THEN worker_id END) AS pending_count,
      COUNT(*) AS total_entitlement_rows,
      COUNT(CASE WHEN status = 'claimed' THEN 1 END) AS total_claimed_rows
    FROM daily_entitlements
    WHERE date(valid_date) BETWEEN date(?) AND date(?)
    ${entitlementScope}
  `).get(...entitlementParams);

  const deliveryStats = db.prepare(`
    SELECT
      COUNT(DISTINCT d.worker_id) AS delivered_workers,
      COUNT(DISTINCT d.id) AS total_deliveries,
      COALESCE(SUM(COALESCE(NULLIF(c.weight_kg, 0), 14.0)), 0) AS total_weight_kg
    FROM deliveries d
    JOIN daily_entitlements de ON d.entitlement_id = de.id
    LEFT JOIN combos c ON c.id = de.combo_id
    WHERE date(d.delivered_at, '-4 hours') BETWEEN date(?) AND date(?)
    ${deliveryScope}
  `).get(
    campaign.start_date,
    campaign.end_date,
    campaignId,
    campaignId,
    ...scopedComboIds
  );

  return { entitlements, deliveryStats };
}

module.exports = { getCampaignPeriodMetrics };
