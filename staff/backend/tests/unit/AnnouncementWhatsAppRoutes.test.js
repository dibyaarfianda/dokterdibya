'use strict';

jest.mock('../../db', () => ({ query: jest.fn() }));
jest.mock('../../middleware/auth', () => ({
    verifyPatientToken: (req, res, next) => next(),
    verifyStaffToken: (req, res, next) => next(),
    requirePermission: () => (req, res, next) => next()
}));
jest.mock('../../services/r2Storage', () => ({}));
jest.mock('../../services/firebase', () => ({}));
jest.mock('../../routes/patient-notifications', () => ({ createPatientNotification: jest.fn() }));
jest.mock('../../services/pushNotificationService', () => ({ sendToAll: jest.fn().mockResolvedValue({ sent: 0, failed: 0 }) }));

const fs = require('fs');
const path = require('path');
const db = require('../../db');
const router = require('../../routes/announcements');

const SOURCE = fs.readFileSync(path.join(__dirname, '../../routes/announcements.js'), 'utf8');

function handlerOf(method, routePath) {
    const layer = router.stack.find(l => l.route && l.route.path === routePath && l.route.methods[method]);
    if (!layer) throw new Error(`no route ${method} ${routePath}`);
    const stack = layer.route.stack;
    return stack[stack.length - 1].handle;
}

function makeRes() {
    const res = { statusCode: 200, body: undefined };
    res.status = code => { res.statusCode = code; return res; };
    res.json = body => { res.body = body; return res; };
    return res;
}

function makeBroadcast(overrides = {}) {
    return {
        isLive: jest.fn(() => true),
        estimate: jest.fn(async () => ({ recipients: 10, cost_idr: 5000, days: 1 })),
        enqueue: jest.fn(async () => ({ queued: 10 })),
        stop: jest.fn(async () => ({})),
        counts: jest.fn(async () => new Map()),
        ...overrides
    };
}

let fake;
beforeEach(() => {
    db.query.mockReset();
    fake = makeBroadcast();
    router.__setWhatsAppBroadcastForTest(fake);
});
afterAll(() => router.__setWhatsAppBroadcastForTest(null));

const staffUser = { id: 'u1', name: 'Staff' };

function mockCreateQueries(row) {
    db.query.mockImplementation(async (sql) => {
        if (/information_schema/.test(sql)) return [[{ count: 3 }]];
        if (/^\s*INSERT INTO announcements/.test(sql)) return [{ insertId: row.id }];
        if (/SELECT \* FROM announcements WHERE id/.test(sql)) return [[row]];
        return [[]];
    });
}

async function post(body, row) {
    mockCreateQueries(row);
    const res = makeRes();
    await handlerOf('post', '/')({ body, user: staffUser, app: { get: () => null } }, res);
    return res;
}

describe('route order', () => {
    test('/whatsapp-estimate is registered before /:id', () => {
        const a = SOURCE.indexOf("'/whatsapp-estimate'");
        const b = SOURCE.indexOf("router.get('/:id'");
        expect(a).toBeGreaterThan(-1);
        expect(a).toBeLessThan(b);
    });
});

describe('GET /whatsapp-estimate', () => {
    test('answers live and the numbers', async () => {
        const res = makeRes();
        await handlerOf('get', '/whatsapp-estimate')({}, res);
        expect(res.body).toEqual({ success: true, live: true, recipients: 10, cost_idr: 5000, days: 1 });
    });
    test('not live still answers 200 with live false and numbers', async () => {
        fake.isLive.mockReturnValue(false);
        const res = makeRes();
        await handlerOf('get', '/whatsapp-estimate')({}, res);
        expect(res.statusCode).toBe(200);
        expect(res.body.live).toBe(false);
        expect(res.body.recipients).toBe(10);
    });
    test('service error is 500 without the error text', async () => {
        fake.estimate.mockRejectedValue(new Error('secret db detail'));
        const res = makeRes();
        await handlerOf('get', '/whatsapp-estimate')({}, res);
        expect(res.statusCode).toBe(500);
        expect(res.body.success).toBe(false);
        expect(JSON.stringify(res.body)).not.toContain('secret db detail');
    });
});

describe('POST /', () => {
    const row = { id: 7, title: 'Judul', message: 'Isi', status: 'active', priority: 'normal' };

    test('without the flag: enqueue not called', async () => {
        const res = await post({ title: 'Judul', message: 'Isi' }, row);
        expect(fake.enqueue).not.toHaveBeenCalled();
        expect(res.body.whatsapp).toEqual({ requested: false, queued: false });
    });
    test('truthy string is not a request', async () => {
        await post({ title: 'Judul', message: 'Isi', send_whatsapp: 'true' }, row);
        expect(fake.enqueue).not.toHaveBeenCalled();
    });
    test('flag but not live: not called, queued false', async () => {
        fake.isLive.mockReturnValue(false);
        const res = await post({ title: 'Judul', message: 'Isi', send_whatsapp: true }, row);
        expect(fake.enqueue).not.toHaveBeenCalled();
        expect(res.body.whatsapp).toEqual({ requested: true, queued: false });
    });
    test('flag, live, inactive: not called', async () => {
        const res = await post({ title: 'Judul', message: 'Isi', send_whatsapp: true, status: 'inactive' }, { ...row, status: 'inactive' });
        expect(fake.enqueue).not.toHaveBeenCalled();
        expect(res.body.whatsapp.queued).toBe(false);
    });
    test('flag, live, active: called once with id and title', async () => {
        const res = await post({ title: 'Judul', message: 'Isi', send_whatsapp: true }, row);
        expect(fake.enqueue).toHaveBeenCalledTimes(1);
        expect(fake.enqueue).toHaveBeenCalledWith({ id: 7, title: 'Judul' }, 'u1');
        expect(res.body.whatsapp).toEqual({ requested: true, queued: true });
    });
    test('enqueue rejection still returns success', async () => {
        fake.enqueue.mockRejectedValue(new Error('boom'));
        const res = await post({ title: 'Judul', message: 'Isi', send_whatsapp: true }, row);
        await new Promise(r => setImmediate(r));
        expect(res.statusCode).toBe(200);
        expect(res.body.success).toBe(true);
    });
    test('enqueue sync throw still returns success', async () => {
        fake.enqueue.mockImplementation(() => { throw new Error('sync'); });
        const res = await post({ title: 'Judul', message: 'Isi', send_whatsapp: true }, row);
        expect(res.body.success).toBe(true);
    });
});

describe('GET / (staff list)', () => {
    test('adds whatsapp counts per row, null when none', async () => {
        db.query.mockResolvedValue([[{ id: 1 }, { id: 2 }]]);
        fake.counts.mockResolvedValue(new Map([['1', { queued: 1, sent: 2, failed: 3, status: 'sending' }]]));
        const res = makeRes();
        await handlerOf('get', '/')({}, res);
        expect(fake.counts).toHaveBeenCalledTimes(1);
        expect(fake.counts).toHaveBeenCalledWith([1, 2]);
        expect(res.body.data[0].whatsapp).toEqual({ queued: 1, sent: 2, failed: 3, status: 'sending' });
        expect(res.body.data[1].whatsapp).toBeNull();
    });
    test('real counts() keyed by string reach the numeric announcement ids; no broadcast and no messages = null', async () => {
        const { createWhatsAppBroadcast } = require('../../services/WhatsAppBroadcast');
        // Rows as MySQL returns them: numeric announcement_id from wa_broadcasts, string from SUBSTRING_INDEX.
        const waDb = {
            query: jest.fn(async (sql) => {
                if (/FROM wa_broadcasts WHERE announcement_id IN/.test(sql)) return [[{ announcement_id: 1, status: 'sending' }]];
                if (/GROUP BY announcement_id, status/.test(sql)) {
                    return [[
                        { announcement_id: '1', status: 'sent', n: 4 },
                        { announcement_id: '1', status: 'queued', n: 2 },
                        { announcement_id: '1', status: 'failed', n: 1 }
                    ]];
                }
                throw new Error(`Unexpected SQL: ${sql}`);
            })
        };
        const real = createWhatsAppBroadcast({ db: waDb, logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() }, env: {} });
        router.__setWhatsAppBroadcastForTest(real);
        db.query.mockResolvedValue([[{ id: 1 }, { id: 2 }]]);
        const res = makeRes();
        await handlerOf('get', '/')({}, res);
        expect(res.body.data[0].whatsapp).toEqual({ queued: 2, sent: 4, failed: 1, status: 'sending' });
        expect(res.body.data[1].whatsapp).toBeNull();
    });

    test('counts failure does not break the list', async () => {
        db.query.mockResolvedValue([[{ id: 1 }]]);
        fake.counts.mockRejectedValue(new Error('x'));
        const res = makeRes();
        await handlerOf('get', '/')({}, res);
        expect(res.body.success).toBe(true);
        expect(res.body.data[0].whatsapp).toBeNull();
    });
});

describe('PUT /:id', () => {
    const stored = { id: 5, title: 'Lama', message: 'm', status: 'active', priority: 'normal' };

    async function put(body) {
        db.query.mockImplementation(async (sql) => {
            if (/information_schema/.test(sql)) return [[{ count: 3 }]];
            if (/^\s*UPDATE announcements/.test(sql)) return [{ affectedRows: 1 }];
            if (/SELECT \* FROM announcements WHERE id/.test(sql)) return [[stored]];
            return [[]];
        });
        const res = makeRes();
        await handlerOf('put', '/:id')({ params: { id: '5' }, body, user: staffUser, app: { get: () => null } }, res);
        return res;
    }

    test('changing only message does not stop', async () => {
        await put({ title: 'Lama', message: 'baru', priority: 'normal', status: 'active' });
        expect(fake.stop).not.toHaveBeenCalled();
    });
    test('title with only surrounding spaces does not stop', async () => {
        await put({ title: '  Lama ', message: 'baru', priority: 'normal', status: 'active' });
        expect(fake.stop).not.toHaveBeenCalled();
    });
    test('changing title stops', async () => {
        await put({ title: 'Baru', message: 'm', priority: 'normal', status: 'active' });
        expect(fake.stop).toHaveBeenCalledWith(5);
    });
    test('status inactive stops', async () => {
        await put({ title: 'Lama', message: 'm', priority: 'normal', status: 'inactive' });
        expect(fake.stop).toHaveBeenCalledWith(5);
    });
    test('stop failure does not block the update', async () => {
        fake.stop.mockRejectedValue(new Error('x'));
        const res = await put({ title: 'Baru', message: 'm', priority: 'normal', status: 'active' });
        expect(res.body.success).toBe(true);
    });
    test('never enqueues', async () => {
        await put({ title: 'Baru', message: 'm', priority: 'normal', status: 'active', send_whatsapp: true });
        expect(fake.enqueue).not.toHaveBeenCalled();
    });
});

describe('DELETE /:id', () => {
    test('stops before deleting', async () => {
        const order = [];
        fake.stop.mockImplementation(async () => { order.push('stop'); });
        db.query.mockImplementation(async () => { order.push('delete'); return [{ affectedRows: 1 }]; });
        const res = makeRes();
        await handlerOf('delete', '/:id')({ params: { id: '5' } }, res);
        expect(order).toEqual(['stop', 'delete']);
        expect(res.body.success).toBe(true);
    });
    test('stop failure does not block the delete', async () => {
        fake.stop.mockRejectedValue(new Error('x'));
        db.query.mockResolvedValue([{ affectedRows: 1 }]);
        const res = makeRes();
        await handlerOf('delete', '/:id')({ params: { id: '5' } }, res);
        expect(res.body.success).toBe(true);
    });
});

describe('public payload', () => {
    test('GET /active has no whatsapp field in source', () => {
        const start = SOURCE.indexOf("router.get('/active'");
        const end = SOURCE.indexOf("router.post('/:id/like'");
        expect(SOURCE.slice(start, end)).not.toMatch(/whatsapp/i);
    });
});
