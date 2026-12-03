const crypto = require('crypto');
const { db } = require('../db');
const fp = require('../services/fingerprint.service');

const enroll = async (req, res) => {
  const { worker_id } = req.body;
  if (!worker_id) return res.status(400).json({ error: 'worker_id requerido' });
  try {
    const cap = await fp.capture();
    if (!cap || typeof cap.template !== 'string' || !cap.template) {
      return res.status(502).json({ error: 'El SDK no devolvio una plantilla de huella valida.' });
    }
    const id = crypto.randomUUID();
    db.prepare('INSERT INTO fingerprint_templates (id, worker_id, template_base64, finger_index) VALUES (?,?,?,1)').run(id, worker_id, cap.template);
    res.json({ success: true, id, worker_id, quality: cap.size ?? null });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
};

const verify = async (req, res) => {
  const { worker_id } = req.body;
  if (!worker_id) return res.status(400).json({ error: 'worker_id requerido' });
  try {
    const tpl = db.prepare('SELECT template_base64 FROM fingerprint_templates WHERE worker_id=? AND status="active" LIMIT 1').get(worker_id);
    if (!tpl) return res.status(404).json({ error: 'Sin plantilla' });
    const r = await fp.verify(tpl.template_base64);
    const matched = r.match === true || (typeof r.score === 'number' && r.score > 0);
    res.json({ success: matched, score: r.score, ret: matched ? 0 : -1 });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
};

module.exports = { enroll, verify };