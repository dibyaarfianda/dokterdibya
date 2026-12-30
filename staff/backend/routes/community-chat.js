const express = require('express');
const db = require('../db');
const { validateOperationalSchemaScope } = require('../services/OperationalSchemaValidator');
const { verifyToken, verifyStaffToken } = require('../middleware/auth');
const { requireSocketPrincipal } = require('../security/socketAccess');
const attention = require('../services/CommunityChatAttention');
const chatNotifications = require('../services/CommunityChatNotifications').createChatNotifications({
    db, push: require('../services/pushNotificationService')
});
const { loadStaffProfiles, hydrateStaffMessages } = require('../services/CommunityChatStaffProfile');
const patientInbox = require('../services/PatientInbox').createPatientInbox({
    db,
    createPatientNotification: (...args) => require('./patient-notifications').createPatientNotification(...args)
});
const { staffInboxPush } = require('../services/StaffInboxPush');

const router = express.Router();

const DEFAULT_LOBBY_SLUG = 'lobby';
const DEFAULT_ROOM_COLOR = '#2563eb';
const MAX_ROOM_NAME = 80;
const MAX_MESSAGE_LENGTH = 2000;
const CLIENT_MESSAGE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_PROFILE_BIO_LENGTH = 500;
const COMMUNITY_NICKNAME_MIN_LENGTH = 3;
const COMMUNITY_NICKNAME_MAX_LENGTH = 40;
const FORBIDDEN_NICKNAME_WORDS = [
    'kontol', 'memek', 'ngentot', 'anjing', 'bangsat', 'bajingan', 'tolol',
    'goblok', 'asu', 'jancok', 'perek', 'pelacur', 'fuck', 'fucker',
    'bitch', 'motherfucker', 'shit', 'dick', 'pussy', 'cunt'
];
const FORBIDDEN_DOCTOR_NICKNAME_MARKERS = [
    'drdibyaarfianda',
    'dokterdibyaarfianda',
    'dibyaarfianda',
    'drdibya',
    'dokterdibya',
    'dibya',
    'arfianda'
];

let ioRef = null;
let initPromise = null;

function isPatientUser(user) {
    return user?.user_type === 'patient' || user?.role === 'patient';
}

function isStaffUser(user) {
    return !isPatientUser(user);
}

async function isVipPatient(patientId) {
    const [rows] = await db.query(
        `SELECT tier
         FROM tanya_subscriptions
         WHERE patient_id = ?
           AND is_active = TRUE
           AND (expires_at IS NULL OR expires_at > NOW())
         ORDER BY created_at DESC
         LIMIT 1`,
        [patientId]
    );

    return rows.length > 0 && String(rows[0].tier || '').toLowerCase() === 'vip';
}

async function canCreateRoom(user) {
    return !!user?.id;
}

function normalizeText(text) {
    return String(text || '').trim();
}

function normalizeNicknameForMatch(value = '') {
    return String(value || '')
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]/g, '');
}

function validateCommunityNickname(value = '') {
    const nickname = normalizeText(value);
    if (!nickname) {
        return { valid: false, message: 'Nickname wajib diisi.' };
    }

    if (nickname.length < COMMUNITY_NICKNAME_MIN_LENGTH) {
        return { valid: false, message: `Nickname minimal ${COMMUNITY_NICKNAME_MIN_LENGTH} karakter.` };
    }

    if (nickname.length > COMMUNITY_NICKNAME_MAX_LENGTH) {
        return { valid: false, message: `Nickname maksimal ${COMMUNITY_NICKNAME_MAX_LENGTH} karakter.` };
    }

    const compact = normalizeNicknameForMatch(nickname);
    if (!compact) {
        return { valid: false, message: 'Nickname tidak valid.' };
    }

    if (FORBIDDEN_DOCTOR_NICKNAME_MARKERS.some((marker) => compact.includes(marker))) {
        return { valid: false, message: 'Nickname tidak boleh menyerupai nama Dr. Dibya Arfianda.' };
    }

    if (FORBIDDEN_NICKNAME_WORDS.some((word) => compact.includes(normalizeNicknameForMatch(word)))) {
        return { valid: false, message: 'Nickname mengandung kata yang tidak diperbolehkan.' };
    }

    return { valid: true, nickname };
}

function pickAllowedNickname(...candidates) {
    for (const rawCandidate of candidates) {
        const candidate = normalizeText(rawCandidate);
        if (!candidate) continue;
        const validation = validateCommunityNickname(candidate);
        if (validation.valid) return validation.nickname;
    }
    return null;
}

function toSlug(value) {
    return normalizeText(value)
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, '')
        .replace(/\s+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 60);
}

function safeColor(value) {
    const color = normalizeText(value);
    if (/^#[0-9a-fA-F]{6}$/.test(color)) return color;
    return DEFAULT_ROOM_COLOR;
}

function mapEmoticonToEmoji(message) {
    const pairs = {
        ':)': '😊',
        '(:': '😊',
        ':D': '😃',
        ':d': '😃',
        ':(': '😢',
        '):': '😢',
        ';)': '😉',
        ':P': '😛',
        ':p': '😛',
        '<3': '❤️',
        '</3': '💔',
        ':*': '😘',
        ':o': '😮',
        ':O': '😮',
        'XD': '😆',
        'xD': '😆',
        ':thumbsup:': '👍',
        ':fire:': '🔥',
        ':heart:': '❤️',
        ':check:': '✅',
        ':x:': '❌'
    };

    let result = message;
    for (const [from, to] of Object.entries(pairs)) {
        result = result.split(from).join(to);
    }
    return result;
}

async function ensureSchema() {
    return validateOperationalSchemaScope('communityChat');
}

async function getRoomBySlug(slug) {
    const [rows] = await db.query(
        `SELECT r.id, r.slug, r.name, r.description, r.color, r.is_system, r.is_archived, r.created_by, r.created_by_type,
            r.is_direct, r.direct_patient_id, r.direct_staff_id,
                p.full_name AS direct_patient_name,
                u.name AS direct_staff_name,
            (SELECT COUNT(*) FROM community_chat_room_members cm WHERE cm.room_id = r.id) AS member_count,
            r.created_at, r.updated_at
         FROM community_chat_rooms r
         LEFT JOIN patients p ON p.id = r.direct_patient_id
         LEFT JOIN users u ON u.new_id = r.direct_staff_id
         WHERE r.slug = ? AND r.is_archived = 0
         LIMIT 1`,
        [slug]
    );
    return rows[0] || null;
}

async function findActiveDirectRoom(_staffUserId, patientId) {
    const [rows] = await db.query(
        `SELECT slug
         FROM community_chat_rooms
         WHERE is_archived = 0
           AND is_direct = 1
           AND direct_patient_id = ?
         ORDER BY updated_at DESC, id DESC
         LIMIT 1`,
        [patientId]
    );

    if (rows.length === 0) return null;
    return getRoomBySlug(rows[0].slug);
}

function getRoomDisplayMeta(row, currentUserType, currentUserId) {
    if (Number(row.is_direct) !== 1) {
        return {
            name: row.name,
            description: row.description || '',
            counterpart_name: null
        };
    }

    if (currentUserType === 'patient') {
        const staffName = row.direct_staff_name || 'Staff dokterDIBYA';
        return {
            name: `Chat dengan ${staffName}`,
            description: 'Percakapan pribadi dengan staff',
            counterpart_name: staffName
        };
    }

    const patientName = row.direct_patient_name || `Pasien ${row.direct_patient_id || ''}`.trim();
    const staffName = row.direct_staff_name || 'Staff';
    return {
        name: patientName || row.name || 'Chat Pasien',
        description: String(row.direct_staff_id || '') === String(currentUserId || '')
            ? 'Percakapan pribadi dengan pasien'
            : `Percakapan pasien - dibuka oleh ${staffName}`,
        counterpart_name: patientName || null
    };
}

function canAccessRoom(room, user) {
    if (!room) return false;
    if (Number(room.is_direct) !== 1) return true;

    const userId = String(user.id);
    if (isPatientUser(user)) {
        return String(room.direct_patient_id || '') === userId;
    }

    return isStaffUser(user);
}

async function resolveUserIdentity(user) {
    const userId = String(user.id);
    const userType = isPatientUser(user) ? 'patient' : 'staff';

    let defaultName = user.name || user.full_name || user.email || 'User';
    let portalNickname = null;
    let fallbackAvatarUrl = null;
    let staffProfile = null;

    if (userType === 'patient') {
        const [rows] = await db.query(
            'SELECT full_name, photo_url FROM patients WHERE id = ? LIMIT 1',
            [userId]
        );
        if (rows.length > 0) {
            defaultName = rows[0].full_name || defaultName;
            fallbackAvatarUrl = rows[0].photo_url || null;
        }
        portalNickname = await getPatientPortalNickname(userId);
    } else {
        staffProfile = (await loadStaffProfiles(db, [userId])).get(userId);
        defaultName = staffProfile?.name || 'Staf';
        fallbackAvatarUrl = staffProfile?.avatarUrl || null;
    }

    const [profiles] = await db.query(
        `SELECT nickname, bio, avatar_url, profile_visible
         FROM community_chat_profiles
         WHERE user_id = ? AND user_type = ?
         LIMIT 1`,
        [userId, userType]
    );

    const profile = profiles[0] || null;
    const effectiveNickname = userType === 'staff' ? null : pickAllowedNickname(profile?.nickname, portalNickname);
    return {
        userId,
        userType,
        defaultName,
        nickname: effectiveNickname,
        bio: profile?.bio || '',
        avatarUrl: userType === 'staff' ? fallbackAvatarUrl : (profile?.avatar_url || fallbackAvatarUrl || null),
        profileVisible: profile ? profile.profile_visible === 1 : true
    };
}

async function getPatientPortalNickname(patientId) {
    try {
        const [rows] = await db.query(
            `SELECT nickname
             FROM patient_portal_settings
             WHERE patient_id = ?
             LIMIT 1`,
            [patientId]
        );
        return rows[0]?.nickname || null;
    } catch (error) {
        if (error && error.code === 'ER_NO_SUCH_TABLE') return null;
        throw error;
    }
}

async function touchRoomMember(room, user, identity = null) {
    if (!room || !user?.id) return null;

    const resolved = identity || await resolveUserIdentity(user);
    const displayName = attention.displayName(resolved);

    await db.query(
        `INSERT INTO community_chat_room_members
            (room_id, user_id, user_type, display_name, avatar_url)
         VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
            display_name = VALUES(display_name),
            avatar_url = VALUES(avatar_url),
            last_seen_at = CURRENT_TIMESTAMP`,
        [room.id, resolved.userId, resolved.userType, displayName, resolved.avatarUrl]
    );

    return {
        user_id: resolved.userId,
        user_type: resolved.userType,
        display_name: displayName,
        avatar_url: resolved.avatarUrl
    };
}

async function getReadableProfile(userId, userType) {
    let defaultName = 'User';
    let portalNickname = null;
    let fallbackAvatarUrl = null;
    let isDoctor = false;

    if (userType === 'patient') {
        const [rows] = await db.query('SELECT full_name, photo_url FROM patients WHERE id = ? LIMIT 1', [userId]);
        if (rows.length > 0) {
            defaultName = rows[0].full_name || defaultName;
            fallbackAvatarUrl = rows[0].photo_url || null;
        }
        portalNickname = await getPatientPortalNickname(userId);
    } else {
        const staffProfile = (await loadStaffProfiles(db, [userId])).get(String(userId));
        defaultName = staffProfile?.name || 'Staf';
        fallbackAvatarUrl = staffProfile?.avatarUrl || null;
        isDoctor = staffProfile?.isDoctor === true;
    }

    const [profiles] = await db.query(
        `SELECT nickname, bio, avatar_url, profile_visible, updated_at
         FROM community_chat_profiles
         WHERE user_id = ? AND user_type = ? LIMIT 1`,
        [userId, userType]
    );

    const profile = profiles[0] || null;
    if (profile && profile.profile_visible === 0) return null;

    const effectiveNickname = userType === 'staff' ? null : pickAllowedNickname(profile?.nickname, portalNickname);

    return {
        user_id: userId,
        user_type: userType,
        is_doctor: isDoctor,
        display_name: effectiveNickname || defaultName,
        nickname: effectiveNickname,
        bio: profile?.bio || '',
        avatar_url: userType === 'staff' ? fallbackAvatarUrl : (profile?.avatar_url || fallbackAvatarUrl || null),
        updated_at: profile?.updated_at || null
    };
}

async function isRoomModerator(roomId, user) {
    if (isStaffUser(user)) {
        return true;
    }

    const [rows] = await db.query(
        `SELECT id FROM community_chat_room_moderators
         WHERE room_id = ? AND staff_user_id = ? LIMIT 1`,
        [roomId, String(user.id)]
    );

    return rows.length > 0;
}

function emitRoomListChanged() {
    if (!ioRef) return;
    ioRef.to('authenticated').emit('community:rooms:changed', { at: new Date().toISOString() });
}

function mapRoom(row, currentUserType, currentUserId) {
    const displayMeta = getRoomDisplayMeta(row, currentUserType, currentUserId);
    return {
        id: row.id,
        slug: row.slug,
        name: displayMeta.name,
        description: displayMeta.description,
        color: row.color || DEFAULT_ROOM_COLOR,
        is_system: row.is_system === 1,
        is_direct: Number(row.is_direct) === 1,
        direct_patient_id: row.direct_patient_id || null,
        direct_staff_id: row.direct_staff_id || null,
        counterpart_name: displayMeta.counterpart_name,
        can_archive: Number(row.is_direct) === 1 && currentUserType === 'staff' && String(row.direct_staff_id || '') === String(currentUserId || ''),
        created_by: row.created_by,
        created_by_type: row.created_by_type,
        is_owner: row.created_by && row.created_by === currentUserId && row.created_by_type === currentUserType,
        last_message_at: row.last_message_at,
        member_count: Number(row.member_count || 0)
    };
}

// One shape for a stored message: the list, a send and a resend all answer with it.
const messageSelect = (extra = '') => `SELECT
                m.id,
                m.room_id,
                m.sender_id,
                m.sender_type,
                m.sender_name,
                CASE
                    WHEN m.sender_type = 'patient' THEN COALESCE(NULLIF(cp.nickname, ''), NULLIF(pps.nickname, ''), NULLIF(m.sender_nickname, ''))
                    ELSE m.sender_nickname
                END AS sender_nickname,
                CASE
                    WHEN m.sender_type = 'patient' THEN COALESCE(NULLIF(cp.avatar_url, ''), NULLIF(p.photo_url, ''), NULLIF(m.sender_avatar, ''))
                    ELSE COALESCE(NULLIF(cp.avatar_url, ''), NULLIF(m.sender_avatar, ''))
                END AS sender_avatar,
                m.message, m.mentions_json, m.reply_to_message_id, m.reply_snapshot,
                m.created_at${extra}
             FROM community_chat_messages m
             LEFT JOIN community_chat_profiles cp
                ON cp.user_id = m.sender_id AND cp.user_type = m.sender_type
             LEFT JOIN patient_portal_settings pps
                ON pps.patient_id = m.sender_id AND m.sender_type = 'patient'
             LEFT JOIN patients p
                ON p.id = m.sender_id AND m.sender_type = 'patient'`;
const MESSAGE_SELECT = messageSelect();

async function loadStoredMessage(where, params) {
    const [rows] = await db.query(
        `${MESSAGE_SELECT}
             WHERE ${where}
             LIMIT 1`,
        params
    );
    const [hydrated] = await hydrateStaffMessages(db, rows);
    return attention.messageDto(hydrated);
}

router.use(async (req, res, next) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    try {
        await ensureSchema();
        next();
    } catch (error) {
        next(error);
    }
});

require('./community-chat-attention')(router, { db, verifyToken, getRoomBySlug, canAccessRoom, touchRoomMember, isPatientUser });
require('./community-chat-notifications')(router, { db, verifyToken, getRoomBySlug, canAccessRoom, isPatientUser, chatNotifications });

router.get('/inbox', verifyToken, async (req, res) => {
    try {
        const search = isPatientUser(req.user) ? '' : normalizeText(req.query.q);
        res.json({ success: true, ...(await patientInbox.listConversations(req.user, isPatientUser, { search })) });
    } catch (error) {
        console.error('community inbox error:', error);
        res.status(500).json({ success: false, message: 'Gagal memuat inbox pesan' });
    }
});

router.get('/inbox/count', verifyToken, async (req, res) => {
    try {
        res.json({ success: true, ...(await patientInbox.counts(req.user, isPatientUser)) });
    } catch (error) {
        console.error('community inbox count error:', error);
        res.status(500).json({ success: false, message: 'Gagal memuat jumlah pesan' });
    }
});

// Patient starts (or continues) their private conversation with staff from /pesan.html.
router.post('/inbox/start', verifyToken, async (req, res) => {
    try {
        if (!isPatientUser(req.user)) {
            return res.status(403).json({ success: false, message: 'Staf memulai percakapan lewat Pesan baru' });
        }
        const patientId = String(req.user.id);
        const messageText = mapEmoticonToEmoji(normalizeText(req.body.message));
        if (!messageText) return res.status(400).json({ success: false, message: 'Pesan tidak boleh kosong' });
        if (messageText.length > MAX_MESSAGE_LENGTH) {
            return res.status(400).json({ success: false, message: 'Pesan maksimal 2000 karakter.' });
        }

        let room = await findActiveDirectRoom(null, patientId);
        if (!room) {
            const [patientRows] = await db.query('SELECT full_name FROM patients WHERE id = ? LIMIT 1', [patientId]);
            if (patientRows.length === 0) return res.status(404).json({ success: false, message: 'Data pasien tidak ditemukan' });
            const slug = `direct-p-${patientId}-${Math.random().toString(36).slice(2, 8)}`;
            await db.query(
                `INSERT INTO community_chat_rooms
                    (slug, name, description, color, created_by, created_by_type, is_direct, direct_patient_id, direct_staff_id, is_system)
                 VALUES (?, ?, ?, ?, ?, 'patient', 1, ?, NULL, 0)`,
                [slug, `Chat Pasien ${patientRows[0].full_name}`, 'Percakapan pribadi staff dan pasien', '#16a34a', patientId, patientId]
            );
            room = await getRoomBySlug(slug);
        }

        const identity = await resolveUserIdentity(req.user);
        await touchRoomMember(room, req.user, identity);
        const [inserted] = await db.query(
            `INSERT INTO community_chat_messages
                (room_id, sender_id, sender_type, sender_name, sender_nickname, sender_avatar, message)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [room.id, identity.userId, identity.userType, identity.defaultName, attention.displayName(identity), identity.avatarUrl, messageText]
        );
        const [rows] = await db.query('SELECT * FROM community_chat_messages WHERE id = ? LIMIT 1', [inserted.insertId]);
        const message = attention.messageDto(rows[0]);
        if (ioRef) ioRef.to(`community:${room.slug}`).emit('community:message:new', { room: room.slug, message });
        emitRoomListChanged();
        dispatchStaffInboxPush(room, message, identity);
        res.json({ success: true, room: { slug: room.slug }, message });
    } catch (error) {
        // Never the error itself: a database error carries the statement with the message text.
        console.error('community inbox start error:', error?.code || error?.name);
        res.status(500).json({ success: false, message: 'Gagal mengirim pesan' });
    }
});

function dispatchPatientInboxNotification(room, message, identity) {
    // Notification delivery must not delay or fail the saved message.
    Promise.resolve()
        .then(() => patientInbox.notifyPatient(room, message, identity))
        .catch(() => console.warn('[CommunityChat] inbox notification failed', { message_id: message?.id }));
}

function dispatchStaffInboxPush(room, message, identity) {
    // The phones of the staff ring on their own: the answer to the patient never waits for them.
    Promise.resolve()
        .then(() => staffInboxPush.notifyPatientMessage(room, message, identity))
        .catch(() => console.warn('[CommunityChat] staff inbox push failed', { message_id: message?.id }));
}

router.get('/rooms', verifyToken, async (req, res) => {
    try {
        const userId = String(req.user.id);
        const userType = isPatientUser(req.user) ? 'patient' : 'staff';
        const accountMode = userType === 'staff' && req.accountAccess?.mode === 'account';
        const accountPermissions = req.accountAccess?.permissions instanceof Set
            ? req.accountAccess.permissions
            : new Set(req.accountAccess?.permissions || []);
        const hasAccountPermission = permission => !accountMode || accountPermissions.has(permission);
        const canWrite = hasAccountPermission('community_chat.write');
        const canDelete = hasAccountPermission('community_chat.delete');
        const canModerate = hasAccountPermission('community_chat.moderate');
        const canCreate = canWrite && await canCreateRoom(req.user);
        const isVip = isPatientUser(req.user) ? await isVipPatient(userId) : null;
        const accessClause = userType === 'patient'
            ? '(r.is_direct = 0 OR r.direct_patient_id = ?)'
            : '(r.is_direct = 0 OR r.is_direct = 1)';
        const accessParams = userType === 'patient' ? [userId] : [];

        const [rows] = await db.query(
            `SELECT
                r.id,
                r.slug,
                r.name,
                r.description,
                r.color,
                r.is_system,
                r.created_by,
                r.created_by_type,
                r.is_direct,
                r.direct_patient_id,
                r.direct_staff_id,
                p.full_name AS direct_patient_name,
                u.name AS direct_staff_name,
                r.created_at,
                r.updated_at,
                MAX(m.created_at) AS last_message_at,
                COUNT(DISTINCT room_member.id) AS member_count,
                ? AS current_user_id
            FROM community_chat_rooms r
            LEFT JOIN community_chat_messages m ON m.room_id = r.id
            LEFT JOIN community_chat_room_members room_member ON room_member.room_id = r.id
            LEFT JOIN patients p ON p.id = r.direct_patient_id
            LEFT JOIN users u ON u.new_id = r.direct_staff_id
            WHERE r.is_archived = 0
              AND ${accessClause}
            GROUP BY
                r.id,
                r.slug,
                r.name,
                r.description,
                r.color,
                r.is_system,
                r.created_by,
                r.created_by_type,
                r.is_direct,
                r.direct_patient_id,
                r.direct_staff_id,
                p.full_name,
                u.name,
                r.created_at,
                r.updated_at
            ORDER BY (r.slug = ?) DESC, COALESCE(MAX(m.created_at), r.created_at) DESC`,
            [userId, ...accessParams, DEFAULT_LOBBY_SLUG]
        );

        res.json({
            success: true,
            rooms: rows.map((row) => {
                const room = mapRoom(row, userType, userId);
                return { ...room, can_archive: room.can_archive && canModerate };
            }),
            permissions: {
                can_create_room: canCreate,
                can_write: canWrite,
                can_delete: canDelete,
                can_moderate: canModerate,
                is_vip: isVip
            }
        });
    } catch (error) {
        console.error('community rooms error:', error);
        res.status(500).json({ success: false, message: 'Gagal memuat room chat' });
    }
});

router.post('/rooms', verifyToken, async (req, res) => {
    try {
        const allowedCreate = await canCreateRoom(req.user);
        if (!allowedCreate) {
            return res.status(403).json({
                success: false,
                message: 'Anda belum memiliki akses untuk membuat room'
            });
        }

        const userId = String(req.user.id);
        const userType = isPatientUser(req.user) ? 'patient' : 'staff';

        const name = normalizeText(req.body.name).slice(0, MAX_ROOM_NAME);
        const description = normalizeText(req.body.description).slice(0, 255);
        const color = safeColor(req.body.color);

        if (!name) {
            return res.status(400).json({ success: false, message: 'Nama room wajib diisi' });
        }

        let slug = toSlug(req.body.slug || name);
        if (!slug) slug = `room-${Date.now()}`;

        const [exists] = await db.query('SELECT id FROM community_chat_rooms WHERE slug = ? LIMIT 1', [slug]);
        if (exists.length > 0) {
            slug = `${slug}-${Math.random().toString(36).slice(2, 7)}`;
        }

        await db.query(
            `INSERT INTO community_chat_rooms (slug, name, description, color, created_by, created_by_type, is_system)
             VALUES (?, ?, ?, ?, ?, ?, 0)`,
            [slug, name, description || null, color, userId, userType]
        );

        const room = await getRoomBySlug(slug);
    await touchRoomMember(room, req.user);
        emitRoomListChanged();

        res.json({ success: true, room });
    } catch (error) {
        console.error('community create room error:', error);
        res.status(500).json({ success: false, message: 'Gagal membuat room' });
    }
});

router.post('/rooms/direct', verifyStaffToken, async (req, res) => {
    try {
        if (!isStaffUser(req.user)) {
            return res.status(403).json({ success: false, message: 'Hanya staff yang bisa memulai chat pasien' });
        }

        const staffUserId = String(req.user.id);
        const patientId = normalizeText(req.body.patient_id);
        const openingMessage = normalizeText(req.body.opening_message).slice(0, MAX_MESSAGE_LENGTH);

        if (!patientId) {
            return res.status(400).json({ success: false, message: 'Patient ID wajib diisi' });
        }

        const [patientRows] = await db.query(
            'SELECT id, full_name FROM patients WHERE id = ? LIMIT 1',
            [patientId]
        );

        if (patientRows.length === 0) {
            return res.status(404).json({ success: false, message: 'Pasien tidak ditemukan' });
        }

        let room = await findActiveDirectRoom(staffUserId, patientId);

        if (!room) {
            const slug = `direct-${staffUserId}-${patientId}-${Math.random().toString(36).slice(2, 8)}`;
            await db.query(
                `INSERT INTO community_chat_rooms
                    (slug, name, description, color, created_by, created_by_type, is_direct, direct_patient_id, direct_staff_id, is_system)
                 VALUES (?, ?, ?, ?, ?, 'staff', 1, ?, ?, 0)`,
                [
                    slug,
                    `Chat Pasien ${patientRows[0].full_name}`,
                    'Percakapan pribadi staff dan pasien',
                    '#16a34a',
                    staffUserId,
                    patientId,
                    staffUserId
                ]
            );

            room = await getRoomBySlug(slug);
            emitRoomListChanged();
        }

        if (openingMessage) {
            const identity = await resolveUserIdentity(req.user);
            const messageText = mapEmoticonToEmoji(openingMessage);
            const [inserted] = await db.query(
                `INSERT INTO community_chat_messages
                    (room_id, sender_id, sender_type, sender_name, sender_nickname, sender_avatar, message)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`,
                [
                    room.id,
                    identity.userId,
                    identity.userType,
                    identity.defaultName,
                    identity.nickname,
                    identity.avatarUrl,
                    messageText
                ]
            );
            dispatchPatientInboxNotification(room, { id: inserted.insertId, message: messageText }, identity);
            emitRoomListChanged();
        }

        await touchRoomMember(room, req.user);

        const mappedRoom = mapRoom(room, 'staff', staffUserId);
        res.json({ success: true, room: mappedRoom });
    } catch (error) {
        console.error('community create direct room error:', error);
        res.status(500).json({ success: false, message: 'Gagal memulai chat pasien' });
    }
});

router.get('/rooms/:slug/messages', verifyToken, async (req, res) => {
    try {
        const room = await getRoomBySlug(req.params.slug);
        if (!room) {
            return res.status(404).json({ success: false, message: 'Room tidak ditemukan' });
        }

        if (!canAccessRoom(room, req.user)) {
            return res.status(403).json({ success: false, message: 'Anda tidak memiliki akses ke room ini' });
        }

        const { before, after } = req.query;
        const marker = before !== undefined ? before : after;
        if ((before !== undefined && after !== undefined)
            || (marker !== undefined && !(typeof marker === 'string' && /^[1-9]\d*$/.test(marker)))) {
            return res.status(400).json({ success: false, message: 'Penanda pesan tidak valid' });
        }
        const newer = after !== undefined;

        await touchRoomMember(room, req.user);
        const roomForResponse = await getRoomBySlug(req.params.slug);

        const limit = Math.min(parseInt(req.query.limit, 10) || 100, 200);
        const markerSql = marker === undefined ? '' : ` AND m.id ${newer ? '>' : '<'} ?`;
        const ownIds = req.query.own_ids === '1';
        const userType = isPatientUser(req.user) ? 'patient' : 'staff';
        const isOwn = row => row.sender_type === userType && String(row.sender_id) === String(req.user.id);
        const [rows] = await db.query(
            `${ownIds ? messageSelect(', m.client_message_id') : MESSAGE_SELECT}
             WHERE m.room_id = ?${markerSql}
             ORDER BY m.id ${newer ? 'ASC' : 'DESC'}
             LIMIT ?`,
            marker === undefined ? [room.id, limit] : [room.id, Number(marker), limit]
        );

        res.json({
            success: true,
            room: mapRoom(roomForResponse || room, userType, String(req.user.id)),
            // own_ids=1 tells a sender which of their sends are stored; the ids of others stay here.
            messages: (await hydrateStaffMessages(db, newer ? rows : rows.reverse())).map(row => ({
                ...attention.messageDto(row),
                ...(ownIds && row.client_message_id && isOwn(row) ? { client_message_id: row.client_message_id } : {})
            }))
        });
    } catch (error) {
        console.error('community messages error:', error);
        res.status(500).json({ success: false, message: 'Gagal memuat pesan' });
    }
});

router.get('/rooms/:slug/members', verifyToken, async (req, res) => {
    try {
        const room = await getRoomBySlug(req.params.slug);
        if (!room) {
            return res.status(404).json({ success: false, message: 'Room tidak ditemukan' });
        }

        if (!canAccessRoom(room, req.user)) {
            return res.status(403).json({ success: false, message: 'Anda tidak memiliki akses ke room ini' });
        }

        await touchRoomMember(room, req.user);

        const [rows] = await db.query(
            `SELECT
                member.user_id,
                member.user_type,
                CASE WHEN member.user_type = 'patient'
                    THEN COALESCE(NULLIF(profile.nickname, ''), NULLIF(settings.nickname, ''), 'Anggota')
                    ELSE COALESCE(NULLIF(staff.name, ''), 'Staf') END AS display_name,
                member.avatar_url,
                member.first_joined_at,
                member.last_seen_at,
                COALESCE(stats.message_count, 0) AS message_count,
                stats.last_message_at
             FROM community_chat_room_members member
             LEFT JOIN community_chat_profiles profile ON profile.user_id = member.user_id AND profile.user_type = member.user_type
             LEFT JOIN patient_portal_settings settings ON settings.patient_id = member.user_id AND member.user_type = 'patient'
             LEFT JOIN users staff ON staff.new_id = member.user_id AND member.user_type = 'staff'
             LEFT JOIN (
                SELECT sender_id, sender_type, COUNT(*) AS message_count, MAX(created_at) AS last_message_at
                FROM community_chat_messages
                WHERE room_id = ?
                GROUP BY sender_id, sender_type
             ) stats ON stats.sender_id = member.user_id AND stats.sender_type = member.user_type
             WHERE member.room_id = ?
             ORDER BY COALESCE(stats.last_message_at, member.last_seen_at, member.first_joined_at) DESC, member.display_name ASC`,
            [room.id, room.id]
        );

        const staffProfiles = await loadStaffProfiles(db, rows.filter(member => member.user_type === 'staff').map(member => member.user_id));
        res.json({
            success: true,
            room: mapRoom(await getRoomBySlug(req.params.slug) || room, isPatientUser(req.user) ? 'patient' : 'staff', String(req.user.id)),
            members: rows.map(member => {
                const staffProfile = member.user_type === 'staff' && staffProfiles.get(String(member.user_id));
                return {
                    ...member,
                    display_name: attention.displayName({ nickname: staffProfile?.name || member.display_name, userType: member.user_type }),
                    avatar_url: staffProfile ? staffProfile.avatarUrl : member.avatar_url
                };
            }),
            summary: {
                total_members: rows.length,
                staff_count: rows.filter((member) => member.user_type === 'staff').length,
                patient_count: rows.filter((member) => member.user_type === 'patient').length
            }
        });
    } catch (error) {
        console.error('community members error:', error);
        res.status(500).json({ success: false, message: 'Gagal memuat anggota room' });
    }
});

router.post('/rooms/:slug/messages', verifyToken, async (req, res) => {
    try {
        const room = await getRoomBySlug(req.params.slug);
        if (!room) {
            return res.status(404).json({ success: false, message: 'Room tidak ditemukan' });
        }

        if (!canAccessRoom(room, req.user)) {
            return res.status(403).json({ success: false, message: 'Anda tidak memiliki akses ke room ini' });
        }

        const clientMessageId = req.body.client_message_id;
        if (clientMessageId !== undefined
            && !(typeof clientMessageId === 'string' && CLIENT_MESSAGE_ID.test(clientMessageId))) {
            return res.status(400).json({ success: false, message: 'ID pesan tidak valid' });
        }
        // A resend of a stored message is answered before it is validated again (its quote or
        // mention may be gone by now) and before anything is written or anyone is notified.
        const findStored = () => loadStoredMessage(
            'm.room_id = ? AND m.sender_type = ? AND m.sender_id = ? AND m.client_message_id = ?',
            [room.id, isPatientUser(req.user) ? 'patient' : 'staff', String(req.user.id), clientMessageId]
        );
        const replay = clientMessageId && await findStored();
        if (replay) return res.json({ success: true, message: replay, duplicate: true });

        const rawMessage = normalizeText(req.body.message);
        if (!rawMessage) {
            return res.status(400).json({ success: false, message: 'Pesan tidak boleh kosong' });
        }

        const metadata = await attention.validateMetadata(db, room, req.body, rawMessage);
        const converted = attention.convertText(rawMessage, metadata.mentions, mapEmoticonToEmoji);
        if (converted.message.length > MAX_MESSAGE_LENGTH) {
            return res.status(400).json({ success: false, message: 'Pesan maksimal 2000 karakter.' });
        }
        const messageText = converted.message;
        metadata.mentions = converted.mentions;
        const identity = await resolveUserIdentity(req.user);
        const senderName = identity.defaultName;
        await touchRoomMember(room, req.user, identity);

        let result;
        try {
            [result] = await db.query(
                `INSERT INTO community_chat_messages
                    (room_id, sender_id, sender_type, sender_name, sender_nickname, sender_avatar, message, mentions_json, reply_to_message_id, reply_snapshot${clientMessageId ? ', client_message_id' : ''})
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?${clientMessageId ? ', ?' : ''})`,
                [
                    room.id,
                    identity.userId,
                    identity.userType,
                    senderName,
                    attention.displayName(identity),
                    identity.avatarUrl,
                    messageText,
                    JSON.stringify(metadata.mentions),
                    metadata.reply?.id || null,
                    metadata.reply ? JSON.stringify(metadata.reply) : null,
                    ...(clientMessageId ? [clientMessageId] : [])
                ]
            );
        } catch (error) {
            // The same send arrived twice at once: the other request stored it.
            const stored = clientMessageId && error.code === 'ER_DUP_ENTRY' && await findStored();
            if (!stored) throw error;
            return res.json({ success: true, message: stored, duplicate: true });
        }

        const message = await loadStoredMessage('m.id = ?', [result.insertId]);
        dispatchStaffInboxPush(room, message, identity);
        await attention.notify(room, message, identity, attention.recipients(metadata.mentions, metadata.reply, identity));
        // Push delivery must not delay the persisted message response or make a saved message look failed.
        chatNotifications.notify(room, message, identity).catch(() => {
            console.warn('[CommunityChat] chat push dispatch failed', { message_id: message.id });
        });
        dispatchPatientInboxNotification(room, message, identity);

        if (ioRef) {
            ioRef.to(`community:${room.slug}`).emit('community:message:new', {
                room: room.slug,
                message
            });
            emitRoomListChanged();
        }

        res.json({ success: true, message });
    } catch (error) {
        console.error('community send message error:', error?.code || error?.name); // see /inbox/start
        res.status(error.status || 500).json({ success: false, message: error.status ? error.message : 'Gagal mengirim pesan' });
    }
});

router.delete('/rooms/:slug/messages/:messageId', verifyToken, async (req, res) => {
    try {
        const room = await getRoomBySlug(req.params.slug);
        if (!room) {
            return res.status(404).json({ success: false, message: 'Room tidak ditemukan' });
        }

        if (!canAccessRoom(room, req.user)) {
            return res.status(403).json({ success: false, message: 'Anda tidak memiliki akses ke room ini' });
        }

        if (!(await isRoomModerator(room.id, req.user))) {
            return res.status(403).json({ success: false, message: 'Hanya moderator/admin yang bisa menghapus pesan' });
        }

        await db.query(
            'DELETE FROM community_chat_messages WHERE id = ? AND room_id = ?',
            [req.params.messageId, room.id]
        );

        if (ioRef) {
            ioRef.to(`community:${room.slug}`).emit('community:message:deleted', {
                room: room.slug,
                message_id: Number(req.params.messageId)
            });
        }

        res.json({ success: true, message: 'Pesan dihapus' });
    } catch (error) {
        console.error('community delete message error:', error);
        res.status(500).json({ success: false, message: 'Gagal menghapus pesan' });
    }
});

router.get('/me/profile', verifyToken, async (req, res) => {
    try {
        const profile = await resolveUserIdentity(req.user);
        res.json({ success: true, profile });
    } catch (error) {
        console.error('community me profile error:', error);
        res.status(500).json({ success: false, message: 'Gagal memuat profile chat' });
    }
});

router.put('/me/profile', verifyToken, async (req, res) => {
    try {
        const userId = String(req.user.id);
        const userType = isPatientUser(req.user) ? 'patient' : 'staff';
        const nickname = normalizeText(req.body.nickname);
        const bio = normalizeText(req.body.bio);
        const profileVisible = req.body.profile_visible === false ? 0 : 1;
        const hasField = field => Object.prototype.hasOwnProperty.call(req.body, field);
        if (hasField('bio') && (typeof req.body.bio !== 'string' || bio.length > MAX_PROFILE_BIO_LENGTH)) {
            return res.status(400).json({ success: false, message: `Bio harus berupa teks maksimal ${MAX_PROFILE_BIO_LENGTH} karakter.` });
        }
        const updates = [];
        if (hasField('nickname')) updates.push('nickname = VALUES(nickname)');
        if (hasField('bio')) updates.push('bio = VALUES(bio)');
        if (hasField('profile_visible')) updates.push('profile_visible = VALUES(profile_visible)');
        if (!updates.length) return res.status(400).json({ success: false, message: 'Tidak ada perubahan profil.' });

        let safeNickname = null;
        if (nickname) {
            const nicknameValidation = validateCommunityNickname(nickname);
            if (!nicknameValidation.valid) {
                return res.status(400).json({
                    success: false,
                    message: nicknameValidation.message
                });
            }
            safeNickname = nicknameValidation.nickname;
        }

        await db.query(
            `INSERT INTO community_chat_profiles (user_id, user_type, nickname, bio, profile_visible)
             VALUES (?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
                ${updates.join(', ')},
                updated_at = CURRENT_TIMESTAMP`,
            [userId, userType, safeNickname, bio || null, profileVisible]
        );

        const profile = await resolveUserIdentity(req.user);
        res.json({ success: true, profile });
    } catch (error) {
        console.error('community update profile error:', error);
        res.status(500).json({ success: false, message: 'Gagal menyimpan profile chat' });
    }
});

router.get('/profiles/:userType/:userId', verifyToken, async (req, res) => {
    try {
        const userType = req.params.userType === 'staff' ? 'staff' : 'patient';
        const userId = String(req.params.userId);

        const profile = await getReadableProfile(userId, userType);
        if (!profile) {
            return res.status(404).json({ success: false, message: 'Profile tidak ditemukan atau disembunyikan' });
        }

        res.json({ success: true, profile });
    } catch (error) {
        console.error('community read profile error:', error);
        res.status(500).json({ success: false, message: 'Gagal memuat profile publik' });
    }
});

router.get('/rooms/:slug/moderators', verifyStaffToken, async (req, res) => {
    try {
        const room = await getRoomBySlug(req.params.slug);
        if (!room) {
            return res.status(404).json({ success: false, message: 'Room tidak ditemukan' });
        }

        if (Number(room.is_direct) === 1) {
            return res.status(400).json({ success: false, message: 'Chat pribadi tidak menggunakan moderator room' });
        }

        const [rows] = await db.query(
            `SELECT m.staff_user_id, u.name, u.email, u.role_id, r.display_name AS role_display_name
             FROM community_chat_room_moderators m
             LEFT JOIN users u ON u.new_id = m.staff_user_id
             LEFT JOIN roles r ON r.id = u.role_id
             WHERE m.room_id = ?
             ORDER BY u.name ASC`,
            [room.id]
        );

        res.json({ success: true, moderators: rows });
    } catch (error) {
        console.error('community moderators list error:', error);
        res.status(500).json({ success: false, message: 'Gagal memuat moderator room' });
    }
});

router.get('/admin/staff-users', verifyStaffToken, async (req, res) => {
    try {
        if (!isStaffUser(req.user)) {
            return res.status(403).json({ success: false, message: 'Hanya staff yang bisa mengelola moderator' });
        }

        const [rows] = await db.query(
            `SELECT u.new_id, u.name, u.email, u.role, u.role_id, r.display_name AS role_display_name
             FROM users u
             LEFT JOIN roles r ON r.id = u.role_id
             WHERE u.user_type <> 'patient'
             ORDER BY u.name ASC`
        );

        res.json({ success: true, staff_users: rows });
    } catch (error) {
        console.error('community staff users error:', error);
        res.status(500).json({ success: false, message: 'Gagal memuat data staff' });
    }
});

router.get('/admin/patient-users', verifyStaffToken, async (req, res) => {
    try {
        if (!isStaffUser(req.user)) {
            return res.status(403).json({ success: false, message: 'Hanya staff yang bisa memulai chat pasien' });
        }

        const search = `%${normalizeText(req.query.q).slice(0, 60)}%`;
        const [rows] = await db.query(
            `SELECT id, full_name, phone, email
             FROM patients
             WHERE (? = '%%' OR id LIKE ? OR full_name LIKE ? OR phone LIKE ? OR email LIKE ?)
             ORDER BY full_name ASC
             LIMIT 20`,
            [search, search, search, search, search]
        );

        res.json({ success: true, patients: rows });
    } catch (error) {
        console.error('community patient users error:', error);
        res.status(500).json({ success: false, message: 'Gagal memuat daftar pasien' });
    }
});

router.put('/rooms/:slug/moderators', verifyStaffToken, async (req, res) => {
    try {
        if (!isStaffUser(req.user)) {
            return res.status(403).json({ success: false, message: 'Hanya staff yang bisa mengatur moderator' });
        }

        const room = await getRoomBySlug(req.params.slug);
        if (!room) {
            return res.status(404).json({ success: false, message: 'Room tidak ditemukan' });
        }

        if (Number(room.is_direct) === 1) {
            return res.status(400).json({ success: false, message: 'Chat pribadi tidak menggunakan moderator room' });
        }

        const moderatorIds = Array.isArray(req.body.moderator_user_ids)
            ? req.body.moderator_user_ids.map((value) => String(value)).filter(Boolean)
            : [];

        await db.query('DELETE FROM community_chat_room_moderators WHERE room_id = ?', [room.id]);

        for (const staffId of moderatorIds) {
            const [rows] = await db.query(
                'SELECT new_id FROM users WHERE new_id = ? AND user_type <> ? LIMIT 1',
                [staffId, 'patient']
            );
            if (rows.length === 0) continue;

            await db.query(
                `INSERT INTO community_chat_room_moderators (room_id, staff_user_id, assigned_by)
                 VALUES (?, ?, ?)
                 ON DUPLICATE KEY UPDATE assigned_by = VALUES(assigned_by)`,
                [room.id, staffId, String(req.user.id)]
            );
        }

        if (ioRef) {
            ioRef.to(`community:${room.slug}`).emit('community:moderators:changed', {
                room: room.slug
            });
        }

        res.json({ success: true, message: 'Moderator room diperbarui' });
    } catch (error) {
        console.error('community set moderators error:', error);
        res.status(500).json({ success: false, message: 'Gagal memperbarui moderator' });
    }
});

router.post('/rooms/:slug/archive', verifyStaffToken, async (req, res) => {
    try {
        const room = await getRoomBySlug(req.params.slug);
        if (!room) {
            return res.status(404).json({ success: false, message: 'Room tidak ditemukan' });
        }

        if (Number(room.is_direct) !== 1) {
            return res.status(400).json({ success: false, message: 'Hanya chat pribadi yang dapat diakhiri dari menu ini' });
        }

        if (!isStaffUser(req.user) || String(room.direct_staff_id || '') !== String(req.user.id)) {
            return res.status(403).json({ success: false, message: 'Hanya staff pembuka chat yang dapat mengakhiri percakapan' });
        }

        await router.archiveRoom(room.slug);
        res.json({ success: true, message: 'Percakapan diakhiri oleh staff' });
    } catch (error) {
        console.error('community archive direct room error:', error);
        res.status(500).json({ success: false, message: 'Gagal mengakhiri percakapan' });
    }
});

router.archiveRoom = async function archiveRoom(slug) {
    await db.query('UPDATE community_chat_rooms SET is_archived = 1 WHERE slug = ?', [slug]);
    emitRoomListChanged();
};

router.setupSocketHandlers = function setupSocketHandlers(io) {
    ioRef = io;

    io.on('connection', (socket) => {
        socket.on('community:join', async (payload) => {
            try {
                const user = requireSocketPrincipal(socket, { errorEvent: 'community:error' });
                if (!user) return;
                const roomSlug = normalizeText(payload?.room) || DEFAULT_LOBBY_SLUG;

                await ensureSchema();
                if (user.demo_mode === true) {
                    socket.emit('community:error', { code: 'DEMO_SOCKET_BLOCKED', message: 'Chat nyata dinonaktifkan pada mode dummy.' });
                    return;
                }
                const room = await getRoomBySlug(roomSlug);
                if (!room || !canAccessRoom(room, user)) {
                    socket.emit('community:error', { code: 'FORBIDDEN' });
                    return;
                }

                const roomKey = `community:${room.slug}`;
                const identity = await resolveUserIdentity(user);
                await touchRoomMember(room, user, identity);
                if (!requireSocketPrincipal(socket, { errorEvent: 'community:error' })) return;
                socket.data.communityRooms = socket.data.communityRooms || new Set();
                socket.data.communityRooms.add(room.slug);
                await socket.join(roomKey);
                socket.data.communityIdentity = { user_id: identity.userId, user_type: identity.userType, user_name: attention.displayName(identity) };
                socket.data.communityTokenExpiry = user.exp ? user.exp * 1000 : 0;
                socket.emit('community:joined', { room: room.slug });

                socket.to(roomKey).emit('community:user:joined', {
                    room: room.slug,
                    user_id: String(user.id),
                    user_type: isPatientUser(user) ? 'patient' : 'staff'
                });
            } catch (error) {
                socket.emit('community:error', { code: 'FORBIDDEN', message: 'Gagal bergabung room' });
            }
        });

        socket.on('community:leave', (payload) => {
            if (!requireSocketPrincipal(socket, { errorEvent: 'community:error' })) return;
            if (typeof payload?.room !== 'string') return;
            const roomSlug = normalizeText(payload?.room);
            if (!roomSlug) return;
            if (socket.data.communityRooms) {
                socket.data.communityRooms.delete(roomSlug);
            }
            socket.leave(`community:${roomSlug}`);
        });

        socket.on('community:typing', (payload) => {
            if (!requireSocketPrincipal(socket, { errorEvent: 'community:error' })) return;
            if (typeof payload?.room !== 'string') return;
            const roomSlug = normalizeText(payload?.room);
            if (!roomSlug) return;
            if (!socket.data.communityRooms || !socket.data.communityRooms.has(roomSlug)) return;
            if (!socket.data.communityIdentity || socket.data.communityTokenExpiry && Date.now() >= socket.data.communityTokenExpiry) return;
            socket.to(`community:${roomSlug}`).emit('community:typing', {
                room: roomSlug,
                ...socket.data.communityIdentity
            });
        });

        socket.on('community:stop-typing', (payload) => {
            if (!requireSocketPrincipal(socket, { errorEvent: 'community:error' })) return;
            if (typeof payload?.room !== 'string') return;
            const roomSlug = normalizeText(payload?.room);
            if (!roomSlug) return;
            if (!socket.data.communityRooms || !socket.data.communityRooms.has(roomSlug)) return;
            if (!socket.data.communityIdentity || socket.data.communityTokenExpiry && Date.now() >= socket.data.communityTokenExpiry) return;
            socket.to(`community:${roomSlug}`).emit('community:stop-typing', {
                room: roomSlug,
                user_id: socket.data.communityIdentity.user_id,
                user_type: socket.data.communityIdentity.user_type
            });
        });
    });
};

module.exports = router;
