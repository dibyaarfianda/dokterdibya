const express = require('express');
const request = require('supertest');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

jest.mock('../../db', () => ({ query: jest.fn(), getConnection: jest.fn() }));
jest.mock('../../utils/notification', () => ({ sendEmail: jest.fn() }));
jest.mock('../../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), http: jest.fn() }));

const pool = require('../../db');
const logger = require('../../utils/logger');
const { accessControlService } = require('../../services/AccessControlService');
const { AccessControlManagementService } = require('../../services/AccessControlManagementService');
const { createStaffInboxDevices } = require('../../services/StaffInboxDevices');
const { createStaffInboxPush } = require('../../services/StaffInboxPush');
const { staffTokenClaims } = require('../../services/StaffTokenClaims');
const { createStaffInboxRouter } = require('../../routes/staff-inbox');
const { createRuntimeAccessResolver } = require('../../security/accountModeAccess');
const { isPatientAllowedRoute } = require('../../security/patientRouteAccess');
const { ROLE_IDS, ROLE_NAMES } = require('../../constants/roles');
const { createDevicesDb } = require('../helpers/staffInboxDevicesDb');

const PASSWORD = 'Rahasia-123';
const HASH = bcrypt.hashSync(PASSWORD, 4);
const THIRTY_DAYS = 30 * 24 * 3600;
const PUSH_ROUTES = [['put', '/push'], ['delete', '/push'], ['post', '/push/test'], ['get', '/push/key'], ['post', '/push/problem']];
const TOKEN_ROUTES = [['get', '/devices'], ['delete', '/devices/1']];
const ROUTES = [['get', '/patient-photo/P1'], ['post', '/devices'], ['post', '/session'], ['delete', '/session'], ...PUSH_ROUTES, ...TOKEN_ROUTES];
const staff = overrides => ({
    new_id: 'S01', name: 'Bidan Ani', email: 'ani@example.test', password_hash: HASH, role: ROLE_NAMES.BIDAN,
    role_id: ROLE_IDS.BIDAN, user_type: 'staff', is_superadmin: 0, is_active: 1, must_change_password: 0, ...overrides
});
const bearer = (id, type = 'staff') => `Bearer ${jwt.sign({ id, user_type: type, role: type === 'patient' ? 'patient' : 'bidan' }, process.env.JWT_SECRET)}`;

let users;
let db;
let grants;
let devices;
let activity;
let sender;
let vapidReady;
let push;
let app;

function build(options = {}) {
    const server = express();
    server.set('trust proxy', 1);
    server.use(express.json());
    server.use('/api/staff-inbox', createStaffInboxRouter({
        devices, push, activityLogger: activity, limiter: (_req, _res, next) => next(), ...options
    }));
    return server;
}

beforeEach(() => {
    jest.clearAllMocks();
    process.env.STAFF_INBOX_APP_LIVE = 'true';
    users = [staff(), staff({ new_id: 'S02', name: 'Bidan Beta', email: 'beta@example.test' }), staff({ new_id: 'P2', email: 'pasien@example.test', user_type: 'patient' })];
    db = createDevicesDb(users);
    grants = { permissions: new Set(['community_chat.view', 'community_chat.write']), isDoctorProtected: false };
    devices = createStaffInboxDevices({ db, bcrypt, jwt, access: { getEffectiveAccess: async () => grants } });
    activity = { log: jest.fn().mockResolvedValue(null) };
    sender = jest.fn().mockResolvedValue({ statusCode: 201 });
    vapidReady = true;
    push = createStaffInboxPush({
        db, access: {}, sender, vapid: { isReady: () => vapidReady, getVapidPublicKey: () => 'KUNCI-UMUM' }
    });
    jest.spyOn(accessControlService, 'getStaffAccountState').mockImplementation(async id => {
        const row = users.find(item => item.new_id === id);
        return row && { userType: row.user_type, isActive: row.is_active === 1, roleId: row.role_id, roleName: row.role };
    });
    app = build();
});
afterEach(() => {
    delete process.env.STAFF_INBOX_APP_LIVE;
    jest.restoreAllMocks();
});

const signIn = (body = {}) => request(app).post('/api/staff-inbox/devices').set('X-Staff-Inbox', '1')
    .send({ email: 'ani@example.test', password: PASSWORD, remember: true, label: 'HP Ani', ...body });
const cookieLine = response => (response.headers['set-cookie'] || [])[0];
const cookieOf = response => cookieLine(response).split(';')[0];
const withCookie = (call, cookie) => call.set('X-Staff-Inbox', '1').set('Cookie', cookie);

describe('gate and shared rules', () => {
    test.each(ROUTES)('gate off: %s %s is 404 before anything else', async (method, path) => {
        const limiter = jest.fn((_req, _res, next) => next());
        const guarded = build({ limiter });
        for (const value of [undefined, 'false', '1', 'TRUE']) {
            if (value === undefined) delete process.env.STAFF_INBOX_APP_LIVE; else process.env.STAFF_INBOX_APP_LIVE = value;
            const response = await request(guarded)[method](`/api/staff-inbox${path}`);
            expect(response.status).toBe(404);
            expect(response.body).toMatchObject({ success: false });
            expect(response.headers['cache-control']).toContain('no-store');
        }
        expect(limiter).not.toHaveBeenCalled();
        expect(db.query).not.toHaveBeenCalled();
    });

    test('the gate is read per request', async () => {
        process.env.STAFF_INBOX_APP_LIVE = 'false';
        expect((await signIn()).status).toBe(404);
        process.env.STAFF_INBOX_APP_LIVE = 'true';
        expect((await signIn()).status).toBe(200);
    });

    test.each(ROUTES)('%s %s answers no-store', async (method, path) => {
        const response = await request(app)[method](`/api/staff-inbox${path}`);
        expect(response.status).toBeGreaterThanOrEqual(400);
        expect(response.headers['cache-control']).toContain('no-store');
    });

    test.each([['post'], ['delete']])('%s /session needs the app header', async method => {
        const cookie = cookieOf(await signIn());
        const response = await request(app)[method]('/api/staff-inbox/session').set('Cookie', cookie);
        expect(response.status).toBe(400);
        expect(response.body).toEqual({ success: false, code: 'APP_HEADER_REQUIRED', message: expect.any(String) });
        expect(db.devices[0].revoked_at).toBeNull();
    });

    test('patients: no route is open to them and the staff-token routes refuse by themselves', async () => {
        for (const [method, path] of ROUTES) expect(isPatientAllowedRoute(method, `/api/staff-inbox${path}`)).toBe(false);
        for (const [method, path] of TOKEN_ROUTES) {
            const response = await request(app)[method](`/api/staff-inbox${path}`).set('Authorization', bearer('P2', 'patient'));
            expect(response.status).toBe(403);
        }
        // A staff-looking token of an account that is a patient now.
        expect((await request(app).get('/api/staff-inbox/devices').set('Authorization', bearer('P2'))).status).toBe(403);
        const login = await signIn({ email: 'pasien@example.test' });
        expect(login.status).toBe(403);
        expect(login.body.code).toBe('NOT_STAFF');
    });

    test('is mounted and registered for the staff identity', () => {
        const resolve = createRuntimeAccessResolver();
        for (const [method, path] of ROUTES) {
            expect(resolve(method, `/api/staff-inbox${path}`)).toMatchObject({ exemption: 'staff_identity' });
        }
    });
});

describe('POST /devices', () => {
    test('with remember: the session and a 30-day cookie', async () => {
        const response = await signIn();
        expect(response.status).toBe(200);
        expect(response.body).toEqual({ success: true, data: {
            token: expect.any(String), expires_in: 900, user: { id: 'S01', name: 'Bidan Ani' }, can_write: true, device: { id: 1, push_enabled: false }
        } });
        expect(cookieLine(response)).toMatch(/^staff_inbox_device=[A-Za-z0-9_-]{43}; /);
        const attributes = cookieLine(response).split('; ').slice(1);
        expect(attributes).toEqual(expect.arrayContaining(['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/api/staff-inbox', `Max-Age=${THIRTY_DAYS}`]));
        expect(JSON.stringify(response.body)).not.toContain(cookieOf(response).split('=')[1]);
    });

    test('without remember the cookie has no age', async () => {
        const line = cookieLine(await signIn({ remember: false }));
        expect(line).not.toMatch(/Max-Age|Expires/i);
        expect(line).toContain('HttpOnly');
    });

    test('a saved panel login is no replacement for the password', async () => {
        for (const body of [undefined, {}, { email: 'ani@example.test' }, { password: PASSWORD }, { email: 'ani@example.test', password: '' }, { email: { a: 1 }, password: PASSWORD }]) {
            const response = await request(app).post('/api/staff-inbox/devices').set('X-Staff-Inbox', '1').set('Authorization', bearer('S01')).send(body);
            expect(response.status).toBe(400);
            expect(response.body).toMatchObject({ success: false, code: 'CREDENTIALS_REQUIRED' });
        }
        expect(db.query).not.toHaveBeenCalled();
    });

    test('wrong password and unknown email answer the same 401, without a cookie', async () => {
        const wrong = await signIn({ password: 'salah-sekali' });
        const unknown = await signIn({ email: 'tidak-ada@example.test' });
        expect(wrong.status).toBe(401);
        expect(unknown.status).toBe(401);
        expect(wrong.text).toBe(unknown.text);
        expect(wrong.body).toEqual({ success: false, code: 'INVALID_CREDENTIALS', message: 'Email atau password salah.' });
        expect(cookieLine(wrong)).toBeUndefined();
        expect(activity.log).not.toHaveBeenCalled();
    });

    test('no inbox permission is 403', async () => {
        grants.permissions = new Set();
        const response = await signIn();
        expect(response.status).toBe(403);
        expect(response.body).toEqual({ success: false, code: 'NO_INBOX_ACCESS', message: 'Akun Anda belum punya akses Inbox Pasien.' });
    });

    test('needs the app header, before the limiter and the password check', async () => {
        const limiter = jest.fn((_req, _res, next) => next());
        const response = await request(build({ limiter })).post('/api/staff-inbox/devices').send({ email: 'ani@example.test', password: PASSWORD });
        expect(response.status).toBe(400);
        expect(response.body).toEqual({ success: false, code: 'APP_HEADER_REQUIRED', message: expect.any(String) });
        expect(limiter).not.toHaveBeenCalled();
        expect(db.query).not.toHaveBeenCalled();
    });

    test('ends the session the phone still carried, also of another staff member', async () => {
        const old = cookieOf(await signIn());
        Object.assign(db.devices[0], { push_enabled: 1, push_endpoint: 'https://push.test/x' });
        expect((await signIn({ password: 'salah-sekali' }).set('Cookie', old)).status).toBe(401);
        expect(db.devices[0].revoked_at).toBeNull();
        const response = await signIn({ email: 'beta@example.test' }).set('Cookie', old);
        expect(response.status).toBe(200);
        expect(db.devices[0]).toMatchObject({ revoked_at: expect.any(Date), push_enabled: 0, push_endpoint: null });
        expect(db.devices[1]).toMatchObject({ staff_id: 'S02', revoked_at: null });
        expect((await withCookie(request(app).post('/api/staff-inbox/session'), cookieOf(response))).status).toBe(200);
    });

    test('signs in even when the old session could not be ended', async () => {
        const old = cookieOf(await signIn());
        const query = db.query.getMockImplementation();
        db.query.mockImplementation(async (sql, params) => {
            if (sql.includes('SET revoked_at')) throw Object.assign(new Error('row of ani@example.test'), { code: 'ER_X' });
            return query(sql, params);
        });
        const response = await signIn().set('Cookie', old);
        expect(response.status).toBe(200);
        expect(cookieOf(response)).not.toBe(old);
        expect(logger.warn.mock.calls).toEqual([[expect.any(String), { staffId: 'S01', code: 'ER_X' }]]);
    });

    test('writes one activity line with the client IP; its failure does not matter', async () => {
        await signIn().set('X-Forwarded-For', '203.0.113.7, 10.0.0.1');
        expect(activity.log).toHaveBeenCalledTimes(1);
        const [id, name, action, details] = activity.log.mock.calls[0];
        expect([id, name, action]).toEqual(['S01', 'Bidan Ani', 'Login']);
        expect(details).toContain('Inbox Pasien');
        expect(details).toContain('from 203.0.113.7');
        expect(details).not.toContain('10.0.0.1');
        activity.log.mockRejectedValueOnce(new Error('down'));
        expect((await signIn()).status).toBe(200);
    });

    test('uses the panel login limiter: 30 failures per address', async () => {
        app = build({ limiter: undefined });
        for (let i = 0; i < 30; i += 1) expect((await signIn({ password: 'x' }).set('X-Forwarded-For', '198.51.100.9')).status).toBe(401);
        const refused = await signIn().set('X-Forwarded-For', '198.51.100.9');
        expect([refused.status, refused.body.code]).toEqual([429, 'LOGIN_RATE_LIMITED']); // the app tells it from other limits by this
        expect((await signIn().set('X-Forwarded-For', '198.51.100.10')).status).toBe(200);
    });

    test('a server error tells nothing and logs only its code', async () => {
        db.query.mockRejectedValueOnce(Object.assign(new Error('bad row ani@example.test'), { code: 'ER_X' }));
        const response = await signIn();
        expect(response.status).toBe(500);
        expect(response.body).toEqual({ success: false, code: 'SERVER_ERROR', message: expect.any(String) });
        const logged = JSON.stringify(logger.error.mock.calls);
        expect(logged).toContain('ER_X');
        expect(logged).not.toContain('ani@');
    });
});

describe('/session', () => {
    test('exchange re-sends the 30-day cookie so the browser keeps it', async () => {
        const cookie = cookieOf(await signIn());
        const response = await withCookie(request(app).post('/api/staff-inbox/session'), `lain=1; ${cookie}`);
        expect(response.status).toBe(200);
        expect(response.body.data).toMatchObject({ expires_in: 900, user: { id: 'S01' }, device: { id: 1 } });
        expect(cookieOf(response)).toBe(cookie);
        expect(cookieLine(response)).toContain(`Max-Age=${THIRTY_DAYS}`);
    });

    test('exchange looks the phone up once', async () => {
        const cookie = cookieOf(await signIn());
        db.query.mockClear();
        expect((await withCookie(request(app).post('/api/staff-inbox/session'), cookie)).status).toBe(200);
        expect(db.query.mock.calls.filter(([sql]) => sql.includes('token_hash = ?'))).toHaveLength(1);
    });

    test('exchange of a 12-hour session sends no cookie', async () => {
        const cookie = cookieOf(await signIn({ remember: false }));
        const response = await withCookie(request(app).post('/api/staff-inbox/session'), cookie);
        expect(response.status).toBe(200);
        expect(cookieLine(response)).toBeUndefined();
    });

    test('no cookie, an ended session or a Bearer token: 401', async () => {
        const cookie = cookieOf(await signIn());
        db.devices[0].revoked_at = new Date();
        const body = { success: false, code: 'DEVICE_SESSION_ENDED', message: 'Sesi di HP ini sudah berakhir. Silakan masuk lagi.' };
        for (const call of [
            withCookie(request(app).post('/api/staff-inbox/session'), cookie),
            request(app).post('/api/staff-inbox/session').set('X-Staff-Inbox', '1'),
            request(app).post('/api/staff-inbox/session').set('X-Staff-Inbox', '1').set('Authorization', bearer('S01'))
        ]) {
            const response = await call;
            expect(response.status).toBe(401);
            expect(response.body).toEqual(body);
        }
    });

    test('a lost permission is 403 at the exchange', async () => {
        const cookie = cookieOf(await signIn());
        grants.permissions = new Set();
        const response = await withCookie(request(app).post('/api/staff-inbox/session'), cookie);
        expect(response.status).toBe(403);
        expect(response.body.code).toBe('NO_INBOX_ACCESS');
    });

    test('logout ends the device and removes the cookie, also when it had ended', async () => {
        const cookie = cookieOf(await signIn());
        for (let i = 0; i < 2; i += 1) {
            const response = await withCookie(request(app).delete('/api/staff-inbox/session'), cookie);
            expect(response.status).toBe(200);
            expect(response.body.success).toBe(true);
            expect(cookieLine(response)).toMatch(/^staff_inbox_device=; Path=\/api\/staff-inbox; Expires=Thu, 01 Jan 1970/);
        }
        expect(db.devices[0].revoked_at).toBeInstanceOf(Date);
        expect((await withCookie(request(app).post('/api/staff-inbox/session'), cookie)).status).toBe(401);
    });

    test('a logout that failed keeps the cookie for another try', async () => {
        const cookie = cookieOf(await signIn());
        db.query.mockRejectedValueOnce(new Error('down'));
        const response = await withCookie(request(app).delete('/api/staff-inbox/session'), cookie);
        expect(response.status).toBe(500);
        expect(cookieLine(response)).toBeUndefined();
    });
});

describe('/push', () => {
    const endpoint = 'https://fcm.googleapis.com/fcm/send/hp-ani';
    const subscription = {
        endpoint, keys: { p256dh: Buffer.alloc(65, 4).toString('base64url'), auth: Buffer.alloc(16, 5).toString('base64url') }
    };
    const call = (method, path, cookie) => withCookie(request(app)[method](`/api/staff-inbox${path}`), cookie);
    const turnOn = cookie => call('put', '/push', cookie).send({ subscription });
    const ended = { success: false, code: 'DEVICE_SESSION_ENDED', message: 'Sesi di HP ini sudah berakhir. Silakan masuk lagi.' };
    let cookie;
    beforeEach(async () => { cookie = cookieOf(await signIn()); });

    test.each(PUSH_ROUTES)('%s %s needs the app header and a live phone', async (method, path) => {
        const plain = await request(app)[method](`/api/staff-inbox${path}`).set('Cookie', cookie).send({ subscription });
        expect(plain.status).toBe(400);
        expect(plain.body.code).toBe('APP_HEADER_REQUIRED');
        db.devices[0].revoked_at = new Date();
        const response = await call(method, path, cookie).send({ subscription });
        expect(response.status).toBe(401);
        expect(response.body).toEqual(ended);
        expect(db.devices[0].push_enabled).toBe(0);
        expect(sender).not.toHaveBeenCalled();
    });

    test('on, test, off: this phone only', async () => {
        await signIn({ label: 'Tablet' });
        const on = await turnOn(cookie);
        expect(on.status).toBe(200);
        expect(on.body).toEqual({ success: true, data: { push_enabled: true } });
        expect(db.devices.map(row => row.push_endpoint)).toEqual([endpoint, null]);
        expect((await call('post', '/session', cookie)).body.data.device).toEqual({ id: 1, push_enabled: true });

        const sent = await call('post', '/push/test', cookie);
        expect(sent.status).toBe(200);
        expect(sent.body).toEqual({ success: true, data: { sent: true } });
        expect(sender.mock.calls.map(([target]) => target.endpoint)).toEqual([endpoint]);

        const off = await call('delete', '/push', cookie);
        expect(off.status).toBe(200);
        expect(off.body).toEqual({ success: true, data: { push_enabled: false } });
        expect(db.devices[0]).toMatchObject({ push_enabled: 0, push_endpoint: null });
        expect((await call('post', '/push/test', cookie)).body).toEqual({ success: true, data: { sent: false } });
    });

    test('a subscription that ended answers sent false', async () => {
        await turnOn(cookie);
        sender.mockRejectedValueOnce(Object.assign(new Error('gone'), { statusCode: 410 }));
        const response = await call('post', '/push/test', cookie);
        expect(response.status).toBe(200);
        expect(response.body.data).toEqual({ sent: false });
        expect(db.devices[0].push_enabled).toBe(0);
    });

    test('POST /push/problem logs known words only', async () => {
        logger.warn.mockClear();
        await call('post', '/push/problem', cookie).send({ step: 'silent', reason: '', installed: true });
        await call('post', '/push/problem', cookie).send({ step: 'Ibu Sari', reason: 'https://fcm.googleapis.com/x', installed: 'ya' });
        expect(logger.warn.mock.calls.map(([, detail]) => detail)).toEqual([
            { deviceId: 1, step: 'silent', reason: '', installed: true },
            { deviceId: 1, step: 'unknown', reason: '', installed: false }
        ]);
    });

    test('GET /push/key gives the public key', async () => {
        const response = await call('get', '/push/key', cookie);
        expect(response.status).toBe(200);
        expect(response.body).toEqual({ success: true, data: { public_key: 'KUNCI-UMUM' } });
    });

    test.each([undefined, {}, { subscription: null }, { subscription: { ...subscription, endpoint: 'https://127.0.0.1/x' } }])(
        'an invalid subscription is 400: %j', async body => {
            const response = await call('put', '/push', cookie).send(body);
            expect(response.status).toBe(400);
            expect(response.body).toEqual({ success: false, code: 'PUSH_INVALID', message: 'Langganan notifikasi tidak valid.' });
        });

    test('without VAPID keys only turning off works', async () => {
        await turnOn(cookie);
        vapidReady = false;
        for (const response of [await turnOn(cookie), await call('post', '/push/test', cookie), await call('get', '/push/key', cookie)]) {
            expect(response.status).toBe(503);
            expect(response.body).toEqual({ success: false, code: 'PUSH_NOT_READY', message: 'Notifikasi belum tersedia di server.' });
        }
        expect((await call('delete', '/push', cookie)).status).toBe(200);
    });

    test('turning on and testing need an active account that may read the inbox; turning off does not', async () => {
        await turnOn(cookie);
        const attempts = async () => [await turnOn(cookie), await call('post', '/push/test', cookie)];
        grants.permissions = new Set(['community_chat.write']);
        for (const response of await attempts()) {
            expect(response.status).toBe(403);
            expect(response.body).toEqual({ success: false, code: 'NO_INBOX_ACCESS', message: 'Akun Anda belum punya akses Inbox Pasien.' });
        }
        users[0].is_active = 0;
        for (const response of await attempts()) {
            expect(response.status).toBe(401);
            expect(response.body).toEqual(ended);
        }
        expect(sender).not.toHaveBeenCalled();
        expect((await call('delete', '/push', cookie)).status).toBe(200);
        expect(db.devices[0].push_enabled).toBe(0);
    });

    test('a phone signed out while it turns on gets no subscription', async () => {
        const query = db.query.getMockImplementation();
        db.query.mockImplementation(async (sql, params) => {
            if (sql.includes('push_enabled = 1, push_endpoint')) await devices.revokeAll('S01');
            return query(sql, params);
        });
        const response = await turnOn(cookie);
        expect(response.status).toBe(401);
        expect(response.body).toEqual(ended);
        expect(db.devices[0]).toMatchObject({ push_enabled: 0, push_endpoint: null });
    });

    test('nothing logs the endpoint', async () => {
        await turnOn(cookie);
        db.query.mockRejectedValueOnce(Object.assign(new Error(endpoint), { code: 'ER_X' }));
        expect((await turnOn(cookie)).status).toBe(500);
        expect(JSON.stringify(Object.values(logger).flatMap(fn => fn.mock.calls))).not.toContain('fcm.googleapis');
    });
});

describe('GET /patient-photo', () => {
    test('a picture for a signed-in phone, kept by that phone only; 404 without one', async () => {
        const photos = { load: jest.fn(async id => (id === 'P1' ? Buffer.from('webp') : null)) };
        app = build({ photos });
        const cookie = cookieOf(await signIn());
        const get = id => request(app).get(`/api/staff-inbox/patient-photo/${id}?v=1`).set('Cookie', cookie);
        const response = await get('P1');
        expect(response.status).toBe(200);
        expect(response.headers).toMatchObject({ 'content-type': 'image/webp', 'cache-control': 'private, max-age=86400' });
        const none = await get('P9');
        expect(none.status).toBe(404);
        expect(none.headers['cache-control']).toContain('no-store');
        grants = { permissions: new Set(), isDoctorProtected: false };
        expect((await get('P1')).status).toBe(403);
        expect((await request(app).get('/api/staff-inbox/patient-photo/P1').set('Authorization', bearer('S01'))).status).toBe(401);
        expect(photos.load.mock.calls).toEqual([['P1', 'small'], ['P9', 'small']]);
        grants = { permissions: new Set(['community_chat.view']), isDoctorProtected: false };
        await request(app).get('/api/staff-inbox/patient-photo/P1?v=1&size=large').set('Cookie', cookie);
        expect(photos.load).toHaveBeenLastCalledWith('P1', 'large');
    });
});

describe('own devices', () => {
    test('lists only the own devices and marks this phone', async () => {
        const cookie = cookieOf(await signIn());
        await signIn({ label: 'Tablet' });
        await signIn({ email: 'beta@example.test' });
        const plain = await request(app).get('/api/staff-inbox/devices').set('Authorization', bearer('S01'));
        expect(plain.status).toBe(200);
        expect(plain.body.data).toHaveLength(2);
        plain.body.data.forEach(row => expect(Object.keys(row).sort()).toEqual(['created_at', 'id', 'label', 'last_used_at', 'push_enabled']));
        const marked = await request(app).get('/api/staff-inbox/devices').set('Authorization', bearer('S01')).set('Cookie', cookie);
        expect(marked.body.data.filter(row => row.current).map(row => row.id)).toEqual([1]);
        expect(marked.body.data.find(row => row.id === 2)).not.toHaveProperty('current');
    });

    test('removes the own device; another staff\'s id is 404', async () => {
        await signIn();
        const remove = who => request(app).delete('/api/staff-inbox/devices/1').set('Authorization', bearer(who));
        const other = await remove('S02');
        expect(other.status).toBe(404);
        expect(other.body).toEqual({ success: false, code: 'DEVICE_NOT_FOUND', message: expect.any(String) });
        expect(db.devices[0].revoked_at).toBeNull();
        expect((await remove('S01')).status).toBe(200);
        expect((await remove('S01')).status).toBe(404);
    });

    test('needs a token of an active staff account', async () => {
        const cookie = cookieOf(await signIn());
        expect((await withCookie(request(app).get('/api/staff-inbox/devices'), cookie)).status).toBe(401);
        users[0].is_active = 0;
        expect((await request(app).get('/api/staff-inbox/devices').set('Authorization', bearer('S01'))).status).toBe(403);
    });
});

describe('the login of the staff panel', () => {
    const authApp = express();
    authApp.use(express.json(), require('../../routes/auth'));
    authApp.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({ success: false, message: error.message }));

    test.each([
        ['staff', {}],
        ['a superadmin', { is_superadmin: 1, role: 'x' }],
        ['the finance manager', { is_superadmin: 1, role: 'x', role_id: ROLE_IDS.FINANCE_MANAGER }],
        ['an account whose role comes from the roles table', { role: null, resolved_role_name: ROLE_NAMES.BIDAN }]
    ])('signs the claims of staffTokenClaims: %s', async (_who, overrides) => {
        const row = staff(overrides);
        pool.query.mockImplementation(async sql => (/FROM users u/.test(sql) ? [[row]] : [{ affectedRows: 1 }]));
        const response = await request(authApp).post('/api/auth/login').send({ email: row.email, password: PASSWORD });
        expect(response.status).toBe(200);
        const { iat: _iat, exp: _exp, ...claims } = jwt.verify(response.body.data.token, process.env.JWT_SECRET);
        expect(claims).toEqual(staffTokenClaims(row));
    });
});

describe('every password change signs the phones out', () => {
    const REVOKE = /UPDATE staff_inbox_devices\s+SET revoked_at = \?[\s\S]+WHERE staff_id = \?/;
    let order;
    let revokeError;

    beforeEach(() => {
        order = [];
        revokeError = null;
        pool.query.mockImplementation(async (sql, params) => {
            if (/SELECT password_hash FROM users/.test(sql)) return [[{ password_hash: HASH }]];
            if (/SELECT profile_completed FROM users/.test(sql)) return [[{ profile_completed: 0 }]];
            if (/UPDATE users SET password_hash/.test(sql)) { order.push('password'); return [{ affectedRows: 1 }]; }
            if (REVOKE.test(sql)) {
                order.push(`revoke ${params[1]}`);
                if (revokeError) throw revokeError;
                return [{ affectedRows: 1 }];
            }
            return [[]];
        });
    });

    const authApp = express();
    authApp.use(express.json(), require('../../routes/auth'));
    authApp.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({ success: false }));
    const paths = [
        ['/api/auth/change-password', { currentPassword: PASSWORD, newPassword: 'Baru-12345' }],
        ['/api/auth/set-initial-password', { newPassword: 'Baru-12345' }]
    ];

    test.each(paths)('%s', async (path, body) => {
        const response = await request(authApp).post(path).set('Authorization', bearer('S01')).send(body);
        expect(response.status).toBe(200);
        expect(order).toEqual(['password', 'revoke S01']);
    });

    test.each(paths)('%s stays changed when the sign-out fails', async (path, body) => {
        revokeError = Object.assign(new Error('missing'), { code: 'ER_NO_SUCH_TABLE' });
        const response = await request(authApp).post(path).set('Authorization', bearer('S01')).send(body);
        expect(response.status).toBe(200);
        expect(logger.error).toHaveBeenCalledWith(expect.any(String), { staffId: 'S01', code: 'ER_NO_SUCH_TABLE' });
    });

    test('a refused password change signs nobody out', async () => {
        const response = await request(authApp).post(paths[0][0]).set('Authorization', bearer('S01')).send({ ...paths[0][1], currentPassword: 'salah-sekali' });
        expect(response.status).toBe(401);
        expect(order).toEqual([]);
    });

    function invitationService({ commit = async () => { order.push('commit'); } } = {}) {
        const invitation = { id: 91, user_id: 'S01', user_type: 'staff', role_id: null, is_superadmin: 0, is_active: 0, is_expired: 0, used_at: null, cancelled_at: null, access_version: 4 };
        const connection = {
            beginTransaction: jest.fn(), rollback: jest.fn(), commit: jest.fn(commit),
            release: jest.fn(() => { order.push('release'); }),
            query: jest.fn(async sql => (/FROM staff_access_invitations/.test(sql) ? [[invitation]] : [{ affectedRows: 1 }]))
        };
        const service = new AccessControlManagementService({
            db: { getConnection: async () => connection }, bcryptImpl: { hash: async () => 'hash' }
        });
        service._grantRequiredDrdAccess = jest.fn().mockResolvedValue([]);
        service._writeAudit = jest.fn().mockResolvedValue();
        return { service, connection };
    }
    const accept = service => service.acceptInvitation('x'.repeat(32), 'Strong-Password9!');

    test('an accepted invitation, after the commit and on the pool', async () => {
        const { service, connection } = invitationService();
        await expect(accept(service)).resolves.toEqual({ accepted: true });
        expect(order).toEqual(['commit', 'release', 'revoke S01']);
        expect(connection.query.mock.calls.some(([sql]) => REVOKE.test(sql))).toBe(false);
    });

    test('an accepted invitation stays accepted when the sign-out fails', async () => {
        revokeError = Object.assign(new Error('missing'), { code: 'ER_NO_SUCH_TABLE' });
        const { service, connection } = invitationService();
        await expect(accept(service)).resolves.toEqual({ accepted: true });
        expect(connection.rollback).not.toHaveBeenCalled();
    });

    test('a failed invitation signs nobody out', async () => {
        const { service } = invitationService({ commit: async () => { throw new Error('commit failed'); } });
        await expect(accept(service)).rejects.toThrow('commit failed');
        expect(order).toEqual(['release']);
    });
});
