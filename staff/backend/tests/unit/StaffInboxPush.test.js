const crypto = require('crypto');
const express = require('express');
const request = require('supertest');

jest.mock('../../db', () => ({ query: jest.fn() }));
jest.mock('../../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../../services/OperationalSchemaValidator', () => ({ validateOperationalSchemaScope: jest.fn() }));
jest.mock('../../middleware/auth', () => {
    const verify = (req, _res, next) => {
        req.user = { id: req.get('x-user') || 'P2', user_type: req.get('x-type') || 'patient' };
        next();
    };
    return { JWT_SECRET: 'staff-inbox-push-test', verifyToken: verify, verifyStaffToken: verify };
});
jest.mock('../../routes/patient-notifications', () => ({ createPatientNotification: jest.fn().mockResolvedValue({ success: true }) }));
jest.mock('../../routes/notifications', () => ({ createNotification: jest.fn().mockResolvedValue({ success: true }) }));

const pool = require('../../db');
const logger = require('../../utils/logger');
const docBoardPush = require('../../services/DocBoardPushService');
const { createNotification } = require('../../routes/notifications');
const { createStaffInboxPush, staffInboxPush } = require('../../services/StaffInboxPush');
const attention = require('../../services/CommunityChatAttention');
const chatRouter = require('../../routes/community-chat');
const { createDevicesDb, PUSH_COLUMNS } = require('../helpers/staffInboxDevicesDb');

const DAY = 24 * 3600 * 1000;
const NOW = new Date('2026-12-31T01:00:00.000Z');
const PATIENT = 'Erita Eka Anggraini';
const TEXT = 'Darah banyak';
const room = { id: 7, slug: 'direct-p-P2-abc', name: 'Chat', is_direct: 1, is_archived: 0, direct_patient_id: 'P2', direct_patient_name: PATIENT };
const message = { id: 50, message: TEXT, sender_nickname: 'Buna' };
const patient = { userId: 'P2', userType: 'patient', nickname: 'Buna' };
const NONE = { sent: 0, failed: 0 };

const subscription = name => ({
    endpoint: `https://fcm.googleapis.com/fcm/send/${name}`,
    keys: { p256dh: Buffer.alloc(65, 4).toString('base64url'), auth: Buffer.alloc(16, 5).toString('base64url') }
});
const gone = statusCode => Object.assign(new Error('gone'), { statusCode });
const settle = () => new Promise(resolve => setImmediate(resolve));
const failing = (name, error) => async target => { if (target.endpoint.endsWith(`/${name}`)) throw error; };

let db;
let grants;
let access;
let sender;
let ready;
let push;

function addDevice(staffId, name, overrides = {}) {
    const row = {
        id: db.devices.length + 1, staff_id: staffId, token_hash: crypto.randomBytes(32), label: 'HP', remember: 1,
        created_at: NOW, last_used_at: NOW, expires_at: new Date(NOW.getTime() + DAY), revoked_at: null, push_enabled: 0,
        push_endpoint: null, push_endpoint_hash: null, push_p256dh: null, push_auth: null
    };
    if (name) {
        const { endpoint, keys } = subscription(name);
        Object.assign(row, {
            push_enabled: 1, push_endpoint: endpoint, push_endpoint_hash: crypto.createHash('sha256').update(endpoint).digest(),
            push_p256dh: keys.p256dh, push_auth: keys.auth
        });
    }
    db.devices.push(Object.assign(row, overrides));
    return row;
}
const grant = (...names) => ({ isActive: true, isDoctorProtected: false, permissions: new Set(names) });
const sentTo = () => sender.mock.calls.map(([target]) => target.endpoint.split('/').pop()).sort();
const pushOf = row => [row.push_enabled, ...PUSH_COLUMNS.map(name => row[name])];
const OFF = [0, null, null, null, null];

beforeEach(() => {
    jest.clearAllMocks();
    process.env.STAFF_INBOX_APP_LIVE = 'true';
    db = createDevicesDb([]);
    grants = { S01: grant('community_chat.view'), S02: grant('community_chat.view') };
    access = {
        getEffectiveAccess: jest.fn(async id => {
            if (!grants[id]) throw Object.assign(new Error('Staff access denied'), { code: 'ACCESS_DENIED' });
            return grants[id];
        })
    };
    sender = jest.fn().mockResolvedValue({ statusCode: 201 });
    ready = true;
    push = createStaffInboxPush({
        db, access, sender, now: () => NOW, vapid: { isReady: () => ready, getVapidPublicKey: () => 'KUNCI' }
    });
});
afterEach(() => {
    delete process.env.STAFF_INBOX_APP_LIVE;
    jest.restoreAllMocks();
});

// Past the pause before the second try.
async function ring() {
    jest.useFakeTimers();
    try {
        const counts = push.notifyPatientMessage(room, message, patient);
        await jest.advanceTimersByTimeAsync(5000);
        return await counts;
    } finally {
        jest.useRealTimers();
    }
}

describe('a patient message', () => {
    test('rings with the patient name and never with the message text', async () => {
        addDevice('S01', 'a');
        expect(await push.notifyPatientMessage(room, message, patient)).toEqual({ sent: 1, failed: 0 });
        const [target, payload, options] = sender.mock.calls[0];
        expect(target).toEqual(subscription('a'));
        expect(JSON.parse(payload)).toEqual({
            type: 'patient_message', slug: room.slug, message_id: message.id, title: PATIENT, body: 'Pesan baru di Surat Wanita'
        });
        expect(options).toEqual({ TTL: 86400, urgency: 'high', timeout: 10000 });
        expect(JSON.stringify(sender.mock.calls)).not.toContain(TEXT);
        expect(payload).not.toContain('Buna');
    });

    test('without a name the title is the patient id', async () => {
        addDevice('S01', 'a');
        await push.notifyPatientMessage({ ...room, direct_patient_id: 'P9', direct_patient_name: null }, message, patient);
        expect(JSON.parse(sender.mock.calls[0][1]).title).toBe('Pasien P9');
    });

    test('goes to every live device of active staff who may read the inbox', async () => {
        addDevice('S01', 's01-hp');
        addDevice('S01', 's01-tablet');
        addDevice('S01', 'revoked', { revoked_at: NOW });
        addDevice('S01', 'expired', { expires_at: NOW });
        addDevice('S01', 'disabled', { push_enabled: 0 });
        addDevice('S02', 's02');
        addDevice('S03', 'inactive');
        addDevice('S04', 'no-view');
        addDevice('S05', 'no-account');
        addDevice('S06', 'doctor');
        grants.S03 = { ...grant('community_chat.view'), isActive: false };
        grants.S04 = grant('community_chat.write');
        grants.S06 = { ...grant(), isDoctorProtected: true };
        expect(await push.notifyPatientMessage(room, message, patient)).toEqual({ sent: 4, failed: 0 });
        expect(sentTo()).toEqual(['doctor', 's01-hp', 's01-tablet', 's02']);
        const asked = access.getEffectiveAccess.mock.calls.map(([id]) => id);
        expect(asked.sort()).toEqual(['S01', 'S02', 'S03', 'S04', 'S05', 'S06']); // once per staff
    });

    test('one staff whose rights cannot be read does not stop the others', async () => {
        addDevice('S01', 'a');
        addDevice('S02', 'b');
        access.getEffectiveAccess.mockRejectedValueOnce(Object.assign(new Error('SELECT ... S01'), { code: 'ER_X' }));
        expect(await push.notifyPatientMessage(room, message, patient)).toEqual({ sent: 1, failed: 0 });
        expect(sentTo()).toEqual(['b']);
        expect(logger.warn).toHaveBeenCalledWith(expect.any(String), { staffId: 'S01', code: 'ER_X' });
    });

    test.each([
        ['the gate is off', () => { process.env.STAFF_INBOX_APP_LIVE = 'false'; }],
        ['VAPID is not configured', () => { ready = false; }],
        ['the room is public', () => ({ room: { ...room, is_direct: 0 } })],
        ['the room is archived', () => ({ room: { ...room, is_archived: 1 } })],
        ['staff wrote it', () => ({ sender: { userId: 'S01', userType: 'staff' } })],
        ['the sender is unknown', () => ({ sender: null })]
    ])('nothing is read or sent when %s', async (_name, arrange) => {
        addDevice('S01', 'a');
        const changed = arrange() || {};
        const from = 'sender' in changed ? changed.sender : patient;
        expect(await push.notifyPatientMessage(changed.room || room, message, from)).toEqual(NONE);
        expect(sender).not.toHaveBeenCalled();
        expect(db.query).not.toHaveBeenCalled();
    });

    test('404 and 410 remove the subscription, 500 keeps it, and one failure stops nobody', async () => {
        const rows = ['a', 'b', 'c', 'd'].map(name => addDevice('S01', name));
        const errors = { a: gone(404), b: gone(410), c: gone(500) };
        sender.mockImplementation(async target => { const error = errors[target.endpoint.split('/').pop()]; if (error) throw error; });
        expect(await ring()).toEqual({ sent: 1, failed: 3 });
        expect(pushOf(rows[0])).toEqual(OFF);
        expect(pushOf(rows[1])).toEqual(OFF);
        expect(rows[2].push_enabled).toBe(1);
        expect(rows[3].push_enabled).toBe(1);
    });

    test('a subscription renewed while the old one failed survives', async () => {
        const row = addDevice('S01', 'lama');
        sender.mockImplementationOnce(async () => {
            await push.register(row.id, subscription('baru'));
            throw gone(410);
        });
        expect(await push.notifyPatientMessage(room, message, patient)).toEqual({ sent: 0, failed: 1 });
        expect(row).toMatchObject({ push_enabled: 1, push_endpoint: subscription('baru').endpoint });
    });

    test('a removal that fails does not stop the others', async () => {
        addDevice('S01', 'a');
        addDevice('S01', 'b');
        sender.mockRejectedValueOnce(gone(410));
        const query = db.query.getMockImplementation();
        db.query.mockImplementation(async (sql, params) => {
            if (sql.startsWith('UPDATE')) throw Object.assign(new Error('down'), { code: 'ER_X' });
            return query(sql, params);
        });
        expect(await push.notifyPatientMessage(room, message, patient)).toEqual({ sent: 1, failed: 1 });
    });

    test('logs one line with id and counts only', async () => {
        addDevice('S01', 'a');
        addDevice('S02', 'b');
        sender.mockImplementation(failing('a', gone(500)));
        await ring();
        expect(logger.info.mock.calls).toEqual([[expect.any(String), { message_id: 50, sent: 1, failed: 1 }]]);
        const logged = JSON.stringify(Object.values(logger).flatMap(fn => fn.mock.calls));
        for (const secret of [PATIENT, TEXT, 'fcm.googleapis', room.slug]) expect(logged).not.toContain(secret);
    });

    test('a push that fails logs the device and the reason, nothing else', async () => {
        ['a', 'b', 'c', 'd'].forEach(name => addDevice('S01', name));
        const secret = details => Object.assign(new Error(`${PATIENT} ${TEXT}`), { endpoint: subscription('a').endpoint, body: TEXT }, details);
        const errors = { a: secret({ statusCode: 500 }), b: secret({ code: 'ETIMEDOUT' }), c: secret() };
        sender.mockImplementation(async target => { const error = errors[target.endpoint.split('/').pop()]; if (error) throw error; });
        await ring();
        expect(logger.warn.mock.calls.map(([, details]) => details)).toEqual([
            { device_id: 1, statusCode: 500 }, { device_id: 2, code: 'ETIMEDOUT' }, { device_id: 3, code: 'unknown' }
        ]);
        const logged = JSON.stringify(Object.values(logger).flatMap(fn => fn.mock.calls));
        for (const word of [PATIENT, TEXT, 'fcm.googleapis', room.slug]) expect(logged).not.toContain(word);
    });

    describe('that fails for a moment', () => {
        beforeEach(() => jest.useFakeTimers());
        afterEach(() => jest.useRealTimers());

        test.each([['429', gone(429)], ['503', gone(503)], ['no answer', Object.assign(new Error('x'), { code: 'ETIMEDOUT' })]])(
            '%s: tried once more after 5 seconds; the other phones do not wait', async (_name, error) => {
                addDevice('S01', 'a');
                addDevice('S02', 'b');
                sender.mockRejectedValueOnce(error);
                const counts = push.notifyPatientMessage(room, message, patient);
                await jest.advanceTimersByTimeAsync(4900);
                expect(sentTo()).toEqual(['a', 'b']);
                await jest.advanceTimersByTimeAsync(200);
                expect(sentTo()).toEqual(['a', 'a', 'b']);
                expect(await counts).toEqual({ sent: 2, failed: 0 });
                expect(sender.mock.calls[2]).toEqual(sender.mock.calls[0]); // same slug, so the same notification
                expect(logger.warn).not.toHaveBeenCalled();
            });

        test('never a third time, and one line in the log', async () => {
            addDevice('S01', 'a');
            sender.mockRejectedValue(gone(503));
            const counts = push.notifyPatientMessage(room, message, patient);
            await jest.advanceTimersByTimeAsync(60000);
            expect(await counts).toEqual({ sent: 0, failed: 1 });
            expect(sender).toHaveBeenCalledTimes(2);
            expect(logger.warn).toHaveBeenCalledTimes(1);
        });

        test.each([400, 403, 404, 410, 413])('%i is not tried again', async statusCode => {
            addDevice('S01', 'a');
            sender.mockRejectedValue(gone(statusCode));
            const counts = push.notifyPatientMessage(room, message, patient);
            await jest.advanceTimersByTimeAsync(60000);
            expect(await counts).toEqual({ sent: 0, failed: 1 });
            expect(sender).toHaveBeenCalledTimes(1);
        });

        test.each([
            ['signed out', row => { row.revoked_at = NOW; }],
            ['taken over by another account', row => { row.push_endpoint_hash = Buffer.alloc(32); }]
        ])('a phone %s meanwhile does not get the patient name', async (_name, change) => {
            const row = addDevice('S01', 'a');
            sender.mockRejectedValueOnce(gone(503));
            const counts = push.notifyPatientMessage(room, message, patient);
            await jest.advanceTimersByTimeAsync(1000);
            change(row);
            await jest.advanceTimersByTimeAsync(5000);
            expect(await counts).toEqual({ sent: 0, failed: 1 });
            expect(sender).toHaveBeenCalledTimes(1);
        });
    });
});

describe('a message in the staff chat', () => {
    const chat = { id: 70, user_id: 'S01', user_name: 'Sari Contoh', message: TEXT };

    test('rings on the phones of the others, with the name and never the text', async () => {
        addDevice('S01', 'own');
        addDevice('S02', 'colleague');
        addDevice('S03', 'no-rights');
        expect(await push.notifyStaffMessage(chat)).toEqual({ sent: 1, failed: 0 });
        expect(sentTo()).toEqual(['colleague']);
        expect(JSON.parse(sender.mock.calls[0][1])).toEqual({
            type: 'staff_message', slug: '@staf', message_id: 70, title: 'Chat Staf', body: 'Pesan baru dari Sari Contoh'
        });
        expect(JSON.stringify([sender.mock.calls, logger.info.mock.calls])).not.toContain(TEXT);
    });

    test('nothing while the app is switched off', async () => {
        addDevice('S02', 'colleague');
        process.env.STAFF_INBOX_APP_LIVE = 'false';
        expect(await push.notifyStaffMessage(chat)).toEqual(NONE);
        expect(sender).not.toHaveBeenCalled();
    });
});

describe('reminder before a phone is signed out', () => {
    const inDays = days => new Date(NOW.getTime() + days * DAY);

    test('goes once to each phone whose 30 days end within 3 days', async () => {
        addDevice('S01', 'ends-soon', { expires_at: inDays(2.9) });
        addDevice('S02', 'ends-today', { expires_at: inDays(0.1) });
        addDevice('S01', 'later', { expires_at: inDays(3.1) });
        addDevice('S01', 'not-remembered', { expires_at: inDays(0.4), remember: 0 });
        addDevice('S01', 'ended', { expires_at: NOW });
        addDevice('S01', 'signed-out', { expires_at: inDays(1), revoked_at: NOW });
        addDevice('S01', 'push-off', { expires_at: inDays(1), push_enabled: 0 });
        addDevice('S03', 'inactive', { expires_at: inDays(1) });
        addDevice('S04', 'no-view', { expires_at: inDays(1) });
        grants.S03 = { ...grant('community_chat.view'), isActive: false };
        grants.S04 = grant('community_chat.write');
        expect(await push.remindEnding()).toEqual({ sent: 2, failed: 0 });
        expect(sentTo()).toEqual(['ends-soon', 'ends-today']);
        expect(JSON.parse(sender.mock.calls[0][1])).toEqual({
            type: 'reminder', title: 'Surat Wanita', body: 'Buka Surat Wanita supaya notifikasi tetap menyala.'
        });
        expect(logger.info.mock.calls).toEqual([[expect.any(String), { sent: 2, failed: 0 }]]);
    });

    test('a dead phone is removed and stops nobody', async () => {
        const dead = addDevice('S01', 'a');
        addDevice('S02', 'b');
        sender.mockImplementation(failing('a', gone(410)));
        expect(await push.remindEnding()).toEqual({ sent: 1, failed: 1 });
        expect(pushOf(dead)).toEqual(OFF);
    });

    test.each([
        ['the gate is off', () => { delete process.env.STAFF_INBOX_APP_LIVE; }], ['VAPID is not configured', () => { ready = false; }]
    ])('nothing is read or sent when %s', async (_name, arrange) => {
        addDevice('S01', 'a');
        arrange();
        expect(await push.remindEnding()).toEqual(NONE);
        expect(sender).not.toHaveBeenCalled();
        expect(db.query).not.toHaveBeenCalled();
    });
});

describe('subscription of a phone', () => {
    test('register stores it for this device', async () => {
        const row = addDevice('S01');
        expect(await push.register(row.id, subscription('a'))).toBe(true);
        const { endpoint, keys } = subscription('a');
        expect(pushOf(row)).toEqual([1, endpoint, crypto.createHash('sha256').update(endpoint).digest(), keys.p256dh, keys.auth]);
        expect(await push.register(row.id, subscription('a'))).toBe(true);
    });

    test('the same phone registered by A then B rings for B only', async () => {
        const a = addDevice('S01');
        const b = addDevice('S02');
        await push.register(a.id, subscription('hp'));
        await push.register(b.id, subscription('hp'));
        expect(pushOf(a)).toEqual(OFF);
        expect(await push.notifyPatientMessage(room, message, patient)).toEqual({ sent: 1, failed: 0 });
        expect(sentTo()).toEqual(['hp']);
        expect(access.getEffectiveAccess.mock.calls).toEqual([['S02']]);
    });

    test('two registrations of one phone at the same time leave exactly one', async () => {
        const a = addDevice('S01');
        const b = addDevice('S02');
        await expect(Promise.all([push.register(a.id, subscription('hp')), push.register(b.id, subscription('hp'))])).resolves.toEqual([true, true]);
        expect(db.devices.filter(row => row.push_enabled)).toHaveLength(1);
    });

    test('a second duplicate key is an error, not an endless loop', async () => {
        const row = addDevice('S01');
        db.query.mockImplementation(async sql => {
            if (sql.includes('push_enabled = 1')) throw Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' });
            return [{ affectedRows: 0 }];
        });
        await expect(push.register(row.id, subscription('a'))).rejects.toMatchObject({ code: 'ER_DUP_ENTRY' });
        expect(db.query).toHaveBeenCalledTimes(4);
    });

    test('a removed or expired device gets none', async () => {
        const revoked = addDevice('S01', null, { revoked_at: NOW });
        const expired = addDevice('S01', null, { expires_at: NOW });
        expect(await push.register(revoked.id, subscription('a'))).toBe(false);
        expect(await push.register(expired.id, subscription('a'))).toBe(false);
        expect([pushOf(revoked), pushOf(expired)]).toEqual([OFF, OFF]);
    });

    test.each([
        undefined, null, {}, { endpoint: 'bukan-alamat' }, { ...subscription('a'), endpoint: 'https://127.0.0.1/x' }, { endpoint: subscription('a').endpoint }
    ])('an invalid subscription is refused: %j', async value => {
        const row = addDevice('S01');
        await expect(push.register(row.id, value)).rejects.toMatchObject({
            status: 400, code: 'PUSH_INVALID', message: 'Langganan notifikasi tidak valid.'
        });
        expect(db.query).not.toHaveBeenCalled();
    });

    test('disable clears this device only', async () => {
        const a = addDevice('S01', 'a');
        const b = addDevice('S01', 'b');
        await push.disable(a.id);
        expect(pushOf(a)).toEqual(OFF);
        expect(b.push_enabled).toBe(1);
    });

    test('publicKey is null until VAPID is ready', () => {
        expect(push.publicKey()).toBe('KUNCI');
        ready = false;
        expect(push.publicKey()).toBeNull();
    });
});

describe('test notification', () => {
    test('rings on this device only', async () => {
        const a = addDevice('S01', 'a');
        addDevice('S01', 'b');
        expect(await push.test(a.id)).toEqual({ sent: true });
        expect(sentTo()).toEqual(['a']);
        expect(JSON.parse(sender.mock.calls[0][1])).toEqual({ type: 'test', title: 'Surat Wanita', body: 'Notifikasi berfungsi.' });
    });

    test('404/410 clears the subscription, another failure keeps it; both answer sent false', async () => {
        const row = addDevice('S01', 'a');
        sender.mockRejectedValueOnce(gone(500));
        expect(await push.test(row.id)).toEqual({ sent: false });
        expect(row.push_enabled).toBe(1);
        expect(logger.warn.mock.calls).toEqual([[expect.any(String), { device_id: row.id, statusCode: 500 }]]);
        sender.mockRejectedValueOnce(gone(410));
        expect(await push.test(row.id)).toEqual({ sent: false });
        expect(pushOf(row)).toEqual(OFF);
        expect(await push.test(row.id)).toEqual({ sent: false });
        expect(sender).toHaveBeenCalledTimes(2);
    });
});

describe('staffWithPush', () => {
    test('names the asked staff the app would ring for', async () => {
        addDevice('S01', 'a');
        addDevice('S02');
        addDevice('S03', 'c');
        addDevice('S04', 'd');
        grants.S03 = grant();
        grants.S04 = grant('community_chat.view');
        expect(await push.staffWithPush(['S01', 'S02', 'S03'])).toEqual(new Set(['S01']));
    });

    test('is empty without staff, with the gate off and without VAPID', async () => {
        addDevice('S01', 'a');
        expect(await push.staffWithPush([])).toEqual(new Set());
        ready = false;
        expect(await push.staffWithPush(['S01'])).toEqual(new Set());
        ready = true;
        process.env.STAFF_INBOX_APP_LIVE = 'false';
        expect(await push.staffWithPush(['S01'])).toEqual(new Set());
        expect(db.query).not.toHaveBeenCalled();
    });
});

describe('DocBoard push for a quoted or mentioned staff member', () => {
    const targets = [{ user_id: 'S01', user_type: 'staff', reason: 'quote' }, { user_id: 'S02', user_type: 'staff', reason: 'mention' }];
    let docBoard;
    let withPush;
    const docBoardIds = () => docBoard.mock.calls.map(([id]) => id);

    beforeEach(() => {
        docBoard = jest.spyOn(docBoardPush, 'sendToUser').mockResolvedValue({ success: true, sent: 1, failed: 0 });
        withPush = jest.spyOn(staffInboxPush, 'staffWithPush').mockResolvedValue(new Set(['S01']));
    });

    test('is skipped in a private conversation for staff with app push; the panel notification stays', async () => {
        await attention.notify(room, message, patient, targets);
        expect(withPush).toHaveBeenCalledWith(['S01', 'S02']);
        expect(docBoardIds()).toEqual(['S02']);
        expect(createNotification.mock.calls.map(([row]) => row.user_id)).toEqual(['S01', 'S02']);
    });

    test('is sent in a public room', async () => {
        await attention.notify({ ...room, is_direct: 0 }, message, patient, targets);
        expect(docBoardIds()).toEqual(['S01', 'S02']);
        expect(withPush).not.toHaveBeenCalled();
    });

    test('is sent when a colleague wrote: the app does not ring for staff messages', async () => {
        await attention.notify(room, message, { userId: 'S03', userType: 'staff', defaultName: 'Ani' }, targets);
        expect(docBoardIds()).toEqual(['S01', 'S02']);
    });

    test('is sent when the devices cannot be read', async () => {
        withPush.mockRejectedValue(new Error('down'));
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        await attention.notify(room, message, patient, targets);
        expect(docBoardIds()).toEqual(['S01', 'S02']);
    });
});

describe('both ways a patient message arrives', () => {
    const app = express();
    app.use(express.json(), chatRouter);
    const start = (body = { message: TEXT }) => request(app).post('/inbox/start').send(body);
    const send = (body = { message: TEXT }, type = 'patient', user = 'P2') => request(app)
        .post(`/rooms/${room.slug}/messages`).set('x-type', type).set('x-user', user).send(body);
    let currentRoom;
    let replay;
    let notify;

    beforeEach(() => {
        currentRoom = { ...room };
        replay = [];
        const stored = { id: 50, room_id: 7, sender_id: 'P2', sender_type: 'patient', sender_name: PATIENT, message: TEXT };
        pool.query.mockImplementation(async sql => {
            if (sql.includes('INSERT INTO community_chat_messages')) return [{ insertId: 50 }];
            if (sql.includes('FROM community_chat_rooms')) return [[currentRoom]];
            if (sql.includes('m.client_message_id = ?')) return [replay];
            if (sql.includes('FROM community_chat_messages')) return [[{ ...stored }]];
            return [[]];
        });
        notify = jest.spyOn(staffInboxPush, 'notifyPatientMessage').mockResolvedValue({ sent: 1, failed: 0 });
    });

    test.each([['POST /inbox/start', start], ['POST /rooms/:slug/messages', send]])(
        '%s rings, and answers before a push that never ends', async (_name, call) => {
            notify.mockReturnValue(new Promise(() => {}));
            const response = await call();
            expect(response.status).toBe(200);
            expect(response.body).toMatchObject({ success: true, message: { id: 50 } });
            expect(notify).toHaveBeenCalledTimes(1);
            const [toRoom, saved, from] = notify.mock.calls[0];
            expect(toRoom).toMatchObject({ slug: room.slug, is_direct: 1, direct_patient_id: 'P2' });
            expect(saved.id).toBe(50);
            expect(from).toMatchObject({ userId: 'P2', userType: 'patient' });
        });

    test.each([['POST /inbox/start', start], ['POST /rooms/:slug/messages', send]])(
        '%s: a failed push changes nothing and logs the message id only', async (_name, call) => {
            const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
            notify.mockRejectedValue(new Error(`${PATIENT} ${TEXT}`));
            expect((await call()).status).toBe(200);
            await settle();
            expect(warn.mock.calls).toEqual([[expect.any(String), { message_id: 50 }]]);
        });

    test('the phones do not wait for a slow notification of a mentioned colleague', async () => {
        let finish;
        const slow = jest.spyOn(attention, 'notify').mockReturnValue(new Promise(resolve => { finish = resolve; }));
        const answer = send().then(response => response);
        while (!slow.mock.calls.length) await settle();
        await settle();
        const rung = notify.mock.calls.length;
        finish();
        expect((await answer).status).toBe(200);
        expect(rung).toBe(1);
        expect(notify).toHaveBeenCalledTimes(1);
    });

    test('a resend of a stored message does not ring again', async () => {
        replay = [{ id: 50, room_id: 7, sender_id: 'P2', sender_type: 'patient', message: TEXT }];
        const response = await send({ message: TEXT, client_message_id: '3f2b8c1e-9a4d-4e7b-8f10-2c6d5a4b3e21' });
        expect(response.body).toMatchObject({ success: true, duplicate: true });
        await settle();
        expect(notify).not.toHaveBeenCalled();
    });

    // The real service with the default sender: none of these may reach a push service.
    test('staff messages and public rooms never ring', async () => {
        notify.mockRestore();
        const devicesRead = () => pool.query.mock.calls.filter(([sql]) => sql.includes('staff_inbox_devices'));
        jest.spyOn(docBoardPush, 'isReady').mockReturnValue(true);
        expect((await send(undefined, 'staff', 'S01')).status).toBe(200);
        currentRoom = { ...room, is_direct: 0 };
        expect((await send()).status).toBe(200);
        await settle();
        expect(devicesRead()).toHaveLength(0);
        currentRoom = { ...room };
        expect((await send()).status).toBe(200);
        await settle();
        expect(devicesRead()).toHaveLength(1);
    });
});
