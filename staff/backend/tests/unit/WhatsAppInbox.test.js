'use strict';

const express = require('express');
const request = require('supertest');
const fs = require('fs');
const path = require('path');
const { createWhatsAppInbox } = require('../../services/WhatsAppInbox');
const { createWhatsAppInboxRouter } = require('../../routes/whatsapp-inbox');
const { MENU_ACTIVITY_SOURCES } = require('../../config/menu-activity-sources');

function fakeDb({ messages = [], patients = [] } = {}) {
    const calls = [];
    const query = jest.fn(async (sql, params) => {
        calls.push({ sql: sql.replace(/\s+/g, ' '), params });
        if (/FROM wa_messages/.test(sql)) return [messages];
        if (/FROM patients/.test(sql)) return [patients];
        return [{ affectedRows: 3 }];
    });
    return { query, calls };
}

const row = (id, phone, text, type = 'text') => ({ id, phone, body_text: text, message_type: type, created_at: `2026-12-19 10:0${id}:00` });

describe('WhatsAppInbox.list', () => {
    test('reads only patient messages, newest first, one row more than the page', async () => {
        const db = fakeDb({ messages: [row(3, '6281', 'c'), row(2, '6281', 'b')] });
        const result = await createWhatsAppInbox({ db }).list({});
        const q = db.calls[0];
        expect(q.sql).toContain("WHERE direction = 'inbound' AND purpose IS NULL ORDER BY id DESC LIMIT ?");
        expect(q.params).toEqual([51]);
        expect(result.has_more).toBe(false);
        expect(result.messages.map(m => m.id)).toEqual([3, 2]);
    });

    test('before and limit: paging, clamped', async () => {
        const db = fakeDb({ messages: [row(9, '6281', 'x'), row(8, '6281', 'y'), row(7, '6281', 'z')] });
        const inbox = createWhatsAppInbox({ db });
        const result = await inbox.list({ before: '10', limit: '2' });
        expect(db.calls[0].sql).toContain('AND id < ?');
        expect(db.calls[0].params).toEqual([10, 3]);
        expect(result.has_more).toBe(true);
        expect(result.messages).toHaveLength(2);
        await inbox.list({ before: '1 OR 1=1', limit: '9999' });
        const last = db.calls.filter(c => /FROM wa_messages/.test(c.sql)).pop();
        expect(last.sql).not.toContain('id < ?');
        expect(last.params).toEqual([101]);
    });

    test('names come from one patient query for the whole page; shared and unknown numbers', async () => {
        const db = fakeDb({
            messages: [row(3, '6281234567890', 'halo'), row(2, '6285700000000', null, 'image'), row(1, '6281234567890', 'lagi')],
            patients: [
                { id: 'P1', full_name: 'Siti', whatsapp: '081234567890', phone: null },
                { id: 'P2', full_name: 'Ani', whatsapp: null, phone: '6281234567890' }
            ]
        });
        const result = await createWhatsAppInbox({ db }).list({});
        const patientQueries = db.calls.filter(c => /FROM patients/.test(c.sql));
        expect(patientQueries).toHaveLength(1);
        expect(patientQueries[0].params[0]).toEqual(expect.arrayContaining(['6281234567890', '081234567890', '81234567890', '6285700000000']));
        expect(result.messages[0].patients).toEqual([{ id: 'P1', name: 'Siti' }, { id: 'P2', name: 'Ani' }]);
        expect(result.messages[1].patients).toEqual([]);
        expect(result.messages[1]).toMatchObject({ type: 'image', text: null, is_stop: false });
    });

    test('an empty page asks nothing about patients; old rows have no type and no text', async () => {
        const db = fakeDb({ messages: [] });
        expect(await createWhatsAppInbox({ db }).list({})).toEqual({ messages: [], has_more: false });
        expect(db.calls).toHaveLength(1);
        const old = fakeDb({ messages: [{ id: 1, phone: '6281', body_text: null, message_type: null, created_at: 'x' }] });
        const result = await createWhatsAppInbox({ db: old }).list({});
        expect(result.messages[0]).toMatchObject({ type: null, text: null, is_stop: false });
    });

    test('marks a STOP message', async () => {
        const db = fakeDb({ messages: [row(2, '6281', ' Berhenti. '), row(1, '6281', 'stop dulu ya')] });
        const result = await createWhatsAppInbox({ db }).list({});
        expect(result.messages.map(m => m.is_stop)).toEqual([true, false]);
    });

    test('purgeOldText clears only the text of inbound rows older than 183 days', async () => {
        const db = fakeDb();
        const result = await createWhatsAppInbox({ db }).purgeOldText();
        expect(db.calls[0].sql).toBe("UPDATE wa_messages SET body_text = NULL WHERE direction = 'inbound' AND body_text IS NOT NULL AND created_at < NOW() - INTERVAL 183 DAY");
        expect(result).toEqual({ cleared: 3 });
    });
});

describe('GET /api/whatsapp-inbox', () => {
    function app({ allowed = true, inbox } = {}) {
        const seen = [];
        const auth = {
            verifyToken: (req, res, next) => { req.user = { id: 1 }; next(); },
            requirePermission: (...names) => (req, res, next) => {
                seen.push(...names);
                return allowed ? next() : res.status(403).json({ success: false });
            }
        };
        const a = express();
        a.use('/api/whatsapp-inbox', createWhatsAppInboxRouter({ auth, inbox, logger: { error: jest.fn() } }));
        return { a, seen };
    }

    test('needs whatsapp_inbox.view', async () => {
        const inbox = { list: jest.fn() };
        const { a, seen } = app({ allowed: false, inbox });
        await request(a).get('/api/whatsapp-inbox').expect(403);
        expect(seen).toEqual(['whatsapp_inbox.view']);
        expect(inbox.list).not.toHaveBeenCalled();
    });

    test('returns the page, never cached', async () => {
        const inbox = { list: jest.fn(async () => ({ messages: [{ id: 1 }], has_more: false })) };
        const { a } = app({ inbox });
        const res = await request(a).get('/api/whatsapp-inbox?before=5&limit=10').expect(200);
        expect(res.headers['cache-control']).toBe('no-store');
        expect(res.body).toEqual({ success: true, messages: [{ id: 1 }], has_more: false });
        expect(inbox.list).toHaveBeenCalledWith({ before: '5', limit: '10' });
    });

    test('a failure says nothing about the data', async () => {
        const inbox = { list: jest.fn(async () => { throw Object.assign(new Error('6281 halo'), { code: 'ER_X' }); }) };
        const logger = { error: jest.fn() };
        const a = express();
        a.use('/', createWhatsAppInboxRouter({
            auth: { verifyToken: (q, s, n) => n(), requirePermission: () => (q, s, n) => n() }, inbox, logger
        }));
        const res = await request(a).get('/').expect(500);
        expect(JSON.stringify(res.body) + JSON.stringify(logger.error.mock.calls)).not.toMatch(/6281|halo/);
    });

    test('has only a GET route and patients cannot reach it', () => {
        const src = fs.readFileSync(path.join(__dirname, '../../routes/whatsapp-inbox.js'), 'utf8');
        expect(src).not.toMatch(/router\.(post|put|patch|delete)\(/);
        const guard = fs.readFileSync(path.join(__dirname, '../../security/patientRouteAccess.js'), 'utf8');
        expect(guard).not.toContain('whatsapp-inbox');
    });
});

describe('registrations', () => {
    test('menu dot follows patient messages only', () => {
        expect(MENU_ACTIVITY_SOURCES['nav-whatsapp-inbox']).toEqual([
            { table: 'wa_messages', where: "direction = 'inbound' AND purpose IS NULL", columns: ['created_at'] }
        ]);
    });

    test('permission is in the catalog and the registry, delegable', () => {
        const catalog = fs.readFileSync(path.join(__dirname, '../../config/accessControlCatalog.js'), 'utf8');
        expect(catalog).toContain("permission('whatsapp_inbox.view', 'Baca pesan WhatsApp pasien', 'Komunikasi dan Konten', 'view', [{ kind: 'doctor' }])");
        const registry = fs.readFileSync(path.join(__dirname, '../../config/accessControlRegistry.js'), 'utf8');
        expect(registry).toContain("'nav-whatsapp-inbox': 'whatsapp_inbox.view'");
        expect(registry).toContain("'whatsapp-inbox': CRUD('whatsapp_inbox.view'");
    });

    test('server mounts the route and the scheduler clears old text daily', () => {
        const server = fs.readFileSync(path.join(__dirname, '../../server.js'), 'utf8');
        expect(server).toContain("app.use('/api/whatsapp-inbox'");
        const scheduler = fs.readFileSync(path.join(__dirname, '../../services/appointmentScheduler.js'), 'utf8');
        expect(scheduler).toMatch(/cron\.schedule\('30 3 \* \* \*'[\s\S]{0,400}purgeOldText/);
    });
});
