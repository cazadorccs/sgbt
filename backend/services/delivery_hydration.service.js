function syncRemoteDeliveries(db, snapshot) {
  if (!snapshot || snapshot.ok !== true || !Array.isArray(snapshot.rows)) {
    return { skipped: true, synced: 0 };
  }

  const rows = snapshot.rows;
  if (rows.length === 0) {
    // An empty snapshot is not permission to erase offline/local delivery history.
    return { skipped: false, synced: 0 };
  }

  const insertDelivery = db.prepare(`
    INSERT OR IGNORE INTO deliveries (
      id, entitlement_id, worker_id, distribution_point_id, delivered_by_user_id,
      verification_method, signature_proof, challenge_nonce, is_offline_sync,
      delivered_at, campaign_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const markClaimed = db.prepare(
    "UPDATE daily_entitlements SET status = 'claimed' WHERE id = ?"
  );

  const syncTransaction = db.transaction(deliveryRows => {
    let synced = 0;
    for (const delivery of deliveryRows) {
      const result = insertDelivery.run(
        delivery.id,
        delivery.entitlement_id,
        delivery.worker_id,
        delivery.distribution_point_id,
        delivery.delivered_by_user_id || null,
        delivery.verification_method || 'passkey_qr',
        delivery.signature_proof || null,
        delivery.challenge_nonce || null,
        delivery.is_offline_sync ? 1 : 0,
        delivery.delivered_at,
        delivery.campaign_id || null
      );
      synced += result.changes || 0;
      if (delivery.entitlement_id) markClaimed.run(delivery.entitlement_id);
    }
    return synced;
  });

  return { skipped: false, synced: syncTransaction(rows) };
}

module.exports = { syncRemoteDeliveries };
