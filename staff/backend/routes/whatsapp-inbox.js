'use strict';

// Pesan WhatsApp (staff, read only). There is no route here that sends anything.
const express = require('express');

function createWhatsAppInboxRouter({
    auth = require('../middleware/auth'),
    inbox = require('../services/WhatsAppInbox').createWhatsAppInbox(),
    logger = require('../utils/logger')
} = {}) {
    const router = express.Router();

    router.get('/', auth.verifyToken, auth.requirePermission('whatsapp_inbox.view'), async (req, res) => {
        res.set('Cache-Control', 'no-store');
        try {
            const result = await inbox.list({ before: req.query.before, limit: req.query.limit });
            res.json({ success: true, ...result });
        } catch (error) {
            // Never the message text or a phone number.
            logger.error(`[WhatsAppInbox] list failed code=${(error && error.code) || 'unknown'}`);
            res.status(500).json({ success: false, message: 'Gagal memuat pesan WhatsApp' });
        }
    });

    return router;
}

module.exports = { createWhatsAppInboxRouter };
