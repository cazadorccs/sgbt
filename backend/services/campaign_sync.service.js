function hydrateCampaignsIntoLocalDb(db, payload) {
  const campaigns = Array.isArray(payload?.campaigns) ? payload.campaigns : [];
  const campaignCombos = Array.isArray(payload?.campaign_combos) ? payload.campaign_combos : [];
  const comboIds = new Set(db.prepare('SELECT id FROM combos').all().map(row => row.id));
  const distributionPointIds = new Set(
    db.prepare('SELECT id FROM distribution_points').all().map(row => row.id)
  );
  const campaignIds = new Set();
  const errors = [];
  let hydratedCampaigns = 0;
  let skippedComboLinks = 0;

  const insertCampaign = db.prepare(`
    INSERT INTO delivery_campaigns (
      id, name, description, start_date, end_date, combo_id, target_group,
      distribution_point_id, status, notification_sent, created_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      description = excluded.description,
      start_date = excluded.start_date,
      end_date = excluded.end_date,
      combo_id = excluded.combo_id,
      target_group = excluded.target_group,
      distribution_point_id = excluded.distribution_point_id,
      status = excluded.status,
      notification_sent = excluded.notification_sent
  `);

  for (const campaign of campaigns) {
    try {
      insertCampaign.run(
        campaign.id,
        campaign.name,
        campaign.description || '',
        campaign.start_date,
        campaign.end_date,
        comboIds.has(campaign.combo_id) ? campaign.combo_id : null,
        campaign.target_group || 'all',
        distributionPointIds.has(campaign.distribution_point_id)
          ? campaign.distribution_point_id
          : null,
        campaign.status || 'programada',
        campaign.notification_sent || 0,
        campaign.created_at || new Date().toISOString()
      );
      campaignIds.add(campaign.id);
      hydratedCampaigns++;
    } catch (error) {
      errors.push({ id: campaign.id, message: error.message });
    }
  }

  const insertCampaignCombo = db.prepare(`
    INSERT OR IGNORE INTO campaign_combos (campaign_id, combo_id, distribution_point_id)
    VALUES (?, ?, ?)
  `);

  for (const link of campaignCombos) {
    if (!campaignIds.has(link.campaign_id) || !comboIds.has(link.combo_id)) {
      skippedComboLinks++;
      continue;
    }

    try {
      insertCampaignCombo.run(
        link.campaign_id,
        link.combo_id,
        distributionPointIds.has(link.distribution_point_id)
          ? link.distribution_point_id
          : null
      );
    } catch (error) {
      skippedComboLinks++;
    }
  }

  return { hydratedCampaigns, skippedComboLinks, errors };
}

module.exports = { hydrateCampaignsIntoLocalDb };
