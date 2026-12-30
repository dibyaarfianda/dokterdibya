const request = require('supertest');
const express = require('express');

jest.mock('../../db', () => ({ query: jest.fn() }));
jest.mock('../../services/OperationalSchemaValidator', () => ({ validateOperationalSchemaScope: jest.fn() }));
jest.mock('../../middleware/auth', () => {
    const verify = (req, res, next) => {
        req.user = { id: req.get('x-user') || 'S01', user_type: req.get('x-type') || 'staff' };
        next();
    };
    return { JWT_SECRET: 'staff-inbox-chat-test', verifyToken: verify, verifyStaffToken: verify };
});
jest.mock('../../services/CommunityChatNotifications', () => {
    const notify = jest.fn().mockResolvedValue();
    const actual = jest.requireActual('../../services/CommunityChatNotifications');
    return { ...actual, createChatNotifications: () => ({ notify }), chatPush: notify };
});
jest.mock('../../routes/patient-notifications', () => ({
    createPatientNotification: jest.fn().mockResolvedValue({ success: true })
}));

const db = require('../../db');
const router = require('../../routes/community-chat');
const attention = require('../../services/CommunityChatAttention');
const { chatPush } = require('../../services/CommunityChatNotifications');
const { createPatientNotification } = require('../../routes/patient-notifications');
const { resolveRouteAccess } = require('../../config/accessControlRegistry');
const { OPERATIONAL_SCHEMA_SCOPES } = jest.requireActual('../../services/OperationalSchemaValidator');

const app = express();
app.use(express.json(), router);
const emit = jest.fn();
router.setupSocketHandlers({ on: jest.fn(), to: () => ({ emit }), emit });

const UUID = '3f2b8c1e-9a4d-4e7b-8f10-2c6d5a4b3e21';
const room = { id: 7, slug: 'direct-p-P2-abc', name: 'Chat', is_direct: 1, is_archived: 0, direct_patient_id: 'P2' };
const stored = { id: 50, room_id: 7, sender_id: 'S01', sender_type: 'staff', sender_name: 'Lama', sender_nickname: 'Lama', sender_avatar: null, message: 'Halo' };
const staffRow = { new_id: 'S01', name: 'Bidan Ani', has_photo: 0 };

// The list SQL every existing caller gets today.
const LEGACY_LIST_SQL = `SELECT m.id, m.room_id, m.sender_id, m.sender_type, m.sender_name,
    CASE WHEN m.sender_type = 'patient' THEN COALESCE(NULLIF(cp.nickname, ''), NULLIF(pps.nickname, ''), NULLIF(m.sender_nickname, ''))
    ELSE m.sender_nickname END AS sender_nickname,
    CASE WHEN m.sender_type = 'patient' THEN COALESCE(NULLIF(cp.avatar_url, ''), NULLIF(p.photo_url, ''), NULLIF(m.sender_avatar, ''))
    ELSE COALESCE(NULLIF(cp.avatar_url, ''), NULLIF(m.sender_avatar, '')) END AS sender_avatar,
    m.message, m.mentions_json, m.reply_to_message_id, m.reply_snapshot, m.created_at
    FROM community_chat_messages m
    LEFT JOIN community_chat_profiles cp ON cp.user_id = m.sender_id AND cp.user_type = m.sender_type
    LEFT JOIN patient_portal_settings pps ON pps.patient_id = m.sender_id AND m.sender_type = 'patient'
    LEFT JOIN patients p ON p.id = m.sender_id AND m.sender_type = 'patient'
    WHERE m.room_id = ? ORDER BY m.id DESC LIMIT ?`;

const flat = sql => sql.replace(/\s+/g, ' ').trim();
const settle = () => new Promise(resolve => setImmediate(resolve));
const calls = fragment => db.query.mock.calls.filter(([sql]) => sql.includes(fragment));
const listCall = () => calls('FROM community_chat_messages m')[0];

let replayRows;   // answers to the client_message_id lookup, in order
let insertError;
let listRows;
let notifySpy;

beforeEach(() => {
    replayRows = [];
    insertError = null;
    listRows = [{ ...stored, id: 12 }, { ...stored, id: 11 }];
    emit.mockClear();
    chatPush.mockClear();
    createPatientNotification.mockClear();
    notifySpy = jest.spyOn(attention, 'notify').mockResolvedValue();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    db.query.mockReset();
    db.query.mockImplementation(async (sql, params) => {
        if (sql.includes('FROM community_chat_rooms')) return [[room]];
        if (/FROM users(?:\s|$)/.test(sql)) return [[staffRow]];
        if (sql.includes('INSERT INTO community_chat_messages')) {
            if (insertError) throw insertError;
            return [{ insertId: 50 }];
        }
        if (sql.includes('m.client_message_id = ?')) {
            const owner = params[2] === 'S01';
            const rows = replayRows.shift() || [];
            return [owner ? rows : []];
        }
        if (sql.includes('WHERE m.id = ?')) return [[{ ...stored }]];
        if (sql.includes('FROM community_chat_messages m')) return [listRows.map(row => ({ ...row }))];
        return [[]];
    });
});
afterEach(() => jest.restoreAllMocks());

describe('message paging', () => {
    const get = query => request(app).get(`/rooms/${room.slug}/messages${query}`);

    test('without markers the SQL, params and order are what they were', async () => {
        const result = await get('');
        expect(result.status).toBe(200);
        const [sql, params] = listCall();
        expect(flat(sql)).toBe(flat(LEGACY_LIST_SQL));
        expect(params).toEqual([7, 100]);
        expect(result.body.messages.map(m => m.id)).toEqual([11, 12]);
    });

    test('before returns the newest rows under the id, ascending', async () => {
        const result = await get('?before=13&limit=2');
        const [sql, params] = listCall();
        expect(flat(sql)).toContain('WHERE m.room_id = ? AND m.id < ? ORDER BY m.id DESC LIMIT ?');
        expect(params).toEqual([7, 13, 2]);
        expect(result.body.messages.map(m => m.id)).toEqual([11, 12]);
    });

    test('after returns the oldest rows above the id, ascending', async () => {
        listRows = [{ ...stored, id: 11 }, { ...stored, id: 12 }];
        const result = await get('?after=10&limit=500');
        const [sql, params] = listCall();
        expect(flat(sql)).toContain('WHERE m.room_id = ? AND m.id > ? ORDER BY m.id ASC LIMIT ?');
        expect(params).toEqual([7, 10, 200]);
        expect(result.body.messages.map(m => m.id)).toEqual([11, 12]);
    });

    test.each(['?before=5&after=1', '?before=0', '?after=-3', '?before=abc', '?after=1.5', '?before=', '?after=1&after=2'])(
        'refuses %s', async query => {
            const result = await get(query);
            expect(result.status).toBe(400);
            expect(result.body).toEqual({ success: false, message: 'Penanda pesan tidak valid' });
            expect(listCall()).toBeUndefined();
        });
});

describe('own_ids: which stored messages are my own sends', () => {
    const get = (query, user = 'S01', type = 'staff') => request(app).get(`/rooms/${room.slug}/messages${query}`).set('x-user', user).set('x-type', type);
    const idsOf = result => Object.fromEntries(result.body.messages.map(m => [m.id, m.client_message_id]));
    const id = n => UUID.slice(0, -1) + n;

    beforeEach(() => {
        listRows = [
            { ...stored, id: 14, sender_id: 'P2', sender_type: 'patient', client_message_id: id(4) },
            { ...stored, id: 13, sender_id: 'S01', sender_type: 'patient', client_message_id: id(3) },
            { ...stored, id: 12, sender_id: 'S02', client_message_id: id(2) },
            { ...stored, id: 11, client_message_id: id(1) },
            { ...stored, id: 10, client_message_id: null }
        ];
    });

    test.each(['?own_ids=1', '?own_ids=1&before=20', '?own_ids=1&after=5&limit=9'])('%s adds the id to the messages of the caller only', async query => {
        const result = await get(query);
        expect(result.status).toBe(200);
        expect(flat(listCall()[0])).toContain('m.created_at, m.client_message_id FROM community_chat_messages m');
        expect(idsOf(result)).toEqual({ 10: undefined, 11: id(1), 12: undefined, 13: undefined, 14: undefined });
        expect(JSON.stringify(result.body).match(/client_message_id/g)).toHaveLength(1);
        for (const other of [2, 3, 4]) expect(JSON.stringify(result.body)).not.toContain(id(other));
    });

    test('a patient gets their own', async () => {
        expect(idsOf(await get('?own_ids=1', 'P2', 'patient'))).toMatchObject({ 11: undefined, 14: id(4) });
    });

    test.each(['', '?own_ids=0', '?own_ids=true', '?own_ids=1&own_ids=1'])('%p: no id and the SQL of before', async query => {
        const result = await get(query);
        expect(flat(listCall()[0])).toBe(flat(LEGACY_LIST_SQL));
        expect(JSON.stringify(result.body)).not.toContain('client_message_id');
    });
});

describe('safe resend', () => {
    const send = (body, user = 'S01') => request(app).post(`/rooms/${room.slug}/messages`).set('x-user', user).send(body);
    const expectNoSideEffects = () => {
        expect(notifySpy).not.toHaveBeenCalled();
        expect(chatPush).not.toHaveBeenCalled();
        expect(createPatientNotification).not.toHaveBeenCalled();
        expect(emit).not.toHaveBeenCalled();
    };

    test('a send without client_message_id inserts the same columns and looks nothing up', async () => {
        const result = await send({ message: 'Halo' });
        await settle();
        expect(result.status).toBe(200);
        expect(result.body).not.toHaveProperty('duplicate');
        const [sql, params] = calls('INSERT INTO community_chat_messages')[0];
        expect(sql).not.toContain('client_message_id');
        expect(params).toHaveLength(10);
        expect(calls('m.client_message_id = ?')).toHaveLength(0);
    });

    test('the first send stores the id and notifies as before', async () => {
        const result = await send({ message: 'Halo', client_message_id: UUID });
        await settle();
        expect(result.status).toBe(200);
        expect(result.body).not.toHaveProperty('duplicate');
        const [sql, params] = calls('INSERT INTO community_chat_messages')[0];
        expect(sql).toContain('client_message_id');
        expect(params).toHaveLength(11);
        expect(params[10]).toBe(UUID);
        expect(calls('m.client_message_id = ?')[0][1]).toEqual([7, 'staff', 'S01', UUID]);
        expect(notifySpy).toHaveBeenCalledTimes(1);
        expect(chatPush).toHaveBeenCalledTimes(1);
        expect(createPatientNotification).toHaveBeenCalledTimes(1);
        expect(emit).toHaveBeenCalled();
    });

    test('a replay answers with the stored message and does nothing else', async () => {
        replayRows = [[{ ...stored }]];
        const result = await send({ message: 'Halo', client_message_id: UUID });
        await settle();
        expect(result.status).toBe(200);
        expect(result.body).toMatchObject({
            success: true, duplicate: true,
            message: { id: 50, sender_name: 'Bidan Ani', sender_is_dr_dibya: false, mentions: [], reply: null }
        });
        expect(result.body.message).not.toHaveProperty('client_message_id');
        expect(calls('INSERT INTO community_chat_messages')).toHaveLength(0);
        expectNoSideEffects();
    });

    test("another sender's id in the same room is not a replay", async () => {
        replayRows = [[{ ...stored }]];
        const result = await send({ message: 'Halo', client_message_id: UUID }, 'S02');
        expect(result.body).not.toHaveProperty('duplicate');
        expect(calls('INSERT INTO community_chat_messages')).toHaveLength(1);
    });

    test('a duplicate key on insert answers with the stored row', async () => {
        replayRows = [[], [{ ...stored }]];
        insertError = Object.assign(new Error('Duplicate entry'), { code: 'ER_DUP_ENTRY' });
        const result = await send({ message: 'Halo', client_message_id: UUID });
        await settle();
        expect(result.status).toBe(200);
        expect(result.body).toMatchObject({ success: true, duplicate: true, message: { id: 50 } });
        expectNoSideEffects();
    });

    test('a duplicate key with no stored row stays an error', async () => {
        insertError = Object.assign(new Error('Duplicate entry'), { code: 'ER_DUP_ENTRY' });
        const result = await send({ message: 'Halo', client_message_id: UUID });
        expect(result.status).toBe(500);
        expectNoSideEffects();
    });

    test.each([UUID.toUpperCase(), 'abc', '', null, 5, [UUID]])('refuses client_message_id %p', async value => {
        const result = await send({ message: 'Halo', client_message_id: value });
        expect(result.status).toBe(400);
        expect(result.body).toEqual({ success: false, message: 'ID pesan tidak valid' });
        expect(calls('INSERT INTO community_chat_messages')).toHaveLength(0);
    });

    // The default db answers no quoted row: the quote was deleted, or never existed.
    test('a replay is answered even when its quoted message is gone', async () => {
        replayRows = [[{ ...stored }]];
        const result = await send({ message: 'Halo', reply_to_message_id: 40, client_message_id: UUID });
        await settle();
        expect(result.status).toBe(200);
        expect(result.body).toMatchObject({ success: true, duplicate: true, message: { id: 50, message: 'Halo' } });
        expect(calls('INSERT INTO community_chat_messages')).toHaveLength(0);
        expectNoSideEffects();
    });

    test('a sender without access gets 403 for a replay and no message is looked up', async () => {
        replayRows = [[{ ...stored }]];
        const result = await request(app).post(`/rooms/${room.slug}/messages`)
            .set('x-user', 'P9').set('x-type', 'patient').send({ message: 'Halo', client_message_id: UUID });
        expect(result.status).toBe(403);
        expect(calls('community_chat_messages')).toHaveLength(0);
        expectNoSideEffects();
    });

    test('a first send with an invalid quote is still refused', async () => {
        const result = await send({ message: 'Halo', reply_to_message_id: 40, client_message_id: UUID });
        expect(result.status).toBe(400);
        expect(result.body.message).toBe('Pesan quote sudah dihapus atau berasal dari room lain.');
        expect(calls('INSERT INTO community_chat_messages')).toHaveLength(0);
        expectNoSideEffects();
    });

    test('the stored id never leaves through the shared message shape', () => {
        expect(attention.messageDto({ id: 1, client_message_id: UUID })).not.toHaveProperty('client_message_id');
    });
});

// A mysql2 error carries the whole statement, message text included.
describe('a failed save logs its code only', () => {
    const secret = 'Darah banyak';
    const sqlError = code => Object.assign(new Error(`INSERT ... '${secret}'`), { sql: secret, ...(code ? { code } : {}) });
    test.each([
        ['/inbox/start', 'ER_LOCK_DEADLOCK', 'ER_LOCK_DEADLOCK'], ['/inbox/start', null, 'Error'],
        [`/rooms/${room.slug}/messages`, 'ER_LOCK_DEADLOCK', 'ER_LOCK_DEADLOCK'], [`/rooms/${room.slug}/messages`, null, 'Error']
    ])('%s, code %p', async (path, code, logged) => {
        insertError = sqlError(code);
        console.error.mockClear();
        const result = await request(app).post(path).set('x-user', 'P2').set('x-type', 'patient').send({ message: secret });
        expect(result.status).toBe(500);
        expect(console.error.mock.calls).toEqual([[expect.any(String), logged]]);
    });
});

test('reading needs view, sending still needs write', () => {
    const permission = (sourceFile, routePath) => resolveRouteAccess({
        sourceFile, method: 'POST', routePath, fileMiddleware: '', handlerPrefix: 'verifyToken'
    }).permission;
    expect(permission('community-chat-attention', '/rooms/:slug/read')).toBe('community_chat.view');
    expect(permission('community-chat', '/rooms/:slug/messages')).toBe('community_chat.write');
});

test('a missing client_message_id column is reported by the schema check', () => {
    expect(OPERATIONAL_SCHEMA_SCOPES.communityChat.community_chat_messages).toContain('client_message_id');
});
