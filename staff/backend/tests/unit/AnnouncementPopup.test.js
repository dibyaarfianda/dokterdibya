'use strict';

// A new active patient announcement must reach every patient as a portal pop up
// (shown once, on the next portal open) AND as a push notification.

jest.mock('../../db', () => ({ query: jest.fn() }));
jest.mock('../../middleware/auth', () => ({
    verifyPatientToken: (req, res, next) => next(),
    verifyStaffToken: (req, res, next) => next(),
    requirePermission: () => (req, res, next) => next()
}));
jest.mock('../../services/r2Storage', () => ({}));
jest.mock('../../services/firebase', () => ({}));
jest.mock('../../routes/patient-notifications', () => ({ createPatientNotification: jest.fn() }));
jest.mock('../../services/pushNotificationService', () => ({ sendToAll: jest.fn().mockResolvedValue({ sent: 2, failed: 0 }) }));

const db = require('../../db');
const pushService = require('../../services/pushNotificationService');
const router = require('../../routes/announcements');

function handlerOf(method, routePath) {
    const layer = router.stack.find(l => l.route && l.route.path === routePath && l.route.methods[method]);
    const stack = layer.route.stack;
    return stack[stack.length - 1].handle;
}

function makeRes() {
    const res = { statusCode: 200, body: undefined };
    res.status = code => { res.statusCode = code; return res; };
    res.json = body => { res.body = body; return res; };
    return res;
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

let notificationInserts;
function mockQueries(row) {
    notificationInserts = [];
    db.query.mockImplementation(async (sql, params) => {
        if (/information_schema/.test(sql)) return [[{ count: 3 }]];
        if (/^\s*INSERT INTO announcements/.test(sql)) return [{ insertId: row.id }];
        if (/SELECT \* FROM announcements WHERE id/.test(sql)) return [[row]];
        if (/FROM patients/.test(sql)) return [[{ id: 'P1' }, { id: 'P2' }]];
        if (/INSERT INTO patient_notifications/.test(sql)) {
            notificationInserts.push({ sql, params });
            return [{ affectedRows: 2 }];
        }
        return [[]];
    });
}

beforeEach(() => {
    db.query.mockReset();
    pushService.sendToAll.mockClear();
    router.__setWhatsAppBroadcastForTest({ isLive: () => false, enqueue: jest.fn(), stop: jest.fn(), counts: jest.fn(async () => new Map()) });
});
afterAll(() => router.__setWhatsAppBroadcastForTest(null));

async function post(row) {
    mockQueries(row);
    const res = makeRes();
    await handlerOf('post', '/')({ body: { title: row.title, message: row.message, status: row.status }, user: { id: 'u1', name: 'Staff' }, app: { get: () => null } }, res);
    for (let i = 0; i < 5; i++) await flush();
    return res;
}

test('active announcement: every patient row is a pop up and a push goes out', async () => {
    const res = await post({ id: 9, title: 'Fitur baru', message: 'Isi pengumuman', status: 'active', priority: 'normal' });
    expect(res.body.success).toBe(true);
    expect(notificationInserts).toHaveLength(1);
    const { sql, params } = notificationInserts[0];
    expect(sql).toMatch(/popup_on_open/);
    // 8 values per patient, popup_on_open (last) = 1 for both patients
    expect(params).toHaveLength(16);
    expect(params[7]).toBe(1);
    expect(params[15]).toBe(1);
    expect(params[0]).toBe('P1');
    expect(params[8]).toBe('P2');
    expect(pushService.sendToAll).toHaveBeenCalledTimes(1);
    expect(pushService.sendToAll.mock.calls[0][0]).toBe('Fitur baru');
});

test('inactive announcement: no pop up rows and no push', async () => {
    await post({ id: 10, title: 'Draf', message: 'Isi', status: 'inactive', priority: 'normal' });
    expect(notificationInserts).toHaveLength(0);
    expect(pushService.sendToAll).not.toHaveBeenCalled();
});

test('a long message is cut at 200 characters with an ellipsis', async () => {
    const long = 'a'.repeat(250);
    await post({ id: 11, title: 'Panjang', message: long, status: 'active', priority: 'normal' });
    const text = notificationInserts[0].params[3];
    expect(text.length).toBeLessThanOrEqual(200);
    expect(text.endsWith('…')).toBe(true);
});

test('a short message is kept whole', async () => {
    await post({ id: 12, title: 'Pendek', message: 'Isi singkat', status: 'active', priority: 'normal' });
    expect(notificationInserts[0].params[3]).toBe('Isi singkat');
});

test('the portal pop up of an announcement offers "Baca selengkapnya" to Info Terbaru', () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, '../../../../public/scripts/patient-shell/features/notification-controller.js'), 'utf8');
    expect(src).toContain("const ANNOUNCEMENT_LINK = '/info-terbaru.html';");
    expect(src).toMatch(/link === ANNOUNCEMENT_LINK[\s\S]*data-announcement-popup[\s\S]*Baca selengkapnya/);
    expect(src).toMatch(/readMore\.addEventListener\('click'[\s\S]*await dismissPopup\(item\.id\)[\s\S]*window\.location\.assign\(ANNOUNCEMENT_LINK\)/);
});
