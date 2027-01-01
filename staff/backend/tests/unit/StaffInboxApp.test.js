// Files of the Surat Wanita app: weight, rules that protect patient data, and the service worker.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '../../../../staff-inbox');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const scripts = fs.readdirSync(root).filter(name => name.endsWith('.js'));
const texts = fs.readdirSync(root).filter(name => /\.(html|css|js|json)$/.test(name));
const VERSION = read('sw.js').match(/const VERSION = '([^']+)'/)[1];
const conf = fs.readFileSync(path.resolve(root, '../deployment/nginx/staff-inbox-location.conf'), 'utf8');

function pngSize(name) {
    const file = fs.readFileSync(path.join(root, name));
    expect(file.toString('latin1', 1, 4)).toBe('PNG');
    return [file.readUInt32BE(16), file.readUInt32BE(20)];
}

describe('app files', () => {
    test('weigh at most 100 KB without icons', () => {
        const total = texts.reduce((sum, name) => sum + fs.statSync(path.join(root, name)).size, 0);
        expect(total).toBeLessThanOrEqual(102400);
    });

    test.each(texts)('%s loads nothing from elsewhere and uses no vh', name => {
        expect(read(name)).not.toMatch(/https?:\/\//);
        expect(read(name)).not.toMatch(/\d(?:[dsl]?vh)\b/);
    });

    test('server text is never read as HTML', () => {
        for (const name of scripts) expect(read(name)).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/);
    });

    test('the page works under a policy without inline code', () => {
        expect(read('index.html')).not.toMatch(/<style|\sstyle=|\son[a-z]+=|<script(?![^>]*\ssrc=)/i);
        expect(conf).toMatch(/Content-Security-Policy "default-src 'none';/);
        expect(conf.match(/Content-Security-Policy "([^"]*)"/)[1]).not.toMatch(/unsafe-|https?:|\*/);
        expect(conf).toContain("frame-ancestors 'none'");
    });

    // Its own add_header lines switch off those of the server block, so this one is repeated.
    test('the app is served with HTTPS only', () => {
        const block = conf.slice(conf.indexOf('location ^~ /inbox-pasien/ {'));
        expect(block).toContain('add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;');
    });

    test('www leads to the main address, so a phone never holds two apps', () => {
        expect(conf).toContain('if ($host != dokterdibya.com) { return 301 https://dokterdibya.com$request_uri; }');
    });

    // A file that nginx still remembers from before a deploy would be kept under the new version.
    test('an update is never served half old', () => {
        expect(conf.slice(conf.indexOf('location ^~ /inbox-pasien/ {'))).toMatch(/^    open_file_cache off;$/m);
    });

    // Rule of the owner: an update or a changed setting arrives by itself.
    test('nobody is told to close, reopen or refresh the app', () => {
        const guide = fs.readFileSync(path.resolve(root, '../docs/operations/inbox-pasien/panduan-staf.md'), 'utf8');
        const said = [...texts.map(read).map(text => text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')), guide].join('\n');
        expect(said).not.toMatch(/buka (lagi|kembali|ulang)|tutup (dulu )?(aplikasi|inbox)|muat ulang|segarkan|hard refresh/i);
    });

    test('the password is never in a storage call', () => {
        for (const name of scripts) {
            for (const line of read(name).split('\n')) {
                if (/setItem|localStorage|sessionStorage|indexedDB|caches|cache\.|keep\.|drafts|outbox/i.test(line)) expect(line).not.toMatch(/password/i);
            }
        }
    });

    test('a broken script can never put the password in the address', () => {
        expect(read('index.html')).toMatch(/<form[^>]+method="post"/);
    });

    test('one version for the page and the service worker', () => {
        const tags = [...read('index.html').matchAll(/(?:src|href)="([\w.-]+)(\?v=([^"]*))?"/g)];
        expect(tags.map(tag => tag[1])).toEqual(expect.arrayContaining(['app.css', 'manifest.json', ...scripts.filter(name => name !== 'sw.js')]));
        for (const tag of tags) expect([tag[1], tag[3]]).toEqual([tag[1], VERSION]);
    });

    test('manifest and icons', () => {
        const manifest = JSON.parse(read('manifest.json'));
        expect(manifest).toMatchObject({ id: '/inbox-pasien/', scope: '/inbox-pasien/', start_url: '/inbox-pasien/', display: 'standalone', name: 'Surat Wanita' });
        for (const icon of manifest.icons) expect(pngSize(icon.src).join('x')).toBe(icon.sizes);
        expect(manifest.icons.map(icon => icon.purpose || 'any').sort()).toEqual(['any', 'any', 'maskable']);
        expect(pngSize('icon-180.png')).toEqual([180, 180]);
    });
});

describe('service worker', () => {
    const origin = 'https://dokterdibya.test';

    function start({ clients = [], fetch = jest.fn(), openFails = false } = {}) {
        const handlers = {};
        const stored = new Map();
        const cache = {
            addAll: jest.fn(async list => { for (const item of list) stored.set(new URL(item.url || item, origin).href, `cached ${item.url || item}`); }),
            match: jest.fn(async key => stored.get(new URL(key.url || key, origin).href))
        };
        const deleted = [];
        const registration = {
            showNotification: jest.fn(async () => {}),
            pushManager: { subscribe: jest.fn(async () => ({ toJSON: () => ({ endpoint: 'new' }) })) }
        };
        const self = {
            location: new URL('/inbox-pasien/sw.js', origin),
            registration,
            skipWaiting: jest.fn(async () => {}),
            clients: {
                claim: jest.fn(async () => {}),
                matchAll: jest.fn(async () => clients),
                openWindow: jest.fn(async () => { if (openFails) throw new Error('no window'); })
            },
            addEventListener: (type, handler) => { handlers[type] = handler; }
        };
        const caches = {
            open: jest.fn(async () => cache),
            keys: jest.fn(async () => ['inbox-pasien-old', `inbox-pasien-${VERSION}`, 'staff-panel-v1']),
            delete: jest.fn(async name => { deleted.push(name); })
        };
        class Request { constructor(url, options) { this.url = url; Object.assign(this, options); } }
        vm.runInNewContext(read('sw.js'), { self, caches, fetch, URL, Request, setTimeout, clearTimeout, Promise, console });
        const fire = async (type, event = {}) => {
            const waits = [];
            let answer;
            handlers[type]({ waitUntil: work => waits.push(work), respondWith: work => { answer = work; }, ...event });
            await Promise.all(waits);
            return answer;
        };
        return { fire, self, registration, cache, caches, deleted, fetch };
    }
    const client = (url = `${origin}/inbox-pasien/`) => ({ url, focus: jest.fn(async function focus() { return this; }), postMessage: jest.fn() });
    const push = payload => ({ data: { json: () => (typeof payload === 'string' ? JSON.parse(payload) : payload) } });

    test('keeps the shell of its own version and touches no cache of the panel', async () => {
        const sw = start();
        await sw.fire('install');
        const files = sw.cache.addAll.mock.calls[0][0].map(item => item.url || item);
        expect(files).toEqual(expect.arrayContaining(['/inbox-pasien/', `/inbox-pasien/app.js?v=${VERSION}`, `/inbox-pasien/app.css?v=${VERSION}`]));
        expect(files.join()).not.toMatch(/\/api\//);
        for (const name of scripts.filter(file => file !== 'sw.js')) expect(files).toContain(`/inbox-pasien/${name}?v=${VERSION}`);
        await sw.fire('activate');
        expect(sw.deleted).toEqual(['inbox-pasien-old']);
    });

    test.each([
        ['GET', '/api/community-chat/inbox'], ['POST', '/api/staff-inbox/session'], ['GET', '/staff/public/index-adminlte.html'], ['POST', '/inbox-pasien/']
    ])('leaves %s %s alone', async (method, address) => {
        const sw = start();
        expect(await sw.fire('fetch', { request: { method, url: origin + address, mode: 'cors' } })).toBeUndefined();
        expect(sw.fetch).not.toHaveBeenCalled();
    });

    test('network first; the kept page when there is no connection or the server is broken', async () => {
        const fresh = { ok: true };
        const online = start({ fetch: jest.fn(async () => fresh) });
        await online.fire('install');
        const page = { method: 'GET', url: `${origin}/inbox-pasien/?p=room-1`, mode: 'navigate' };
        expect(await online.fire('fetch', { request: page })).toBe(fresh);
        for (const fetch of [jest.fn(async () => { throw new TypeError('offline'); }), jest.fn(async () => ({ ok: false, status: 502 }))]) {
            const sw = start({ fetch });
            await sw.fire('install');
            expect(await sw.fire('fetch', { request: page })).toBe('cached /inbox-pasien/');
        }
    });

    test('a network that does not answer: the kept page after 4 seconds', async () => {
        jest.useFakeTimers();
        try {
            const sw = start({ fetch: jest.fn(() => new Promise(() => {})) });
            await sw.fire('install');
            const got = jest.fn();
            sw.fire('fetch', { request: { method: 'GET', url: `${origin}/inbox-pasien/`, mode: 'navigate' } }).then(got);
            await jest.advanceTimersByTimeAsync(3900);
            expect(got).not.toHaveBeenCalled();
            await jest.advanceTimersByTimeAsync(200);
            expect(got).toHaveBeenCalledWith('cached /inbox-pasien/');
        } finally {
            jest.useRealTimers();
        }
    });

    test('one notification per patient that says how many messages; the same message twice counts once', async () => {
        const sw = start();
        const standing = new Map();
        sw.registration.showNotification.mockImplementation(async (_title, options) => { standing.set(options.tag, options); });
        sw.registration.getNotifications = jest.fn(async ({ tag } = {}) => [...standing.values()].filter(item => !tag || item.tag === tag));
        const setAppBadge = jest.fn(async () => {});
        sw.self.navigator = { setAppBadge };
        const send = (slug, message_id) => sw.fire('push', push({ type: 'patient_message', slug, message_id, title: 'Ibu Contoh', body: 'Pesan baru di Surat Wanita' }));
        await Promise.all([send('room-1', 11), send('room-1', 12), send('room-1', 12), send('room-1', 13), send('room-2', 14)]);
        expect([...standing.values()].map(({ tag, body }) => [tag, body])).toEqual([
            ['room-1', '3 pesan baru di Surat Wanita'], ['room-2', 'Pesan baru di Surat Wanita']
        ]);
        expect(setAppBadge).toHaveBeenLastCalledWith(4);
        // Taken away: the next one starts again.
        standing.clear();
        await sw.fire('notificationclose', {});
        expect(setAppBadge).toHaveBeenLastCalledWith(0);
        await send('room-1', 15);
        expect(standing.get('room-1').body).toBe('Pesan baru di Surat Wanita');
    });

    test('a patient message: one notification per conversation that rings again, then the open app is told', async () => {
        const open = client();
        const sw = start({ clients: [open] });
        await sw.fire('push', push({ type: 'patient_message', slug: 'room-1', title: 'Ibu Contoh', body: 'Pesan baru di Surat Wanita' }));
        const [title, options] = sw.registration.showNotification.mock.calls[0];
        expect(title).toBe('Ibu Contoh');
        expect(options).toMatchObject({ body: 'Pesan baru di Surat Wanita', tag: 'room-1', renotify: true, data: { slug: 'room-1' } });
        expect(open.postMessage).toHaveBeenCalledWith({ type: 'refresh', slug: 'room-1' });
    });

    test('the reminder has a tag of its own and is no message for the open app', async () => {
        const open = client();
        const sw = start({ clients: [open] });
        await sw.fire('push', push('{broken')); // may be a patient message
        open.postMessage.mockClear();
        await sw.fire('push', push({ type: 'reminder', title: 'Surat Wanita', body: 'Buka Surat Wanita supaya notifikasi tetap menyala.' }));
        const [unknown, reminder] = sw.registration.showNotification.mock.calls.map(([, options]) => options);
        expect(reminder).toMatchObject({ body: 'Buka Surat Wanita supaya notifikasi tetap menyala.', tag: 'inbox-pengingat', data: { slug: '' } });
        expect(reminder.tag).not.toBe(unknown.tag);
        expect(open.postMessage).not.toHaveBeenCalled();
    });

    test('the test notification', async () => {
        const sw = start();
        await sw.fire('push', push({ type: 'test', title: 'Surat Wanita', body: 'Notifikasi berfungsi.' }));
        expect(sw.registration.showNotification).toHaveBeenCalledWith('Surat Wanita', expect.objectContaining({ body: 'Notifikasi berfungsi.' }));
        expect(sw.registration.showNotification.mock.calls[0][1].tag).toBeTruthy();
    });

    test.each([['no data', {}], ['no JSON', push('{broken')], ['null', push('null')], ['wrong types', push({ title: 5, slug: {}, body: [] })]])('an unreadable push (%s) still says something', async (_name, event) => {
        const sw = start();
        await sw.fire('push', event);
        expect(sw.registration.showNotification).toHaveBeenCalledWith('Surat Wanita', expect.objectContaining({ body: 'Pesan baru di Surat Wanita' }));
    });

    const tap = slug => ({ notification: { data: { slug }, close: jest.fn() } });

    test('a tap goes to the open app', async () => {
        const other = client(`${origin}/staff/public/index-adminlte.html`);
        const open = client();
        const sw = start({ clients: [other, open] });
        const event = tap('room-1');
        await sw.fire('notificationclick', event);
        expect(event.notification.close).toHaveBeenCalled();
        expect(open.focus).toHaveBeenCalled();
        expect(open.postMessage).toHaveBeenCalledWith({ type: 'open', slug: 'room-1' });
        expect(other.focus).not.toHaveBeenCalled();
        expect(sw.self.clients.openWindow).not.toHaveBeenCalled();
    });

    test('a tap opens the app when it is closed or cannot be brought to the front', async () => {
        const stuck = client();
        stuck.focus = jest.fn(async () => { throw new Error('not allowed'); });
        for (const clients of [[], [stuck]]) {
            const sw = start({ clients });
            await sw.fire('notificationclick', tap('room 1'));
            expect(sw.self.clients.openWindow).toHaveBeenCalledWith('/inbox-pasien/?p=room%201');
        }
        const sw = start();
        await sw.fire('notificationclick', { notification: { data: null, close: jest.fn() } });
        expect(sw.self.clients.openWindow).toHaveBeenCalledWith('/inbox-pasien/');
    });

    test('a subscription renewed by the browser is handed to the server; a failure is harmless', async () => {
        const sw = start({ fetch: jest.fn(async () => ({ ok: true })) });
        await sw.fire('pushsubscriptionchange', { oldSubscription: { options: { userVisibleOnly: true } } });
        expect(sw.fetch).toHaveBeenCalledWith('/api/staff-inbox/push', expect.objectContaining({
            method: 'PUT', body: JSON.stringify({ subscription: { endpoint: 'new' } }), headers: expect.objectContaining({ 'X-Staff-Inbox': '1' })
        }));
        const broken = start({ fetch: jest.fn(async () => { throw new TypeError('offline'); }) });
        await broken.fire('pushsubscriptionchange', {});
    });
});
