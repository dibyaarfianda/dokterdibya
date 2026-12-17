const express = require('express');
const router = express.Router();
const db = require('../db');
const logger = require('../utils/logger');
const { verifyPatientToken, verifyStaffToken, requirePermission } = require('../middleware/auth');
const multer = require('multer');
const r2Storage = require('../services/r2Storage');
const firebase = require('../services/firebase');
const { createPatientNotification } = require('./patient-notifications');

// Configure multer for memory storage
const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024 }, // 5MB limit
    fileFilter: (req, file, cb) => {
        const allowedTypes = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
        if (allowedTypes.includes(file.mimetype)) {
            cb(null, true);
        } else {
            cb(new Error('Hanya file gambar (JPG, PNG, GIF, WebP) yang diperbolehkan'), false);
        }
    }
});

// WhatsApp broadcast service (lazy; tests inject a fake)
let broadcast = null;
function getBroadcast() {
    if (!broadcast) {
        broadcast = require('../services/WhatsAppBroadcast').getWhatsAppBroadcast();
    }
    return broadcast;
}

function extractUserField(value) {
    if (value === undefined || value === null) {
        return null;
    }
    const text = String(value).trim();
    return text.length ? text : null;
}

function resolveUserId(payload) {
    if (!payload || typeof payload !== 'object') {
        return null;
    }

    const primary = extractUserField(payload.uid)
        || extractUserField(payload.id)
        || extractUserField(payload.user_id)
        || extractUserField(payload.email)
        || extractUserField(payload.sub);
    if (primary) {
        return primary;
    }

    if (payload.user && typeof payload.user === 'object') {
        return resolveUserId(payload.user);
    }

    if (Array.isArray(payload.identities)) {
        for (const entry of payload.identities) {
            const extracted = resolveUserId(entry);
            if (extracted) {
                return extracted;
            }
        }
    }

    return null;
}

function resolveUserName(payload) {
    if (!payload || typeof payload !== 'object') {
        return null;
    }

    const primary = extractUserField(payload.name)
        || extractUserField(payload.displayName)
        || extractUserField(payload.fullName);
    if (primary) {
        return primary;
    }

    if (payload.user && typeof payload.user === 'object') {
        return resolveUserName(payload.user);
    }

    return null;
}

// Upload image for announcement (staff only)
router.post('/upload-image', verifyStaffToken, requirePermission('announcements.create'), upload.single('image'), async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ success: false, message: 'No image file provided' });
        }

        // Check if R2 is configured
        if (!r2Storage.isR2Configured()) {
            return res.status(500).json({ success: false, message: 'R2 storage is not configured' });
        }

        // Upload to R2
        const result = await r2Storage.uploadFile(
            req.file.buffer,
            req.file.originalname,
            req.file.mimetype,
            'announcements' // folder in R2
        );

        // Use signed URL with 7 days expiry (max for S3 v4 signature)
        // Images will need to be re-fetched/regenerated after expiry
        const signedUrl = await r2Storage.getSignedDownloadUrl(result.key, 604800); // 7 days

        logger.info('Announcement image uploaded to R2', { key: result.key, size: req.file.size });

        res.json({
            success: true,
            image_url: signedUrl,
            key: result.key
        });
    } catch (error) {
        logger.error('Error uploading announcement image:', error);
        res.status(500).json({ success: false, message: error.message });
    }
});

// Get all active announcements (public - for patient dashboard)
router.get('/active', async (req, res) => {
    try {
        const patientId = req.query.patient_id; // Optional: to check if patient liked

        // Check if new columns exist by querying information_schema
        let hasNewColumns = false;
        try {
            const [columns] = await db.query(
                `SELECT COUNT(*) as count FROM information_schema.COLUMNS
                 WHERE TABLE_SCHEMA = DATABASE()
                 AND TABLE_NAME = 'announcements'
                 AND COLUMN_NAME IN ('image_url', 'formatted_content', 'content_type')`
            );
            hasNewColumns = columns[0].count === 3;
        } catch (e) {
            console.log('Could not check columns, assuming basic schema:', e.message);
        }

        // Build query based on available columns
        let selectColumns = 'id, title, message, created_by_name, priority, created_at, COALESCE(like_count, 0) as like_count';
        if (hasNewColumns) {
            selectColumns = 'id, title, message, image_url, formatted_content, content_type, created_by_name, priority, created_at, COALESCE(like_count, 0) as like_count';
        }

        const [announcements] = await db.query(
            `SELECT ${selectColumns}
             FROM announcements
             WHERE status = 'active'
             ORDER BY
                CASE priority
                    WHEN 'urgent' THEN 1
                    WHEN 'important' THEN 2
                    WHEN 'normal' THEN 3
                END,
                created_at DESC
             LIMIT 10`
        );

        // If patient_id provided, check which announcements they liked
        if (patientId) {
            const [likes] = await db.query(
                'SELECT announcement_id FROM announcement_likes WHERE patient_id = ?',
                [patientId]
            );
            const likedIds = new Set(likes.map(l => l.announcement_id));
            announcements.forEach(a => {
                a.liked_by_me = likedIds.has(a.id);
            });
        }

        res.json({ success: true, data: announcements });
    } catch (error) {
        console.error('Error fetching active announcements:', error);
        res.status(500).json({ success: false, message: error.message });
    }
});

// Toggle like on announcement (patient)
router.post('/:id/like', verifyPatientToken, async (req, res) => {
    try {
        const announcementId = req.params.id;
        const patient_id = req.patient?.patientId || req.patient?.id;

        if (!patient_id) {
            return res.status(400).json({ success: false, message: 'Patient ID required' });
        }

        // Check if already liked
        const [existing] = await db.query(
            'SELECT id FROM announcement_likes WHERE announcement_id = ? AND patient_id = ?',
            [announcementId, patient_id]
        );

        let liked = false;
        if (existing.length > 0) {
            // Unlike - remove the like
            await db.query(
                'DELETE FROM announcement_likes WHERE announcement_id = ? AND patient_id = ?',
                [announcementId, patient_id]
            );
            await db.query(
                'UPDATE announcements SET like_count = GREATEST(0, COALESCE(like_count, 0) - 1) WHERE id = ?',
                [announcementId]
            );
        } else {
            // Like - add new like
            await db.query(
                'INSERT INTO announcement_likes (announcement_id, patient_id) VALUES (?, ?)',
                [announcementId, patient_id]
            );
            await db.query(
                'UPDATE announcements SET like_count = COALESCE(like_count, 0) + 1 WHERE id = ?',
                [announcementId]
            );
            liked = true;
        }

        // Get updated like count
        const [result] = await db.query(
            'SELECT COALESCE(like_count, 0) as like_count FROM announcements WHERE id = ?',
            [announcementId]
        );

        res.json({
            success: true,
            liked: liked,
            like_count: result[0]?.like_count || 0
        });
    } catch (error) {
        console.error('Error toggling like:', error);
        res.status(500).json({ success: false, message: error.message });
    }
});

// WhatsApp estimate (staff only). Must stay before GET /:id (that route has no auth).
router.get('/whatsapp-estimate', verifyStaffToken, requirePermission('announcements.create'), async (req, res) => {
    try {
        const wa = getBroadcast();
        const estimate = await wa.estimate();
        res.json({
            success: true,
            live: Boolean(wa.isLive()),
            recipients: estimate.recipients,
            cost_idr: estimate.cost_idr,
            days: estimate.days
        });
    } catch (error) {
        logger.error('Error estimating WhatsApp announcement broadcast', { code: error && error.code });
        res.status(500).json({ success: false, message: 'Perkiraan WhatsApp belum dapat dihitung.' });
    }
});

// Get all announcements (staff only)
router.get('/', verifyStaffToken, requirePermission('announcements.view'), async (req, res) => {
    try {
        const [announcements] = await db.query(
            `SELECT * FROM announcements 
             ORDER BY created_at DESC`
        );

        let waCounts = null;
        try {
            waCounts = await getBroadcast().counts(announcements.map(a => a.id));
        } catch (waError) {
            logger.warn('Could not load WhatsApp counts for announcements', { code: (waError && waError.code) || 'error' });
        }
        announcements.forEach(a => {
            // counts() keys by String(id). No broadcast row and no messages = never sent to WhatsApp.
            const entry = waCounts && waCounts.get(String(a.id));
            const untouched = !entry || (!entry.status && !entry.queued && !entry.sent && !entry.failed);
            a.whatsapp = untouched ? null : entry;
        });
        
        res.json({ success: true, data: announcements });
    } catch (error) {
        console.error('Error fetching announcements:', error);
        res.status(500).json({ success: false, message: error.message });
    }
});

// Get single announcement
router.get('/:id', async (req, res) => {
    try {
        const [announcements] = await db.query(
            'SELECT * FROM announcements WHERE id = ?',
            [req.params.id]
        );
        
        if (announcements.length === 0) {
            return res.status(404).json({ success: false, message: 'Announcement not found' });
        }
        
        res.json({ success: true, data: announcements[0] });
    } catch (error) {
        console.error('Error fetching announcement:', error);
        res.status(500).json({ success: false, message: error.message });
    }
});

// Create announcement (staff only)
router.post('/', verifyStaffToken, requirePermission('announcements.create'), async (req, res) => {
    try {
        const { title, message, image_url, formatted_content, content_type, priority, status } = req.body;
        const whatsappRequested = req.body.send_whatsapp === true;
        const userId = resolveUserId(req.user)
            || extractUserField(req.body?.created_by)
            || extractUserField(req.body?.createdBy);
        const userName = resolveUserName(req.user)
            || extractUserField(req.body?.created_by_name)
            || extractUserField(req.user?.email)
            || 'dr. Dibya Arfianda, SpOG, M.Ked.Klin.';

        if (!title || !message) {
            return res.status(400).json({
                success: false,
                message: 'Title and message are required'
            });
        }

        if (!userId) {
            logger.warn('Announcements create missing user identity', {
                path: req.path,
                method: req.method,
                tokenPayload: req.user || null,
            });
            return res.status(401).json({
                success: false,
                message: 'Tidak dapat mengenali akun. Silakan login ulang dan coba lagi.'
            });
        }

        // Check if new columns exist using information_schema
        let hasNewColumns = false;
        try {
            const [columns] = await db.query(
                `SELECT COUNT(*) as count FROM information_schema.COLUMNS
                 WHERE TABLE_SCHEMA = DATABASE()
                 AND TABLE_NAME = 'announcements'
                 AND COLUMN_NAME IN ('image_url', 'formatted_content', 'content_type')`
            );
            hasNewColumns = columns[0].count === 3;
        } catch (e) {
            console.log('Could not check columns, assuming basic schema:', e.message);
        }

        let result;

        if (hasNewColumns) {
            // Use new schema with image and formatting support
            [result] = await db.query(
                `INSERT INTO announcements (title, message, image_url, formatted_content, content_type,
                                           created_by, created_by_name, priority, status)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    title,
                    message,
                    image_url || null,
                    formatted_content || null,
                    content_type || 'plain',
                    userId,
                    userName,
                    priority || 'normal',
                    status || 'active'
                ]
            );
        } else {
            // Use basic schema (backward compatibility)
            console.log('Using basic announcement schema (new columns not available)');
            [result] = await db.query(
                `INSERT INTO announcements (title, message, created_by, created_by_name, priority, status)
                 VALUES (?, ?, ?, ?, ?, ?)`,
                [
                    title,
                    message,
                    userId,
                    userName,
                    priority || 'normal',
                    status || 'active'
                ]
            );
        }

        const [newAnnouncementResult] = await db.query(
            'SELECT * FROM announcements WHERE id = ?',
            [result.insertId]
        );

        const newAnnouncement = newAnnouncementResult[0];

        // Emit Socket.IO event if announcement is active
        if (newAnnouncement.status === 'active' && req.app.get('io')) {
            req.app.get('io').to('authenticated').emit('announcement:new', newAnnouncement);
            logger.info('Emitted announcement:new event', { id: newAnnouncement.id, title: newAnnouncement.title });
        }

        // Send push notifications to all patients if announcement is active
        if (newAnnouncement.status === 'active') {
            sendAnnouncementToAllPatients(newAnnouncement).catch(err => {
                logger.error('Error sending announcement notifications:', err);
            });
        }

        // Optional WhatsApp broadcast: never awaited, never fails the create
        let whatsappQueued = false;
        if (whatsappRequested && newAnnouncement.status === 'active') {
            try {
                const wa = getBroadcast();
                if (wa.isLive()) {
                    whatsappQueued = true;
                    Promise.resolve()
                        .then(() => wa.enqueue({ id: newAnnouncement.id, title: newAnnouncement.title }, userId))
                        .catch(err => {
                            logger.error('WhatsApp announcement enqueue failed', {
                                announcementId: newAnnouncement.id,
                                message: err && err.message
                            });
                        });
                }
            } catch (waError) {
                whatsappQueued = false;
                logger.error('WhatsApp announcement enqueue failed', {
                    announcementId: newAnnouncement.id,
                    message: waError && waError.message
                });
            }
        }

        res.json({
            success: true,
            message: 'Announcement created successfully',
            data: newAnnouncement,
            whatsapp: { requested: whatsappRequested, queued: whatsappQueued }
        });
    } catch (error) {
        console.error('Error creating announcement:', error);
        res.status(500).json({ success: false, message: error.message });
    }
});

// Update announcement (staff only)
router.put('/:id', verifyStaffToken, requirePermission('announcements.edit'), async (req, res) => {
    try {
        const { title, message, image_url, formatted_content, content_type, priority, status } = req.body;
        const { id } = req.params;
        const userId = resolveUserId(req.user)
            || extractUserField(req.body?.updated_by)
            || extractUserField(req.body?.created_by)
            || extractUserField(req.body?.createdBy);

        if (!userId) {
            logger.warn('Announcements update missing user identity', {
                path: req.path,
                method: req.method,
                tokenPayload: req.user || null,
            });
            return res.status(401).json({
                success: false,
                message: 'Tidak dapat mengenali akun. Silakan login ulang dan coba lagi.'
            });
        }

        // Check if new columns exist using information_schema
        let hasNewColumns = false;
        try {
            const [columns] = await db.query(
                `SELECT COUNT(*) as count FROM information_schema.COLUMNS
                 WHERE TABLE_SCHEMA = DATABASE()
                 AND TABLE_NAME = 'announcements'
                 AND COLUMN_NAME IN ('image_url', 'formatted_content', 'content_type')`
            );
            hasNewColumns = columns[0].count === 3;
        } catch (e) {
            console.log('Could not check columns, assuming basic schema:', e.message);
        }

        // Read the row first: a changed title or a non-active status stops the WhatsApp broadcast
        let stopWhatsApp = false;
        try {
            const [existingRows] = await db.query('SELECT * FROM announcements WHERE id = ?', [id]);
            const existing = existingRows && existingRows[0];
            if (existing) {
                const titleChanged = title !== undefined && title !== null
                    && String(title).trim() !== String(existing.title || '').trim();
                stopWhatsApp = titleChanged || status !== 'active';
            }
        } catch (readError) {
            logger.warn('Could not read announcement before update', { id, message: readError && readError.message });
        }

        let result;

        if (hasNewColumns) {
            // Use new schema with image and formatting support
            [result] = await db.query(
                `UPDATE announcements
                 SET title = ?, message = ?, image_url = ?, formatted_content = ?,
                     content_type = ?, priority = ?, status = ?
                 WHERE id = ?`,
                [title, message, image_url || null, formatted_content || null,
                 content_type || 'plain', priority, status, id]
            );
        } else {
            // Use basic schema (backward compatibility)
            console.log('Using basic announcement schema (new columns not available)');
            [result] = await db.query(
                `UPDATE announcements
                 SET title = ?, message = ?, priority = ?, status = ?
                 WHERE id = ?`,
                [title, message, priority, status, id]
            );
        }

        if (result.affectedRows === 0) {
            return res.status(404).json({
                success: false,
                message: 'Announcement not found'
            });
        }

        const [updated] = await db.query(
            'SELECT * FROM announcements WHERE id = ?',
            [id]
        );

        const updatedAnnouncement = updated[0];

        if (stopWhatsApp) {
            try {
                await getBroadcast().stop(updatedAnnouncement.id);
            } catch (stopError) {
                logger.warn('Could not stop WhatsApp broadcast on update', { id, message: stopError && stopError.message });
            }
        }

        // Emit Socket.IO event if announcement is active
        if (updatedAnnouncement.status === 'active' && req.app.get('io')) {
            req.app.get('io').to('authenticated').emit('announcement:updated', updatedAnnouncement);
            logger.info('Emitted announcement:updated event', { id: updatedAnnouncement.id, title: updatedAnnouncement.title });
        }

        res.json({
            success: true,
            message: 'Announcement updated successfully',
            data: updatedAnnouncement
        });
    } catch (error) {
        console.error('Error updating announcement:', error);
        res.status(500).json({ success: false, message: error.message });
    }
});

// Delete announcement (staff only)
router.delete('/:id', verifyStaffToken, requirePermission('announcements.delete'), async (req, res) => {
    try {
        try {
            await getBroadcast().stop(req.params.id);
        } catch (stopError) {
            logger.warn('Could not stop WhatsApp broadcast on delete', { id: req.params.id, message: stopError && stopError.message });
        }

        const [result] = await db.query(
            'DELETE FROM announcements WHERE id = ?',
            [req.params.id]
        );

        if (result.affectedRows === 0) {
            return res.status(404).json({
                success: false,
                message: 'Announcement not found'
            });
        }

        res.json({
            success: true,
            message: 'Announcement deleted successfully'
        });
    } catch (error) {
        console.error('Error deleting announcement:', error);
        res.status(500).json({ success: false, message: error.message });
    }
});

/**
 * Send announcement notification to all patients
 * Creates patient_notifications entries and sends FCM push notifications
 * @param {Object} announcement - The announcement object
 */
async function sendAnnouncementToAllPatients(announcement) {
    try {
        // Get all active patients
        const [patients] = await db.query(`
            SELECT id, fcm_token FROM patients
            WHERE status != 'deleted' OR status IS NULL
        `);

        if (patients.length === 0) {
            logger.info('No patients to send announcement to');
            return;
        }

        logger.info(`Sending announcement to ${patients.length} patients`, {
            announcementId: announcement.id
        });

        // Determine icon based on priority
        let icon = 'fa fa-bullhorn';
        let iconColor = 'text-info';
        if (announcement.priority === 'urgent') {
            icon = 'fa fa-exclamation-triangle';
            iconColor = 'text-danger';
        } else if (announcement.priority === 'important') {
            icon = 'fa fa-exclamation-circle';
            iconColor = 'text-warning';
        }

        // Create notification for each patient (in batches)
        const batchSize = 100;
        for (let i = 0; i < patients.length; i += batchSize) {
            const batch = patients.slice(i, i + batchSize);

            // Insert notifications for batch
            const values = batch.map(p => [
                p.id,
                'announcement',
                announcement.title,
                announcement.message.length > 200 ? announcement.message.substring(0, 199).trimEnd() + '…' : announcement.message,
                '/info-terbaru.html',
                icon,
                iconColor,
                1 // popup_on_open: shown once as a pop up on the patient's next portal open
            ]);

            const placeholders = values.map(() => '(?, ?, ?, ?, ?, ?, ?, ?)').join(', ');
            const flatValues = values.flat();

            await db.query(`
                INSERT INTO patient_notifications
                (patient_id, type, title, message, link, icon, icon_color, popup_on_open)
                VALUES ${placeholders}
            `, flatValues);
        }

        logger.info(`Created ${patients.length} patient notifications for announcement`);

        // Send push notifications to all devices (Web Push + FCM) via unified service
        try {
            const pushService = require('../services/pushNotificationService');
            const pushResult = await pushService.sendToAll(
                announcement.title,
                announcement.message.substring(0, 100),
                {
                    type: 'announcement',
                    announcement_id: String(announcement.id),
                    priority: announcement.priority || 'normal',
                    url: '/info-terbaru.html'
                }
            );
            logger.info(`Push broadcast: ${pushResult.sent} sent, ${pushResult.failed} failed`);
        } catch (pushError) {
            logger.warn('Push broadcast failed:', pushError.message);
        }

    } catch (error) {
        logger.error('Error in sendAnnouncementToAllPatients:', error);
        throw error;
    }
}

// Test seam: inject a fake WhatsApp broadcast (null restores the real singleton)
router.__setWhatsAppBroadcastForTest = (fake) => { broadcast = fake || null; };

module.exports = router;
