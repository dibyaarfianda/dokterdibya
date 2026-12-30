const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

jest.mock('../../db', () => ({ query: jest.fn() }));
jest.mock('../../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));

const logger = require('../../utils/logger');
const { createStaffInboxDevices } = require('../../services/StaffInboxDevices');
const { staffTokenClaims } = require('../../services/StaffTokenClaims');
const { ROLE_IDS, ROLE_NAMES } = require('../../constants/roles');
const { createDevicesDb, PUSH_COLUMNS } = require('../helpers/staffInboxDevicesDb');

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const START = new Date('2026-12-31T01:00:00.000Z');
const PASSWORD = 'Rahasia-123';
const HASH = bcrypt.hashSync(PASSWORD, 4);

const user = (overrides = {}) => ({
    new_id: 'S01', name: 'Bidan Ani', email: 'ani@example.test', password_hash: HASH,
    role: ROLE_NAMES.BIDAN, role_id: ROLE_IDS.BIDAN, user_type: 'staff', is_superadmin: 0,
    is_active: 1, must_change_password: 0, resolved_role_name: ROLE_NAMES.BIDAN, ...overrides
});

let users;
let db;
let time;
let grants;
let devices;

beforeEach(() => {
    jest.clearAllMocks();
    users = [
        user(),
        user({ new_id: 'S02', name: 'Bidan Beta', email: 'beta@example.test' }),
        user({ new_id: 'P2', name: 'Pasien', email: 'pasien@example.test', user_type: 'patient', role: 'patient', role_id: null })
    ];
    db = createDevicesDb(users);
    time = START.getTime();
    grants = { permissions: new Set(['community_chat.view', 'community_chat.write']), isDoctorProtected: false };
    devices = createStaffInboxDevices({
        db, bcrypt, jwt, access: { getEffectiveAccess: jest.fn(async () => grants) }, now: () => new Date(time)
    });
});

const login = (overrides = {}) => devices.login({ email: 'ani@example.test', password: PASSWORD, remember: true, label: 'HP Ani', ...overrides });
const failure = promise => promise.then(() => { throw new Error('should have failed'); }, error => ({ status: error.status, code: error.code, message: error.message }));
const ended = { status: 401, code: 'DEVICE_SESSION_ENDED', message: 'Sesi di HP ini sudah berakhir. Silakan masuk lagi.' };
const wrong = { status: 401, code: 'INVALID_CREDENTIALS', message: 'Email atau password salah.' };

describe('login', () => {
    test('answers a session whose token carries the panel login claims for 15 minutes', async () => {
        const result = await login();
        expect(result.session).toEqual({
            token: expect.any(String), expires_in: 900, user: { id: 'S01', name: 'Bidan Ani' },
            can_write: true, device: { id: 1, push_enabled: false }
        });
        const { iat, exp, ...claims } = jwt.verify(result.session.token, process.env.JWT_SECRET);
        expect(claims).toEqual(staffTokenClaims(users[0]));
        expect(exp - iat).toBe(900);
    });

    test('stores only the SHA-256 of a random 32-byte cookie', async () => {
        const first = await login();
        const second = await login();
        expect(Buffer.from(first.cookie, 'base64url')).toHaveLength(32);
        expect(second.cookie).not.toBe(first.cookie);
        expect(db.devices[0].token_hash).toEqual(crypto.createHash('sha256').update(first.cookie).digest());
        const parameters = db.query.mock.calls.flatMap(([, params]) => params);
        expect(parameters).not.toContain(first.cookie);
        expect(parameters).not.toContain(PASSWORD);
    });

    test('with remember 30 days; without it 12 hours and no cookie age', async () => {
        expect((await login()).maxAgeMs).toBe(30 * DAY);
        expect((await login({ remember: false })).maxAgeMs).toBeNull();
        expect(db.devices.map(row => row.expires_at.getTime() - time)).toEqual([30 * DAY, 12 * HOUR]);
        expect(db.devices.map(row => row.remember)).toEqual([1, 0]);
    });

    test.each(['true', 1, undefined, null])('remember %p is not a JSON true', async remember => {
        expect((await login({ remember })).maxAgeMs).toBeNull();
    });

    test.each([
        ['  HP Ani  ', 'HP Ani'], ['', 'HP'], ['   ', 'HP'], [undefined, 'HP'], [{ a: 1 }, 'HP'], ['a'.repeat(200), 'a'.repeat(80)]
    ])('label %p is stored as %p', async (label, stored) => {
        await login({ label });
        expect(db.devices[0].label).toBe(stored);
    });

    test('the email is matched as in the panel login: trimmed and lower case', async () => {
        await expect(login({ email: '  ANI@Example.test ' })).resolves.toBeDefined();
    });

    test('wrong password, unknown email and an account without a password fail alike', async () => {
        users[1].password_hash = null;
        expect(await failure(login({ password: 'salah' }))).toEqual(wrong);
        expect(await failure(login({ email: 'tidak-ada@example.test' }))).toEqual(wrong);
        expect(await failure(login({ email: 'beta@example.test' }))).toEqual(wrong);
        expect(await failure(login({ email: { a: 1 } }))).toEqual(wrong);
        expect(await failure(login({ password: ['x'] }))).toEqual(wrong);
        expect(db.devices).toHaveLength(0);
    });

    test('an unknown email costs a password check too', async () => {
        const compare = jest.fn().mockResolvedValue(true);
        const timed = createStaffInboxDevices({ db, bcrypt: { compare }, jwt, access: {}, now: () => new Date(time) });
        expect(await failure(timed.login({ email: 'tidak-ada@example.test', password: PASSWORD }))).toEqual(wrong);
        expect(compare).toHaveBeenCalledTimes(1);
        expect(bcrypt.getRounds(compare.mock.calls[0][1])).toBe(10);
    });

    const refusals = [
        ['NOT_STAFF', 'Akun ini bukan akun staf.', () => { users[0].user_type = 'patient'; }],
        ['NOT_STAFF', 'Akun ini bukan akun staf.', () => { users[0].user_type = null; }],
        ['ACCOUNT_INACTIVE', 'Akun staf tidak aktif.', () => { users[0].is_active = 0; }],
        ['NO_INBOX_ACCESS', 'Akun Anda belum punya akses Inbox Pasien.', () => { grants.permissions = new Set(['community_chat.write']); }],
        ['MUST_CHANGE_PASSWORD', 'Ganti password dulu di panel staf, lalu masuk lagi di sini.', () => { users[0].must_change_password = 1; }]
    ];
    test.each(refusals)('403 %s, told only after the right password', async (code, message, arrange) => {
        arrange();
        expect(await failure(login())).toEqual({ status: 403, code, message });
        expect(await failure(login({ password: 'salah' }))).toEqual(wrong);
        expect(db.devices).toHaveLength(0);
    });

    test.each([['a changed password', { password_hash: 'baru' }], ['a deactivated account', { is_active: 0 }]])('%s while signing in leaves no device behind', async (_what, change) => {
        const access = { getEffectiveAccess: jest.fn(async () => { Object.assign(users[0], change); return grants; }) };
        devices = createStaffInboxDevices({ db, bcrypt, jwt, access, now: () => new Date(time) });
        expect(await failure(login())).toEqual(wrong);
        expect(db.devices).toHaveLength(0);
    });

    test('can_write follows community_chat.write and is true for doctor accounts', async () => {
        grants.permissions = new Set(['community_chat.view']);
        expect((await login()).session.can_write).toBe(false);
        grants = { permissions: new Set(), isDoctorProtected: true };
        expect((await login()).session.can_write).toBe(true);
    });
});

describe('exchange', () => {
    test('gives a fresh token and the push state', async () => {
        const { cookie } = await login();
        db.devices[0].push_enabled = 1;
        const { session, maxAgeMs } = await devices.exchange(cookie);
        expect(maxAgeMs).toBe(30 * DAY);
        expect(session).toMatchObject({ expires_in: 900, user: { id: 'S01', name: 'Bidan Ani' }, can_write: true, device: { id: 1, push_enabled: true } });
        expect(jwt.verify(session.token, process.env.JWT_SECRET).id).toBe('S01');
    });

    test('with remember every use moves the end 30 days ahead', async () => {
        const { cookie } = await login();
        time += 29 * DAY;
        await devices.exchange(cookie);
        expect(db.devices[0].expires_at.getTime()).toBe(time + 30 * DAY);
        expect(db.devices[0].last_used_at.getTime()).toBe(time);
        time += 29 * DAY;
        await expect(devices.exchange(cookie)).resolves.toBeDefined();
        time += 30 * DAY;
        expect(await failure(devices.exchange(cookie))).toEqual(ended);
    });

    test('without remember it ends 12 hours after login, however often it is used', async () => {
        const { cookie } = await login({ remember: false });
        time += 11 * HOUR;
        expect((await devices.exchange(cookie)).maxAgeMs).toBeNull();
        expect(db.devices[0].expires_at.getTime()).toBe(START.getTime() + 12 * HOUR);
        time += HOUR;
        expect(await failure(devices.exchange(cookie))).toEqual(ended);
    });

    test('revoked, unknown, malformed or without a live staff account: ended', async () => {
        const { cookie } = await login();
        for (const bad of [undefined, '', 'x', { a: 1 }, crypto.randomBytes(32).toString('base64url')]) {
            expect(await failure(devices.exchange(bad))).toEqual(ended);
        }
        users[0].is_active = 0;
        expect(await failure(devices.exchange(cookie))).toEqual(ended);
        users[0].is_active = 1;
        users[0].user_type = 'patient';
        expect(await failure(devices.exchange(cookie))).toEqual(ended);
        users[0].user_type = 'staff';
        await devices.revokeByCookie(cookie);
        expect(await failure(devices.exchange(cookie))).toEqual(ended);
    });

    test('a device removed during the exchange gets no token', async () => {
        const { cookie } = await login();
        const access = { getEffectiveAccess: async () => { await devices.revokeAll('S01'); return grants; } };
        const racing = createStaffInboxDevices({ db, bcrypt, jwt, access, now: () => new Date(time) });
        expect(await failure(racing.exchange(cookie))).toEqual(ended);
    });

    test('a lost permission is 403 and keeps the device', async () => {
        const { cookie } = await login();
        grants.permissions = new Set();
        expect(await failure(devices.exchange(cookie))).toEqual({ status: 403, code: 'NO_INBOX_ACCESS', message: 'Akun Anda belum punya akses Inbox Pasien.' });
        expect(db.devices[0].revoked_at).toBeNull();
    });
});

describe('devices of a staff member', () => {
    const withPush = row => Object.assign(row, { push_enabled: 1, push_endpoint: 'https://push.test/x', push_endpoint_hash: Buffer.alloc(32, 1), push_p256dh: 'k', push_auth: 'a' });
    const pushOf = row => [row.push_enabled, ...PUSH_COLUMNS.map(name => row[name])];

    test('deviceFor gives the active row, else null', async () => {
        const { cookie } = await login();
        expect(await devices.deviceFor(cookie)).toMatchObject({ id: 1, staff_id: 'S01', remember: 1 });
        expect(await devices.deviceFor('')).toBeNull();
        time += 30 * DAY;
        expect(await devices.deviceFor(cookie)).toBeNull();
    });

    test('list holds only this staff\'s live devices and no secret', async () => {
        await login();
        await login({ remember: false });
        await login({ email: 'beta@example.test' });
        const { cookie } = await login();
        await devices.revokeByCookie(cookie);
        withPush(db.devices[0]);
        time += 12 * HOUR;
        expect(await devices.list('S01')).toEqual([
            { id: 1, label: 'HP Ani', created_at: START, last_used_at: START, push_enabled: true }
        ]);
    });

    test('revoke works on the own device only, once, and clears the push columns', async () => {
        await login();
        withPush(db.devices[0]);
        for (const id of [999, '1abc', '', null, undefined, '1 OR 1=1', {}]) expect(await devices.revoke('S01', id)).toBe(false);
        expect(await devices.revoke('S02', 1)).toBe(false);
        expect(db.devices[0].revoked_at).toBeNull();
        expect(await devices.revoke('S01', '1')).toBe(true);
        expect(pushOf(db.devices[0])).toEqual([0, null, null, null, null]);
        expect(await devices.revoke('S01', 1)).toBe(false);
    });

    test('revokeByCookie ends that device and clears its push columns', async () => {
        const { cookie } = await login();
        await login();
        withPush(db.devices[0]);
        expect(await devices.revokeByCookie(cookie)).toBe(true);
        expect(await devices.revokeByCookie(cookie)).toBe(false);
        expect(await devices.revokeByCookie(undefined)).toBe(false);
        expect(pushOf(db.devices[0])).toEqual([0, null, null, null, null]);
        expect(db.devices[1].revoked_at).toBeNull();
    });

    test('revokeAll ends every device of that staff, on the given connection', async () => {
        await login();
        await login();
        await login({ email: 'beta@example.test' });
        db.devices.forEach(withPush);
        const connection = { query: jest.fn(db.query) };
        expect(await devices.revokeAll('S01', connection)).toBe(2);
        expect(connection.query).toHaveBeenCalledTimes(1);
        expect(db.devices.slice(0, 2).map(pushOf)).toEqual(Array(2).fill([0, null, null, null, null]));
        expect(db.devices[2]).toMatchObject({ revoked_at: null, push_enabled: 1 });
    });

    test('after a password change a failed revokeAll is logged by id and code only', async () => {
        db.query.mockRejectedValueOnce(Object.assign(new Error('no table for ani@example.test'), { code: 'ER_NO_SUCH_TABLE' }));
        await expect(devices.revokeAllAfterPasswordChange('S01')).resolves.toBeUndefined();
        expect(logger.error.mock.calls).toEqual([[expect.any(String), { staffId: 'S01', code: 'ER_NO_SUCH_TABLE' }]]);
        expect(logger.error.mock.calls[0][0]).not.toContain('ani@');
    });
});

test('nothing here logs an email, name, cookie, token or password', async () => {
    const { cookie, session } = await login();
    await devices.exchange(cookie);
    await failure(login({ password: 'salah' }));
    const logged = JSON.stringify(Object.values(logger).flatMap(fn => fn.mock.calls));
    for (const secret of ['ani@', 'Bidan Ani', cookie, session.token, PASSWORD, 'salah']) expect(logged).not.toContain(secret);
});
