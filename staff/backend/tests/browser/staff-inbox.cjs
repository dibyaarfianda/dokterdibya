// Surat Wanita app on a phone: the real files with the real response headers, an invented API and invented people.
// CHROME_PATH=<chrome binary> node tests/browser/staff-inbox.cjs [screenshot dir] [part of a case name, or 1/3 2/3 3/3 to run it in parts side by side]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '../../../../staff-inbox');
const conf = fs.readFileSync(path.join(root, '../deployment/nginx/staff-inbox-location.conf'), 'utf8');
const HEADERS = [...conf.matchAll(/add_header (\S+) "([^"]*)" always;/g)].map(match => [match[1], match[2]]);
assert.ok(HEADERS.some(([name]) => name === 'Content-Security-Policy'), 'no policy in the nginx file');
const [, , SHOTS, ONLY] = process.argv;
const launch = { headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) };

const NOW = Date.parse('2026-12-30T05:00:00Z'); // 12:00 WIB
const ago = minutes => new Date(NOW - minutes * 60000).toISOString();
const DAY = 24 * 60;
const STAFF = {
    A: { id: 'S1', name: 'Sari Contoh', email: 'sari@contoh.test' },
    B: { id: 'S2', name: 'Bima Contoh', email: 'bima@contoh.test' }
};
const PASSWORD = 'rahasia-9371';

function createWorld() {
    let nextId = 100;
    const message = (who, text, minutes, extra = {}) => ({
        id: ++nextId, room_id: 1, sender_id: who.id, sender_type: who.id.startsWith('S') ? 'staff' : 'patient',
        sender_name: who.name, sender_nickname: who.name, message: text, mentions: [], reply: null, created_at: ago(minutes), ...extra
    });
    const erna = { id: 'P1', name: 'Erna Contoh', phone: '6281200000001', photo: 'abc123' };
    const tuti = { id: 'P2', name: 'Tuti Contoh', phone: null, photo: 'def456' };
    const rooms = {
        'chat-erna': { patient: erna, messages: [message(STAFF.B, 'Selamat siang, ada yang bisa dibantu?', 28 * DAY + 90), message(erna, 'Dokter, kapan saya kontrol lagi?', 28 * DAY)] },
        'chat-tuti': { patient: tuti, messages: [message(tuti, 'Terima kasih', 40 * DAY), message(STAFF.B, 'Sama-sama, Ibu.', 39 * DAY)] }
    };
    return {
        team: { messages: [], read: {} }, rooms, message, live: true, down: false, canWrite: true, pushReady: true, sent: true,
        sessions: new Map(), tokens: new Map(), log: [], photos: [], problems: [], subscription: null, bodies: [], stored: new Map(), before: null
    };
}

function createServer(world) {
    const app = express();
    const problem = (res, status, code, message) => res.status(status).json({ success: false, code, message });
    app.use((req, res, next) => {
        const picture = /photo/.test(req.path) && req.method === 'GET'; // asked for by the browser, not by the app
        if (!picture) world.log.push(`${req.method} ${req.originalUrl}`);
        if (world.down) return req.socket.destroy();
        return next();
    });
    // Pictures are asked for by the browser itself, without the header of the app.
    app.get('/api/users/:id/photo', (req, res) => {
        world.photos.push(req.originalUrl);
        if (req.params.id === 'S3') return res.status(500).end();
        return res.set('Cache-Control', 'public, max-age=3600').type('image/png').send(fs.readFileSync(path.join(root, 'icon-192.png')));
    });
    // server.js: some Android browsers look like the retired patient app, and only this header lets them through.
    app.use('/api', (req, res, next) => {
        if (req.get('X-Staff-Inbox') !== '1' && !/^\/staff-inbox\/patient-photo\//.test(req.path)) return problem(res, 410, 'LEGACY_PATIENT_APP_DISABLED', 'Aplikasi lama sudah tidak dipakai.');
        return world.busy ? res.status(429).json({ success: false, message: 'Terlalu banyak request. Coba lagi nanti.' }) : next();
    });
    app.use(express.json());

    const inbox = express.Router();
    inbox.get('/patient-photo/:id', (req, res) => {
        world.photos.push(req.originalUrl);
        if (!world.sessions.has(/staff_inbox_device=(\w+)/.exec(req.headers.cookie || '')?.[1]) || req.params.id === 'P2') return problem(res, 404, 'NO_PHOTO', 'Tidak ada foto.');
        return res.set('Cache-Control', 'private, max-age=86400').type('image/png').send(fs.readFileSync(path.join(root, 'icon-192.png')));
    });
    inbox.use((req, res, next) => {
        if (!world.live) return problem(res, 404, 'NOT_FOUND', 'Tidak ditemukan.');
        req.cookie = /staff_inbox_device=(\w+)/.exec(req.headers.cookie || '')?.[1];
        req.device = world.sessions.get(req.cookie);
        if (!req.headers.authorization && req.get('X-Staff-Inbox') !== '1') return problem(res, 400, 'APP_HEADER_REQUIRED', 'x');
        return next();
    });
    const session = device => {
        const token = `t${world.tokens.size + 1}`;
        world.tokens.set(token, device.staff);
        return { token, expires_in: 900, user: { id: device.staff.id, name: device.staff.name }, can_write: world.canWrite, device: { id: device.id, push_enabled: Boolean(device.endpoint) } };
    };
    const needDevice = (req, res, next) => (req.device ? next() : problem(res, 401, 'DEVICE_SESSION_ENDED', 'Sesi di HP ini sudah berakhir. Silakan masuk lagi.'));
    inbox.post('/devices', (req, res) => {
        world.login = req.body;
        if (world.tooMany) return problem(res, 429, 'LOGIN_RATE_LIMITED', 'Terlalu banyak percobaan login. Coba lagi 15 menit.');
        const staff = Object.values(STAFF).find(item => item.email === req.body.email);
        if (!staff || req.body.password !== PASSWORD) return problem(res, 401, 'INVALID_CREDENTIALS', 'Email atau password salah.');
        world.sessions.delete(req.cookie);
        const id = world.log.length;
        const device = { id, staff, label: req.body.label, endpoint: null };
        world.sessions.set(`c${id}`, device);
        res.setHeader('Set-Cookie', `staff_inbox_device=c${id}; HttpOnly; SameSite=Strict; Path=/api/staff-inbox${req.body.remember ? '; Max-Age=2592000' : ''}`);
        return res.json({ success: true, data: session(device) });
    });
    inbox.post('/session', needDevice, (req, res) => (world.noAccess
        ? problem(res, 403, 'NO_INBOX_ACCESS', 'Akun Anda belum punya akses Inbox Pasien.') : res.json({ success: true, data: session(req.device) })));
    inbox.delete('/session', (req, res) => { world.sessions.delete(req.cookie); res.json({ success: true, data: null }); });
    inbox.get('/push/key', async (req, _res, next) => { await world.slowKey; req.device = world.sessions.get(req.cookie); next(); }, needDevice, (_req, res) => (world.pushReady ? res.json({ success: true, data: { public_key: 'BAAA' } }) : problem(res, 503, 'PUSH_NOT_READY', 'Notifikasi belum tersedia di server.')));
    inbox.put('/push', needDevice, (req, res) => {
        if (world.pushDown) return req.socket.destroy();
        if (world.pushInvalid) return problem(res, 400, 'PUSH_INVALID', 'Langganan notifikasi tidak valid.');
        req.device.endpoint = req.body.subscription.endpoint;
        return res.json({ success: true, data: { push_enabled: true } });
    });
    inbox.delete('/push', needDevice, (req, res) => { req.device.endpoint = null; res.json({ success: true, data: { push_enabled: false } }); });
    inbox.post('/push/problem', needDevice, (req, res) => { world.problems.push(req.body); res.json({ success: true, data: null }); });
    inbox.post('/push/test', needDevice, (req, res) => { if (!world.sent) req.device.endpoint = null; res.json({ success: true, data: { sent: world.sent } }); });

    const signedIn = (req, res, next) => {
        req.staff = world.tokens.get(String(req.headers.authorization || '').replace('Bearer ', ''));
        return req.staff ? next() : res.status(401).json({ success: false, message: 'Token has expired' });
    };
    inbox.get('/devices', signedIn, (req, res) => res.json({
        success: true, data: [...world.sessions.values()].filter(device => device.staff === req.staff).map(device => ({
            id: device.id, label: device.label, created_at: ago(DAY), last_used_at: ago(75), push_enabled: Boolean(device.endpoint), ...(device === req.device ? { current: true } : {})
        }))
    }));
    inbox.delete('/devices/:id', signedIn, (req, res) => {
        for (const [cookie, device] of world.sessions) if (String(device.id) === req.params.id) world.sessions.delete(cookie);
        res.json({ success: true, data: null });
    });
    app.use('/api/staff-inbox', inbox);

    const chat = express.Router();
    chat.use(signedIn);
    chat.get('/inbox', async (req, res) => {
        const conversations = Object.entries(world.rooms).filter(([, room]) => !room.archived && !room.community
            && (!req.query.q || room.patient.name.toLowerCase().includes(String(req.query.q).toLowerCase()))).map(([slug, room]) => {
            const last = room.messages.at(-1);
            return {
                slug, patient_id: room.patient.id, patient_name: room.patient.name, patient_phone: room.patient.phone, patient_photo: room.patient.photo || null,
                last_message: last ? last.message.replace(/^\[\[q:[^\]]+\]\]\s*/, '').slice(0, 120) : '', last_sender_type: last?.sender_type || null,
                last_sender_name: last?.sender_type === 'staff' ? last.sender_name : null, last_message_at: last?.created_at || ago(DAY),
                unread_count: room.messages.filter(item => item.sender_type === 'patient' && item.id > (room.read?.[req.staff.id] || 0)).length,
                awaiting_reply: last?.sender_type === 'patient'
            };
        }).sort((a, b) => Date.parse(b.last_message_at) - Date.parse(a.last_message_at));
        const wait = world.slowInbox;
        world.slowInbox = null;
        await wait;
        res.json({ success: true, conversations, unread_total: 0, awaiting_reply: 0 });
    });
    const room = (req, res, next) => {
        req.room = world.rooms[req.params.slug];
        return req.room && !req.room.archived ? next() : res.status(404).json({ success: false, message: 'Room tidak ditemukan' });
    };
    const forCaller = ({ client_message_id, ...message }, req) => (client_message_id && req.query.own_ids === '1' && message.sender_id === req.staff.id
        ? { ...message, client_message_id } : message);
    chat.get('/rooms/:slug/messages', room, async (req, res) => {
        if (req.query.after && world.failCheck) return res.status(500).json({ success: false, message: 'Gagal memuat pesan' });
        for (const marker of [req.query.before, req.query.after]) if (marker !== undefined && !/^[1-9]\d*$/.test(marker)) return res.status(400).json({ success: false, message: 'Penanda pesan tidak valid' });
        const limit = Number(req.query.limit);
        let messages = req.room.messages;
        if (req.query.before) messages = messages.filter(item => item.id < Number(req.query.before)).slice(-limit);
        else if (req.query.after) messages = messages.filter(item => item.id > Number(req.query.after)).slice(0, limit);
        else messages = messages.slice(-limit);
        if (!req.query.after && !req.query.before && world.slowPage) await world.slowPage;
        if (req.query.after && world.slowAfter) {
            await world.slowAfter;
            if (world.failCheck) { world.checksFailed = true; return res.status(500).json({ success: false, message: 'Gagal memuat pesan' }); }
        }
        return res.json({ success: true, room: { slug: req.params.slug, name: req.room.patient.name, is_direct: !req.room.community, direct_patient_id: req.room.patient.id }, messages: messages.map(item => forCaller(item, req)) });
    });
    chat.post('/rooms/:slug/messages', room, async (req, res) => {
        world.bodies.push({ ...req.body, slug: req.params.slug, by: req.staff.id });
        if (world.refuse) return res.status(world.refuse.status).json({ success: false, message: world.refuse.message });
        if (world.hold) await world.hold;
        const known = world.stored.get(req.body.client_message_id);
        const saved = known || world.message(req.staff, req.body.message, 0, { client_message_id: req.body.client_message_id });
        if (!known) { world.stored.set(req.body.client_message_id, saved); req.room.messages.push(saved); }
        if (world.dropAnswer === 'and the connection') world.down = true;
        if (world.dropAnswer) return req.socket.destroy(); // Chrome itself may repeat such a request once, with the same id
        if (world.holdAnswer) await world.holdAnswer;
        return res.json({ success: true, message: forCaller(saved, req), ...(known ? { duplicate: true } : {}) });
    });
    chat.post('/rooms/:slug/read', room, (req, res) => {
        if (!req.room.messages.some(item => String(item.id) === String(req.body.message_id))) return res.status(400).json({ success: false, message: 'Pesan tidak ada di room ini' });
        (req.room.read ??= {})[req.staff.id] = req.body.message_id;
        return res.json({ success: true });
    });
    app.use('/api/community-chat', chat);

    // The chat of the staff panel.
    const team = express.Router();
    team.use(signedIn);
    const teamRow = (item, req) => ({ id: item.id, user_id: item.sender_id, user_name: item.sender_name, message: item.message, created_at: item.created_at,
        client_message_id: item.sender_id === req.staff.id ? item.client_message_id || null : null });
    team.get('/summary', (req, res) => {
        if (world.teamDown) return res.status(500).json({ success: false, message: 'Gagal memuat chat staf.' });
        const last = world.team.messages.at(-1);
        return res.json({ success: true, data: {
            last_message: last ? teamRow(last, req) : null,
            unread_count: world.team.messages.filter(item => item.sender_id !== req.staff.id && item.id > (world.team.read[req.staff.id] || 0)).length
        } });
    });
    team.get('/messages', (req, res) => {
        const limit = Number(req.query.limit);
        const { before_id: before, after_id: after } = req.query;
        const all = world.team.messages;
        const found = before ? all.filter(item => item.id < Number(before)).slice(-limit) : after ? all.filter(item => item.id > Number(after)).slice(0, limit) : all.slice(-limit);
        res.json({ success: true, data: found.map(item => teamRow(item, req)) });
    });
    team.post('/send', (req, res) => {
        world.bodies.push({ ...req.body, slug: 'team', by: req.staff.id });
        const known = world.stored.get(req.body.client_message_id);
        const saved = known || world.message(req.staff, req.body.message, 0, { client_message_id: req.body.client_message_id });
        if (!known) { world.stored.set(req.body.client_message_id, saved); world.team.messages.push(saved); }
        if (world.dropAnswer) return req.socket.destroy();
        return res.json({ success: true, data: { ...teamRow(saved, req), client_message_id: undefined } });
    });
    team.post('/read', (req, res) => { world.team.read[req.staff.id] = Number(req.body.message_id); res.json({ success: true }); });
    app.use('/api/chat', team);

    // Another page of the same site with its own worker for everything, as the patient portal has.
    app.get('/other', (_req, res) => res.type('html').send('<p>Lain'));
    app.get('/other.js', (_req, res) => res.type('js').send(''));
    app.use('/inbox-pasien', (_req, res, next) => { for (const [name, value] of HEADERS) res.setHeader(name, value); next(); }, express.static(root, { etag: false, lastModified: false, cacheControl: false }));
    return new Promise(resolve => { const server = app.listen(0, '127.0.0.1', () => resolve(server)); });
}

// Runs in the page before the app: a push service without a network, and a screen that can be switched off.
function preparePhone({ noStorage }) {
    let away = false;
    Object.defineProperty(document, 'hidden', { get: () => away });
    Object.defineProperty(document, 'visibilityState', { get: () => (away ? 'hidden' : 'visible') });
    window.__screen = on => { away = !on; document.dispatchEvent(new Event('visibilitychange')); };
    window.__tapNotification = slug => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'open', slug } }));
    if (noStorage) Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('blocked', 'SecurityError'); } });
    if (window.PasswordCredential) CredentialsContainer.prototype.store = async credential => { window.__saved = [credential.id, credential.password.length]; };
    if (!window.PushManager) return;
    Object.defineProperty(ServiceWorkerRegistration.prototype, 'pushManager', {
        get() {
            const ask = action => window.__phone(action, new URL(this.scope).pathname);
            const subscription = endpoint => ({ endpoint, toJSON: () => ({ endpoint, keys: { p256dh: 'x', auth: 'y' } }), unsubscribe: async () => { await ask('unsubscribe'); return true; } });
            return {
                getSubscription: async () => { const endpoint = await ask('get'); return endpoint ? subscription(endpoint) : null; },
                subscribe: async () => subscription(await ask('subscribe'))
            };
        }
    });
    Object.defineProperty(Notification, 'permission', { configurable: true, get: () => window.__permission || 'default' });
    Notification.requestPermission = async () => { window.__permission = await window.__phone('ask'); return window.__permission; };
}

async function openPhone(browser, { world = createWorld(), signedInAs, permission = 'default', noStorage = false, iphone = false, profile = null } = {}) {
    const server = await createServer(world);
    const base = `http://127.0.0.1:${server.address().port}/inbox-pasien/`;
    const phone = { others: [], endpoint: null, count: 0, asked: 0, permission, answer: 'granted' };
    const settings = {
        viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce', timezoneId: 'America/New_York',
        ...(iphone ? { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1' } : {})
    };
    // A private window keeps no notifications: that case brings a folder for a normal profile.
    const context = profile
        ? await chromium.launchPersistentContext(profile, { ...launch, ...settings, args: ['--disable-features=NativeNotifications,SystemNotifications'] })
        : await browser.newContext(settings);
    context.setDefaultTimeout(8000);
    await context.exposeFunction('__phone', (action, scope) => {
        if (scope && scope !== '/inbox-pasien/') {
            phone.others.push(`${action} ${scope}`);
            return action === 'unsubscribe' ? null : 'https://push.test/other';
        }
        if (action === 'subscribe') { phone.count += 1; phone.endpoint = `https://push.test/${phone.count}`; }
        if (action === 'unsubscribe') phone.endpoint = null;
        if (action === 'ask') { phone.asked += 1; phone.permission = phone.answer; return phone.permission; }
        return phone.endpoint;
    });
    await context.clock.install({ time: NOW });
    await context.addInitScript(preparePhone, { noStorage });
    if (iphone) await context.addInitScript(() => { delete window.PushManager; });
    if (signedInAs) {
        world.sessions.set('c0', { id: 1, staff: signedInAs, label: 'Android', endpoint: null });
        await context.addCookies([{ name: 'staff_inbox_device', value: 'c0', domain: '127.0.0.1', path: '/api/staff-inbox', httpOnly: true, sameSite: 'Strict' }]);
        if (!noStorage) await context.addInitScript(id => { if (!localStorage.getItem('inbox:owner') && !sessionStorage.getItem('seeded')) { localStorage.setItem('inbox:owner', id); sessionStorage.setItem('seeded', '1'); } }, signedInAs.id);
    }
    const errors = [];
    const newPage = async (query = '') => {
        const page = await context.newPage();
        await page.addInitScript(value => { window.__permission = value; }, phone.permission);
        page.on('pageerror', error => errors.push(String(error)));
        page.on('dialog', dialog => { errors.push(`browser dialog: ${dialog.message()}`); dialog.dismiss().catch(() => {}); });
        page.on('console', line => { if (/Content Security Policy|Refused to/i.test(line.text())) errors.push(line.text()); });
        await page.goto(base + query);
        return page;
    };
    return {
        world, context, phone, base, newPage,
        finish: async () => { await context.close(); server.close(); assert.deepEqual(errors, []); }
    };
}

const see = (page, text) => page.getByText(text, { exact: false }).first().waitFor();
const bubbles = page => page.locator('#messages .bubble').allTextContents();
const until = async (check, what) => {
    const end = Date.now() + 8000;
    while (!await check()) {
        if (Date.now() > end) throw new Error(`timeout: ${what || check}`);
        await new Promise(resolve => setTimeout(resolve, 25));
    }
};
const login = async (page, staff, { remember = true, password = PASSWORD } = {}) => {
    await page.getByLabel('Email').fill(staff.email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByLabel('Ingat password di HP ini').setChecked(remember);
    await page.getByRole('button', { name: 'Masuk' }).click();
};
const openRoom = async (page, name = 'Erna Contoh') => {
    await page.locator('.conv', { hasText: name }).click();
    await page.locator('#messages .bubble').first().waitFor();
};
const box = page => page.locator('#reply');
const send = async (page, text) => { await box(page).fill(text); await page.getByRole('button', { name: 'Kirim', exact: true }).click(); };
// An answer of the server that comes when the case says so.
const gate = () => { let open; const shut = new Promise(resolve => { open = resolve; }); return [shut, open]; };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const sending = page => page.locator('#messages .msg', { hasText: 'Mengirim…' }).count();
const failedOnes = page => page.getByRole('button', { name: 'Gagal. Ketuk untuk kirim ulang.' }).count();
// Notifications as the phone shows them. Needs openPhone({ profile }) with the permission given.
const phoneWithNotifications = async (browser, options) => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-pasien-'));
    const p = await openPhone(browser, { ...options, profile });
    await p.context.grantPermissions(['notifications'], { origin: new URL(p.base).origin });
    return { ...p, finish: async () => { await p.finish(); fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } };
};
const ringing = page => page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map(item => item.tag).sort().join());
const ringFor = (page, ...slugs) => page.evaluate(async tags => { const worker = await navigator.serviceWorker.ready; for (const tag of tags) await worker.showNotification('Uji', { tag, data: { slug: tag } }); }, slugs);
const noSideScroll = async (page, where) => {
    const wide = await page.evaluate(() => [document.scrollingElement, ...document.querySelectorAll('*')].filter(node => node.scrollWidth > node.clientWidth + 1
        && !['hidden', 'clip'].includes(getComputedStyle(node).overflowX) && getComputedStyle(node).display !== 'inline' && node.getClientRects().length).map(node => `${node.tagName}#${node.id}.${node.className}`));
    assert.deepEqual(wide, [], where);
};
const shoot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
const stored = page => page.evaluate(async () => {
    const kept = [];
    for (const name of await caches.keys()) {
        const cache = await caches.open(name);
        for (const request of await cache.keys()) kept.push(request.url, await (await cache.match(request)).text());
    }
    return { local: { ...localStorage }, session: { ...sessionStorage }, databases: (await indexedDB.databases()).map(item => item.name), kept: kept.join('\n') };
});

const cases = {
    'login, remembered: the email stays, the password is nowhere in the app': async browser => {
        const p = await openPhone(browser);
        const page = await p.newPage();
        await page.getByRole('button', { name: 'Masuk' }).waitFor();
        assert.equal(await page.getByLabel('Ingat password di HP ini').isChecked(), true);
        assert.deepEqual(await page.evaluate(() => ['#email', '#password'].map(id => document.querySelector(id).autocomplete)), ['username', 'current-password']);
        await noSideScroll(page, 'login');
        await shoot(page, '01-login');
        await login(page, STAFF.A);
        await page.locator('.conv').first().waitFor();
        assert.equal(p.world.login.remember, true);
        assert.ok(p.world.login.label);
        const kept = await stored(page);
        assert.equal(kept.local['inbox:email'], STAFF.A.email);
        assert.ok(!JSON.stringify(kept).includes(PASSWORD));
        assert.ok(!JSON.stringify(kept).includes('kapan saya kontrol'), 'patient text on the phone');
        assert.deepEqual(kept.databases, []);
        assert.deepEqual(await page.evaluate(() => window.__saved), [STAFF.A.email, PASSWORD.length]);
        assert.equal(await page.evaluate(() => document.querySelector('#password').value), '');
        p.world.sessions.clear();
        await page.reload();
        await page.getByRole('button', { name: 'Masuk' }).waitFor();
        assert.equal(await page.getByLabel('Email').inputValue(), STAFF.A.email);
        await p.finish();
    },
    'login, not remembered: no email kept, no offer to save': async browser => {
        const p = await openPhone(browser);
        const page = await p.newPage();
        await login(page, STAFF.A, { remember: false });
        await page.locator('.conv').first().waitFor();
        assert.equal(p.world.login.remember, false);
        const kept = await stored(page);
        assert.equal(kept.local['inbox:email'], undefined);
        assert.ok(!JSON.stringify(kept).includes(PASSWORD));
        assert.equal(await page.evaluate(() => window.__saved), undefined);
        await p.finish();
    },
    'login refused: wrong password, too many attempts, no connection': async browser => {
        const p = await openPhone(browser);
        const page = await p.newPage();
        await login(page, STAFF.A, { password: 'salah' });
        await see(page, 'Email atau password salah.');
        assert.equal(await page.getByLabel('Email').inputValue(), STAFF.A.email);
        await page.getByRole('button', { name: 'Lihat' }).click();
        assert.equal(await page.locator('#password').getAttribute('type'), 'text');
        await page.getByRole('button', { name: 'Sembunyikan' }).click();
        assert.equal(await page.locator('#password').getAttribute('type'), 'password');
        p.world.tooMany = true;
        await login(page, STAFF.A);
        await see(page, 'Terlalu banyak percobaan. Coba lagi 15 menit lagi.');
        p.world.tooMany = false;
        p.world.busy = true;
        await page.getByRole('button', { name: 'Masuk' }).click();
        await see(page, 'Terlalu banyak permintaan. Coba lagi sebentar.');
        p.world.down = true;
        await page.getByRole('button', { name: 'Masuk' }).click();
        await see(page, 'Tidak ada koneksi.');
        await p.finish();
    },
    'list: waiting time, order, filters, search': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        await page.locator('.conv').first().waitFor();
        const rows = await page.locator('.conv:not(.team)').allInnerTexts();
        assert.match(rows[0], /Erna Contoh[\s\S]*Menunggu balasan[\s\S]*28 hari/);
        assert.match(rows[1], /Tuti Contoh/);
        assert.match(rows[1], /Bima Contoh: Sama-sama/);
        assert.doesNotMatch(rows[1], /Menunggu balasan/);
        await noSideScroll(page, 'list');
        await shoot(page, '02-list');
        await page.getByRole('button', { name: 'Menunggu balasan', exact: true }).click();
        assert.equal(await page.locator('.conv').count(), 1);
        await page.getByRole('button', { name: 'Semua', exact: true }).click();
        await page.getByPlaceholder('Cari nama, ID, atau no. HP').fill('tuti');
        await until(async () => await page.locator('.conv').count() === 1, 'search');
        assert.ok(p.world.log.some(line => line.endsWith('/inbox?q=tuti')));
        await page.getByPlaceholder('Cari nama, ID, atau no. HP').fill('zzz');
        await see(page, 'Tidak ada percakapan yang cocok.');
        await p.finish();
    },
    'photo of the patient in the list and above the conversation; the initials when there is none': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        const look = where => page.locator(where).evaluateAll(nodes => nodes.map(node => (node.querySelector('img')?.naturalWidth ? 'photo' : node.querySelector('img') ? 'loading' : node.textContent)));
        await until(async () => (await look('.conv:not(.team) .avatar')).join() === 'photo,TC', 'list');
        assert.deepEqual([...new Set(p.world.photos)].sort(), ['/api/staff-inbox/patient-photo/P1?v=abc123&size=small', '/api/staff-inbox/patient-photo/P2?v=def456&size=small']);
        await shoot(page, '22-list-photos');
        await openRoom(page);
        await until(async () => (await look('#room-photo .avatar')).join() === 'photo', 'head');
        await noSideScroll(page, 'head with a photo');
        await shoot(page, '23-room-photo');
        // A refresh leaves the picture that stands there alone.
        await page.evaluate(() => { document.querySelector('#room-photo img').dataset.same = '1'; });
        await page.evaluate(() => { window.__screen(false); window.__screen(true); });
        await pause(300);
        assert.equal(await page.locator('#room-photo img[data-same]').count(), 1);
        await page.evaluate(() => window.__tapNotification('chat-tuti'));
        await until(async () => (await look('#room-photo .avatar')).join() === 'TC', 'the other patient');
        await page.evaluate(() => window.__tapNotification('@staf'));
        await until(async () => await page.locator('#room-name').textContent() === 'Chat Staf' && /logo-sw/.test(await page.locator('#room-photo .avatar').evaluate(node => getComputedStyle(node).backgroundImage)), 'the logo');
        await p.finish();
    },
    'a tapped photo stands large in the middle; the cross, a tap or the back button closes only it': async browser => {
        const world = createWorld();
        world.team.messages.push(world.message(STAFF.B, 'Halo semua', 5));
        const p = await openPhone(browser, { world, signedInAs: STAFF.A });
        const page = await p.newPage();
        const open = () => page.locator('#zoom').isVisible();
        const row = page.locator('.conv', { hasText: 'Erna Contoh' });
        await until(() => row.locator('img').evaluate(node => node.naturalWidth > 0), 'photo');
        await row.locator('img').click();
        assert.equal(await open(), true);
        assert.equal(await page.locator('#view-list').isVisible(), true, 'the conversation stays closed');
        await until(async () => (await page.locator('#zoom-photo').getAttribute('src')).endsWith('/patient-photo/P1?v=abc123&size=large'), 'the large one');
        assert.equal(await page.locator('#zoom-name').textContent(), 'Erna Contoh');
        const box = await page.locator('#zoom-photo').boundingBox();
        assert.ok(box.width > 300 && Math.abs(box.x + box.width / 2 - 195) < 2 && Math.abs(box.y + box.height / 2 - 422) < 60, JSON.stringify(box));
        await noSideScroll(page, 'zoom');
        await shoot(page, '24-zoom');
        await page.goBack();
        await until(async () => !await open(), 'back closes it');
        assert.equal(await page.locator('#view-list').isVisible(), true);
        // The rest of the row, and a circle with initials, still open the conversation.
        await openRoom(page);
        await page.locator('#room-photo img').click();
        await page.getByRole('button', { name: 'Tutup' }).click();
        await until(async () => !await open(), 'the cross');
        assert.equal(await page.locator('#room-name').textContent(), 'Erna Contoh');
        assert.equal(await page.evaluate(() => document.querySelector('#views').inert), false);
        // A notification tapped meanwhile: photo away, the other conversation, then back is the list.
        await page.locator('#room-photo img').click();
        await page.evaluate(() => window.__tapNotification('@staf'));
        await until(async () => await page.locator('#room-name').textContent() === 'Chat Staf' && !await open(), 'the staff chat');
        await until(() => page.locator('.photo img').evaluate(node => node.naturalWidth > 0), 'photo of a colleague');
        await page.locator('.photo img').click();
        await until(async () => (await page.locator('#zoom-photo').getAttribute('src')).endsWith('/api/users/S2/photo?size=large'), 'large colleague');
        await page.keyboard.press('Escape');
        await until(async () => !await open(), 'escape');
        await page.goBack();
        await page.locator('#view-list').waitFor();
        await page.locator('.conv', { hasText: 'Tuti Contoh' }).locator('.avatar').click();
        await until(async () => await page.locator('#room-name').textContent() === 'Tuti Contoh', 'initials open the conversation');
        assert.equal(await open(), false);
        await p.finish();
    },
    'read and reply; back goes to the list': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        await openRoom(page);
        assert.equal(await page.locator('#room-phone').getAttribute('href'), 'tel:+6281200000001');
        await until(() => p.world.rooms['chat-erna'].read?.S1, 'marked as read');
        await send(page, 'Ibu bisa kontrol hari Senin.');
        await until(async () => (await bubbles(page)).length === 3, 'bubble');
        await until(async () => !(await page.locator('#messages').innerText()).includes('Mengirim'), 'sent');
        assert.match(p.world.bodies[0].client_message_id, /^[0-9a-f-]{36}$/);
        assert.equal(p.world.bodies[0].message, 'Ibu bisa kontrol hari Senin.');
        assert.equal(await box(page).inputValue(), '');
        const text = await page.locator('#messages').innerText();
        assert.match(text, /02-12-2026/);
        assert.match(text, /Bima Contoh/);
        assert.match(text, /12:00/);
        await noSideScroll(page, 'conversation');
        await shoot(page, '03-conversation');
        await page.goBack();
        await page.locator('.conv').first().waitFor();
        assert.ok(page.url().endsWith('/inbox-pasien/'));
        await see(page, 'Sari Contoh: Ibu bisa kontrol');
        await p.finish();
    },
    'the server stored it but the answer was lost: no failed copy stays, nothing is sent again': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        let page = await p.newPage();
        await openRoom(page);
        p.world.dropAnswer = 'and the connection'; // else the next refresh finds the stored reply at once
        await send(page, 'Silakan datang pukul 16.00.');
        await see(page, 'Gagal. Ketuk untuk kirim ulang.');
        await shoot(page, '05-failed');
        await page.close();
        p.world.dropAnswer = p.world.down = false;
        page = await p.newPage();
        await see(page, 'Gagal terkirim');
        const before = p.world.bodies.length;
        await openRoom(page);
        await until(async () => await failedOnes(page) === 0 && (await bubbles(page)).length === 3, 'only the stored one');
        assert.equal(await page.getByRole('button', { name: 'Hapus' }).count(), 0);
        assert.equal(await page.evaluate(() => localStorage.getItem('inbox:outbox')), '[]');
        await page.goBack();
        await page.locator('.conv').first().waitFor();
        assert.equal(await page.getByText('Gagal terkirim').count(), 0);
        // Tapped before the next refresh: the check in front of the send finds it.
        await openRoom(page);
        p.world.dropAnswer = true;
        await send(page, 'Bawa hasil lab, Ibu.');
        await page.getByRole('button', { name: 'Gagal. Ketuk untuk kirim ulang.' }).waitFor();
        p.world.dropAnswer = false;
        const sent = p.world.bodies.length;
        await page.getByRole('button', { name: 'Gagal. Ketuk untuk kirim ulang.' }).click();
        await until(async () => await failedOnes(page) === 0 && await sending(page) === 0, 'found');
        // The same when that check fails: the server knows the id.
        p.world.dropAnswer = true;
        p.world.failCheck = true;
        await send(page, 'Jangan lupa buku kontrol.');
        await page.getByRole('button', { name: 'Gagal. Ketuk untuk kirim ulang.' }).waitFor();
        p.world.dropAnswer = false;
        await page.getByRole('button', { name: 'Gagal. Ketuk untuk kirim ulang.' }).click();
        await until(async () => await failedOnes(page) === 0 && await sending(page) === 0, 'resent');
        assert.equal(p.world.bodies.slice(before, sent).every(body => body.message === 'Bawa hasil lab, Ibu.'), true);
        assert.equal(p.world.bodies.slice(sent).every(body => body.message === 'Jangan lupa buku kontrol.'), true, 'the found one went out again');
        assert.equal((await bubbles(page)).length, 5);
        assert.equal(p.world.rooms['chat-erna'].messages.length, 5);
        await p.finish();
    },
    'a refresh finds the own reply before its answer comes: shown once': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        await openRoom(page);
        const [shut, open] = gate();
        p.world.holdAnswer = shut;
        await send(page, 'Sudah tersimpan');
        await until(() => p.world.stored.size === 1, 'stored');
        assert.equal(await sending(page), 1);
        await page.clock.runFor(10000);
        await until(async () => await sending(page) === 0, 'no longer under way');
        open();
        await pause(200);
        assert.deepEqual((await bubbles(page)).slice(2), ['Sudah tersimpan']);
        assert.equal(await failedOnes(page), 0);
        await p.finish();
    },
    'the question closes by itself when the reply turns out to be stored; the text does not come back': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        await openRoom(page);
        p.world.refuse = { status: 500, message: 'Gagal mengirim pesan' };
        await send(page, 'Jawaban saya');
        await page.getByRole('button', { name: 'Gagal. Ketuk untuk kirim ulang.' }).waitFor();
        p.world.refuse = null;
        const { messages } = p.world.rooms['chat-erna'];
        const [{ client_message_id }] = p.world.bodies;
        const before = p.world.bodies.length;
        messages.push(p.world.message(STAFF.B, 'Sudah saya jawab, Ibu.', 0));
        await page.getByRole('button', { name: 'Gagal. Ketuk untuk kirim ulang.' }).click();
        await see(page, 'Tetap kirim?');
        messages.push(p.world.message(STAFF.A, 'Jawaban saya', 0, { client_message_id })); // the first request was only slow
        await page.clock.runFor(10000);
        await until(async () => !await page.getByRole('alertdialog').isVisible(), 'the question is gone');
        await until(async () => await sending(page) === 0, 'settled');
        assert.equal(await box(page).inputValue(), '');
        assert.equal(await failedOnes(page), 0);
        assert.equal((await bubbles(page)).filter(text => text === 'Jawaban saya').length, 1);
        assert.equal(p.world.bodies.length, before);
        await p.finish();
    },
    'refused for good: the reason, back to the box, or removed': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        await openRoom(page);
        p.world.refuse = { status: 400, message: 'Pesan maksimal 2000 karakter.' };
        await send(page, 'terlalu panjang');
        await see(page, 'Pesan maksimal 2000 karakter.');
        await page.getByRole('button', { name: 'Ubah' }).click();
        assert.equal(await box(page).inputValue(), 'terlalu panjang');
        assert.equal((await bubbles(page)).length, 2);
        await page.getByRole('button', { name: 'Kirim', exact: true }).click();
        await page.getByRole('button', { name: 'Hapus' }).click();
        await until(async () => (await bubbles(page)).length === 2, 'removed');
        assert.equal(await page.evaluate(() => localStorage.getItem('inbox:outbox')), '[]');
        await p.finish();
    },
    'the session ends while typing: same person, same text': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        await openRoom(page);
        await box(page).fill('Balasan yang belum selesai');
        p.world.sessions.clear();
        p.world.tokens.clear();
        await page.clock.runFor(10000);
        await see(page, 'Sesi di HP ini sudah berakhir.');
        assert.equal(await box(page).isVisible(), false);
        await login(page, STAFF.A);
        await box(page).waitFor();
        assert.equal(await box(page).inputValue(), 'Balasan yang belum selesai');
        assert.equal(p.world.bodies.length, 0);
        await p.finish();
    },
    'shared phone: nothing of the first person is shown, sent or rings': async browser => {
        const p = await openPhone(browser, { permission: 'granted' });
        const page = await p.newPage();
        await login(page, STAFF.A);
        await page.getByRole('button', { name: 'Nyalakan notifikasi' }).click();
        await until(() => [...p.world.sessions.values()].some(device => device.endpoint), 'A registered');
        const ofA = p.phone.endpoint;
        await openRoom(page, 'Tuti Contoh');
        p.world.dropAnswer = true;
        await send(page, 'Pesan gagal milik Sari');
        await see(page, 'Gagal. Ketuk untuk kirim ulang.');
        p.world.dropAnswer = false;
        p.world.rooms['chat-tuti'].messages.pop();
        await page.goBack();
        await openRoom(page);
        // A send of A is still on its way when the session ends.
        let release;
        p.world.hold = new Promise(resolve => { release = resolve; });
        await send(page, 'Masih di jalan milik Sari');
        await until(() => p.world.bodies.some(body => body.message === 'Masih di jalan milik Sari'), 'on its way');
        await box(page).fill('Ketikan rahasia Sari');
        p.world.sessions.clear();
        p.world.tokens.clear();
        await page.clock.runFor(10000);
        await page.getByRole('button', { name: 'Masuk' }).waitFor();
        await until(() => p.phone.endpoint === null, 'A no longer rings');
        const sentByA = p.world.bodies.length;
        await login(page, STAFF.B);
        await page.locator('.conv').first().waitFor();
        release();
        await until(() => [...p.world.sessions.values()][0]?.endpoint, 'B registered');
        assert.equal(p.world.sessions.size, 1);
        assert.equal([...p.world.sessions.values()][0].staff.id, 'S2');
        assert.equal([...p.world.sessions.values()][0].endpoint, p.phone.endpoint);
        assert.notEqual(p.phone.endpoint, ofA);
        assert.doesNotMatch(await page.locator('#list').innerText(), /Gagal terkirim/);
        for (const name of ['Erna Contoh', 'Tuti Contoh']) {
            await openRoom(page, name);
            assert.equal(await box(page).inputValue(), '');
            assert.ok(!(await page.locator('#messages').innerText()).includes('Gagal'));
            await page.goBack();
        }
        const kept = JSON.stringify((await stored(page)).local);
        assert.ok(!/Sari|sari@/.test(kept), kept);
        assert.equal(p.world.bodies.length, sentByA, 'something was sent for B');
        assert.ok(p.world.bodies.every(body => body.by === 'S1'));
        await p.finish();
    },
    'shared phone: another person signed in from a second window': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        await openRoom(page);
        await box(page).fill('Ketikan rahasia Sari');
        p.world.sessions.get('c0').staff = STAFF.B;
        p.world.tokens.clear();
        await page.getByRole('button', { name: 'Kirim', exact: true }).click();
        await page.locator('.conv').first().waitFor();
        await openRoom(page);
        assert.equal(await box(page).inputValue(), '');
        assert.equal(p.world.bodies.length, 0);
        assert.equal(await page.evaluate(() => localStorage.getItem('inbox:owner')), 'S2');
        await p.finish();
    },
    'shared phone: signed in from a second window, then in the first one that still remembers': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        await openRoom(page, 'Tuti Contoh');
        await box(page).fill('Ketikan lama Sari');
        await page.goBack();
        await openRoom(page);
        const [shut, open] = gate();
        p.world.slowAfter = shut;
        await send(page, 'Balasan rahasia Sari');
        await until(() => p.world.log.some(line => line.includes('after=')), 'the check is on its way');
        p.world.sessions.clear();
        p.world.tokens.clear();
        await page.clock.runFor(10000);
        await page.getByRole('button', { name: 'Masuk' }).waitFor();

        const second = await p.newPage();
        await login(second, STAFF.B);
        await openRoom(second, 'Tuti Contoh');
        await box(second).fill('Ketikan Bima');
        await page.bringToFront();
        await login(page, STAFF.B);
        await page.locator('.conv').first().waitFor();
        open();
        await pause(400);
        assert.deepEqual(p.world.bodies, [], 'the text of A went out');
        await openRoom(page);
        assert.ok(!(await page.locator('#messages').innerText()).includes('Sari'));
        await page.goBack();
        await openRoom(page, 'Tuti Contoh');
        assert.equal(await box(page).inputValue(), 'Ketikan Bima');
        assert.ok(!JSON.stringify((await stored(page)).local).includes('Sari'));
        await p.finish();
    },
    'shared phone: the check before sending finds out that another person signed in': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        await openRoom(page);
        // What the second window leaves behind: its session on this phone and its name as the owner.
        p.world.sessions.get('c0').staff = STAFF.B;
        p.world.tokens.clear();
        await page.evaluate(() => { localStorage.setItem('inbox:owner', 'S2'); localStorage.setItem('inbox:draft:chat-tuti', 'Ketikan Bima'); });
        await box(page).fill('Balasan rahasia Sari');
        await page.evaluate(() => { // the tap and the next words, before any answer
            document.querySelector('#send').click();
            document.querySelector('#reply').value = 'Ketikan terlambat Sari';
            document.querySelector('#reply').dispatchEvent(new Event('input'));
        });
        await until(() => p.world.log.filter(line => line === 'POST /api/staff-inbox/session').length === 2, 'asked again');
        await pause(400);
        assert.deepEqual(p.world.bodies, [], 'the text of A went out');
        await page.locator('.conv').first().waitFor();
        await openRoom(page);
        assert.ok(!(await page.locator('#messages').innerText()).includes('Balasan rahasia'));
        assert.equal(await box(page).inputValue(), '');
        await send(page, 'Balasan Bima');
        await until(() => p.world.bodies.length === 1, 'B can write');
        const kept = (await stored(page)).local;
        assert.ok(!JSON.stringify(kept).includes('Sari'), JSON.stringify(kept));
        assert.equal(kept['inbox:draft:chat-tuti'], 'Ketikan Bima');
        assert.deepEqual([p.world.bodies[0].by, p.world.bodies[0].message], ['S2', 'Balasan Bima']);
        await p.finish();
    },
    'names and messages with code or very long words are plain text': async browser => {
        const world = createWorld();
        const evil = '<img src=x onerror="window.__hacked=1">';
        world.rooms['chat-x'] = { patient: { id: 'P3', name: evil, phone: '0812<b>' }, messages: [] };
        world.rooms['chat-x'].messages.push(world.message({ id: 'P3', name: evil }, `${'panjang'.repeat(43)} <script>window.__hacked=1</script>`, 3, { reply: { id: 1, sender: evil, text: 'k'.repeat(180) } }));
        world.rooms['chat-y'] = { patient: { id: 'P4', name: 'N'.repeat(300), phone: null }, messages: [world.message({ id: 'P4', name: 'N' }, '[[q:eyJhIjoxfQ==]]\nJawaban lama', 2)] };
        const p = await openPhone(browser, { world, signedInAs: STAFF.A });
        const page = await p.newPage();
        await page.locator('.conv').first().waitFor();
        assert.equal(await page.getByText(evil).first().innerText(), evil);
        await noSideScroll(page, 'list');
        await shoot(page, '09-hostile-list');
        await openRoom(page, evil);
        assert.equal(await page.locator('#room-name').innerText(), evil);
        assert.match((await bubbles(page))[0], /<script>window/);
        await noSideScroll(page, 'conversation');
        await shoot(page, '10-hostile-conversation');
        await page.goBack();
        await openRoom(page, 'NNNN');
        assert.deepEqual(await bubbles(page), ['Jawaban lama']);
        await noSideScroll(page, 'long name');
        assert.equal(await page.evaluate(() => window.__hacked), undefined);
        await p.finish();
    },
    'a colleague answered first: shown, then asked': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        await openRoom(page);
        const room = p.world.rooms['chat-erna'];
        room.messages.push(p.world.message(STAFF.B, 'Sudah saya jawab, Ibu.', 0));
        await send(page, 'Jawaban saya');
        await see(page, 'Bima Contoh baru saja membalas. Tetap kirim?');
        const last = page.locator('#messages .bubble', { hasText: 'Sudah saya jawab' });
        const [message, question] = [await last.boundingBox(), await page.getByRole('alertdialog').boundingBox()];
        assert.ok(message.y + message.height <= question.y, 'the question hides the message');
        await shoot(page, '06-colleague');
        await page.getByRole('button', { name: 'Batal' }).click();
        await until(async () => await box(page).inputValue() === 'Jawaban saya', 'the text is back');
        assert.equal(await sending(page), 0);
        assert.equal(p.world.bodies.length, 0);
        await page.getByRole('button', { name: 'Kirim', exact: true }).click(); // seen now: no second question
        await until(() => p.world.bodies.length === 1, 'sent');
        room.messages.push(p.world.message(STAFF.B, 'Tambahan dari saya.', 0));
        await send(page, 'Kedua');
        await see(page, 'Tetap kirim?');
        await page.goBack(); // the phone's back button is "no"
        await page.locator('.conv').first().waitFor();
        assert.equal(p.world.bodies.length, 1);
        await openRoom(page);
        assert.equal(await box(page).inputValue(), 'Kedua');
        p.world.failCheck = true;
        await page.getByRole('button', { name: 'Kirim', exact: true }).click();
        await until(() => p.world.bodies.length === 2, 'a failed check does not block');
        await p.finish();
    },
    'what is typed after the tap is the next reply': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        await openRoom(page);
        const [shut, open] = gate();
        p.world.slowAfter = shut;
        await send(page, 'Baik, Ibu.');
        await pause(200); // well before the check gives up by itself
        assert.equal(await sending(page), 1, 'shown at once');
        assert.equal(p.world.bodies.length, 0);
        assert.equal((await bubbles(page)).at(-1), 'Baik, Ibu.');
        assert.equal(await box(page).inputValue(), '');
        await shoot(page, '13-sending');
        await box(page).fill('Nanti sa');
        open();
        await until(async () => p.world.bodies.length === 1 && await sending(page) === 0, 'sent');
        assert.equal(p.world.bodies[0].message, 'Baik, Ibu.');
        assert.equal(await box(page).inputValue(), 'Nanti sa');
        assert.equal(await page.evaluate(() => localStorage.getItem('inbox:draft:chat-erna')), 'Nanti sa');
        await p.finish();
    },
    'left during the check, no colleague: still sent': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        for (const broken of [false, true]) {
            const [shut, open] = gate();
            const before = p.world.bodies.length;
            await openRoom(page);
            await until(() => p.world.rooms['chat-erna'].read?.S1, 'marked as read');
            p.world.slowAfter = shut;
            await send(page, `Kontrol hari Senin ${broken}`);
            await page.goBack();
            await page.locator('.conv').first().waitFor();
            p.world.slowAfter = null;
            p.world.failCheck = broken;
            open();
            await until(() => p.world.bodies.length === before + 1, `sent, check broken: ${broken}`);
            await see(page, `Sari Contoh: Kontrol hari Senin ${broken}`);
            assert.equal(await page.getByText('Gagal terkirim').count(), 0);
        }
        assert.equal(p.world.checksFailed, true);
        await p.finish();
    },
    'left during the check, a colleague answered: not sent, marked, sent by a tap': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        await openRoom(page);
        const [shut, open] = gate();
        p.world.slowAfter = shut;
        p.world.rooms['chat-erna'].messages.push(p.world.message(STAFF.B, 'Sudah saya jawab, Ibu.', 0));
        await send(page, 'Jawaban saya');
        await page.goBack();
        await page.locator('.conv').first().waitFor();
        open();
        await see(page, 'Gagal terkirim');
        assert.equal(await page.getByRole('alertdialog').isVisible(), false);
        assert.equal(p.world.bodies.length, 0);
        p.world.slowAfter = null;
        await openRoom(page);
        await page.getByRole('button', { name: 'Gagal. Ketuk untuk kirim ulang.' }).click(); // the colleague's reply is on the screen
        await until(() => p.world.bodies.length === 1, 'sent');
        assert.equal(p.world.bodies[0].message, 'Jawaban saya');
        await p.finish();
    },
    'the question: "Batal" gives the text back in front, "Tetap kirim" sends it': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        await openRoom(page);
        const { messages } = p.world.rooms['chat-erna'];
        for (const answer of ['Batal', 'Tetap kirim']) {
            const [shut, open] = gate();
            p.world.slowAfter = shut;
            messages.push(p.world.message(STAFF.B, `Dari Bima sebelum ${answer}`, 0));
            await send(page, 'Jawaban pertama');
            await box(page).fill('lalu yang kedua');
            open();
            p.world.slowAfter = null;
            await page.getByRole('alertdialog').getByRole('button', { name: answer }).click();
            await until(async () => await sending(page) === 0, 'no longer under way');
            assert.equal(await box(page).inputValue(), answer === 'Batal' ? 'Jawaban pertama\nlalu yang kedua' : 'lalu yang kedua');
            assert.deepEqual(p.world.bodies.map(body => body.message), answer === 'Batal' ? [] : ['Jawaban pertama']);
            assert.equal(await page.evaluate(() => localStorage.getItem('inbox:outbox')), '[]');
        }
        await p.finish();
    },
    'the question under a long reply: the message of the colleague is on the screen': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        await openRoom(page);
        p.world.rooms['chat-erna'].messages.push(p.world.message(STAFF.B, 'Sudah saya jawab, Ibu.', 0));
        await send(page, 'Penjelasan yang panjang sekali. '.repeat(50));
        await see(page, 'Tetap kirim?');
        await pause(200);
        const [message, question, head] = await Promise.all([page.locator('#messages .bubble', { hasText: 'Sudah saya jawab' }), page.getByRole('alertdialog'), page.locator('#view-room .bar')].map(item => item.boundingBox()));
        assert.ok(message.y >= head.y + head.height && message.y + message.height <= question.y, JSON.stringify([head, message, question]));
        await shoot(page, '14-question-long-reply');
        await p.finish();
    },
    'the session ends with two replies under way: both can be sent again': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        await openRoom(page);
        const [shut, open] = gate();
        p.world.hold = shut;
        await send(page, 'Balasan satu');
        await until(() => p.world.bodies.length === 1, 'the first hangs');
        await send(page, 'Balasan dua');
        await until(async () => await sending(page) === 2, 'the second waits');
        p.world.sessions.clear();
        p.world.tokens.clear();
        await page.clock.runFor(10000);
        await see(page, 'Sesi di HP ini sudah berakhir.');
        p.world.hold = null;
        await login(page, STAFF.A);
        await box(page).waitFor();
        await until(async () => await failedOnes(page) === 2, 'both failed');
        assert.equal(await sending(page), 0);
        await page.getByRole('button', { name: 'Gagal. Ketuk untuk kirim ulang.' }).last().click();
        await until(() => p.world.bodies.length === 2, 'not held up by the request of the old session');
        assert.equal(p.world.bodies[1].message, 'Balasan dua');
        open();
        await until(async () => await failedOnes(page) === 1 && await sending(page) === 0, 'sent');
        await page.getByRole('button', { name: 'Gagal. Ketuk untuk kirim ulang.' }).click();
        await until(async () => await failedOnes(page) === 0 && await sending(page) === 0, 'both sent');
        assert.equal(p.world.stored.size, 2);
        assert.equal((await bubbles(page)).length, 4);
        await p.finish();
    },
    'sending again also asks when a colleague answered meanwhile': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        await openRoom(page);
        p.world.refuse = { status: 500, message: 'Gagal mengirim pesan' };
        await send(page, 'Jawaban saya');
        await see(page, 'Gagal. Ketuk untuk kirim ulang.');
        p.world.refuse = null;
        const before = p.world.bodies.length;
        p.world.rooms['chat-erna'].messages.push(p.world.message(STAFF.B, 'Sudah saya jawab, Ibu.', 0));
        await page.getByRole('button', { name: 'Gagal. Ketuk untuk kirim ulang.' }).click();
        await see(page, 'Bima Contoh baru saja membalas. Tetap kirim?');
        assert.equal(p.world.bodies.length, before);
        await page.getByRole('button', { name: 'Tetap kirim' }).click();
        await until(() => p.world.bodies.length === before + 1, 'sent');
        await p.finish();
    },
    'a push during a refresh causes one more; a hanging one does not stop other conversations': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        const refresh = slug => page.evaluate(value => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'refresh', slug: value } })), slug);
        const asked = slug => p.world.log.filter(line => line.includes(`${slug}/messages`) && line.includes('after=')).length;
        await openRoom(page);
        let [shut, open] = gate();
        p.world.slowAfter = shut;
        await refresh('chat-erna');
        await until(() => asked('chat-erna') === 1, 'refresh under way');
        p.world.rooms['chat-erna'].messages.push(p.world.message({ id: 'P1', name: 'Erna Contoh' }, 'Datang di tengah', 0));
        await refresh('chat-erna');
        await refresh('chat-erna');
        p.world.slowAfter = null;
        open();
        await until(async () => (await bubbles(page)).includes('Datang di tengah'), 'the second refresh');
        await pause(150);
        assert.equal(asked('chat-erna'), 2);
        [shut, open] = gate();
        p.world.slowAfter = shut;
        await refresh('chat-erna');
        await until(() => asked('chat-erna') === 3, 'hangs');
        p.world.slowAfter = null;
        await page.goBack();
        await openRoom(page, 'Tuti Contoh');
        await until(() => p.world.rooms['chat-tuti'].read?.S1, 'loaded');
        await refresh('chat-tuti');
        await until(() => asked('chat-tuti') === 1, 'the other conversation refreshes');
        open();
        await p.finish();
    },
    'an old list that arrives last does not replace the newer one': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        await page.locator('.conv').first().waitFor();
        const [shut, open] = gate();
        p.world.slowInbox = shut;
        const count = () => p.world.log.filter(line => line.endsWith('/inbox')).length;
        const before = count();
        await page.evaluate(() => window.__screen(true));
        await until(() => count() === before + 1, 'the slow one');
        p.world.rooms['chat-erna'].messages.push(p.world.message(STAFF.B, 'Yang terbaru', 0));
        await page.evaluate(() => window.__screen(true));
        await see(page, 'Bima Contoh: Yang terbaru');
        open();
        await pause(200);
        assert.equal(await page.getByText('Yang terbaru').count(), 1);
        await p.finish();
    },
    'a late notification step leaves the login alone': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        const [shut, open] = gate();
        p.world.slowKey = shut;
        await page.getByRole('button', { name: 'Nyalakan notifikasi' }).click();
        await until(() => p.world.log.some(line => line.endsWith('/push/key')), 'asked for the key');
        await openRoom(page);
        p.world.sessions.clear();
        p.world.tokens.clear();
        await page.clock.runFor(10000); // less than the key request waits
        await see(page, 'Sesi di HP ini sudah berakhir.');
        await page.locator('#password').fill('sedang diketik');
        open();
        await pause(300);
        assert.equal(await page.locator('#password').inputValue(), 'sedang diketik');
        assert.equal(p.phone.endpoint, null);
        await p.finish();
    },
    'a message between two refreshes is not lost behind the own reply': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        await openRoom(page);
        p.world.failCheck = true; // the check does not see it either
        p.world.rooms['chat-erna'].messages.push(p.world.message({ id: 'P1', name: 'Erna Contoh' }, 'Satu lagi, Dok', 0));
        await send(page, 'Baik, Ibu');
        await until(async () => (await bubbles(page)).includes('Baik, Ibu') && p.world.stored.size === 1, 'sent');
        p.world.failCheck = false;
        await page.clock.runFor(10000);
        await until(async () => (await bubbles(page)).length === 4, 'the patient message');
        assert.deepEqual((await bubbles(page)).slice(-2), ['Satu lagi, Dok', 'Baik, Ibu']);
        await p.finish();
    },
    'a slow answer does not take back what came in meanwhile': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        await openRoom(page);
        await until(() => p.world.rooms['chat-erna'].read?.S1, 'marked as read');
        let release;
        p.world.slowPage = new Promise(resolve => { release = resolve; });
        const asked = p.world.log.length;
        await page.evaluate(() => window.__screen(true));
        await until(() => p.world.log.slice(asked).some(line => line.endsWith('messages?limit=30&own_ids=1')), 'asked');
        await send(page, 'Dikirim sementara itu');
        await until(() => p.world.stored.size === 1, 'sent');
        await page.clock.runFor(10000);
        await until(() => p.world.log.at(-1).includes('/read'), 'seen by the refresh');
        release();
        await new Promise(resolve => setTimeout(resolve, 200));
        assert.equal((await bubbles(page)).length, 3);
        await p.finish();
    },
    'two quick taps on back stay in the app': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        await openRoom(page);
        await page.evaluate(() => { const [button] = document.querySelectorAll('#view-room .back'); button.click(); button.click(); });
        await page.locator('.conv').first().waitFor();
        await new Promise(resolve => setTimeout(resolve, 200));
        assert.ok(page.url().endsWith('/inbox-pasien/'), page.url());
        await openRoom(page);
        await page.locator('#view-room .back').click();
        await page.locator('.conv').first().waitFor();
        await p.finish();
    },
    'opened from a notification: the conversation, back is the list; not available any more': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        let page = await p.newPage('?p=chat-erna');
        await page.locator('#messages .bubble').first().waitFor();
        await until(async () => await page.locator('#room-name').innerText() === 'Erna Contoh', 'name');
        await page.goBack();
        await page.locator('.conv').first().waitFor();
        await page.close();
        p.world.rooms['chat-erna'].archived = true;
        p.world.rooms.lobby = { community: true, patient: { id: null, name: 'Lobby' }, messages: [p.world.message(STAFF.B, 'Obrolan umum', 5)] };
        for (const slug of ['chat-erna', 'lobby', '%2e%2e%2fx']) {
            page = await p.newPage(`?p=${slug}`);
            await see(page, 'Percakapan tidak tersedia.');
            await page.locator('.conv', { hasText: 'Tuti Contoh' }).waitFor();
            assert.equal(await page.getByText('Obrolan umum').count(), 0);
            await page.close();
        }
        await p.finish();
    },
    'opening one conversation closes only its notification; the list closes all': async browser => {
        const p = await phoneWithNotifications(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        await page.locator('.conv').first().waitFor();
        await ringFor(page, 'chat-erna', 'chat-tuti');
        await page.evaluate(() => window.__tapNotification('chat-erna'));
        await until(async () => await ringing(page) === 'chat-tuti', 'closed for the open conversation');
        await pause(300);
        assert.equal(await ringing(page), 'chat-tuti');
        // Away and back with a conversation open.
        await page.evaluate(() => window.__screen(false));
        await ringFor(page, 'chat-erna');
        await page.evaluate(() => window.__screen(true));
        await until(async () => await ringing(page) === 'chat-tuti', 'closed again');
        await pause(300);
        assert.equal(await ringing(page), 'chat-tuti');
        await page.goBack();
        await until(async () => await ringing(page) === '', 'the list shows them all');
        // Away and back on the list.
        await page.evaluate(() => window.__screen(false));
        await ringFor(page, 'chat-erna', 'chat-tuti');
        await page.evaluate(() => window.__screen(true));
        await until(async () => await ringing(page) === '', 'the list again');
        // The list is behind a tap from outside the app: it was never looked at.
        await page.evaluate(() => window.__screen(false));
        await ringFor(page, 'chat-erna', 'chat-tuti');
        await page.evaluate(() => { window.__screen(true); return window.__tapNotification('chat-erna'); });
        await until(async () => await ringing(page) === 'chat-tuti', 'only the tapped one');
        await pause(500);
        assert.equal(await ringing(page), 'chat-tuti');
        await page.goBack();
        await until(async () => await ringing(page) === '', 'the list after the conversation');
        // Without a connection the list cannot show who wrote.
        await page.evaluate(() => window.__screen(false));
        await ringFor(page, 'chat-tuti');
        p.world.down = true;
        await page.evaluate(() => window.__screen(true));
        await pause(500);
        assert.equal(await ringing(page), 'chat-tuti');
        p.world.down = false;
        await page.evaluate(() => { window.__screen(false); window.__screen(true); });
        await until(async () => await ringing(page) === '', 'the connection is back');
        // The app was closed: the tap opens the conversation at once.
        await ringFor(page, 'chat-erna', 'chat-tuti');
        await page.close();
        const next = await p.newPage('?p=chat-erna');
        await next.locator('#messages .bubble').first().waitFor();
        await until(async () => await ringing(next) === 'chat-tuti', 'closed at the start');
        await pause(300);
        assert.equal(await ringing(next), 'chat-tuti');
        await p.finish();
    },
    'the reminder is tapped with a conversation or the settings open: the list': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        await openRoom(page);
        await box(page).fill('Setengah jadi');
        await page.evaluate(() => window.__tapNotification(''));
        await page.locator('.conv').first().waitFor();
        await page.getByRole('button', { name: 'Pengaturan' }).click();
        await see(page, 'Masuk sebagai Sari Contoh.');
        await page.evaluate(() => window.__tapNotification(''));
        await page.locator('.conv').first().waitFor();
        await page.evaluate(() => window.__tapNotification('')); // already there: does not leave the app
        await pause(200);
        assert.ok(page.url().endsWith('/inbox-pasien/'), page.url());
        await openRoom(page);
        assert.equal(await box(page).inputValue(), 'Setengah jadi');
        await p.finish();
    },
    'a notification is tapped while another reply is being typed': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        await openRoom(page, 'Tuti Contoh');
        await box(page).fill('Setengah jadi untuk Tuti');
        await page.evaluate(() => window.__tapNotification('chat-erna'));
        await until(async () => await page.locator('#room-name').innerText() === 'Erna Contoh', 'the other conversation');
        assert.equal(await box(page).inputValue(), '');
        await page.goBack();
        await openRoom(page, 'Tuti Contoh');
        assert.equal(await box(page).inputValue(), 'Setengah jadi untuk Tuti');
        await p.finish();
    },
    'without a connection the app opens and says so, never the login': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        let page = await p.newPage();
        await page.locator('.conv').first().waitFor();
        await page.evaluate(() => navigator.serviceWorker.ready);
        await until(() => page.evaluate(async () => Boolean(navigator.serviceWorker.controller)), 'worker');
        await openRoom(page);
        p.world.down = true;
        await send(page, 'Dikirim tanpa sinyal');
        await see(page, 'Gagal. Ketuk untuk kirim ulang.');
        await page.close();
        page = await p.newPage();
        await see(page, 'Tidak ada koneksi.');
        assert.equal(await page.getByRole('button', { name: 'Masuk' }).isVisible(), false);
        await shoot(page, '08-offline');
        p.world.down = false;
        await page.getByRole('button', { name: 'Coba lagi' }).click();
        await page.locator('.conv').first().waitFor();
        p.world.down = true;
        await page.locator('.conv', { hasText: 'Erna' }).click();
        await see(page, 'Tidak ada koneksi.');
        await box(page).fill('ditulis dulu');
        assert.equal(await page.getByRole('button', { name: 'Kirim', exact: true }).isDisabled(), true);
        p.world.down = false;
        await page.locator('#messages').getByRole('button', { name: 'Coba lagi' }).click();
        await page.locator('#messages .bubble').first().waitFor();
        assert.equal(await box(page).inputValue(), 'ditulis dulu');
        await p.finish();
    },
    'the app is switched off, or the account lost its access': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        p.world.live = false;
        const page = await p.newPage();
        await see(page, 'Aplikasi ini belum dibuka.');
        p.world.live = true;
        p.world.noAccess = true;
        await page.reload();
        await see(page, 'Akun Anda belum punya akses Inbox Pasien.');
        await page.getByRole('button', { name: 'Masuk' }).waitFor();
        await p.finish();
    },
    'read-only account': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        p.world.canWrite = false;
        const page = await p.newPage();
        await openRoom(page);
        await see(page, 'Akun Anda hanya bisa membaca.');
        assert.equal(await box(page).isVisible(), false);
        await until(() => p.world.rooms['chat-erna'].read?.S1, 'marked as read');
        await p.finish();
    },
    'screen off: no request; back: deleted messages are gone': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        await openRoom(page);
        await until(() => p.world.rooms['chat-erna'].read?.S1, 'marked as read');
        const newest = p.world.rooms['chat-erna'].messages.at(-1).id;
        await page.clock.runFor(10000);
        await until(() => p.world.log.some(line => line.includes(`after=${newest}`)), 'asks only for newer messages');
        await page.evaluate(() => window.__screen(false));
        const before = p.world.log.length;
        await page.clock.runFor(35000);
        await new Promise(resolve => setTimeout(resolve, 150));
        assert.deepEqual(p.world.log.slice(before), []);
        p.world.rooms['chat-erna'].messages.shift();
        await page.evaluate(() => window.__screen(true));
        await until(async () => (await bubbles(page)).length === 1, 'the deleted message');
        assert.ok(p.world.log.slice(before).some(line => line.endsWith('/inbox')));
        await page.goBack();
        await page.locator('.conv').first().waitFor();
        await new Promise(resolve => setTimeout(resolve, 150));
        const onList = p.world.log.length;
        await page.clock.runFor(31000);
        await until(() => p.world.log.length > onList, 'the list refreshes');
        const asked = p.world.log.slice(onList).filter(line => !/icon-192/.test(line)); // the browser fetches the icon of the tab when it likes
        assert.ok(asked.every(line => /\/(inbox|summary)$/.test(line)), String(asked));
        await p.finish();
    },
    'long conversation: older messages keep the place, new ones do not pull the reader down': async browser => {
        const world = createWorld();
        const erna = { id: 'P1', name: 'Erna Contoh' };
        world.rooms['chat-erna'].messages = Array.from({ length: 75 }, (_, i) => world.message(i % 3 ? erna : STAFF.B, `Pesan nomor ${i + 1}`, 5000 - i));
        const p = await openPhone(browser, { world, signedInAs: STAFF.A });
        const page = await p.newPage();
        await openRoom(page);
        const atBottom = () => page.evaluate(() => { const m = document.querySelector('#messages'); return m.scrollHeight - m.scrollTop - m.clientHeight < 4; });
        assert.equal((await bubbles(page)).length, 30);
        assert.equal(await atBottom(), true);
        await page.evaluate(() => { document.querySelector('#messages').scrollTop = 0; });
        const place = () => page.locator('#messages .bubble', { hasText: /^Pesan nomor 46$/ }).evaluate(node => node.getBoundingClientRect().top);
        const top = await place();
        await page.getByRole('button', { name: 'Pesan sebelumnya' }).click();
        await until(async () => (await bubbles(page)).length === 60, 'older');
        assert.ok(Math.abs(await place() - top) < 60, `moved from ${top} to ${await place()}`);
        world.rooms['chat-erna'].messages.push(world.message(erna, 'Yang terbaru', 0));
        await page.clock.runFor(10000);
        await page.getByRole('button', { name: 'Pesan baru' }).waitFor();
        await shoot(page, '07-new-message-button');
        assert.equal(await atBottom(), false);
        await page.getByRole('button', { name: 'Pesan baru' }).click();
        await until(atBottom, 'at the bottom');
        assert.equal(await page.getByRole('button', { name: 'Pesan baru' }).isVisible(), false);
        world.rooms['chat-erna'].messages.push(world.message(erna, 'Dan satu lagi', 0));
        await page.clock.runFor(10000);
        await until(async () => (await bubbles(page)).at(-1) === 'Dan satu lagi' && await atBottom(), 'follows at the bottom');
        await page.evaluate(() => { document.querySelector('#messages').scrollTop = 0; });
        await page.getByRole('button', { name: 'Pesan sebelumnya' }).click();
        await until(async () => (await bubbles(page)).length === 77, 'all');
        assert.equal(await page.getByRole('button', { name: 'Pesan sebelumnya' }).count(), 0);
        await p.finish();
    },
    'staff chat: the first row, read and written like a conversation, unread on both sides': async browser => {
        const world = createWorld();
        world.team.messages.push(world.message(STAFF.B, 'Besok saya datang jam 7', 50), world.message(STAFF.A, 'Baik', 40), world.message(STAFF.B, 'Tolong siapkan ruang USG', 5));
        const p = await openPhone(browser, { world, signedInAs: STAFF.A });
        const page = await p.newPage();
        const row = page.locator('#list > .conv').first();
        await until(async () => (await row.textContent()).includes('Chat Staf'), 'first row');
        assert.match(await row.textContent(), /Bima Contoh: Tolong siapkan ruang USG.*2/);
        await noSideScroll(page, 'list with the staff chat');
        assert.ok(await page.evaluate(async () => {
            const address = /url\("(.+)"\)/.exec(getComputedStyle(document.querySelector('.conv.team .avatar')).backgroundImage)[1];
            const logo = new Image();
            logo.src = address;
            await logo.decode();
            return address.endsWith('/inbox-pasien/logo-sw.png') && logo.naturalWidth > 100;
        }), 'the SW logo');
        await shoot(page, '20-list-staff-chat');
        // Only what is asked for: no staff chat among the waiting patients or the search results.
        await page.getByRole('button', { name: 'Menunggu balasan', exact: true }).click();
        assert.equal(await page.locator('.conv.team').count(), 0);
        await page.getByRole('button', { name: 'Belum dibaca', exact: true }).click();
        assert.equal(await page.locator('.conv.team').count(), 1);
        await page.getByRole('button', { name: 'Semua', exact: true }).click();
        await page.getByLabel('Cari pasien').fill('tuti');
        await until(async () => await page.locator('.conv').count() === 1 && await page.locator('.conv.team').count() === 0, 'search');
        await page.getByLabel('Cari pasien').fill('');
        await page.locator('.conv.team').click();
        await until(async () => (await bubbles(page)).length === 3, 'messages');
        assert.equal(await page.locator('#room-name').textContent(), 'Chat Staf');
        assert.equal(await page.locator('#room-phone').isVisible(), false);
        assert.deepEqual(await page.locator('#messages .who').allTextContents(), ['Bima Contoh', 'Anda', 'Bima Contoh']);
        assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('#messages .msg')].map(node => node.getBoundingClientRect().left < 40)), [true, false, true]);
        await until(() => world.team.read.S1 === world.team.messages.at(-1).id, 'read');
        // A colleague wrote meanwhile: in this chat nobody is asked, both stand there.
        world.team.messages.push(world.message(STAFF.B, 'Ada lagi?', 0));
        await send(page, 'Siap, sudah');
        await until(async () => (await bubbles(page)).at(-1) === 'Siap, sudah' && !await sending(page), 'sent');
        assert.equal(await page.locator('#ask').isVisible(), false);
        assert.equal(world.bodies.length, 1);
        assert.match(world.bodies[0].client_message_id, /^[0-9a-f-]{36}$/);
        await page.clock.runFor(10000);
        await until(async () => (await bubbles(page)).slice(-2).join('|') === 'Ada lagi?|Siap, sudah', 'nothing is lost');
        // Photos as in the panel: round, left, once per block, not at the own messages; initials when it cannot be loaded.
        world.team.messages.push(world.message({ id: 'S3', name: 'Citra Contoh' }, 'Saya bantu', 0), world.message({ id: 'S3', name: 'Citra Contoh' }, 'Jam berapa?', 0));
        await page.clock.runFor(10000);
        await until(async () => (await bubbles(page)).at(-1) === 'Jam berapa?' && await page.locator('.photo').last().textContent() === 'CC', 'initials');
        assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('#messages .msg')].map(node => (node.querySelector('.photo img')?.naturalWidth ? 'photo' : node.querySelector('.photo')?.textContent ?? ''))),
            ['photo', '', 'photo', '', '', 'CC', '']);
        assert.deepEqual(await page.evaluate(() => { const style = getComputedStyle(document.querySelector('.photo')); return [style.width, style.height, style.borderRadius]; }), ['36px', '36px', '50%']);
        await noSideScroll(page, 'staff chat');
        await shoot(page, '21-staff-chat');
        await page.goBack();
        await until(async () => /Citra Contoh: Jam berapa\?/.test(await row.textContent()) && await row.locator('.unread').count() === 0, 'back in the list');
        await p.finish();
    },
    'staff chat: a lost answer is stored once; read-only for patients may still write here': async browser => {
        const world = createWorld();
        world.canWrite = false;
        world.team.messages.push(world.message(STAFF.B, 'Halo semua', 5));
        const p = await openPhone(browser, { world, signedInAs: STAFF.A });
        const page = await p.newPage();
        await page.locator('.conv.team').click();
        await until(async () => (await bubbles(page)).length === 1, 'messages');
        world.dropAnswer = true;
        await send(page, 'Hadir');
        await until(async () => await failedOnes(page) === 1, 'marked');
        world.dropAnswer = false;
        await page.clock.runFor(10000);
        await until(async () => await failedOnes(page) === 0 && (await bubbles(page)).join('|') === 'Halo semua|Hadir', 'found by its id');
        assert.equal(world.team.messages.length, 2);
        await page.goBack();
        await openRoom(page);
        assert.equal(await page.locator('#composer').isVisible(), false);
        await p.finish();
    },
    'staff chat that cannot be read does not hide the patients; its notification opens it': async browser => {
        const world = createWorld();
        world.teamDown = true;
        world.team.messages.push(world.message(STAFF.B, 'Halo semua', 5));
        const p = await openPhone(browser, { world, signedInAs: STAFF.A });
        const page = await p.newPage('?p=%40staf');
        await until(async () => (await bubbles(page)).join() === 'Halo semua', 'opened by the notification');
        await page.goBack();
        await until(async () => await page.locator('.conv').count() === 3, 'patients and the row');
        assert.match(await page.locator('.conv.team').textContent(), /Chat dengan semua staf/);
        assert.equal(await page.locator('.strip:visible').count(), 0);
        await p.finish();
    },
    'an expired token is exchanged once for all requests': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        await openRoom(page);
        await until(() => p.world.rooms['chat-erna'].read?.S1, 'marked as read');
        p.world.tokens.clear();
        const before = p.world.log.length;
        await page.evaluate(() => { window.__screen(false); window.__screen(true); });
        await until(() => p.world.log.slice(before).filter(line => line.endsWith('/inbox')).length === 2, 'repeated');
        await page.clock.runFor(10000);
        assert.equal(p.world.log.slice(before).filter(line => line === 'POST /api/staff-inbox/session').length, 1);
        await p.finish();
    },
    'notifications: on, test, renewed at start, off': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        let page = await p.newPage();
        await page.getByRole('button', { name: 'Nyalakan notifikasi' }).click();
        const device = p.world.sessions.get('c0');
        await until(() => device.endpoint && device.endpoint === p.phone.endpoint, 'registered');
        await until(async () => !await page.locator('#notice').isVisible(), 'the line goes away');
        await page.getByRole('button', { name: 'Pengaturan' }).click();
        await see(page, 'Notifikasi menyala di HP ini.');
        await page.getByRole('button', { name: 'Kirim notifikasi uji' }).click();
        await see(page, 'Notifikasi uji dikirim.');
        await noSideScroll(page, 'settings');
        await shoot(page, '04-settings');
        // The push service ended the subscription: a new one is made.
        const old = p.phone.endpoint;
        p.world.sent = false;
        await page.getByRole('button', { name: 'Kirim notifikasi uji' }).click();
        await until(() => device.endpoint && device.endpoint !== old, 'renewed');
        // The same, noticed only when the token is renewed: phones keep the app open for days.
        const second = device.endpoint;
        device.endpoint = null;
        p.world.tokens.clear();
        await page.evaluate(() => { window.__screen(false); window.__screen(true); });
        await until(() => device.endpoint && device.endpoint !== second, 'renewed while open');
        await page.close();
        p.phone.endpoint = null; // the panel removed the worker
        page = await p.newPage();
        await until(() => p.phone.endpoint && device.endpoint === p.phone.endpoint, 'again at start');
        await page.getByRole('button', { name: 'Pengaturan' }).click();
        await page.getByRole('button', { name: 'Matikan notifikasi' }).click();
        await see(page, 'Notifikasi mati.');
        assert.equal(device.endpoint, null);
        assert.equal(p.phone.endpoint, null);
        await page.reload();
        await page.getByText('Notifikasi mati.').waitFor();
        assert.equal(p.phone.endpoint, null);
        await p.finish();
    },
    'the worker and the notifications of another page of the site are left alone': async browser => {
        const p = await openPhone(browser, { permission: 'granted' });
        const other = await p.context.newPage();
        await other.goto(new URL('/other', p.base).href);
        await other.evaluate(async () => { await navigator.serviceWorker.register('/other.js', { scope: '/' }); await navigator.serviceWorker.ready; });
        const page = await p.newPage();
        await page.evaluate(() => { window.__same = true; });
        await until(() => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL.includes('/inbox-pasien/')), 'own worker');
        await new Promise(resolve => setTimeout(resolve, 300));
        assert.equal(await page.evaluate(() => window.__same), true, 'the first install is not a new version');
        await login(page, STAFF.A);
        await page.getByRole('button', { name: 'Nyalakan notifikasi' }).click();
        await until(() => p.phone.endpoint && [...p.world.sessions.values()][0].endpoint === p.phone.endpoint, 'registered with the own worker');
        await page.getByRole('button', { name: 'Pengaturan' }).click();
        await page.getByRole('button', { name: 'Keluar', exact: true }).click();
        await page.getByRole('alertdialog').getByRole('button', { name: 'Keluar', exact: true }).click();
        await until(() => p.phone.endpoint === null, 'unsubscribed');
        assert.deepEqual(p.phone.others, []);
        await p.finish();
    },
    'notifications: allowed or blocked in the phone settings while the app stays open': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const device = p.world.sessions.get('c0');
        p.phone.answer = 'denied';
        const page = await p.newPage();
        const setPermission = value => page.evaluate(to => { window.__permission = to; }, value);
        const comeBack = () => page.evaluate(() => { window.__screen(false); window.__screen(true); });
        await page.getByRole('button', { name: 'Nyalakan notifikasi' }).click();
        await see(page, 'Notifikasi mati di HP ini.');
        await setPermission('granted');
        await comeBack();
        await until(() => device.endpoint && device.endpoint === p.phone.endpoint, 'on after coming back');
        await until(async () => !await page.locator('#notice').isVisible(), 'the line goes away');
        await setPermission('denied');
        await comeBack();
        await see(page, 'Notifikasi mati di HP ini.');
        assert.equal(p.phone.endpoint, null);
        // The same at every opening of the settings.
        const openSettings = () => page.getByRole('button', { name: 'Pengaturan' }).click();
        await setPermission('granted');
        await openSettings();
        await see(page, 'Notifikasi menyala di HP ini.');
        await page.goBack();
        await setPermission('denied');
        await openSettings();
        await see(page, 'Buka Pengaturan HP → Aplikasi → Surat Wanita → Notifikasi');
        assert.equal(p.phone.asked, 1, 'asked without a tap');
        await p.finish();
    },
    'notifications: the cross hides the line for 7 days and switches nothing off': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A, permission: 'granted' });
        const page = await p.newPage();
        const line = page.locator('#notice');
        const wish = () => page.evaluate(() => localStorage.getItem('inbox:push'));
        const reload = async () => { await page.reload(); await page.locator('.conv').first().waitFor(); await pause(300); };
        await line.getByRole('button', { name: 'Tutup' }).click();
        await until(async () => !await line.isVisible(), 'hidden at once');
        await reload();
        assert.equal(await line.isVisible(), false);
        assert.equal(await wish(), null, 'the cross is no "no"');
        await page.clock.fastForward((7 * DAY - 5) * 60000);
        await reload();
        assert.equal(await line.isVisible(), false, 'before the 7 days are over');
        await page.clock.fastForward(10 * 60000);
        await reload();
        await line.getByText('Nyalakan notifikasi supaya tahu').waitFor();
        // Closed while it says that something failed: still wanted, and it registers when it can.
        p.world.pushReady = false;
        await line.getByRole('button', { name: 'Nyalakan notifikasi' }).click();
        await see(page, 'Notifikasi belum aktif di HP ini.');
        await line.getByRole('button', { name: 'Tutup' }).click();
        await until(async () => !await line.isVisible(), 'hidden');
        assert.equal(await wish(), 'on');
        p.world.pushReady = true;
        await reload();
        await until(() => p.world.sessions.get('c0').endpoint, 'registered');
        assert.equal(await page.evaluate(() => localStorage.getItem('inbox:notice')), null, 'a later problem is told again');
        await p.finish();
    },
    'notifications: what went wrong is said as it is': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        const text = page.locator('#push-text');
        const turnOn = page.locator('#push-toggle');
        await page.getByRole('button', { name: 'Pengaturan' }).click();
        p.world.pushReady = false;
        await turnOn.click();
        await until(async () => await text.innerText() === 'Notifikasi belum aktif di HP ini. Coba lagi.', 'a problem of the server');
        p.world.pushReady = true;
        p.world.pushDown = true;
        await turnOn.click();
        await until(async () => await text.innerText() === 'Notifikasi belum aktif di HP ini. Periksa koneksi, lalu coba lagi.', 'no connection');
        p.world.pushDown = false;
        p.world.pushInvalid = true;
        await turnOn.click();
        await until(async () => await text.innerText() === 'Browser ini belum didukung untuk notifikasi. Pakai Chrome.', 'a push service the server does not know');
        await page.goBack();
        await page.locator('#notice').getByText('Browser ini belum didukung untuk notifikasi. Pakai Chrome.').waitFor();
        await p.finish();
    },
    'notifications: a phone that keeps the question back is not met with silence': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        const line = page.locator('#notice');
        await line.getByRole('button', { name: 'Nyalakan notifikasi' }).waitFor();
        await page.evaluate(() => {
            Notification.requestPermission = () => new Promise(resolve => {
                window.__answer = value => { window.__permission = value; resolve(value); };
            });
        });
        await line.getByRole('button', { name: 'Nyalakan notifikasi' }).click();
        await line.getByText('Sedang menyalakan notifikasi…').waitFor();
        await page.clock.fastForward(9000);
        await line.getByText('HP ini belum memberi izin notifikasi.').waitFor();
        await until(() => p.world.problems.length === 2, 'told to the server');
        assert.deepEqual(p.world.problems, ['unset', 'silent'].map(step => ({ step, reason: '', installed: false })));
        await line.getByRole('button', { name: 'Cara menyalakan' }).click();
        await see(page, 'Buka Pengaturan HP → Aplikasi → Surat Wanita → Notifikasi');
        await page.evaluate(() => window.__answer('granted'));
        await see(page, 'Notifikasi menyala di HP ini.');
        assert.equal(await page.locator('#android-steps').isVisible(), false);
        await p.finish();
    },
    'notifications: a blocked phone tells the server without any tap': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A, permission: 'denied' });
        const page = await p.newPage();
        await page.locator('#notice').getByText('Notifikasi mati di HP ini.').waitFor();
        await until(() => p.world.problems.length === 1, 'told');
        assert.equal(p.world.problems[0].step, 'denied');
        await p.finish();
    },
    'notifications: refused because another app of this address is installed: install this one': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        const line = page.locator('#notice');
        const refuse = () => page.evaluate(() => {
            window.__ask ||= Notification.requestPermission;
            Notification.requestPermission = async () => 'denied'; // permission stays "default"
        });
        await refuse();
        await line.getByRole('button', { name: 'Nyalakan notifikasi' }).click();
        await line.getByText('Pasang aplikasi ini supaya bisa menerima notifikasi.').waitFor();
        await until(() => p.world.problems.at(-1)?.step === 'install', 'told');
        // Chrome gives no install question: the steps.
        await line.getByRole('button', { name: 'Pasang' }).click();
        await see(page, 'Ketuk menu ⋮ di kanan atas Chrome.');
        assert.equal(await page.locator('#push-toggle').isVisible(), false);
        // It does give one: the button, and the notifications follow by themselves.
        await page.evaluate(() => {
            const event = new Event('beforeinstallprompt', { cancelable: true });
            event.prompt = () => { window.__prompted = true; };
            event.userChoice = Promise.resolve({ outcome: 'accepted' });
            window.dispatchEvent(event);
        });
        await page.locator('#push-toggle').getByText('Pasang').click();
        await until(() => page.evaluate(() => window.__prompted === true), 'asked to install');
        assert.equal(await page.locator('#install-steps').isVisible(), true);
        await page.evaluate(() => {
            Notification.requestPermission = window.__ask;
            window.dispatchEvent(new Event('appinstalled'));
        });
        await see(page, 'Notifikasi menyala di HP ini.');
        await p.finish();
    },
    'notifications: refused inside the installed app, then switched on in the phone': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        await page.addInitScript(() => {
            const real = window.matchMedia.bind(window);
            window.matchMedia = query => (query.includes('standalone') ? { matches: true } : real(query));
        });
        await page.reload();
        await page.evaluate(() => {
            window.__ask = Notification.requestPermission;
            Notification.requestPermission = async () => 'denied';
        });
        const line = page.locator('#notice');
        await line.getByRole('button', { name: 'Nyalakan notifikasi' }).click();
        await line.getByText('HP ini belum memberi izin notifikasi.').waitFor();
        await until(() => p.world.problems.at(-1)?.step === 'held', 'told');
        await line.getByRole('button', { name: 'Cara menyalakan' }).click();
        await see(page, 'Buka Pengaturan HP → Aplikasi → Surat Wanita → Notifikasi');
        // Back from the settings of the phone: no tap needed.
        await page.evaluate(() => {
            Notification.requestPermission = window.__ask;
            document.dispatchEvent(new Event('visibilitychange'));
        });
        await see(page, 'Notifikasi menyala di HP ini.');
        await p.finish();
    },
    'notifications: the question is closed without an answer': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        await page.evaluate(() => { Notification.requestPermission = async () => 'default'; });
        await page.locator('#notice').getByRole('button', { name: 'Nyalakan notifikasi' }).click();
        await page.locator('#notice').getByText('HP ini belum memberi izin notifikasi.').waitFor();
        await until(() => p.world.problems.at(-1)?.step === 'default', 'told');
        await p.finish();
    },
    'notifications: refused permission, no server key, iPhone in Safari': async browser => {
        let p;
        let page;

        p = await openPhone(browser, { signedInAs: STAFF.A });
        p.phone.answer = 'denied';
        page = await p.newPage();
        await page.getByRole('button', { name: 'Nyalakan notifikasi' }).click();
        await see(page, 'Notifikasi mati di HP ini.');
        assert.equal(p.phone.endpoint, null);
        await p.finish();

        p = await openPhone(browser, { signedInAs: STAFF.A });
        p.world.pushReady = false;
        page = await p.newPage();
        await page.getByRole('button', { name: 'Nyalakan notifikasi' }).click();
        await see(page, 'Notifikasi belum aktif di HP ini.');
        p.world.pushReady = true;
        await page.locator('#notice').getByRole('button', { name: 'Coba lagi' }).click();
        await until(() => p.world.sessions.get('c0').endpoint, 'registered after a retry');
        await p.finish();

        p = await openPhone(browser, { signedInAs: STAFF.A, iphone: true });
        page = await p.newPage();
        await page.locator('#notice').getByRole('button', { name: 'Cara memasang' }).click();
        await see(page, 'Tambahkan ke Layar Utama');
        await noSideScroll(page, 'iPhone steps');
        await shoot(page, '11-settings-iphone');
        await p.finish();
    },
    'settings: remove another phone, sign out': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A, permission: 'granted' });
        p.world.sessions.set('c77', { id: 77, staff: STAFF.A, label: 'HP lama', endpoint: null });
        const page = await p.newPage();
        await page.getByRole('button', { name: 'Nyalakan notifikasi' }).click();
        await until(() => p.phone.endpoint, 'registered');
        await openRoom(page);
        await box(page).fill('Ketikan lama');
        await page.goBack();
        await page.getByRole('button', { name: 'Pengaturan' }).click();
        await see(page, 'Terakhir dipakai: Hari ini 10:45');
        await page.locator('.device', { hasText: 'HP lama' }).getByRole('button', { name: 'Keluarkan' }).click();
        await page.getByRole('alertdialog').getByRole('button', { name: 'Keluarkan' }).click();
        await until(async () => await page.locator('.device').count() === 1, 'removed');
        assert.equal(p.world.sessions.has('c77'), false);
        p.world.down = true;
        const leave = async () => {
            await page.getByRole('button', { name: 'Keluar', exact: true }).click();
            await page.getByRole('alertdialog').getByRole('button', { name: 'Keluar', exact: true }).click();
        };
        await leave();
        await see(page, 'Tidak ada koneksi. Anda belum keluar.');
        assert.equal(await page.evaluate(() => localStorage.getItem('inbox:draft:chat-erna')), 'Ketikan lama');
        p.world.down = false;
        await leave();
        await page.getByRole('button', { name: 'Masuk' }).waitFor();
        await until(() => p.phone.endpoint === null, 'unsubscribed');
        assert.equal(p.world.sessions.size, 0);
        const { local } = await stored(page);
        assert.deepEqual(Object.keys(local).filter(key => /draft|outbox|owner/.test(key)), []);
        await p.finish();
    },
    'blocked storage: the app still works': async browser => {
        const p = await openPhone(browser, { noStorage: true });
        const page = await p.newPage();
        await login(page, STAFF.A);
        await openRoom(page);
        await box(page).fill('Ketikan');
        await page.goBack();
        await openRoom(page);
        assert.equal(await box(page).inputValue(), 'Ketikan');
        await page.getByRole('button', { name: 'Kirim', exact: true }).click();
        await until(() => p.world.bodies.length === 1, 'sent');
        await p.finish();
    },
    'a new version waits for the typed reply': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        await until(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)), 'worker');
        await page.reload(); // now the page was opened by a worker: a change means a new version
        await openRoom(page);
        await box(page).fill('Belum selesai');
        await page.evaluate(() => { window.__same = true; navigator.serviceWorker.dispatchEvent(new Event('controllerchange')); });
        await new Promise(resolve => setTimeout(resolve, 200));
        assert.equal(await page.evaluate(() => window.__same), true);
        await box(page).fill('');
        await until(() => page.evaluate(() => window.__same !== true).catch(() => false), 'reloaded');
        await page.locator('#messages .bubble').first().waitFor(); // the same conversation
        // A reply that waits in its conversation does not keep the list on the old version.
        await box(page).fill('Belum selesai');
        await page.evaluate(() => { window.__same = true; navigator.serviceWorker.dispatchEvent(new Event('controllerchange')); });
        await page.goBack();
        await until(() => page.evaluate(() => window.__same !== true).catch(() => false), 'reloaded on the list');
        await openRoom(page);
        assert.equal(await box(page).inputValue(), 'Belum selesai');
        await page.goBack();
        await page.locator('.conv').first().waitFor();
        await p.finish();
    },
    'an app that stays on the screen looks for a new version by itself': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        await page.locator('.conv').first().waitFor();
        await page.evaluate(() => {
            window.__looked = 0;
            ServiceWorkerRegistration.prototype.update = async () => { window.__looked += 1; };
        });
        await page.clock.fastForward(5 * 60000 + 1000);
        await until(() => page.evaluate(() => window.__looked === 1), 'looked while nobody left the app');
        await p.finish();
    },
    'keyboard: the reply box stays above it': async browser => {
        const p = await openPhone(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        await openRoom(page);
        await page.evaluate(() => {
            Object.defineProperty(window.visualViewport, 'height', { configurable: true, get: () => 460 });
            window.visualViewport.dispatchEvent(new Event('resize'));
        });
        await until(async () => { const at = await box(page).boundingBox(); return at.y + at.height <= 460; }, 'above the keyboard');
        await shoot(page, '12-keyboard');
        await p.finish();
    },
    'real push: the worker shows it and the open conversation refreshes': async browser => {
        const p = await phoneWithNotifications(browser, { signedInAs: STAFF.A });
        const page = await p.newPage();
        await openRoom(page);
        const client = await p.context.newCDPSession(page);
        const versions = new Promise(resolve => client.on('ServiceWorker.workerRegistrationUpdated', event => { if (event.registrations[0]) resolve(event.registrations[0].registrationId); }));
        await client.send('ServiceWorker.enable');
        const registrationId = await versions;
        await until(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)), 'worker');
        const push = async data => {
            await client.send('ServiceWorker.deliverPushMessage', { origin: new URL(p.base).origin, registrationId, data });
            await pause(500); // Chrome forgets a notification that is counted in the very moment it is shown
        };
        const shown = () => page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map(item => [item.title, item.body, item.tag]));
        await push(JSON.stringify({ type: 'patient_message', slug: 'chat-tuti', title: 'Tuti Contoh', body: 'Pesan baru di Surat Wanita' }));
        await until(async () => (await shown()).length === 1, 'shown');
        assert.deepEqual(await shown(), [['Tuti Contoh', 'Pesan baru di Surat Wanita', 'chat-tuti']]);
        p.world.rooms['chat-erna'].messages.push(p.world.message({ id: 'P1', name: 'Erna Contoh' }, 'Datang lewat push', 0));
        await push(JSON.stringify({ type: 'patient_message', slug: 'chat-erna', title: 'Erna Contoh', body: 'Pesan baru di Surat Wanita' }));
        await until(async () => (await bubbles(page)).includes('Datang lewat push'), 'refreshed without waiting');
        await until(async () => (await shown()).map(item => item[2]).join() === 'chat-tuti', 'the open conversation needs no notification');
        // The refresh was faster than the push: nothing new to load, still no notification for what is on the screen.
        await page.evaluate(() => navigator.serviceWorker.addEventListener('message', () => { window.__told = true; }));
        await push(JSON.stringify({ type: 'patient_message', slug: 'chat-erna', title: 'Erna Contoh', body: 'Pesan baru di Surat Wanita' }));
        await until(() => page.evaluate(() => window.__told), 'shown again');
        await until(async () => (await shown()).map(item => item[2]).join() === 'chat-tuti', 'closed again');
        // More messages of one patient: one notification with their number; opening the conversation takes it away.
        for (const message_id of [901, 902, 903]) await push(JSON.stringify({ type: 'patient_message', slug: 'chat-tuti', message_id, title: 'Tuti Contoh', body: 'Pesan baru di Surat Wanita' }));
        assert.deepEqual(await shown(), [['Tuti Contoh', '4 pesan baru di Surat Wanita', 'chat-tuti']]);
        await page.evaluate(() => window.__tapNotification('chat-tuti'));
        await until(async () => (await shown()).length === 0, 'closed for that patient');
        // The staff chat counts by itself; the tap opens it.
        for (const message_id of [951, 952]) await push(JSON.stringify({ type: 'staff_message', slug: '@staf', message_id, title: 'Chat Staf', body: 'Pesan baru dari Bima Contoh' }));
        assert.deepEqual(await shown(), [['Chat Staf', '2 pesan baru di Chat Staf', '@staf']]);
        assert.match(await page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications())[0].icon), /logo-sw\.png$/);
        await page.evaluate(() => window.__tapNotification('@staf'));
        await until(async () => await page.locator('#room-name').textContent() === 'Chat Staf' && (await shown()).length === 0, 'the staff chat is open');
        await page.evaluate(() => window.__tapNotification('chat-erna'));
        await until(async () => (await bubbles(page)).includes('Datang lewat push'), 'back with the other patient');
        await push(JSON.stringify({ type: 'patient_message', slug: 'chat-tuti', title: 'Tuti Contoh', body: 'Pesan baru di Surat Wanita' }));
        await push(JSON.stringify({ type: 'reminder', title: 'Surat Wanita', body: 'Buka Surat Wanita supaya notifikasi tetap menyala.' }));
        await until(async () => (await shown()).map(item => item[2]).sort().join() === 'chat-tuti,inbox-pengingat', 'the reminder replaces no patient');
        await page.goBack();
        await until(async () => (await shown()).length === 0, 'closed in the list');
        await p.finish();
    },
    'memory with 200 messages': async browser => {
        const world = createWorld();
        world.rooms['chat-erna'].messages = Array.from({ length: 200 }, (_, i) => world.message(i % 2 ? { id: 'P1', name: 'Erna Contoh' } : STAFF.B, `Pesan ${i + 1}: ${'isi pesan yang wajar panjangnya '.repeat(3)}`, 9000 - i));
        const p = await openPhone(browser, { world, signedInAs: STAFF.A });
        const page = await p.newPage();
        const client = await p.context.newCDPSession(page);
        const heap = async () => { await client.send('HeapProfiler.collectGarbage'); return ((await client.send('Runtime.getHeapUsage')).usedSize / 1048576).toFixed(2); };
        await page.locator('.conv').first().waitFor();
        const list = await heap();
        await openRoom(page);
        for (let count = 60; count <= 200 + 20; count += 30) {
            await page.getByRole('button', { name: 'Pesan sebelumnya' }).click();
            await until(async () => (await bubbles(page)).length === Math.min(count, 200), `${count} messages`);
        }
        const full = await heap();
        await page.goBack();
        await page.locator('.conv').first().waitFor();
        assert.equal(await page.locator('#messages .bubble').count(), 0, 'messages stay in memory');
        console.log(`     JS heap after collection: list ${list} MB, 200 messages ${full} MB, back in the list ${await heap()} MB`);
        await p.finish();
    }
};

(async () => {
    if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
    const browser = await chromium.launch(launch);
    const part = /^(\d)\/(\d)$/.exec(ONLY || '');
    const waiting = Object.entries(cases).filter(([name], i) => (part ? i % part[2] === part[1] - 1 : !ONLY || name.includes(ONLY)));
    let failed = 0;
    await Promise.all(Array.from({ length: 4 }, async () => {
        for (let next = waiting.shift(); next; next = waiting.shift()) {
            try { await next[1](browser); console.log('ok  ', next[0]); } catch (error) { failed += 1; console.log('FAIL', next[0], '\n    ', error.message.split('\n').slice(0, 6).join('\n     '), (error.stack.match(/staff-inbox\.cjs:\d+/g) || []).join(' ')); }
        }
    }));
    await browser.close();
    if (failed) { console.log(`${failed} failed`); process.exit(1); }
    console.log('OK');
    process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
