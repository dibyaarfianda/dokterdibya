// A staff member's own tanggungan (read only). Everything else lives under /api/drug-audit.
const express = require('express');
const { verifyToken } = require('../middleware/auth');
const liabilityService = require('../services/StaffLiabilityService');
const logger = require('../utils/logger');

const router = express.Router();

router.get('/mine', verifyToken, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        const data = await liabilityService.listMine(String(req.user.id));
        res.json({ success: true, data });
    } catch (error) {
        logger.error('Staff liability list failed', { message: error?.message });
        res.status(500).json({ success: false, message: 'Gagal memuat tanggungan' });
    }
});

module.exports = router;
