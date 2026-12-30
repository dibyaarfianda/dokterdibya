/* Inbox Pasien app: notifications and the settings screen. */
(function () {
    'use strict';
    const Core = window.InboxCore;
    const { $, keep, make, makeButton, toast, ask } = window.InboxUi;
    const BASE = '/inbox-pasien/';
    const WISH = 'inbox:push'; // on | off; missing = not asked yet
    const LATER = 'inbox:notice'; // the line above the list stays away until this time
    const LATER_MS = 7 * 24 * 60 * 60 * 1000;
    const ASK_MS = 8000; // some phones hold the question back and never answer
    const NOT_SUPPORTED_YET = 'Browser ini belum didukung untuk notifikasi. Pakai Chrome.';

    function createSettings({ api, state, show, openSettings }) {
        // ---- Notifications ----
        const pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
        const onIphone = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
        const installed = Boolean(navigator.standalone) || window.matchMedia('(display-mode: standalone)').matches;
        let pushState = 'unset'; // on | off | unset | busy | install | blocked | denied | failed | refused | iphone | unsupported
        let offline = false, reason = ''; // why it failed
        let permission; // as it was at the last sync
        // Refused without a question. Android 13+: Chrome does that for every page of an address that has an installed
        // app (the staff panel), unless the page belongs to an installed app itself. So this one has to be installed.
        let held = false;
        let installPrompt = null; // Chrome's own install question, kept for the button

        // Steps never overlap: a late "register" must not come after the "unsubscribe" of the login screen.
        let pushWork = Promise.resolve();
        function pushStep(work) {
            pushWork = pushWork.then(work).catch(error => {
                offline = error?.status === 0;
                reason = error?.code || error?.name || '';
                return error?.code === 'PUSH_INVALID' ? 'refused' : 'failed'; // refused: the server does not know this push service
            }).then(result => {
                if (result) setPushState(result);
            });
            return pushWork;
        }

        function within(ms, promise) {
            return Promise.race([promise, new Promise((_resolve, reject) => { setTimeout(reject, ms, Object.assign(new Error('timeout'), { status: 0 })); })]);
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
                ({ permission } = Notification);
                const blocked = permission === 'denied' ? 'denied' : permission !== 'granted' && 'unset';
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
                keep.remove(LATER); // a later problem is told again
                return 'on';
            });
        }

        // Changed in the settings of the phone while the app stayed open.
        function checkPermission() {
            if (permission && permission !== Notification.permission) syncPush(false);
            else if (held && ['blocked', 'install'].includes(pushState)) turnOn(); // installed or switched on: nobody has to tap again
        }

        // The "no" of somebody else does not count for the person who signs in now.
        function forgetNo() {
            if (keep.get(WISH) === 'off') keep.remove(WISH);
            keep.remove(LATER);
        }

        // On the login screen this phone rings for nobody.
        function dropSubscription() {
            if (pushSupported) pushStep(async () => { await (await currentSubscription())?.unsubscribe(); });
        }

        async function turnOn() {
            // Asked right in the tap; browsers refuse it later.
            const question = Notification.requestPermission();
            // Without an answer the wish stays, so that allowing it in the settings of the phone is enough.
            keep.set(WISH, 'on');
            setPushState('busy');
            const answer = await Promise.race([question, new Promise(resolve => { setTimeout(resolve, ASK_MS, 'silent'); })]);
            held = answer === 'denied' && Notification.permission === 'default';
            if (held && !installed) setPushState('install');
            else if (held || answer === 'silent' || answer === 'default') {
                setPushState('blocked');
                if (answer === 'silent') question.then(late => late !== 'default' && syncPush(false), () => {});
            } else await syncPush(false);
            if (pushState === 'blocked') tell(held ? 'held' : answer);
        }

        async function install() {
            const prompt = installPrompt;
            if (!prompt) return openSettings(); // the steps are there
            installPrompt = null; // works once
            prompt.prompt();
            const { outcome } = await prompt.userChoice;
            if (outcome === 'accepted') toast('Inbox Pasien sedang dipasang.');
            return renderPushSettings();
        }

        function tryAgain() {
            setPushState('busy');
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

        // The server learns why this phone does not ring, also when nobody taps anything. Once per state.
        let told = '';
        function tell(step) {
            if (step === told) return;
            told = step;
            api.pushProblem({ step, reason, installed }).catch(() => {});
        }

        function setPushState(value) {
            pushState = value;
            if (value === 'busy' || value === 'on') told = reason = '';
            else if (value !== 'blocked' && state.user) tell(value);
            renderNotice();
            renderPushSettings();
        }

        function renderNotice() {
            const notice = {
                unset: ['Nyalakan notifikasi supaya tahu saat pasien menulis.', 'Nyalakan notifikasi', turnOn],
                busy: ['Sedang menyalakan notifikasi…'],
                install: ['Pasang aplikasi ini supaya bisa menerima notifikasi.', 'Pasang', install],
                blocked: ['HP ini belum memberi izin notifikasi.', 'Cara menyalakan', openSettings],
                denied: ['Notifikasi mati di HP ini.', 'Cara menyalakan', openSettings],
                failed: ['Notifikasi belum aktif di HP ini.', 'Coba lagi', tryAgain],
                refused: [NOT_SUPPORTED_YET, 'Pengaturan', openSettings],
                iphone: ['Pasang aplikasi ini supaya bisa menerima notifikasi.', 'Cara memasang', openSettings]
            }[pushState];
            $('notice').hidden = !notice || Number(keep.get(LATER)) > Date.now() || keep.get(WISH) === 'off';
            if (!notice) return;
            $('notice-text').textContent = notice[0];
            $('notice-action').hidden = !notice[1];
            $('notice-action').textContent = notice[1] || '';
            $('notice-action').onclick = notice[2];
        }

        // Only this line: switching off is done in the settings.
        function closeNotice() {
            keep.set(LATER, String(Date.now() + LATER_MS));
            renderNotice();
        }

        async function closeNotifications(slug) {
            try {
                const registration = await ownWorker();
                const all = await registration.getNotifications();
                let left = 0;
                for (const notification of all) {
                    if (!slug || notification.data?.slug === slug) notification.close();
                    else left += notification.data?.count || 1;
                }
                await navigator.setAppBadge?.(left);
            } catch { /* no worker */ }
        }

        // ---- Settings ----
        function showSettings() {
            show('settings');
            $('account').textContent = `Masuk sebagai ${state.user.name}.`;
            renderPushSettings();
            checkPermission();
            loadDevices();
        }

        function renderPushSettings() {
            $('push-text').textContent = {
                on: 'Notifikasi menyala di HP ini.',
                off: 'Notifikasi mati.',
                unset: 'Notifikasi belum dinyalakan di HP ini.',
                busy: 'Sedang menyalakan notifikasi…',
                install: installPrompt ? 'Pasang Inbox Pasien supaya bisa menerima notifikasi.' : 'Pasang Inbox Pasien supaya bisa menerima notifikasi:',
                blocked: 'HP ini belum memberi izin notifikasi. Kalau muncul pertanyaan, pilih Izinkan. Kalau tidak muncul:',
                denied: 'Notifikasi mati di HP ini. Caranya:',
                failed: `Notifikasi belum aktif di HP ini. ${offline ? 'Periksa koneksi, lalu coba lagi.' : 'Coba lagi.'}`,
                refused: NOT_SUPPORTED_YET,
                iphone: 'Di iPhone, notifikasi hanya jalan setelah aplikasi dipasang (iOS 16.4 atau lebih baru):',
                unsupported: 'Browser di HP ini tidak mendukung notifikasi.'
            }[pushState];
            $('iphone-steps').hidden = pushState !== 'iphone';
            $('install-steps').hidden = pushState !== 'install' || Boolean(installPrompt);
            $('android-steps').hidden = onIphone || !['blocked', 'denied'].includes(pushState);
            $('push-toggle').hidden = (pushState === 'install' && !installPrompt) || ['busy', 'denied', 'refused', 'iphone', 'unsupported'].includes(pushState);
            $('push-toggle').textContent = { on: 'Matikan notifikasi', install: 'Pasang' }[pushState] || 'Nyalakan notifikasi';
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
        $('push-toggle').addEventListener('click', once(() => ({ on: turnOff, install }[pushState] || turnOn)()));
        $('push-test').addEventListener('click', once(testPush));
        window.addEventListener('beforeinstallprompt', event => {
            event.preventDefault();
            installPrompt = event;
            renderPushSettings();
        });
        window.addEventListener('appinstalled', () => { if (held) turnOn(); });
        // Allowed in the settings of the phone while this screen is open.
        navigator.permissions?.query({ name: 'notifications' }).then(status => { status.onchange = checkPermission; }).catch(() => {});

        return { showSettings, renderNotice, syncPush, dropSubscription, closeNotifications, ownWorker, pushStatus: () => pushState, checkPermission, forgetNo };
    }

    window.InboxSettings = { createSettings };
})();
