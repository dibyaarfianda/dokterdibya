/* Surat Wanita app: session, navigation, list and refreshing. core.js = logic without a screen, api.js = requests,
   ui.js = helpers, room.js = conversation, settings.js = notifications and settings.
   Everything that comes from the server is put on the screen as text. */
(function () {
    'use strict';
    const Core = window.InboxCore;
    const { $, storage, keep, make, makeButton, avatar, patientPhoto, toast, ask, closeAsk, asking, hideZoom, closeZoom, connection } = window.InboxUi;
    const BASE = '/inbox-pasien/';
    const ROOM_MS = 10000;
    const LIST_MS = 30000;
    const VERSION_MS = 5 * 60 * 1000;
    const OWNER = 'inbox:owner';
    const EMAIL = 'inbox:email';
    const SESSION_ENDED = 'Sesi di HP ini sudah berakhir. Silakan masuk lagi.';
    const NOT_OPEN = 'Aplikasi ini belum dibuka.';

    const reply = $('reply');

    const outbox = Core.createOutbox(storage);
    const drafts = Core.createDrafts(storage);

    const state = {
        user: null, canWrite: false, view: 'wait', starting: false,
        conversations: null, team: null, listError: null, search: '', filter: 'all', drawnList: '',
        room: null, atBottom: true, sending: 0,
        wanted: null, // conversation of a tapped notification that still has to open
        newVersion: false
    };

    function show(view) {
        state.view = view;
        for (const node of document.querySelectorAll('.view')) node.hidden = node.id !== `view-${view}`;
    }

    // ---- Who is signed in ----
    const api = window.InboxApi.createApi({ onSession: adopt, onEnded: sessionEnded });
    const settings = window.InboxSettings.createSettings({ api, state, show, openSettings: () => go({ view: 'settings' }) });
    const { syncPush, renderNotice, closeNotifications } = settings;
    const { showRoom, leaveRoom, renderHead, loadNewest, poll, syncComposer, stopSending } = window.InboxRoom.createRoom({
        api, state, outbox, drafts, show, back, loadList, maybeReload, closeNotifications
    });

    async function start() {
        if (state.starting) return;
        state.starting = true;
        wait('Memuat…', false);
        try {
            await api.start();
        } catch (error) {
            if (!error.ended) wait(error.message, true);
        } finally {
            state.starting = false;
        }
    }

    function wait(text, retry) {
        $('wait-text').textContent = text;
        $('wait-retry').hidden = !retry;
        show('wait');
    }

    let holder = null; // whose text this window holds

    // Every session passes here before anything is shown or sent: the text on the phone belongs to one person.
    function adopt(session, changed) {
        const id = String(session.user.id);
        const known = keep.get(OWNER) === id; // also when they signed in from another window
        const other = holder !== null && holder !== id;
        holder = id;
        if (!known) {
            clearUnsent();
            keep.remove(EMAIL);
            settings.forgetNo();
            keep.set(OWNER, id);
        } else if (other) {
            drafts.forgetOwn();
            outbox.forgetOwn();
            stopSending();
            reply.value = '';
        }
        if (!known || other) history.replaceState(null, '', BASE);
        const arrives = !state.user || changed;
        state.user = session.user;
        state.canWrite = session.can_write;
        const ended = !session.device.push_enabled; // the push service gave this phone's subscription up
        if (!arrives) {
            syncComposer();
            return ended && settings.pushStatus() === 'on' && syncPush(true);
        }
        leaveRoom();
        state.conversations = state.team = null;
        enter();
        return syncPush(ended);
    }

    function clearUnsent() {
        drafts.clear();
        outbox.clear();
        stopSending();
        reply.value = '';
    }

    function enter() {
        const slug = state.wanted;
        state.wanted = null;
        if (slug) openRoom(slug);
        else route();
        if (state.view !== 'list') loadList();
        startTimers();
    }

    function sessionEnded(error) {
        const wasIn = Boolean(state.user);
        signOutScreen();
        if (error.status === 404) return wait(NOT_OPEN, true);
        // Without a session at the start there is nothing to explain, except a lost permission.
        const lost = error.status === 403;
        return showLogin(lost ? error.message : wasIn || keep.get(OWNER) ? SESSION_ENDED : '');
    }

    function signOutScreen() {
        stopTimers();
        hideZoom();
        closeAsk(false);
        stopSending();
        state.user = null;
        state.conversations = state.team = null;
        leaveRoom();
        state.search = $('search').value = '';
        $('list').replaceChildren();
        $('devices').replaceChildren();
        state.drawnList = '';
        connection(null);
    }

    function showLogin(message) {
        $('email').value = keep.get(EMAIL) || '';
        hidePassword(true);
        $('password').value = '';
        loginError(message);
        show('login');
        settings.dropSubscription();
        maybeReload();
    }

    function hidePassword(hide) {
        $('password').type = hide ? 'password' : 'text';
        $('password-show').textContent = hide ? 'Lihat' : 'Sembunyikan';
    }

    function loginError(message) {
        $('login-error').textContent = message;
        $('login-error').hidden = !message;
    }

    async function phoneLabel() {
        try {
            const { model } = await navigator.userAgentData.getHighEntropyValues(['model']);
            if (model) return model;
        } catch { /* only Chrome tells the model */ }
        return /iPhone|iPad|Android|Windows|Macintosh/.exec(navigator.userAgent)?.[0] || 'HP';
    }

    async function login(event) {
        event.preventDefault();
        const form = event.currentTarget;
        const remember = $('remember').checked;
        const email = $('email').value.trim();
        $('login-button').disabled = true;
        loginError('');
        try {
            const session = await api.login({ email, password: $('password').value, remember, label: await phoneLabel() });
            if (remember) offerToSave(form);
            adopt(session, true);
            if (remember) keep.set(EMAIL, email);
            else keep.remove(EMAIL);
            hidePassword(true);
            $('password').value = '';
        } catch (error) {
            loginError(error.code === 'LOGIN_RATE_LIMITED' ? 'Terlalu banyak percobaan. Coba lagi 15 menit lagi.' : error.status === 404 ? NOT_OPEN : error.message);
        } finally {
            $('login-button').disabled = false;
        }
    }

    // The phone's own manager keeps it, not this app. Browsers without this offer it by themselves.
    function offerToSave(form) {
        try {
            navigator.credentials.store(new window.PasswordCredential(form)).catch(() => {});
        } catch { /* not supported */ }
    }

    async function logout() {
        if (!await ask('Keluar dari Surat Wanita di HP ini? Ketikan dan pesan yang belum terkirim akan dihapus.', 'Keluar')) return;
        try {
            await api.logout();
        } catch (error) {
            // The cookie would still be valid: do not pretend.
            toast(`${error.message} Anda belum keluar.`);
            return;
        }
        clearUnsent();
        keep.remove(OWNER);
        history.replaceState(null, '', BASE);
        signOutScreen();
        showLogin('');
    }

    // ---- Screens and the phone's back button. history.state: null = list, else { view, slug } ----
    function route() {
        closeAsk(false);
        if (!state.user) return;
        const at = history.state;
        if (at?.view === 'room') return showRoom(at.slug);
        leaveRoom();
        if (at?.view === 'settings') return settings.showSettings();
        show('list');
        tidyFrom = listAsked + 1;
        renderNotice();
        renderList();
        maybeReload();
        return loadList();
    }

    function go(next) {
        const address = next.slug ? `${BASE}?p=${encodeURIComponent(next.slug)}` : BASE;
        // The list always stays right behind: back never leads through several conversations.
        if (history.state) history.replaceState(next, '', address);
        else history.pushState(next, '', address);
        route();
    }

    const openRoom = slug => go({ view: 'room', slug });
    // A second tap before the first is done would leave the app.
    let goingBack = false;
    function back() {
        if (goingBack || !history.state) return;
        goingBack = true;
        history.back();
    }

    async function openFromNotification(slug) {
        await closeZoom();
        if (!slug) { // the reminder: the list
            back();
            return;
        }
        if (!state.user) {
            state.wanted = slug;
            return;
        }
        state.search = $('search').value = ''; // the filtered list may not hold this patient
        if (state.room?.slug === slug) {
            closeAsk(false);
            loadNewest();
        } else {
            openRoom(slug);
        }
        loadList();
    }

    // ---- List ----
    let listAsked = 0, listShown = 0; // an older answer never replaces a newer one
    // The list closes all notifications, but only once it has shown who wrote: a tap on one of them may still be
    // on its way to its conversation, which closes only its own.
    let tidyFrom = Infinity;
    async function loadList() {
        const { search } = state;
        listAsked += 1;
        const mine = listAsked;
        try {
            // The patients are shown also when the staff chat cannot be read.
            const [conversations, team] = await Promise.all([api.conversations(search), api.team().catch(() => state.team)]);
            if (search !== state.search || mine < listShown) return;
            listShown = mine;
            state.team = team;
            state.conversations = conversations;
            state.listError = null;
            if (state.room) renderHead();
            else connection(null);
            if (mine >= tidyFrom && state.view === 'list' && !document.hidden) {
                tidyFrom = Infinity;
                closeNotifications();
            }
        } catch (error) {
            if (error.ended || search !== state.search || mine < listShown) return;
            state.listError = error.message;
            if (!state.room && state.conversations) connection(error);
        }
        if (state.view === 'list') renderList();
    }

    function rowOf(item) {
        const now = Date.now();
        return {
            slug: item.slug,
            name: item.patient_name,
            photo: patientPhoto(item),
            time: Core.listTime(item.last_message_at, now),
            preview: (item.last_sender_type === 'staff' ? `${item.last_sender_name}: ` : '') + (item.last_message || 'Belum ada pesan'),
            waiting: item.awaiting_reply ? Core.waitLabel(Date.parse(item.last_message_at), now) : null,
            unread: item.unread_count,
            failed: outbox.forRoom(item.slug).some(entry => entry.state === 'failed')
        };
    }

    // Always the first row, so that it is found without looking.
    function teamRow() {
        const last = state.team?.last_message;
        const mine = last && String(last.user_id) === String(state.user.id);
        return {
            slug: Core.TEAM,
            name: 'Chat Staf',
            time: last ? Core.listTime(last.created_at, Date.now()) : '',
            preview: last ? `${mine ? 'Anda' : last.user_name}: ${last.message}` : 'Chat dengan semua staf',
            waiting: null,
            unread: state.team?.unread_count || 0,
            failed: outbox.forRoom(Core.TEAM).some(entry => entry.state === 'failed')
        };
    }

    function renderList() {
        const { conversations, filter } = state;
        if (!conversations) {
            state.drawnList = '';
            $('list').replaceChildren(state.listError
                ? make('div', 'empty', '', make('p', '', state.listError), makeButton('', 'Coba lagi', loadList))
                : make('div', 'empty', 'Memuat…'));
            return;
        }
        const rows = conversations
            .filter(item => (filter === 'wait' ? item.awaiting_reply : filter === 'unread' ? item.unread_count > 0 : true))
            .map(rowOf);
        const team = teamRow();
        const withTeam = !state.search && (filter === 'all' || (filter === 'unread' && team.unread > 0));
        // Unchanged rows are not drawn again: a finger may be on one of them.
        const drawing = JSON.stringify([rows, withTeam && team, filter, state.search]);
        if (drawing === state.drawnList) return;
        state.drawnList = drawing;
        $('list').replaceChildren(...(withTeam ? [drawRow(team)] : []), ...(rows.length ? rows.map(drawRow) : withTeam && filter !== 'all' ? [] : [make('div', 'empty',
            state.search || filter !== 'all' ? 'Tidak ada percakapan yang cocok.' : 'Belum ada percakapan pasien.')]));
    }

    function drawRow(row) {
        const tags = [
            row.failed && make('span', 'tag failed', 'Gagal terkirim'),
            row.waiting !== null && make('span', 'tag', 'Menunggu balasan'),
            row.waiting && make('span', '', `· ${row.waiting}`)
        ].filter(Boolean);
        const team = row.slug === Core.TEAM;
        const button = makeButton(team ? 'conv team' : 'conv', '', () => openRoom(row.slug));
        button.append(
            team ? make('span', 'avatar') : avatar('avatar', row.name, row.photo),
            make('span', 'conv-main', '',
                make('span', 'line', '', make('span', 'conv-name', row.name), make('span', 'conv-time', row.time)),
                make('span', 'line', '', make('span', 'conv-preview', row.preview),
                    row.unread > 0 && make('span', 'unread', row.unread > 99 ? '99+' : String(row.unread))),
                tags.length > 0 && make('span', 'conv-tags', '', ...tags))
        );
        return button;
    }

    // ---- Refreshing: only while the screen is on ----
    let timers = [];
    function startTimers() {
        stopTimers();
        if (document.hidden) return;
        timers = [
            setInterval(() => poll(), ROOM_MS),
            setInterval(() => { if (state.view === 'list') loadList(); }, LIST_MS)
        ];
    }

    function stopTimers() {
        timers.forEach(clearInterval);
        timers = [];
    }

    function resume() {
        if (document.hidden) return;
        if (state.view === 'wait') start();
        else if (state.user) {
            startTimers();
            tidyFrom = listAsked + 1;
            loadList();
            if (state.room) loadNewest();
            if (settings.pushStatus() === 'failed') syncPush(false);
            else settings.checkPermission();
        }
    }

    // ---- New version: loads by itself, but never over something that is being typed or sent ----
    function maybeReload() {
        if (!state.newVersion || state.sending || asking() || reply.value.trim() || $('password').value) return;
        state.newVersion = false;
        location.reload();
    }

    function startWorker() {
        if (!('serviceWorker' in navigator)) return;
        const worker = navigator.serviceWorker;
        // The portal's worker for the whole site may be in charge at the first visit.
        let controlled = Boolean(worker.controller?.scriptURL.includes(BASE));
        worker.register(`${BASE}sw.js`, { scope: BASE, updateViaCache: 'none' }).catch(() => {});
        worker.addEventListener('controllerchange', () => {
            state.newVersion = controlled; // the first worker of this phone is no new version
            controlled = true;
            maybeReload();
        });
        worker.addEventListener('message', ({ data }) => {
            if (data?.type === 'open') openFromNotification(data.slug);
            if (data?.type === 'refresh' && !document.hidden && state.user) {
                if (state.room) poll(true);
                else if (state.view === 'list') loadList();
            }
        });
    }

    async function lookForNewVersion() {
        try {
            await (await settings.ownWorker()).update();
        } catch { /* no worker or no connection */ }
        maybeReload();
    }

    // ---- The keyboard makes the visible part smaller ----
    function fit() {
        const visible = window.visualViewport;
        if (!visible || visible.scale > 1.01) return;
        const app = $('app');
        app.style.height = `${visible.height}px`;
        app.style.transform = visible.offsetTop ? `translateY(${visible.offsetTop}px)` : '';
        app.classList.toggle('keyboard', window.innerHeight - visible.height > 120);
    }

    // ---- Wiring ----
    $('wait-retry').addEventListener('click', start);
    $('login').addEventListener('submit', login);
    $('password-show').addEventListener('click', () => hidePassword($('password').type === 'text'));
    $('open-settings').addEventListener('click', () => go({ view: 'settings' }));
    document.querySelectorAll('.back').forEach(button => button.addEventListener('click', back));
    let searchTimer;
    $('search').addEventListener('input', () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => { state.search = $('search').value.trim(); loadList(); }, 300);
    });
    $('filters').addEventListener('click', ({ target }) => {
        if (!target.dataset.filter) return;
        state.filter = target.dataset.filter;
        for (const chip of $('filters').children) chip.setAttribute('aria-pressed', String(chip === target));
        renderList();
    });
    $('logout').addEventListener('click', logout);
    $('ask-no').addEventListener('click', () => closeAsk(false));
    $('ask-yes').addEventListener('click', () => closeAsk(true));
    document.addEventListener('keydown', event => { if (event.key === 'Escape' && !closeZoom()) closeAsk(false); });

    window.addEventListener('popstate', () => {
        goingBack = false;
        if (hideZoom()) maybeReload();
        else route();
    });
    window.addEventListener('online', resume);
    // An app that is never left gets a new version too: nobody is asked to close it.
    setInterval(() => { if (!document.hidden) lookForNewVersion(); }, VERSION_MS);
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) return stopTimers();
        resume();
        return lookForNewVersion();
    });
    // Somebody signed in or out in another window of this app.
    window.addEventListener('storage', event => {
        if (event.key === OWNER && state.user && event.newValue !== String(state.user.id)) location.reload();
    });
    window.visualViewport?.addEventListener('resize', fit);
    window.visualViewport?.addEventListener('scroll', fit);

    // Opened by a notification: the list goes behind it, so that back leads there.
    if (!history.state) {
        state.wanted = new URLSearchParams(location.search).get('p');
        history.replaceState(null, '', BASE);
    }
    fit();
    startWorker();
    start();
})();
