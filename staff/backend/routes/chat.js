// Chat API Routes with Socket.io real-time support
// Save as /var/www/dokterdibya/staff/backend/routes/chat.js

const path = require('path');
const express = require('express');
const router = express.Router();
const db = require('../db');
const { validateChatMessage } = require('../middleware/validation');
const { verifyToken } = require('../middleware/auth');
const { staffInboxPush } = require('../services/StaffInboxPush');
const logger = require('../utils/logger');

const DEFAULT_HISTORY_LIMIT = 100;
const MAX_HISTORY_LIMIT = 200;
const CLIENT_MESSAGE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Newest message this staff member has read on any device; null when never recorded.
// The chat itself must keep working when this cannot be read.
async function lastReadId(staffId) {
    try {
        const [rows] = await db.query('SELECT last_read_id FROM staff_chat_reads WHERE staff_id = ?', [String(staffId)]);
        return rows[0]?.last_read_id ?? null;
    } catch (error) {
        logger.warn('Staff chat read position not loaded', { code: error?.code || 'unknown' });
        return null;
    }
}

function messageMarker(value) {
    const id = Number(value);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
}

// GET /api/chat/messages - Get recent chat messages
// Pass before_id to get the messages older than that id, after_id for the ones that follow it.
// own_ids=1: the caller's own messages carry the client_message_id they were sent with.
// All authenticated users have access to chat (no specific permission required)
router.get('/api/chat/messages', verifyToken, async (req, res) => {
    res.set('Cache-Control', 'no-store');

    const markers = {};
    for (const name of ['before_id', 'after_id']) {
        if (req.query[name] === undefined) continue;
        markers[name] = messageMarker(req.query[name]);
        if (!markers[name]) return res.status(400).json({ success: false, message: `${name} tidak valid` });
    }
    const { before_id: beforeId, after_id: afterId } = markers;
    const ownIds = req.query.own_ids === '1';

    try {
        const requestedLimit = parseInt(req.query.limit, 10);
        const limit = requestedLimit > 0 ? Math.min(requestedLimit, MAX_HISTORY_LIMIT) : DEFAULT_HISTORY_LIMIT;
        // JOIN with users table only for name and role_id (not photo_url - it's a LONGTEXT with base64 data)
        const [rows] = await db.query(
            `SELECT
                cm.id,
                cm.user_id,
                COALESCE(u.name, cm.user_name) as user_name,
                cm.user_photo,
                u.role_id,
                cm.message,
                cm.timestamp as created_at${ownIds ? ', IF(cm.user_id = ?, cm.client_message_id, NULL) as client_message_id' : ''}
            FROM chat_messages cm
            LEFT JOIN users u ON cm.user_id = u.new_id
            ${afterId ? 'WHERE cm.id > ?' : beforeId ? 'WHERE cm.id < ?' : ''}
            ORDER BY cm.id ${afterId ? 'ASC' : 'DESC'}
            LIMIT ?`,
            [...(ownIds ? [String(req.user.id)] : []), ...(afterId || beforeId ? [afterId || beforeId] : []), limit]
        );

        // Oldest first
        if (!afterId) rows.reverse();

        res.json({
            success: true,
            data: rows,
            last_read_id: req.user ? await lastReadId(req.user.id) : null
        });
    } catch (error) {
        console.error('Error fetching chat messages:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to fetch chat messages',
            error: error.message
        });
    }
});

// GET /api/chat/summary - The newest message and how many of the others' messages are unread
router.get('/api/chat/summary', verifyToken, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const staffId = String(req.user.id);
    try {
        let [[read]] = await db.query('SELECT last_read_id FROM staff_chat_reads WHERE staff_id = ?', [staffId]);
        if (!read) {
            // First look: everything until now counts as read.
            await db.query(
                'INSERT IGNORE INTO staff_chat_reads (staff_id, last_read_id) SELECT ?, COALESCE(MAX(id), 0) FROM chat_messages',
                [staffId]
            );
            [[read]] = await db.query('SELECT last_read_id FROM staff_chat_reads WHERE staff_id = ?', [staffId]);
        }
        const [[count]] = await db.query(
            'SELECT COUNT(*) AS unread FROM chat_messages WHERE id > ? AND user_id <> ?',
            [read.last_read_id, staffId]
        );
        const [[last]] = await db.query(
            `SELECT cm.id, cm.user_id, COALESCE(u.name, cm.user_name) AS user_name, cm.message, cm.timestamp AS created_at
             FROM chat_messages cm LEFT JOIN users u ON cm.user_id = u.new_id
             ORDER BY cm.id DESC LIMIT 1`
        );
        return res.json({ success: true, data: { last_message: last || null, unread_count: Number(count.unread) } });
    } catch (error) {
        logger.error('Staff chat summary failed', { code: error?.code || 'unknown' });
        return res.status(500).json({ success: false, message: 'Gagal memuat chat staf.' });
    }
});

// POST /api/chat/read - Everything up to message_id is read, on every device of this staff member
router.post('/api/chat/read', verifyToken, async (req, res) => {
    const staffId = String(req.user.id);
    const messageId = messageMarker(req.body?.message_id);
    if (!messageId) return res.status(400).json({ success: false, message: 'Pesan tidak valid' });
    try {
        // Only an existing message, and never backwards.
        await db.query(
            `INSERT INTO staff_chat_reads (staff_id, last_read_id) SELECT ?, id FROM chat_messages WHERE id = ?
             ON DUPLICATE KEY UPDATE last_read_id = GREATEST(staff_chat_reads.last_read_id, VALUES(last_read_id))`,
            [staffId, messageId]
        );
        if (router.io) router.io.to('staff').emit('chat:read', { user_id: staffId, message_id: messageId });
        return res.json({ success: true });
    } catch (error) {
        logger.error('Staff chat read position not saved', { code: error?.code || 'unknown' });
        return res.status(500).json({ success: false, message: 'Gagal menyimpan tanda terbaca.' });
    }
});

// POST /api/chat/send - Send a chat message
// All authenticated users have access to chat (no specific permission required)
router.post('/api/chat/send', verifyToken, validateChatMessage, async (req, res) => {
    try {
        const userId = req.user?.id;
        const userEmail = req.user?.email;
        const { message } = req.body;

        if (!userId) {
            return res.status(401).json({
                success: false,
                message: 'Authentication required'
            });
        }

        const clientMessageId = req.body.client_message_id;
        if (clientMessageId !== undefined && !(typeof clientMessageId === 'string' && CLIENT_MESSAGE_ID.test(clientMessageId))) {
            return res.status(400).json({ success: false, message: 'ID pesan tidak valid' });
        }
        // A resend of a stored message: answered with the stored one, nobody is told again.
        const findStored = async () => {
            const [[stored]] = await db.query(
                `SELECT id, user_id, user_name, user_photo, message, timestamp as created_at
                 FROM chat_messages WHERE user_id = ? AND client_message_id = ?`,
                [String(userId), clientMessageId]
            );
            return stored;
        };
        const replay = clientMessageId && await findStored();
        if (replay) return res.json({ success: true, message: 'Message sent successfully', data: replay, duplicate: true });

    let userName = null;
    let finalPhoto = null;
    let userRoleId = null;
    const requestPhoto = typeof req.body.user_photo === 'string' ? req.body.user_photo : null;

        try {
            const [userRows] = await db.query(
                'SELECT name, email, role_id FROM users WHERE new_id = ? LIMIT 1',
                [userId]
            );

            if (userRows.length === 0) {
                return res.status(404).json({
                    success: false,
                    message: 'User profile not found'
                });
            }

            const userRecord = userRows[0];
            userName = userRecord.name || userRecord.email || userEmail;
            finalPhoto = null; // photo stored at message-send time; avoid fetching 466KB base64 LONGTEXT
            userRoleId = userRecord.role_id || null;
            if (finalPhoto && finalPhoto.startsWith('data:')) {
                finalPhoto = null;
            }
            if (finalPhoto && finalPhoto.length > 1000) {
                finalPhoto = null;
            }
        } catch (lookupError) {
            console.warn('Failed to fetch chat user profile:', lookupError.message);
            userName = userEmail || 'Pengguna';
        }

        let result;
        try {
            [result] = await db.query(
                `INSERT INTO chat_messages (user_id, user_name, user_photo, message, timestamp${clientMessageId ? ', client_message_id' : ''}) VALUES (?, ?, ?, ?, NOW()${clientMessageId ? ', ?' : ''})`,
                [userId, userName, finalPhoto, message, ...(clientMessageId ? [clientMessageId] : [])]
            );
        } catch (error) {
            // The same send arrived twice at once: the other request stored it.
            const stored = clientMessageId && error.code === 'ER_DUP_ENTRY' && await findStored();
            if (!stored) throw error;
            return res.json({ success: true, message: 'Message sent successfully', data: stored, duplicate: true });
        }
        
        const [newMessage] = await db.query(
            'SELECT id, user_id, user_name, user_photo, message, timestamp as created_at FROM chat_messages WHERE id = ?',
            [result.insertId]
        );

        if (newMessage.length > 0) {
            if (!newMessage[0].user_name && userName) {
                newMessage[0].user_name = userName;
            }
            if (!newMessage[0].user_photo) {
                if (finalPhoto) {
                    newMessage[0].user_photo = finalPhoto;
                } else if (requestPhoto) {
                    newMessage[0].user_photo = requestPhoto;
                }
            }
            // Add role_id for badge color in chat
            newMessage[0].role_id = userRoleId;
        }

        // Emit to all connected clients via Socket.io
        if (router.io) {
            router.io.to('staff').emit('chat:message', newMessage[0]);
        }
        // Phones with the Inbox Pasien app. Never delays or fails the saved message.
        staffInboxPush.notifyStaffMessage(newMessage[0]).catch(error => {
            logger.warn('Staff chat push failed', { code: error?.code || 'unknown' });
        });
        
        res.json({
            success: true,
            message: 'Message sent successfully',
            data: newMessage[0]
        });
    } catch (error) {
        console.error('Error sending chat message:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to send message',
            error: error.message
        });
    }
});

// Export socket.io handler
router.setSocketIO = function(io) {
    router.io = io;
};

// The stored photos are up to 1 MB and the standard picture is 1.5 MB: a phone gets a small copy.
const STANDARD_PHOTO = path.join(__dirname, '../../public/images/avatarwanita.png');
const shrinkPhoto = input => require('sharp')(input).rotate().resize(108, 108, { fit: 'cover' }).webp({ quality: 80 }).toBuffer();
let standardPhoto = null;

async function sendSmallPhoto(res, photoUrl) {
    const base64 = /^data:image\/[a-zA-Z+]+;base64,(.+)$/.exec(photoUrl || '')?.[1];
    let small = null;
    if (base64) {
        try {
            small = await shrinkPhoto(Buffer.from(base64, 'base64'));
        } catch (error) {
            logger.warn('Staff photo not readable', { code: error?.code || 'unknown' });
        }
    }
    if (!small) {
        standardPhoto ||= await shrinkPhoto(STANDARD_PHOTO);
        small = standardPhoto;
    }
    res.set('Cache-Control', 'public, max-age=3600');
    return res.type('image/webp').send(small);
}

// GET /api/users/:userId/photo - Serve staff profile photo (public, no auth needed for img src)
// size=small: for the Inbox Pasien app
router.get('/api/users/:userId/photo', async (req, res) => {
    try {
        const { userId } = req.params;
        const [rows] = await db.query(
            'SELECT photo_url FROM users WHERE new_id = ? LIMIT 1',
            [userId]
        );

        if (req.query.size === 'small') return await sendSmallPhoto(res, rows[0]?.photo_url);

        if (!rows.length || !rows[0].photo_url) {
            return res.redirect('/staff/public/images/avatarwanita.png');
        }

        const photo = rows[0].photo_url;

        // If it's a relative or absolute URL path, redirect to it
        if (photo.startsWith('/') || photo.startsWith('http')) {
            return res.redirect(photo);
        }

        // If it's a base64 data URL (data:image/...), parse and serve as binary
        const match = photo.match(/^data:(image\/[a-zA-Z+]+);base64,(.+)$/);
        if (match) {
            const mimeType = match[1];
            const buffer = Buffer.from(match[2], 'base64');
            res.set('Content-Type', mimeType);
            res.set('Cache-Control', 'public, max-age=3600');
            return res.send(buffer);
        }

        // Fallback
        res.redirect('/staff/public/images/avatarwanita.png');
    } catch (err) {
        console.error('Error serving user photo:', err);
        res.redirect('/staff/public/images/avatarwanita.png');
    }
});

module.exports = router;

