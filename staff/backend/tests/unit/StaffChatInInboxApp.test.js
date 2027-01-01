// The staff chat as the Inbox Pasien app uses it. CLAUDE.md section 104.
jest.mock('../../db', () => ({ query: jest.fn() }));
jest.mock('../../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../../middleware/auth', () => ({ verifyToken: (req, _res, next) => { req.user = { id: 'S1', email: 's1@contoh.test' }; next(); } }));
jest.mock('../../services/StaffInboxPush', () => ({ staffInboxPush: { notifyStaffMessage: jest.fn() } }));

const fs = require('fs');
const path = require('path');
const express = require('express');
const request = require('supertest');
const db = require('../../db');
const { staffInboxPush } = require('../../services/StaffInboxPush');
const router = require('../../routes/chat');

const app = express();
app.use(express.json());
app.use(router);
const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const STORED = { id: 9, user_id: 'S1', user_name: 'Sari', message: 'Halo' };
const emit = jest.fn();
let sql;
// answers: [part of the statement, rows or a function]
const answer = (...answers) => db.query.mockImplementation(async (text, params) => {
    sql.push([text.replace(/\s+/g, ' ').trim(), params]);
    const [, rows = []] = answers.find(([part]) => text.includes(part)) || [];
    return [typeof rows === 'function' ? rows() : rows];
});
const ran = part => sql.filter(([text]) => text.includes(part));

beforeEach(() => {
    jest.clearAllMocks();
    sql = [];
    staffInboxPush.notifyStaffMessage.mockResolvedValue({ sent: 1, failed: 0 });
    router.setSocketIO({ to: room => ({ emit: (...args) => emit(room, ...args) }) });
});

describe('GET /messages', () => {
    test('after_id: the next ones, oldest first; own ids only for the caller', async () => {
        answer(['FROM chat_messages', [{ id: 5 }, { id: 6 }]], ['staff_chat_reads', [{ last_read_id: 4 }]]);
        const response = await request(app).get('/api/chat/messages?after_id=4&own_ids=1&limit=30');
        expect(response.body).toMatchObject({ success: true, data: [{ id: 5 }, { id: 6 }], last_read_id: 4 });
        expect(sql[0][0]).toMatch(/IF\(cm.user_id = \?, cm.client_message_id, NULL\).*WHERE cm.id > \? ORDER BY cm.id ASC/);
        expect(sql[0][1]).toEqual(['S1', 4, 30]);
    });

    test('without own_ids the answer knows no client ids', async () => {
        answer();
        await request(app).get('/api/chat/messages');
        expect(sql[0][0]).not.toContain('client_message_id');
    });

    test('the chat still loads when the read position cannot be read', async () => {
        answer(['FROM chat_messages', [{ id: 5 }]], ['staff_chat_reads', () => { throw new Error('no table'); }]);
        const response = await request(app).get('/api/chat/messages');
        expect(response.body).toEqual({ success: true, data: [{ id: 5 }], last_read_id: null });
    });

    test.each(['abc', '0', '-2'])('after_id %s is refused', async value => {
        expect((await request(app).get(`/api/chat/messages?after_id=${value}`)).status).toBe(400);
    });
});

describe('GET /summary', () => {
    test('newest message and the unread ones of the others', async () => {
        answer(['SELECT last_read_id', [{ last_read_id: 7 }]], ['COUNT(*)', [{ unread: 2 }]], ['LIMIT 1', [STORED]]);
        const response = await request(app).get('/api/chat/summary');
        expect(response.headers['cache-control']).toBe('no-store');
        expect(response.body.data).toEqual({ last_message: STORED, unread_count: 2 });
        expect(ran('COUNT(*)')[0][1]).toEqual([7, 'S1']);
        expect(ran('INSERT')).toEqual([]);
    });

    test('first look: everything until now counts as read', async () => {
        let known = false;
        answer(['INSERT IGNORE', () => { known = true; return {}; }], ['SELECT last_read_id', () => (known ? [{ last_read_id: 9 }] : [])], ['COUNT(*)', [{ unread: 0 }]]);
        const response = await request(app).get('/api/chat/summary');
        expect(response.body.data).toEqual({ last_message: null, unread_count: 0 });
        expect(ran('INSERT IGNORE')).toHaveLength(1);
    });
});

describe('POST /read', () => {
    test('never goes backwards and tells the other screens', async () => {
        answer();
        expect((await request(app).post('/api/chat/read').send({ message_id: 9, user_id: 'S2' })).body).toEqual({ success: true });
        expect(sql[0][0]).toMatch(/SELECT \?, id FROM chat_messages WHERE id = \? ON DUPLICATE KEY UPDATE last_read_id = GREATEST/);
        expect(sql[0][1]).toEqual(['S1', 9]);
        expect(emit).toHaveBeenCalledWith('staff', 'chat:read', { user_id: 'S1', message_id: 9 });
    });

    test.each([undefined, 0, 'x'])('message_id %s is refused', async message_id => {
        expect((await request(app).post('/api/chat/read').send({ message_id })).status).toBe(400);
        expect(db.query).not.toHaveBeenCalled();
    });
});

describe('POST /send', () => {
    const send = body => request(app).post('/api/chat/send').send({ message: 'Halo', ...body });

    test('stored once, shown in the panel, phones ring', async () => {
        answer(['client_message_id = ?', []], ['FROM users', [{ name: 'Sari', role_id: 24 }]], ['INSERT', { insertId: 9 }], ['WHERE id = ?', [{ ...STORED }]]);
        const response = await send({ client_message_id: ID });
        expect(response.body).toMatchObject({ success: true, data: { id: 9, user_name: 'Sari' } });
        expect(ran('INSERT')[0][1]).toEqual(['S1', 'Sari', null, 'Halo', ID]);
        expect(emit).toHaveBeenCalledWith('staff', 'chat:message', expect.objectContaining({ id: 9 }));
        expect(staffInboxPush.notifyStaffMessage).toHaveBeenCalledWith(expect.objectContaining({ id: 9, user_id: 'S1' }));
    });

    test('a push that fails does not fail the message', async () => {
        staffInboxPush.notifyStaffMessage.mockRejectedValue(new Error('down'));
        answer(['FROM users', [{ name: 'Sari' }]], ['INSERT', { insertId: 9 }], ['WHERE id = ?', [{ ...STORED }]]);
        const response = await send();
        expect(response.status).toBe(200);
        expect(ran('INSERT')[0][0]).not.toContain('client_message_id'); // the panel sends none
    });

    test('a resend, also one at the same moment: the stored message, nobody is told again', async () => {
        answer(['client_message_id = ?', [STORED]]);
        expect((await send({ client_message_id: ID })).body).toMatchObject({ duplicate: true, data: { id: 9 } });
        expect(ran('INSERT')).toEqual([]);
        let tried = false;
        answer(['INSERT', () => { tried = true; throw Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' }); }],
            ['client_message_id = ?', () => (tried ? [STORED] : [])], ['FROM users', [{ name: 'Sari' }]]);
        expect((await send({ client_message_id: ID })).body).toMatchObject({ duplicate: true, data: { id: 9 } });
        expect(emit).not.toHaveBeenCalled();
        expect(staffInboxPush.notifyStaffMessage).not.toHaveBeenCalled();
    });

    test.each(['x', 5, ID.toUpperCase()])('client_message_id %s is refused', async client_message_id => {
        expect((await send({ client_message_id })).status).toBe(400);
        expect(db.query).not.toHaveBeenCalled();
    });
});

describe('small staff photo', () => {
    const sharp = require('sharp');
    const photo = url => request(app).get(`/api/users/S2/photo${url}`).buffer(true).parse((res, done) => {
        const parts = [];
        res.on('data', part => parts.push(part)).on('end', () => done(null, Buffer.concat(parts)));
    });

    test('the own photo as a small square', async () => {
        const big = await sharp({ create: { width: 900, height: 600, channels: 3, background: 'red' } }).jpeg().toBuffer();
        answer(['photo_url', [{ photo_url: `data:image/jpeg;base64,${big.toString('base64')}` }]]);
        const response = await photo('?size=small');
        expect(response.headers).toMatchObject({ 'content-type': 'image/webp', 'cache-control': 'public, max-age=3600' });
        expect(await sharp(response.body).metadata()).toMatchObject({ width: 108, height: 108 });
        expect(await sharp((await photo('?size=large')).body).metadata()).toMatchObject({ width: 720, height: 720 });
        expect((await photo('')).headers['content-type']).toBe('image/jpeg'); // the panel: unchanged
    });

    test.each([['none', null], ['a broken one', 'data:image/png;base64,AAAA']])('%s: the standard picture of the panel, small', async (_name, photo_url) => {
        answer(['photo_url', [{ photo_url }]]);
        const response = await photo('?size=small');
        expect(response.headers['content-type']).toBe('image/webp');
        expect(response.body.length).toBeGreaterThan(300);
        expect(response.body.length).toBeLessThan(10000);
    });
});

test('migration: additive, re-runnable, before the code', () => {
    const text = fs.readFileSync(path.join(__dirname, '../../migrations/20270101_staff_chat_in_inbox_app.sql'), 'utf8');
    expect(text).toMatch(/Run BEFORE the code/);
    expect(text).toMatch(/CREATE TABLE IF NOT EXISTS staff_chat_reads/);
    expect(text).toMatch(/ADD COLUMN IF NOT EXISTS client_message_id CHAR\(36\) CHARACTER SET ascii/);
    expect(text).toMatch(/ADD UNIQUE INDEX IF NOT EXISTS uq_cm_client \(user_id, client_message_id\)/);
});

test('the three places that name the staff chat agree', () => {
    const read = name => fs.readFileSync(path.join(__dirname, '../../../..', name), 'utf8');
    for (const file of ['staff-inbox/core.js', 'staff-inbox/sw.js', 'staff/backend/services/StaffInboxPush.js']) {
        expect(/const TEAM = '([^']+)'/.exec(read(file))[1]).toBe('@staf');
    }
});
