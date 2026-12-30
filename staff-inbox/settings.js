/* Inbox Pasien app: notifications and the settings screen. */
(function () {
    'use strict';
    const Core = window.InboxCore;
    const { $, keep, make, makeButton, toast, ask } = window.InboxUi;
    const BASE = '/inbox-pasien/';
    const WISH = 'inbox:push'; // on | off; missing = not asked yet

    function createSettings({ api, state, show, openSettings }) {
        // ---- Notifications ----
        const pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
        const onIphone = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
        const installed = Boolean(navigator.standalone) || window.matchMedia('(display-mode: standalone)').matches;
        let pushState = 'unset'; // on | off | unset | denied | failed | iphone | unsupported

        // Steps never overlap: a late "register" must not come after the "unsubscribe" of the login screen.
        let pushWork = Promise.resolve();
        function pushStep(work) {
            pushWork = pushWork.then(work).catch(() => 'failed').then(result => {
                if (result) setPushState(result);
            });
            return pushWork;
        }

        function within(ms, promise) {
            return Promise.race([promise, new Promise((_resolve, reject) => { setTimeout(reject, ms, new Error('timeout')); })]);
        }

        // The patient portal has a worker for the whole site. The browser gives that one while ours is not there
        // yet; its subscription and notifications are not ours to touch.
        async function ownWorker() {
            const registration = await navigator.serviceWorker?.getRegistration(BASE);
            return registration && new URL(registration.scope).pathname === BASE ? registration : null;
        }

        async function activeWorker() {
            for (let tries = 0; tries < 40; tries += 1) {
                const registration = await ownWorker();
                if (registration?.active) return registration;
                await new Promise(resolve => { setTimeout(resolve, 250); });
            }
            throw new Error('no worker');
        }

        async function currentSubscription() {
            return await (await ownWorker())?.pushManager.getSubscription();
        }

        function serverKey(text) {
            const base64 = text.replace(/-/g, '+').replace(/_/g, '/');
            return Uint8Array.from(atob(base64), char => char.charCodeAt(0));
        }

        async function subscribe() {
            const registration = await activeWorker();
            const applicationServerKey = serverKey(await api.pushKey());
            return within(20000, registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey }));
        }

        // Brings browser and server in line with the wish. renew: the server says the old subscription has ended.
        function syncPush(renew) {
            return pushStep(async () => {
                if (!pushSupported) return onIphone && !installed ? 'iphone' : 'unsupported';
                const wish = keep.get(WISH);
                let subscription = await currentSubscription();
                const blocked = Notification.permission === 'denied' ? 'denied' : Notification.permission !== 'granted' && 'unset';
                if (wish !== 'on' || blocked) {
                    await subscription?.unsubscribe();
                    return wish === 'off' ? 'off' : blocked || 'unset';
                }
                if (renew && subscription) {
                    await subscription.unsubscribe();
                    subscription = null;
                }
                subscription ||= await subscribe();
                await api.pushOn(subscription.toJSON());
                return 'on';
            });
        }

        // The "no" of somebody else does not count for the person who signs in now.
        function forgetNo() {
            if (keep.get(WISH) === 'off') keep.remove(WISH);
        }

        // On the login screen this phone rings for nobody.
        function dropSubscription() {
            if (pushSupported) pushStep(async () => { await (await currentSubscription())?.unsubscribe(); });
        }

        async function turnOn() {
            // Asked right in the tap; browsers refuse it later.
            const permission = await Notification.requestPermission();
            if (permission === 'granted') keep.set(WISH, 'on');
            else keep.remove(WISH);
            return syncPush(false);
        }

        async function turnOff() {
            keep.set(WISH, 'off');
            await api.pushOff().catch(() => {}); // without a connection the unsubscribe below is enough
            return syncPush(false);
        }

        async function testPush() {
            try {
                const { sent } = await api.pushTest();
                if (sent) return toast('Notifikasi uji dikirim.');
                await syncPush(true);
                return toast(pushState === 'on' ? 'Notifikasi baru saja didaftarkan ulang. Kirim uji sekali lagi.' : 'Notifikasi belum aktif di HP ini.');
            } catch (error) {
                return error.ended || toast(error.message);
            }
        }

        function setPushState(value) {
            pushState = value;
            renderNotice();
            renderPushSettings();
        }

        function renderNotice() {
            const notice = {
                unset: ['Nyalakan notifikasi supaya tahu saat pasien menulis.', 'Nyalakan notifikasi', turnOn],
                denied: ['Notifikasi mati di HP ini.', 'Cara menyalakan', openSettings],
                failed: ['Notifikasi belum aktif di HP ini.', 'Coba lagi', () => syncPush(false)],
                iphone: ['Pasang aplikasi ini supaya bisa menerima notifikasi.', 'Cara memasang', openSettings]
            }[pushState];
            $('notice').hidden = !notice || state.noticeClosed || keep.get(WISH) === 'off';
            if (!notice) return;
            $('notice-text').textContent = notice[0];
            $('notice-action').textContent = notice[1];
            $('notice-action').onclick = notice[2];
        }

        function closeNotice() {
            state.noticeClosed = true;
            if (keep.get(WISH) !== 'on') keep.set(WISH, 'off');
            syncPush(false);
        }

        async function closeNotifications(slug) {
            try {
                const registration = await ownWorker();
                for (const notification of await registration.getNotifications(slug ? { tag: slug } : {})) notification.close();
            } catch { /* no worker */ }
        }

        // ---- Settings ----
        function showSettings() {
            show('settings');
            $('account').textContent = `Masuk sebagai ${state.user.name}.`;
            renderPushSettings();
            loadDevices();
        }

        function renderPushSettings() {
            $('push-text').textContent = {
                on: 'Notifikasi menyala di HP ini.',
                off: 'Notifikasi mati.',
                unset: 'Notifikasi belum dinyalakan di HP ini.',
                denied: 'Notifikasi mati di HP ini. Izinkan notifikasi untuk Inbox Pasien di pengaturan HP, lalu buka lagi halaman ini.',
                failed: 'Notifikasi belum aktif di HP ini. Periksa koneksi, lalu coba lagi.',
                iphone: 'Di iPhone, notifikasi hanya jalan setelah aplikasi dipasang (iOS 16.4 atau lebih baru):',
                unsupported: 'Browser di HP ini tidak mendukung notifikasi.'
            }[pushState];
            $('iphone-steps').hidden = pushState !== 'iphone';
            $('push-toggle').hidden = ['denied', 'iphone', 'unsupported'].includes(pushState);
            $('push-toggle').textContent = pushState === 'on' ? 'Matikan notifikasi' : 'Nyalakan notifikasi';
            $('push-test').hidden = pushState !== 'on';
        }

        // A tap, and no second one until the first is done.
        const once = work => async event => {
            const button = event.currentTarget;
            button.disabled = true;
            try { await work(); } finally { button.disabled = false; }
        };

        async function loadDevices() {
            try {
                const devices = await api.devices();
                const now = Date.now();
                $('devices').replaceChildren(...devices.map(device => make('div', 'device', '',
                    make('div', '', '',
                        make('p', '', device.label + (device.current ? ' (HP ini)' : '')),
                        make('p', 'note', `Terakhir dipakai: ${Core.dayLabel(device.last_used_at, now)} ${Core.clock(device.last_used_at)}`)),
                    !device.current && makeButton('small', 'Keluarkan', () => removeDevice(device)))));
            } catch (error) {
                if (!error.ended) $('devices').replaceChildren(make('p', 'note', error.message), makeButton('small', 'Coba lagi', loadDevices));
            }
        }

        async function removeDevice(device) {
            if (!await ask(`Keluarkan ${device.label} dari Inbox Pasien?`, 'Keluarkan')) return;
            try {
                await api.removeDevice(device.id);
            } catch (error) {
                if (error.ended) return;
                toast(error.message);
            }
            loadDevices();
        }

        $('notice-close').addEventListener('click', closeNotice);
        $('push-toggle').addEventListener('click', once(() => (pushState === 'on' ? turnOff() : turnOn())));
        $('push-test').addEventListener('click', once(testPush));

        return { showSettings, renderNotice, syncPush, dropSubscription, closeNotifications, ownWorker, pushStatus: () => pushState, forgetNo };
    }

    window.InboxSettings = { createSettings };
})();
