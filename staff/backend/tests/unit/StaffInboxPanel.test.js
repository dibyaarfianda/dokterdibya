// The staff panel next to the Inbox Pasien app: it leaves the app's worker and cache alone, offers the app in the
// menu of the phone, and lets the access manager remove a lost phone.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const express = require('express');
const puppeteer = require('puppeteer');
const request = require('supertest');

jest.mock('../../db', () => ({ query: jest.fn(), getConnection: jest.fn() }));
jest.mock('../../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../../utils/notification', () => ({ sendEmail: jest.fn() }));

const { AccessControlManagementService } = require('../../services/AccessControlManagementService');
const { createAccessControlRouter } = require('../../routes/access-control');
const { ROLE_IDS } = require('../../constants/roles');
const { createDevicesDb } = require('../helpers/staffInboxDevicesDb');

const read = file => fs.readFileSync(path.resolve(__dirname, '../../../public', file), 'utf8').replace(/\r\n/g, '\n');
const shell = read('index-adminlte.html');
const between = (from, to) => shell.slice(shell.indexOf(from), shell.indexOf(to));
const settle = () => new Promise(resolve => setImmediate(resolve));

describe('cleaning up the panel leaves the Inbox Pasien app alone', () => {
    const ORIGIN = 'https://dokterdibya.com';
    let kept;
    let window;
    let context;

    beforeEach(() => {
        kept = {
            scopes: ['/', '/staff/', '/inbox-pasien/', '/inbox-pasien/lain/', '/lain/inbox-pasien/', '/inbox-pasien-lama/'],
            caches: ['dokterdibya-staff-v600', 'dokterdibya-patient-20260101', 'inbox-pasien-20261231inbox2', 'lain-inbox-pasien-1']
        };
        const registrations = kept.scopes.map(scope => ({
            scope: ORIGIN + scope,
            unregister: async () => { kept.scopes = kept.scopes.filter(item => item !== scope); return true; }
        }));
        const storage = { getItem: () => null, setItem() {}, removeItem() {} };
        window = { location: { reload: jest.fn() }, isNativePlatform: () => true };
        context = vm.createContext({
            window, URL, Promise, setTimeout, console: { log() {}, warn() {} }, confirm: () => true,
            localStorage: storage, sessionStorage: storage,
            navigator: { serviceWorker: { controller: null, getRegistrations: async () => registrations, addEventListener() {} } },
            caches: { keys: async () => [...kept.caches], delete: async name => { kept.caches = kept.caches.filter(item => item !== name); return true; } },
            document: { readyState: 'complete', addEventListener() {}, getElementById: () => null, querySelectorAll: () => [] }
        });
        Object.assign(window, { caches: context.caches });
    });

    const SCOPES = ['/inbox-pasien/', '/inbox-pasien/lain/'];
    const CACHES = ['inbox-pasien-20261231inbox2'];

    test('the native branch of the shell', async () => {
        vm.runInContext(between('// Service Worker registration - WEB ONLY', '// PWA Cache Control Functions'), context);
        await settle();
        expect(kept).toEqual({ scopes: SCOPES, caches: CACHES });
    });

    test('PWACache.clearAll without a worker', async () => {
        const source = between('window.PWACache = {', '// Clear only API cache').replace(/,\s*$/, '\n};');
        vm.runInContext(source, context);
        await expect(window.PWACache.clearAll()).resolves.toEqual({ success: true });
        expect(kept.caches).toEqual(CACHES);
    });

    test('"Perbarui Aplikasi" in the menu', async () => {
        vm.runInContext(read('scripts/shell/actions.js'), context);
        window.clearAppCache();
        await settle();
        expect(kept).toEqual({ scopes: SCOPES, caches: CACHES });
        expect(window.location.reload).toHaveBeenCalledTimes(1);
    });

    test('"Perbarui aplikasi" on the error page', async () => {
        const source = read('scripts/shell/credentials.js').replace(/^import .*$/m, "const TOKEN_KEY = 'vps_auth_token';").replace(/^export /gm, '');
        vm.runInContext(`${source}\nthis.refresh = refreshStaffApplication;`, context);
        await context.refresh();
        expect(kept).toEqual({ scopes: SCOPES, caches: CACHES });
        expect(window.location.reload).toHaveBeenCalledTimes(1);
    });
});

describe('removing a phone in Kelola Akses: server', () => {
    const NOW = Date.now();
    let users;
    let devicesDb;
    let steps;
    let audits;
    let auditError;
    let app;

    beforeEach(() => {
        users = {
            S01: { new_id: 'S01', user_type: 'staff', role_id: 22, is_superadmin: 0, access_version: 4, is_active: 1, has_password: 1 },
            DR1: { new_id: 'DR1', user_type: 'staff', role_id: ROLE_IDS.DOKTER, is_superadmin: 1, access_version: 7 },
            P01: { new_id: 'P01', user_type: 'patient', role_id: null, is_superadmin: 0, access_version: 1 }
        };
        steps = [];
        audits = [];
        auditError = null;
        devicesDb = createDevicesDb([]);
        const device = (id, staff_id, label, extra = {}) => ({
            id, staff_id, label, token_hash: Buffer.from(`h${id}`), remember: 1, created_at: new Date(NOW - 9e6), last_used_at: new Date(NOW - id * 60000),
            expires_at: new Date(NOW + 9e6), revoked_at: null, push_enabled: 1, push_endpoint: 'https://push.test/rahasia', ...extra
        });
        devicesDb.devices.push(device(1, 'S01', 'SM-A155F'), device(2, 'S01', 'iPhone'), device(3, 'DR1', 'Pixel 9'), device(4, 'S01', 'Lama', { expires_at: new Date(NOW - 1000) }));

        const query = async (sql, params) => {
            if (/staff_inbox_devices/.test(sql)) return devicesDb.query(sql, params);
            if (/INSERT IGNORE INTO user_access_policies/.test(sql)) return [{ affectedRows: 0 }];
            if (/INSERT INTO user_permission_audits/.test(sql)) {
                if (auditError) throw auditError;
                audits.push(params);
                return [{ affectedRows: 1 }];
            }
            if (/^UPDATE users SET is_active/.test(sql)) { users[params[1]].is_active = params[0]; return [{ affectedRows: 1 }]; }
            if (/^UPDATE user_access_policies SET access_version/.test(sql)) { users[params[1]].access_version = params[0]; return [{ affectedRows: 1 }]; }
            if (/FROM permissions WHERE name IN/.test(sql)) return [params[0].map((name, index) => ({ id: index + 1, name }))];
            if (/INSERT IGNORE INTO user_permission_grants/.test(sql)) return [{ affectedRows: 1 }];
            if (/FROM users/.test(sql)) {
                const user = users[params[0]];
                return [user && (user.user_type === 'staff' || !/user_type = 'staff'/.test(sql)) ? [{ ...user }] : []];
            }
            throw new Error(`Unexpected query: ${sql}`);
        };
        const connection = {
            query: jest.fn(async (sql, params) => { steps.push(sql.trim().split(/\s+/).slice(0, 3).join(' ')); return query(sql, params); }),
            beginTransaction: async () => { steps.push('begin'); }, commit: async () => { steps.push('commit'); },
            rollback: async () => { steps.push('rollback'); }, release: () => { steps.push('release'); }
        };
        const auth = (req, _res, next) => { req.user = { id: 'DR1' }; next(); };
        app = express();
        app.use(express.json());
        app.use('/api/access-control', createAccessControlRouter({
            managementService: new AccessControlManagementService({ db: { query: jest.fn(query), getConnection: async () => connection } }),
            templateService: {}, effectiveAccessService: {}, refreshAccessRooms: jest.fn(),
            auth: { verifyToken: auth, verifyActiveStaff: auth, requireSuperadmin: (req, res, next) => (req.get('x-refuse') ? res.status(403).json({ success: false }) : next()) }
        }));
        app.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({ success: false, code: error.code, message: error.message }));
    });

    const list = id => request(app).get(`/api/access-control/users/${id}/inbox-devices`);
    const remove = (id, deviceId) => request(app).delete(`/api/access-control/users/${id}/inbox-devices/${deviceId}`);
    const live = () => devicesDb.devices.filter(row => !row.revoked_at).map(row => row.id);

    test.each([['staff', 'S01', ['SM-A155F', 'iPhone']], ['a protected doctor', 'DR1', ['Pixel 9']]])('lists the phones of %s', async (_who, id, labels) => {
        const response = await list(id).expect(200);
        expect(response.body.data.map(row => row.label)).toEqual(labels);
        expect(Object.keys(response.body.data[0]).sort()).toEqual(['created_at', 'id', 'label', 'last_used_at', 'push_enabled']);
        expect(response.headers['cache-control']).toContain('no-store');
    });

    test('works while the app is switched off', async () => {
        delete process.env.STAFF_INBOX_APP_LIVE;
        await list('S01').expect(200);
        await remove('S01', 1).expect(200);
    });

    test('removes that phone and writes one audit row, in one transaction', async () => {
        await remove('S01', 1).expect(200, { success: true, data: { revoked: true } });
        expect(live()).toEqual([2, 3, 4]);
        expect(devicesDb.devices[0]).toMatchObject({ push_enabled: 0, push_endpoint: null });
        expect(audits).toEqual([['DR1', 'S01', 'inbox_device_revoked', 4, JSON.stringify({ device_id: 1, label: 'SM-A155F' }), null]]);
        expect(steps[0]).toBe('begin');
        expect(steps).toContain('UPDATE staff_inbox_devices SET');
        expect(steps.slice(-3)).toEqual(['INSERT INTO user_permission_audits', 'commit', 'release']);
        expect(steps.some(step => step.startsWith('UPDATE user_access_policies'))).toBe(false);
    });

    test('also for a protected doctor', async () => {
        await remove('DR1', 3).expect(200);
        expect(live()).toEqual([1, 2, 4]);
        expect(audits.map(row => row.slice(0, 4))).toEqual([['DR1', 'DR1', 'inbox_device_revoked', 7]]);
    });

    test('an audit row that cannot be written keeps the phone', async () => {
        auditError = new Error('down');
        await remove('S01', 1).expect(500);
        expect(steps.slice(-2)).toEqual(['rollback', 'release']);
        expect(steps).not.toContain('commit');
    });

    test.each([
        ['an unknown phone', 'S01', 99], ['the phone of someone else', 'S01', 3], ['a phone that expired', 'S01', 4], ['no number', 'S01', '1abc']
    ])('%s: 404 and no audit row', async (_what, id, deviceId) => {
        const response = await remove(id, deviceId).expect(404);
        expect(response.body).toMatchObject({ code: 'DEVICE_NOT_FOUND', message: 'Perangkat tidak ditemukan.' });
        expect(live()).toEqual([1, 2, 3, 4]);
        expect(audits).toEqual([]);
        expect(steps.slice(-2)).toEqual(['rollback', 'release']);
    });

    test('a second removal is a 404 and leaves one audit row', async () => {
        await remove('S01', 1).expect(200);
        await remove('S01', 1).expect(404);
        expect(audits).toHaveLength(1);
    });

    test.each(['S99', 'P01'])('%s is no staff account: 404', async id => {
        expect((await list(id).expect(404)).body.code).toBe('STAFF_NOT_FOUND');
        expect((await remove(id, 1).expect(404)).body.code).toBe('STAFF_NOT_FOUND');
        expect(audits).toEqual([]);
    });

    describe('an account that is deactivated', () => {
        const setActive = (is_active, access_version = users.S01.access_version) => request(app).patch('/api/access-control/users/S01/status').send({ is_active, access_version });

        test('loses all its phones in the same transaction; activating it again revives none', async () => {
            await setActive(false).expect(200);
            expect(live()).toEqual([3]);
            expect(devicesDb.devices[0]).toMatchObject({ push_enabled: 0, push_endpoint: null });
            expect(steps.indexOf('UPDATE staff_inbox_devices SET')).toBeGreaterThan(steps.indexOf('UPDATE users SET'));
            expect(steps.slice(-2)).toEqual(['commit', 'release']);
            await setActive(true).expect(200);
            expect(live()).toEqual([3]);
        });

        test('stays active when its phones cannot be ended', async () => {
            devicesDb.query.mockRejectedValue(new Error('down'));
            await setActive(false).expect(500);
            expect(steps).not.toContain('commit');
            expect(steps.slice(-2)).toEqual(['rollback', 'release']);
        });

        test('activating leaves the phones alone, and so does a refused change', async () => {
            await setActive(true).expect(200);
            await setActive(false, 1).expect(409);
            expect(live()).toEqual([1, 2, 3, 4]);
        });
    });

    test('only for the access manager', async () => {
        await list('S01').set('x-refuse', '1').expect(403);
        await remove('S01', 1).set('x-refuse', '1').expect(403);
        expect(live()).toEqual([1, 2, 3, 4]);
    });
});

describe('in the browser', () => {
    let browser;
    let page;

    beforeAll(async () => {
        browser = await puppeteer.launch({
            headless: true, args: ['--no-sandbox'], executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined
        });
    });
    afterAll(async () => { await browser?.close(); });
    beforeEach(async () => { page = await browser.newPage(); });
    afterEach(async () => { await page.close(); });

    describe('Kelola Akses, "Perangkat Inbox Pasien"', () => {
        const BLOCK = '#access-inbox-devices';
        const LIST = '#access-inbox-device-list';
        const textOf = selector => page.$eval(selector, node => node.innerText.replace(/\s+/g, ' ').trim());
        const waitForText = (selector, text) => page.waitForFunction((where, part) => document.querySelector(where).innerText.includes(part), {}, selector, text);
        const choose = id => page.click(`[data-access-user="${id}"]`);
        const calls = method => page.evaluate(wanted => window.__calls.filter(call => call[0] === wanted && call[1].includes('inbox-devices')).map(call => call[1]), method);

        beforeEach(async () => {
            await page.setContent(`<style>.d-none{display:none!important}</style>${read('fragments/pages/kelola-access-page.html')}`);
            await page.evaluate(() => {
                const account = (id, name, extra = {}) => ({
                    id, name, email: `${id}@contoh.test`, job_label: 'Staff', template_key: 'staff', status: 'active', is_active: true,
                    is_doctor_protected: false, access_version: 2, permission_count: 0, permissions: [], ...extra
                });
                const users = [account('S01', 'Sari', { audits: [{ action: 'inbox_device_revoked', created_at: '2026-12-30T05:00:00.000Z', actor_name: 'Dibya', access_version: 2 }] }),
                    account('S02', 'Bima'), account('DR1', 'Dibya', { is_doctor_protected: true })];
                window.__calls = [];
                window.__alerts = [];
                window.__confirm = true;
                window.__devices = {
                    S01: [{ id: 1, label: '<img src=x onerror="window.__hacked=1">HP', last_used_at: '2026-12-30T05:07:00.000Z' }, { id: 2, label: 'iPhone', last_used_at: '2026-12-29T20:00:00.000Z' }],
                    S02: [], DR1: [{ id: 3, label: 'Pixel 9', last_used_at: '2026-12-30T05:00:00.000Z' }]
                };
                window.__wait = {};
                window.__fail = {};
                window.getAuthToken = () => 'token-staf';
                window.Swal = {
                    fire: async options => {
                        window.__alerts.push(options);
                        if (!options.showCancelButton) return { isConfirmed: true };
                        await window.__beforeAnswer;
                        return { isConfirmed: window.__confirm };
                    }
                };
                window.fetch = async (url, options = {}) => {
                    const where = String(url).replace('/api/access-control', '');
                    const method = options.method || 'GET';
                    window.__calls.push([method, where, options.headers.Authorization]);
                    const answer = (data, status = 200, message) => ({ ok: status < 400, status, json: async () => structuredClone({ success: status < 400, data, message }) });
                    if (where === '/catalog') return answer({ permissions: [], templates: [] });
                    if (where === '/users') return answer(users);
                    const [, , id, part, deviceId] = where.split('/');
                    if (!part) return answer(users.find(user => user.id === id));
                    if (method === 'DELETE') {
                        const found = window.__devices[id].some(device => String(device.id) === deviceId);
                        window.__devices[id] = window.__devices[id].filter(device => String(device.id) !== deviceId);
                        return found ? answer({ revoked: true }) : answer(null, 404, 'Perangkat tidak ditemukan.');
                    }
                    const devices = window.__devices[id];
                    await window.__wait[id];
                    return window.__fail[id] ? answer(null, 500, 'ER_X') : answer(devices);
                };
            });
            await page.addScriptTag({ content: read('scripts/date-time-format.js') });
            await page.addScriptTag({ content: read('scripts/kelola-access.js').replace('export async function', 'async function') });
        });
        const open = () => page.evaluate(() => window.initKelolaAccess());

        test('shows each phone with its last use; the name of a phone is plain text', async () => {
            await open();
            await waitForText(LIST, 'iPhone');
            const text = await textOf(BLOCK);
            expect(text).toContain('Perangkat Inbox Pasien');
            expect(text).toContain('<img src=x onerror="window.__hacked=1">HP');
            expect(text).toContain('Terakhir dipakai 30-12-2026 12:07');
            expect(text).toContain('Terakhir dipakai 30-12-2026 03:00');
            expect(await page.$$eval(`${LIST} button`, nodes => nodes.map(node => node.innerText.trim()))).toEqual(['Keluarkan', 'Keluarkan']);
            expect(await page.evaluate(() => [Boolean(window.__hacked), document.querySelectorAll('#access-inbox-devices img').length])).toEqual([false, 0]);
            expect(await page.evaluate(() => window.__calls.at(-1)[2])).toBe('Bearer token-staf');
            expect(await textOf('#access-audit-history')).toContain('Perangkat Inbox Pasien dikeluarkan');
        });

        test('without a phone, and for a protected doctor', async () => {
            await open();
            await choose('S02');
            await waitForText(LIST, 'Belum ada HP yang masuk.');
            await choose('DR1');
            await waitForText(LIST, 'Pixel 9');
            expect(await page.$eval(BLOCK, node => node.getBoundingClientRect().height > 0)).toBe(true);
            expect(await page.$eval('#access-editor', node => node.getBoundingClientRect().height)).toBe(0);
        });

        test('asks first, then removes the phone and shows the rest', async () => {
            await open();
            await waitForText(LIST, 'iPhone');
            await page.evaluate(() => { window.__confirm = false; });
            await page.click(`${LIST} [data-inbox-device="2"]`);
            await page.waitForFunction(() => window.__alerts.length === 1);
            expect(await calls('DELETE')).toEqual([]);
            expect(await page.evaluate(() => window.__alerts[0].text)).toBe('iPhone milik Sari tidak lagi menerima notifikasi dan harus masuk lagi. '
                + 'Akses lewat aplikasi ini berhenti paling lambat 15 menit. Jika HP hilang, nonaktifkan juga akunnya dan ganti passwordnya.');

            await page.evaluate(() => { window.__confirm = true; });
            await page.click(`${LIST} [data-inbox-device="2"]`);
            await page.waitForFunction(() => !document.querySelector('#access-inbox-device-list').innerText.includes('iPhone'));
            expect(await calls('DELETE')).toEqual(['/users/S01/inbox-devices/2']);
            await waitForText(LIST, 'HP');
        });

        test('another account chosen during the question: the phone of the first one is removed, the second stays on the screen', async () => {
            await open();
            await waitForText(LIST, 'iPhone');
            await page.evaluate(() => { window.__beforeAnswer = new Promise(resolve => { window.__answer = resolve; }); });
            await page.click(`${LIST} [data-inbox-device="2"]`);
            await choose('DR1');
            await waitForText(LIST, 'Pixel 9');
            await page.evaluate(() => window.__answer());
            await page.waitForFunction(() => window.__calls.some(call => call[0] === 'DELETE'));
            await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 50)));
            expect(await calls('DELETE')).toEqual(['/users/S01/inbox-devices/2']);
            expect(await textOf(LIST)).toContain('Pixel 9');
            expect(await textOf(LIST)).not.toContain('Terakhir dipakai 30-12-2026 12:07');
        });

        test('a phone that is gone already: says so and shows the list as it is now', async () => {
            await open();
            await waitForText(LIST, 'iPhone');
            await page.evaluate(() => { window.__devices.S01.pop(); });
            await page.click(`${LIST} [data-inbox-device="2"]`);
            await page.waitForFunction(() => !document.querySelector('#access-inbox-device-list').innerText.includes('iPhone'));
            expect(await page.evaluate(() => window.__alerts.at(-1).text)).toBe('Perangkat tidak ditemukan.');
        });

        test('a load error stays in the block', async () => {
            await page.evaluate(() => { window.__fail.S01 = true; });
            await open();
            await waitForText(LIST, 'Daftar perangkat belum dapat dimuat.');
            expect(await page.evaluate(() => window.__alerts)).toEqual([]);
            expect(await textOf('#access-selected-name')).toBe('Sari');
            expect(await page.$eval('#access-editor', node => node.getBoundingClientRect().height > 0)).toBe(true);
        });

        test.each([['answers', false], ['fails', true]])('a slow list of the first account that %s late never shows under the second', async (_how, fails) => {
            await page.evaluate(() => { window.__wait.S01 = new Promise(resolve => { window.__late = resolve; }); });
            await open();
            await choose('DR1');
            await waitForText(LIST, 'Pixel 9');
            await page.evaluate(broken => { window.__fail.S01 = broken; window.__late(); }, fails);
            await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 50)));
            expect(await textOf(LIST)).toContain('Pixel 9');
            expect(await textOf(LIST)).not.toMatch(/iPhone|belum dapat dimuat/);
        });
    });

    describe('menu "Lainnya"', () => {
        const TEXT = 'Pasang Inbox Pasien di HP';
        // status: the answer of the server; null = no connection.
        const openMenu = async ({ status = 200, quickMenu = true, permissions = ['community_chat.view'], hold = false } = {}) => {
            await page.setContent('<div id="mobile-action-bar"></div>');
            await page.evaluate((answer, withQuickMenu, granted, held) => {
                window.__calls = [];
                window.getAuthToken = () => 'token-staf';
                window.hasAccountPermission = name => granted.includes(name);
                if (withQuickMenu) window.staffMobileQuickMenu = { groupedMoreItems: () => [], openEditor() {}, activeKey: () => 'dashboard' };
                window.__answered = new Promise(resolve => { window.__answer = resolve; });
                if (!held) window.__answer();
                window.fetch = async (url, options) => {
                    window.__calls.push([url, options?.method || 'GET', options?.headers?.Authorization]);
                    await window.__answered;
                    if (answer === null) throw new TypeError('Failed to fetch');
                    return { ok: answer === 200, status: answer, json: async () => ({}) };
                };
            }, status, quickMenu, permissions, hold);
            await page.addScriptTag({ content: read('scripts/shell/actions.js') });
            await page.evaluate(() => window.openMobileMenu());
            await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 30)));
        };
        const rows = () => page.$$eval('#dynamic-mobile-menu a', nodes => nodes.filter(node => node.getClientRects().length).map(node => node.textContent.trim()));

        test.each([true, false])('is there above "Perbarui Aplikasi" while the app is on (quick menu: %s)', async quickMenu => {
            await openMenu({ quickMenu });
            const shown = await rows();
            expect(shown[shown.indexOf('Perbarui Aplikasi') - 1]).toBe(TEXT);
            expect(await page.evaluate(() => window.__calls)).toEqual([['/api/staff-inbox/devices', 'GET', 'Bearer token-staf']]);
            const link = await page.$$eval('#dynamic-mobile-menu a', (nodes, text) => {
                const node = nodes.find(item => item.textContent.trim() === text);
                return [node.getAttribute('href'), node.target, node.rel];
            }, TEXT);
            expect(link).toEqual(['/inbox-pasien/', '_blank', 'noopener']);
        });

        test('a tap follows the link and closes the menu', async () => {
            await openMenu();
            const prevented = await page.evaluate(text => {
                const node = [...document.querySelectorAll('#dynamic-mobile-menu a')].find(item => item.textContent.trim() === text);
                let result;
                document.addEventListener('click', event => { result = event.defaultPrevented; event.preventDefault(); }, { once: true });
                node.click();
                return result;
            }, TEXT);
            expect(prevented).toBe(false);
            await page.waitForFunction(() => !document.getElementById('dynamic-mobile-menu'));
        });

        test.each([404, 401, 500, null])('stays away when the server answers %s', async status => {
            await openMenu({ status });
            expect(await rows()).toEqual(expect.arrayContaining(['Perbarui Aplikasi', 'Logout']));
            expect(await rows()).not.toContain(TEXT);
        });

        test('the menu does not wait for the answer', async () => {
            await openMenu({ hold: true });
            expect(await rows()).toContain('Perbarui Aplikasi');
            expect(await rows()).not.toContain(TEXT);
            await page.evaluate(() => window.__answer());
            await page.waitForFunction(text => [...document.querySelectorAll('#dynamic-mobile-menu a')].some(node => node.getClientRects().length && node.textContent.includes(text)), {}, TEXT);
        });

        test('without community_chat.view it is not there and nothing is asked', async () => {
            await openMenu({ permissions: [] });
            expect(await rows()).not.toContain(TEXT);
            expect(await page.evaluate(() => window.__calls)).toEqual([]);
        });
    });
});
