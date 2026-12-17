'use strict';
const express = require('express');
const db = require('../db');
const { verifyStaffToken, requirePermission } = require('../middleware/auth');
const { DRAFT_KEY, normalizeDraft, buildPreview } = require('../services/EstimasiBiayaDraft');
const { catalogFor } = require('../services/EstimasiBiayaCatalog');
const { PublishError, publicationStatus, publishDraft, publishedHealth } = require('../services/EstimasiBiayaPublish');
const activityLogger = require('../services/activityLogger');
const router = express.Router();
router.use((req, res, next) => ['/draft', '/preview', '/publish', '/published-status'].includes(req.path.replace(/\/$/, '')) ? next() : next('router'));
router.use(verifyStaffToken);
router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache'); res.set('Expires', '0'); next();
});
router.get('/draft', requirePermission('cost_estimates.view'), async (req, res) => {
    try {
        const [rows] = await db.query('SELECT setting_value FROM settings WHERE setting_key = ? LIMIT 1', [DRAFT_KEY]);
        const draft = normalizeDraft(rows.length ? JSON.parse(rows[0].setting_value) : {});
        res.json({ success: true, draft, publication: await publicationStatus(draft) });
    } catch (_) { res.status(500).json({ success: false, message: 'Draft gagal dimuat. Coba lagi.' }); }
});
router.put('/draft', requirePermission('cost_estimates.write'), async (req, res) => {
    try {
        const draft = normalizeDraft(req.body || {});
        draft.updated_at = new Date().toISOString();
        await db.query('INSERT INTO settings (setting_key, setting_value, description) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)', [DRAFT_KEY, JSON.stringify(draft), 'Staff-only cost estimate draft; not published']);
        res.json({ success: true, draft, publication: await publicationStatus(draft), message: 'Draft tersimpan.' });
    } catch (_) { res.status(500).json({ success: false, message: 'Draft gagal disimpan. Coba lagi.' }); }
});
router.post('/preview', requirePermission('cost_estimates.view'), async (req, res) => {
    try {
        const draft = normalizeDraft(req.body || {});
        res.json({ success: true, preview: buildPreview(draft, await catalogFor(draft)) });
    } catch (_) { res.status(500).json({ success: false, message: 'Pratinjau gagal dimuat. Coba lagi.' }); }
});
// Publishes the saved draft, never the request body.
router.post('/publish', requirePermission('cost_estimates.publish'), async (req, res) => {
    try {
        const { draft, publication } = await publishDraft({ expectedUpdatedAt: req.body?.updated_at ?? '' });
        await activityLogger.log(req.user?.id, req.user?.name, 'Publish Cost Estimate', 'Draft ' + draft.updated_at);
        res.json({ success: true, publication, message: 'Estimasi biaya sudah diterbitkan ke portal pasien.' });
    } catch (error) {
        if (error instanceof PublishError) return res.status(error.status).json({ success: false, message: error.message });
        res.status(500).json({ success: false, message: 'Estimasi biaya gagal diterbitkan. Coba lagi.' });
    }
});
// Staff warning: the published version stops working for patients when a medicine or tariff in it changes.
router.get('/published-status', requirePermission('cost_estimates.view'), async (req, res) => {
    try { res.json({ success: true, status: await publishedHealth() }); }
    catch (_) { res.status(500).json({ success: false, message: 'Status estimasi belum dapat dimuat.' }); }
});
module.exports = router;
