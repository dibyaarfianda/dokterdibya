/* Surat Wanita app: opens without a connection and shows notifications.
   VERSION must change with every release, here and in index.html (StaffInboxApp.test.js). */
'use strict';
const VERSION = '20270101surat1';
const SCOPE = '/inbox-pasien/';
const PREFIX = 'inbox-pasien-';
const CACHE = PREFIX + VERSION;
const SHELL = [SCOPE, `${SCOPE}logo-sw.png`, ...['app.css', 'core.js', 'api.js', 'ui.js', 'room.js', 'settings.js', 'app.js', 'manifest.json'].map(name => `${SCOPE}${name}?v=${VERSION}`)];
const SLOW_MS = 4000;
const TEAM = '@staf'; // as in core.js
const DEFAULT_TITLE = 'Surat Wanita';
const DEFAULT_BODY = 'Pesan baru di Surat Wanita';

self.addEventListener('install', event => {
    event.waitUntil(caches.open(CACHE)
        .then(cache => cache.addAll(SHELL.map(url => new Request(url, { cache: 'reload' }))))
        .then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
    event.waitUntil(caches.keys()
        .then(names => Promise.all(names.filter(name => name.startsWith(PREFIX) && name !== CACHE).map(name => caches.delete(name))))
        .then(() => self.clients.claim()));
});

// Only the files of the app. Answers of the server (/api/) hold patient data and never come here.
self.addEventListener('fetch', event => {
    const { request } = event;
    const url = new URL(request.url);
    if (request.method !== 'GET' || url.origin !== self.location.origin || !url.pathname.startsWith(SCOPE)) return;
    event.respondWith(networkFirst(request));
});

async function networkFirst(request) {
    const cache = await caches.open(CACHE);
    const kept = await cache.match(request.mode === 'navigate' ? SCOPE : request);
    if (!kept) return fetch(request);
    let timer;
    const slow = new Promise(resolve => { timer = setTimeout(resolve, SLOW_MS, kept); });
    const network = fetch(request).then(response => (response.ok ? response : kept), () => kept);
    return Promise.race([network, slow]).finally(() => clearTimeout(timer));
}

const text = (value, fallback) => (typeof value === 'string' && value ? value : fallback);

function readPush(data) {
    try {
        return data.json() || {};
    } catch {
        return {};
    }
}

const appWindows = async () => (await self.clients.matchAll({ type: 'window', includeUncontrolled: true }))
    .filter(client => new URL(client.url).pathname.startsWith(SCOPE));

// One after the other: Chrome forgets a notification that is being shown while another one is counted.
let showing = Promise.resolve();
self.addEventListener('push', event => {
    const shown = showing.then(() => showPush(readPush(event.data)));
    showing = shown.catch(() => {});
    event.waitUntil(shown);
});

// The number on the icon = the messages behind the standing notifications. iPhone and computers; Android has no such thing.
async function countOnIcon() {
    if (!self.navigator?.setAppBadge) return;
    try {
        const standing = await self.registration.getNotifications();
        await self.navigator.setAppBadge(standing.reduce((sum, { data }) => sum + (data?.count || 1), 0));
    } catch { /* not installed */ }
}

// Messages of this conversation since the notification was last taken away; one that is delivered twice counts once.
async function countMessages(slug, id) {
    if (!slug) return 1;
    try {
        const [standing] = await self.registration.getNotifications({ tag: slug });
        if (!standing) return 1;
        const { count = 1, last } = standing.data || {};
        return id && id === last ? count : count + 1;
    } catch {
        return 1;
    }
}

async function showPush(payload) {
    const slug = text(payload.slug, '');
    const reminder = payload.type === 'reminder'; // about this phone, not about a patient
    const count = await countMessages(slug, payload.message_id);
    await self.registration.showNotification(text(payload.title, DEFAULT_TITLE), {
        body: count > 1 ? `${count} pesan baru di ${slug === TEAM ? 'Chat Staf' : 'Surat Wanita'}` : text(payload.body, DEFAULT_BODY),
        tag: reminder ? 'inbox-pengingat' : slug || 'inbox-pasien',
        renotify: true,
        icon: `${SCOPE}${slug === TEAM ? 'logo-sw.png' : 'icon-192.png'}`,
        data: { slug, count, last: payload.message_id }
    });
    await countOnIcon();
    if (reminder) return;
    for (const client of await appWindows()) client.postMessage({ type: 'refresh', slug });
}

self.addEventListener('notificationclick', event => {
    event.notification.close();
    event.waitUntil(Promise.all([openApp(text(event.notification.data?.slug, '')), countOnIcon()]));
});

self.addEventListener('notificationclose', event => event.waitUntil(countOnIcon()));

async function openApp(slug) {
    const [client] = await appWindows();
    try {
        if (client) {
            client.postMessage({ type: 'open', slug }); // before the app is in front, or its list counts as looked at
            await client.focus();
            return;
        }
    } catch { /* cannot be brought to the front: open a new one */ }
    await self.clients.openWindow(slug ? `${SCOPE}?p=${encodeURIComponent(slug)}` : SCOPE);
}

// The browser replaced the subscription. When this fails, the app registers again at its next start.
self.addEventListener('pushsubscriptionchange', event => event.waitUntil(renew(event).catch(() => {})));

async function renew(event) {
    const subscription = event.newSubscription || await self.registration.pushManager.subscribe(event.oldSubscription.options);
    await fetch('/api/staff-inbox/push', {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-Staff-Inbox': '1' },
        body: JSON.stringify({ subscription: subscription.toJSON() })
    });
}
