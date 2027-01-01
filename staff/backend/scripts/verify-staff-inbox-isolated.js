// Inbox Pasien (staff phone app) - check on real MariaDB (run on the VPS as root):
//   node scripts/verify-staff-inbox-isolated.js
// Copies table STRUCTURES only (CREATE TABLE ... LIKE dibyaklinik.*) into a unique staff_inbox_qa_*
// database, runs migrations/20261231_staff_inbox_app.sql there TWICE, writes invented people, calls the
// real device, push, access and chat code, then drops that database (also on failure).
// Never reads or writes data in dibyaklinik. Nothing is sent: web push, patient notifications and
// staff notifications are stand-ins inside this process.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Module = require('module');

const root = path.resolve(__dirname, '..');
const req = Module.createRequire(root + '/package.json');
const mysql = req('mysql2/promise');
const bcrypt = req('bcryptjs');
const jwt = req('jsonwebtoken');
const express = req('express');
const request = req('supertest');

const qaName = 'staff_inbox_qa_' + Date.now();
if (!/^staff_inbox_qa_\d+$/.test(qaName)) {
    console.error('FAIL safety: unsafe QA database name ' + qaName);
    process.exit(1);
}
const socketPath = '/run/mysqld/mysqld.sock';
const TABLES = ['users', 'roles', 'permissions', 'user_permission_grants', 'user_access_policies', 'user_permission_audits',
    'patients', 'patient_portal_settings', 'patient_chat_notification_settings', 'community_chat_rooms',
    'community_chat_profiles', 'community_chat_messages', 'community_chat_room_members',
    'community_chat_room_moderators', 'community_chat_attention_baseline', 'chat_messages'];

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = crypto.randomBytes(48).toString('hex'); // this process only, never printed
process.env.STAFF_INBOX_APP_LIVE = 'true';

const DAY = 24 * 60 * 60 * 1000;
const PASSWORD = 'Qa-' + crypto.randomBytes(12).toString('hex');

let failed = 0;
let passed = 0;
function check(name, ok, detail = '') {
    if (ok) passed += 1; else failed += 1;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !detail ? '' : ' :: ' + detail}`);
}
const refused = async (work) => { try { await work(); return null; } catch (error) { return error.code || error.message; } };
// One broken area is reported and the others still run.
async function section(name, work) {
    try {
        await work();
    } catch (error) {
        check(name + ' finished', false, error.code || error.message);
    }
}
async function until(condition) {
    for (let i = 0; i < 100 && !condition(); i += 1) await new Promise(resolve => setTimeout(resolve, 20));
}

// Everything that would leave the machine or needs another service.
const pushed = [];          // web push of the app singleton used by the chat router
const patientNotes = [];
const logged = [];
let pushSettled = 0;
function stub(id, exports) {
    const file = require.resolve(id);
    require.cache[file] = { id: file, filename: file, loaded: true, exports };
}
function installStubs(pool) {
    const log = (...args) => {
        logged.push(args);
        if (args[0] === 'Inbox Pasien push') pushSettled += 1;
    };
    stub('../db', pool);
    stub('../utils/logger', { error: log, warn: log, info: log, http: log, debug: () => {} });
    stub('web-push', {
        setVapidDetails: () => {},
        sendNotification: async (subscription, payload) => { pushed.push({ endpoint: subscription.endpoint, payload }); }
    });
    stub('../services/DocBoardPushService', {
        isReady: () => true,
        getVapidPublicKey: () => 'qa-public-key',
        sendToUser: async () => ({ success: true, failed: 0 })
    });
    stub('../services/pushNotificationService', { sendToPatient: async () => ({ success: true, failed: 0 }) });
    stub('../utils/notification', { sendEmail: async () => ({ success: false }) });
    stub('../routes/patient-notifications', { createPatientNotification: async (input) => { patientNotes.push(input); return { success: true }; } });
    stub('../routes/notifications', { createNotification: async () => ({ success: true }) });
}

function subscription(name) {
    return {
        endpoint: 'https://fcm.googleapis.com/fcm/send/qa-' + name,
        keys: { p256dh: crypto.randomBytes(65).toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') }
    };
}

async function main() {
    const admin = await mysql.createConnection({ user: 'root', socketPath, multipleStatements: true });
    let pool = null;
    let created = false;
    try {
        await admin.query('CREATE DATABASE `' + qaName + '`');
        created = true;
        const [live] = await admin.query(
            "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = 'dibyaklinik' AND TABLE_NAME = 'staff_inbox_devices'");
        for (const table of live.length ? [...TABLES, 'staff_inbox_devices'] : TABLES) {
            await admin.query(`CREATE TABLE \`${qaName}\`.\`${table}\` LIKE dibyaklinik.\`${table}\``);
        }
        await admin.query('USE `' + qaName + '`');
        const [[current]] = await admin.query('SELECT DATABASE() AS name');
        if (current.name !== qaName) throw new Error('not the scratch database');

        const migration = fs.readFileSync(path.join(root, 'migrations', '20261231_staff_inbox_app.sql'), 'utf8');
        await admin.query(migration);
        await admin.query(migration);
        const staffChat = fs.readFileSync(path.join(root, 'migrations', '20270101_staff_chat_in_inbox_app.sql'), 'utf8');
        await admin.query(staffChat);
        await admin.query(staffChat);
        check('migration runs twice' + (live.length ? ' (live already had the table)' : ''), true);
        const [indexes] = await admin.query(
            `SELECT DISTINCT TABLE_NAME AS t, INDEX_NAME AS i FROM information_schema.STATISTICS
             WHERE TABLE_SCHEMA = ? AND NON_UNIQUE = 0`, [qaName]);
        const unique = new Set(indexes.map(row => `${row.t}.${row.i}`));
        check('table and unique indexes exist', ['staff_inbox_devices.uq_sid_token', 'staff_inbox_devices.uq_sid_push_endpoint',
            'community_chat_messages.uq_ccm_client', 'chat_messages.uq_cm_client', 'staff_chat_reads.PRIMARY'].every(name => unique.has(name)), [...unique].join());

        // Invented people. Relaxed mode for the seed only: live tables have columns this check does not care about.
        const passwordHash = await bcrypt.hash(PASSWORD, 10);
        await admin.query("SET SESSION sql_mode = ''");
        await admin.query("INSERT INTO roles (id, name, display_name) VALUES (24, 'admin', 'Administrasi')");
        await admin.query(`INSERT INTO permissions (id, name, display_name, category) VALUES
            (1, 'community_chat.view', 'Lihat chat', 'chat'), (2, 'community_chat.write', 'Tulis chat', 'chat')`);
        const STAFF = ['QASTAFFA', 'QASTAFFB', 'QASTAFFC', 'QASTAFFD', 'QASTAFFE'];
        for (const id of STAFF) {
            await admin.query(
                `INSERT INTO users (new_id, name, email, password_hash, role, role_id, user_type, is_superadmin, is_active, must_change_password)
                 VALUES (?, ?, ?, ?, 'admin', 24, 'staff', 0, 1, 0)`,
                [id, 'Petugas ' + id.slice(-1), id.toLowerCase() + '@contoh.test', passwordHash]);
            await admin.query('INSERT INTO user_permission_grants (user_id, permission_id) VALUES (?, 1), (?, 2)', [id, id]);
        }
        await admin.query("INSERT INTO patients (id, full_name) VALUES ('QAIB1', 'Sari Contoh')");
        await admin.query('INSERT IGNORE INTO community_chat_attention_baseline (id, message_id) VALUES (1, 0)');
        const [A, B, C, D, E] = STAFF;

        pool = mysql.createPool({ user: 'root', socketPath, database: qaName, timezone: '+07:00', connectionLimit: 8 });
        installStubs(pool);
        const { createStaffInboxDevices } = require('../services/StaffInboxDevices');
        const { createStaffInboxPush } = require('../services/StaffInboxPush');
        const { AccessControlManagementService } = require('../services/AccessControlManagementService');

        const at = (offset) => createStaffInboxDevices({ db: pool, now: () => new Date(Date.now() + offset) });
        const devices = at(0);
        const signIn = async (staffId, remember = true, service = devices) => {
            const result = await service.login({ email: staffId.toLowerCase() + '@contoh.test', password: PASSWORD, remember, label: 'HP QA' });
            return { cookie: result.cookie, id: result.session.device.id, session: result.session, maxAgeMs: result.maxAgeMs };
        };
        const row = async (id) => (await pool.query(
            `SELECT *, TIMESTAMPDIFF(SECOND, NOW(), expires_at) AS from_now FROM staff_inbox_devices WHERE id = ?`, [id]))[0][0];
        const pushCleared = (r) => Number(r.push_enabled) === 0 && r.push_endpoint === null && r.push_endpoint_hash === null
            && r.push_p256dh === null && r.push_auth === null;
        const reset = () => pool.query('DELETE FROM staff_inbox_devices');

        await section('login', async () => {
            const started = Date.now();
            const long = await signIn(A, true);
            const short = await signIn(A, false);
            const l = await row(long.id);
            const s = await row(short.id);
            check('cookie stored only as SHA-256', Buffer.from(l.token_hash).equals(crypto.createHash('sha256').update(long.cookie).digest())
                && !Object.values(l).some(value => String(value).includes(long.cookie)));
            const near = (date, ms) => Math.abs(new Date(date).getTime() - (started + ms)) < 10000;
            check('remember: ends in 30 days, read back as the same instant', near(l.expires_at, 30 * DAY), String(l.expires_at));
            check('without remember: ends in 12 hours', near(s.expires_at, DAY / 2) && short.maxAgeMs === null, String(s.expires_at));
            check('ends agree with NOW() of the database (WIB)', Math.abs(Number(l.from_now) - 30 * 86400) < 120
                && Math.abs(Number(s.from_now) - 43200) < 120, `${l.from_now} ${s.from_now}`);

            const racing = createStaffInboxDevices({
                db: pool,
                bcrypt: {
                    compare: async (password, hash) => {
                        const ok = await bcrypt.compare(password, hash);
                        await pool.query('UPDATE users SET password_hash = ? WHERE new_id = ?', [await bcrypt.hash('lain', 4), A]);
                        return ok;
                    }
                }
            });
            const [[before]] = await pool.query('SELECT COUNT(*) AS n FROM staff_inbox_devices');
            const code = await refused(() => signIn(A, true, racing));
            const [[after]] = await pool.query('SELECT COUNT(*) AS n FROM staff_inbox_devices');
            await pool.query('UPDATE users SET password_hash = ? WHERE new_id = ?', [passwordHash, A]);
            check('password changed during login: refused, no row', code === 'INVALID_CREDENTIALS' && before.n === after.n, String(code));
        });

        await section('exchange', async () => {
            await reset();
            const long = await signIn(A, true);
            const short = await signIn(A, false);
            const shortEnd = String((await row(short.id)).expires_at);
            const tomorrow = Date.now() + DAY;
            const later = createStaffInboxDevices({ db: pool, now: () => new Date(tomorrow) });
            // The short session ends in 12 hours: exchange it 1 hour from now.
            const claims = jwt.verify((await at(60 * 60 * 1000).exchange(short.cookie)).session.token, process.env.JWT_SECRET);
            check('exchange gives a staff token', claims.id === A && claims.user_type === 'staff');
            check('without remember the end stays', String((await row(short.id)).expires_at) === shortEnd);
            const first = await refused(() => later.exchange(long.cookie));
            const second = await refused(() => later.exchange(long.cookie));
            check('two exchanges in the same second both work', first === null && second === null, `${first} ${second}`);
            check('remember: the end moves on', Math.abs(new Date((await row(long.id)).expires_at).getTime() - (tomorrow + 30 * DAY)) < 2000);

            await pool.query('UPDATE staff_inbox_devices SET expires_at = NOW() - INTERVAL 1 MINUTE WHERE id = ?', [short.id]);
            check('expired device refused', await refused(() => devices.exchange(short.cookie)) === 'DEVICE_SESSION_ENDED');
            await devices.revoke(A, long.id);
            check('revoked device refused', await refused(() => devices.exchange(long.cookie)) === 'DEVICE_SESSION_ENDED');
            const noView = await signIn(E);
            await pool.query('DELETE FROM user_permission_grants WHERE user_id = ? AND permission_id = 1', [E]);
            const code = await refused(() => devices.exchange(noView.cookie));
            await pool.query('INSERT INTO user_permission_grants (user_id, permission_id) VALUES (?, 1)', [E]);
            check('account without community_chat.view refused', code === 'NO_INBOX_ACCESS', String(code));
        });

        const fake = { sent: [], gone: new Set() };
        const push = createStaffInboxPush({
            db: pool,
            vapid: { isReady: () => true, getVapidPublicKey: () => 'qa' },
            sender: async (target, payload) => {
                if (fake.gone.has(target.endpoint)) throw Object.assign(new Error('gone'), { statusCode: 410 });
                fake.sent.push({ endpoint: target.endpoint, payload });
            }
        });

        await section('sign out', async () => {
            await reset();
            const one = await signIn(A);
            const two = await signIn(A);
            const three = await signIn(A);
            const other = await signIn(B);
            for (const [device, name] of [[one, 'r1'], [two, 'r2'], [three, 'r3'], [other, 'r4']]) {
                await push.register(device.id, subscription(name));
            }
            const signedOut = async (device) => { const r = await row(device.id); return !!r.revoked_at && pushCleared(r); };
            check('another staff member cannot revoke it', await devices.revoke(B, one.id) === false && !(await row(one.id)).revoked_at);
            check('revoke signs out and clears push', await devices.revoke(A, one.id) === true && await signedOut(one));
            check('revokeByCookie signs out and clears push', await devices.revokeByCookie(two.cookie) === true && await signedOut(two));
            await devices.revokeAllAfterPasswordChange(A);
            check('password change signs out and clears push', await signedOut(three));
            const kept = await row(other.id);
            check('the other staff member keeps the phone', !kept.revoked_at && Number(kept.push_enabled) === 1 && !!kept.push_endpoint);
        });

        await section('removal in Kelola Akses', async () => {
            await reset();
            await pool.query('DELETE FROM user_permission_audits');
            const manager = new AccessControlManagementService({ db: pool, notificationService: {} });
            const phone = await signIn(B);
            const audits = async () => (await pool.query('SELECT * FROM user_permission_audits'))[0];
            const listed = await manager.listInboxDevices(B);
            check('device list of a staff member', listed.length === 1 && listed[0].id === phone.id && !('token_hash' in listed[0]));
            const broken = await refused(() => manager.revokeInboxDevice(B, phone.id, null));
            check('audit that cannot be written keeps the phone signed in',
                !!broken && !(await row(phone.id)).revoked_at && (await audits()).length === 0, String(broken));
            check('unknown device refused', await refused(() => manager.revokeInboxDevice(B, 999999, A)) === 'DEVICE_NOT_FOUND');
            check('unknown device writes no audit row', (await audits()).length === 0);
            await manager.revokeInboxDevice(B, phone.id, A);
            const rows = await audits();
            check('removal writes exactly one audit row', rows.length === 1 && rows[0].action === 'inbox_device_revoked'
                && rows[0].actor_user_id === A && rows[0].target_user_id === B && !!(await row(phone.id)).revoked_at, JSON.stringify(rows.map(r => r.action)));
        });

        await section('deactivation in Kelola Akses', async () => {
            await reset();
            const manager = new AccessControlManagementService({ db: pool, notificationService: {} });
            const phones = [await signIn(B), await signIn(B, false)];
            const other = await signIn(A);
            for (const [device, name] of [[phones[0], 'd1'], [phones[1], 'd2'], [other, 'd3']]) await push.register(device.id, subscription(name));
            const version = async () => Number((await pool.query('SELECT access_version AS v FROM user_access_policies WHERE user_id = ?', [B]))[0][0]?.v || 1);
            const ended = async (device) => { const r = await row(device.id); return !!r.revoked_at && pushCleared(r); };
            const stale = await refused(async () => manager.setStatus(B, { is_active: false, access_version: await version() + 7 }, A));
            check('a refused deactivation keeps the phones', !!stale && !(await row(phones[0].id)).revoked_at, String(stale));
            await manager.setStatus(B, { is_active: false, access_version: await version() }, A);
            const [[account]] = await pool.query('SELECT is_active FROM users WHERE new_id = ?', [B]);
            check('deactivation ends all phones of the account', Number(account.is_active) === 0 && await ended(phones[0]) && await ended(phones[1]));
            check('phones of others stay', !(await row(other.id)).revoked_at && Number((await row(other.id)).push_enabled) === 1);
            await pool.query('UPDATE users SET is_active = 1 WHERE new_id = ?', [B]);
            check('active again: the old phone stays signed out', await refused(() => devices.exchange(phones[0].cookie)) === 'DEVICE_SESSION_ENDED');
        });

        await section('reminder in the last 3 days', async () => {
            await reset();
            const plan = { soon: [A, 71], today: [B, 1], later: [A, 73], ended: [A, -1], signedOut: [A, 24], off: [A, 24], gone2: [A, 24], inactive: [C, 24], noright: [D, 24] };
            const made = {};
            for (const [name, [staffId, hours]] of Object.entries(plan)) {
                made[name] = await signIn(staffId);
                if (name !== 'off') await push.register(made[name].id, subscription('rem-' + name));
                await pool.query('UPDATE staff_inbox_devices SET expires_at = NOW() + INTERVAL ? HOUR WHERE id = ?', [hours, made[name].id]);
            }
            const short = await signIn(B, false);
            await push.register(short.id, subscription('rem-short'));
            await pool.query('UPDATE staff_inbox_devices SET revoked_at = NOW() WHERE id = ?', [made.signedOut.id]);
            await pool.query('UPDATE users SET is_active = 0 WHERE new_id = ?', [C]);
            await pool.query('DELETE FROM user_permission_grants WHERE user_id = ? AND permission_id = 1', [D]);
            fake.gone.add('https://fcm.googleapis.com/fcm/send/qa-rem-gone2');
            fake.sent.length = 0;
            const counts = await push.remindEnding();
            const names = fake.sent.map(s => s.endpoint.split('qa-rem-')[1]).sort().join();
            check('only remembered, live, allowed phones near their end', names === 'soon,today' && counts.sent === 2 && counts.failed === 1, names + ' ' + JSON.stringify(counts));
            check('410 clears that subscription', pushCleared(await row(made.gone2.id)));
            await devices.exchange(made.soon.cookie);
            fake.sent.length = 0;
            await push.remindEnding();
            check('opening the app stops the reminders', fake.sent.map(s => s.endpoint.split('qa-rem-')[1]).join() === 'today');
            await pool.query('UPDATE users SET is_active = 1 WHERE new_id = ?', [C]);
            await pool.query('INSERT INTO user_permission_grants (user_id, permission_id) VALUES (?, 1)', [D]);
        });

        const room = { slug: 'qa-room', is_direct: 1, is_archived: 0, direct_patient_id: 'QAIB1', direct_patient_name: 'Sari Contoh' };
        const SECRET_TEXT = 'isi rahasia percakapan';

        await section('push', async () => {
            await reset();
            const a = await signIn(A);
            const b = await signIn(B);
            const shared = subscription('shared');
            const hash = crypto.createHash('sha256').update(shared.endpoint).digest();
            const owners = async (h = hash) => (await pool.query('SELECT id FROM staff_inbox_devices WHERE push_endpoint_hash = ?', [h]))[0].map(r => r.id);
            await push.register(a.id, shared);
            await push.register(b.id, shared);
            check('one endpoint, the last sign in owns it', (await owners()).join() === String(b.id) && pushCleared(await row(a.id)));

            const problems = [];
            for (let i = 0; i < 20; i += 1) {
                const next = subscription('race-' + i);
                const results = await Promise.allSettled([push.register(a.id, next), push.register(b.id, next)]);
                const count = (await owners(crypto.createHash('sha256').update(next.endpoint).digest())).length;
                const errors = results.filter(r => r.status === 'rejected').map(r => r.reason.code || r.reason.message);
                if (errors.length || count !== 1) problems.push(`${i}: owners=${count} ${errors.join()}`);
            }
            check('two registrations at once (20 rounds): one owner, no error', problems.length === 0, problems.slice(0, 3).join(' | '));

            await reset();
            const ok = await signIn(A);
            const gone = await signIn(A);
            const revoked = await signIn(B);
            const expired = await signIn(B);
            const off = await signIn(B);
            const inactive = await signIn(C);
            const noRight = await signIn(D);
            for (const [device, name] of [[ok, 'ok'], [gone, 'gone'], [revoked, 'revoked'], [expired, 'expired'], [inactive, 'inactive'], [noRight, 'noright']]) {
                await push.register(device.id, subscription(name));
            }
            await pool.query('UPDATE staff_inbox_devices SET revoked_at = NOW() WHERE id = ?', [revoked.id]);
            await pool.query('UPDATE staff_inbox_devices SET expires_at = NOW() - INTERVAL 1 MINUTE WHERE id = ?', [expired.id]);
            await pool.query('UPDATE users SET is_active = 0 WHERE new_id = ?', [C]);
            await pool.query('DELETE FROM user_permission_grants WHERE user_id = ? AND permission_id = 1', [D]);
            check('device without push exists', Number((await row(off.id)).push_enabled) === 0);

            const set = await push.staffWithPush([A, B, C, D]);
            check('staffWithPush returns only who rings', [...set].join() === A, [...set].join());

            fake.gone.add('https://fcm.googleapis.com/fcm/send/qa-gone');
            fake.sent.length = 0;
            logged.length = 0;
            const counts = await push.notifyPatientMessage(room, { id: 1, message: SECRET_TEXT }, { userType: 'patient' });
            check('only the live, allowed phone rings', fake.sent.length === 1 && fake.sent[0].endpoint.endsWith('qa-ok')
                && counts.sent === 1 && counts.failed === 1, JSON.stringify([counts, fake.sent.map(s => s.endpoint)]));
            const payload = fake.sent[0]?.payload || '';
            check('payload names the patient, not the message', JSON.parse(payload || '{}').title === 'Sari Contoh' && !payload.includes(SECRET_TEXT), payload);
            check('410 clears the subscription', pushCleared(await row(gone.id)) && !(await row(gone.id)).revoked_at);
            check('log holds neither message nor address', !JSON.stringify(logged).includes(SECRET_TEXT) && !JSON.stringify(logged).includes('fcm.googleapis'));

            await pool.query('UPDATE users SET is_active = 1 WHERE new_id = ?', [C]);
            await pool.query('INSERT INTO user_permission_grants (user_id, permission_id) VALUES (?, 1)', [D]);
        });

        await section('chat', async () => {
            await reset();
            const phone = await signIn(A);
            const { staffInboxPush } = require('../services/StaffInboxPush');
            await staffInboxPush.register(phone.id, subscription('chat'));
            const router = require('../routes/community-chat');
            const app = express();
            app.use(express.json());
            app.use('/api/community-chat', router);
            const sign = (claims) => jwt.sign(claims, process.env.JWT_SECRET, { expiresIn: 300 });
            const patient = sign({ id: 'QAIB1', name: 'Sari Contoh', role: 'patient', user_type: 'patient' });
            const staff = sign({ id: A, name: 'Petugas A', role: 'admin', role_id: 24, user_type: 'staff' });
            const post = (url, token, body) => request(app).post('/api/community-chat' + url).set('Authorization', 'Bearer ' + token).send(body);
            const answers = [];

            const settledBefore = pushSettled;
            const started = await post('/inbox/start', patient, { message: SECRET_TEXT });
            check('first patient message opens a conversation', started.status === 200 && !!started.body.room?.slug && !!started.body.message?.id,
                `${started.status} ${started.body.message?.id || started.body.message}`);
            const slug = started.body.room.slug;
            await until(() => pushSettled > settledBefore);
            check('the staff phone rings for it, without the text', pushed.length === 1 && !pushed[0].payload.includes(SECRET_TEXT), String(pushed.length));
            answers.push(started.body.message);
            const url = `/rooms/${slug}/messages`;
            const stored = async (id) => Number((await pool.query('SELECT COUNT(*) AS n FROM community_chat_messages WHERE client_message_id = ?', [id]))[0][0].n);

            const once = crypto.randomUUID();
            const reply = await post(url, staff, { message: 'Balasan satu', client_message_id: once });
            const again = await post(url, staff, { message: 'Balasan satu', client_message_id: once });
            check('reply is stored', reply.status === 200 && !reply.body.duplicate, `${reply.status} ${JSON.stringify(reply.body.message)}`);
            check('resend: one row, duplicate', again.status === 200 && again.body.duplicate === true
                && again.body.message.id === reply.body.message.id && await stored(once) === 1, `${again.status} ${await stored(once)}`);

            const twice = crypto.randomUUID();
            const both = await Promise.all([1, 2].map(() => post(url, staff, { message: 'Balasan dua', client_message_id: twice })));
            check('same send twice at once: two 200, one row', both.every(r => r.status === 200) && await stored(twice) === 1
                && both[0].body.message?.id === both[1].body.message?.id, `${both.map(r => r.status)} ${await stored(twice)}`);
            await until(() => patientNotes.length >= 2);
            check('the patient is told once per reply', patientNotes.length === 2, String(patientNotes.length));

            const third = await post(url, staff, { message: 'Balasan tiga' });
            answers.push(reply.body.message, again.body.message, both[0].body.message, both[1].body.message, third.body.message);
            const ids = [started, reply, both[0], third].map(r => r.body.message.id);
            const get = async (query) => {
                const response = await request(app).get('/api/community-chat' + url + query).set('Authorization', 'Bearer ' + staff);
                answers.push(...(response.body.messages || []));
                return response.status === 200 ? response.body.messages.map(m => m.id).join() : 'status ' + response.status;
            };
            const same = async (name, query, expected) => { const got = await get(query); check(name, got === expected.join(), `${got} != ${expected.join()}`); };
            await same('plain GET gives all, oldest first', '', ids);
            await same('after: newer ones', `?after=${ids[0]}`, ids.slice(1));
            await same('after with limit: the next ones', `?after=${ids[0]}&limit=2`, ids.slice(1, 3));
            await same('before: older ones', `?before=${ids[3]}`, ids.slice(0, 3));
            await same('before with limit: the nearest ones', `?before=${ids[3]}&limit=2`, ids.slice(1, 3));
            check('no answer holds client_message_id', answers.every(m => m && !('client_message_id' in m)));

            const colleague = sign({ id: B, name: 'Petugas B', role: 'admin', role_id: 24, user_type: 'staff' });
            const theirs = crypto.randomUUID();
            await post(url, colleague, { message: 'Balasan kolega', client_message_id: theirs });
            const own = async (token) => {
                const response = await request(app).get('/api/community-chat' + url + '?own_ids=1').set('Authorization', 'Bearer ' + token);
                return (response.body.messages || []).filter(m => 'client_message_id' in m).map(m => m.client_message_id).join();
            };
            check('own_ids: the caller sees only their own ids', await own(staff) === [once, twice].join() && await own(colleague) === theirs
                && await own(patient) === '', `${await own(staff)} | ${await own(colleague)} | ${await own(patient)}`);
        });

        await section('staff chat', async () => {
            await reset();
            const { staffInboxPush } = require('../services/StaffInboxPush');
            for (const [id, name] of [[A, 'team-a'], [B, 'team-b']]) await staffInboxPush.register((await signIn(id)).id, subscription(name));
            const app = express();
            app.use(express.json());
            app.use(require('../routes/chat'));
            const as = id => 'Bearer ' + jwt.sign({ id, name: 'Petugas', role: 'admin', role_id: 24, user_type: 'staff' }, process.env.JWT_SECRET, { expiresIn: 300 });
            const get = async (id, url) => (await request(app).get('/api/chat' + url).set('Authorization', as(id))).body;
            const post = async (id, url, body) => (await request(app).post('/api/chat' + url).set('Authorization', as(id)).send(body)).body;
            const rows = async () => Number((await pool.query('SELECT COUNT(*) AS n FROM chat_messages'))[0][0].n);

            await post(A, '/send', { message: 'Sebelum dilihat' });
            check('first look: nothing is unread', (await get(B, '/summary')).data?.unread_count === 0);
            pushed.length = 0;
            const once = crypto.randomUUID();
            const both = await Promise.all([1, 2].map(() => post(A, '/send', { message: SECRET_TEXT, client_message_id: once })));
            const last = both[0].data?.id;
            check('same send twice at once: one row', both.every(r => r.success) && last === both[1].data.id && await rows() === 2, String(await rows()));
            await until(() => pushed.length > 0);
            await new Promise(resolve => setTimeout(resolve, 200));
            check('only the colleague rings, once, without the text', pushed.length === 1 && pushed[0].endpoint.endsWith('team-b')
                && !pushed[0].payload.includes(SECRET_TEXT) && pushed[0].payload.includes('Petugas A'), JSON.stringify(pushed.map(p => p.endpoint.slice(-6))));
            check('unread for the colleague, not for the author', (await get(B, '/summary')).data.unread_count === 1 && (await get(A, '/summary')).data.unread_count === 0);
            const mine = (await get(A, '/messages?own_ids=1')).data, theirs = (await get(B, '/messages?own_ids=1')).data;
            check('own_ids: only the author sees the id', mine.at(-1).client_message_id === once && !theirs.at(-1).client_message_id);
            check('after_id gives what follows', (await get(B, `/messages?after_id=${mine[0].id}`)).data.map(m => m.id).join() === String(last));
            await post(B, '/read', { message_id: last });
            await post(B, '/read', { message_id: mine[0].id });
            await post(B, '/read', { message_id: last + 500 });
            check('read: kept, never backwards, only existing messages', (await get(B, '/messages')).last_read_id === last && (await get(B, '/summary')).data.unread_count === 0,
                String((await get(B, '/messages')).last_read_id));
        });
    } finally {
        if (pool) await pool.end().catch(() => {});
        if (created) await admin.query('DROP DATABASE IF EXISTS `' + qaName + '`');
        await admin.end();
    }
    console.log(`${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
}
main().catch((error) => { console.error('FAIL', error.code || error.message); process.exit(1); });
