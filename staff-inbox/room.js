/* Inbox Pasien app: one conversation, writing and sending. */
(function () {
    'use strict';
    const Core = window.InboxCore;
    const { $, make, makeButton, toast, ask, connection } = window.InboxUi;
    const PAGE = 30;
    const CHECK_MS = 6000;
    const reply = $('reply');
    const messagesBox = $('messages');

    function createRoom({ api, state, outbox, drafts, show, back, loadList, maybeReload, closeNotifications }) {
        function showRoom(slug) {
            if (state.room?.slug !== slug) {
                state.room = { slug, name: '', patientId: '', messages: [], loaded: false, error: null, older: false, seen: 0, read: 0, below: false };
                state.atBottom = true;
                reply.value = drafts.get(slug);
            }
            show('room');
            connection(null);
            renderHead();
            renderMessages();
            syncComposer();
            loadNewest();
        }

        function leaveRoom() {
            state.room = null;
            messagesBox.replaceChildren();
        }

        function unavailable() {
            toast('Percakapan tidak tersedia.');
            leaveRoom();
            back();
        }

        function renderHead() {
            const { room } = state;
            const known = state.conversations?.find(item => item.slug === room.slug);
            const phone = String(known?.patient_phone || '').replace(/[^\d+]/g, '');
            $('room-name').textContent = known?.patient_name || room.name || 'Memuat…';
            $('room-id').textContent = known?.patient_id || room.patientId || '';
            $('room-phone').textContent = phone ? known.patient_phone : '';
            $('room-phone').hidden = !phone;
            // Numbers are kept as 62812… or 0812…
            $('room-phone').href = `tel:${phone.startsWith('62') ? '+' : ''}${phone}`;
        }

        function drawMessage(message) {
            const staff = message.sender_type === 'staff';
            const mine = staff && String(message.sender_id) === String(state.user.id);
            const quote = message.reply && make('q', '', '', make('b', '', message.reply.sender || ''), message.reply.text || '');
            return make('div', `msg ${staff ? 'staff' : 'patient'}${mine ? ' mine' : ''}`, '',
                staff && make('span', 'who', mine ? 'Anda' : message.sender_nickname || message.sender_name || 'Staf'),
                make('div', 'bubble', '', quote, Core.stripQuote(message.message)),
                make('span', 'time', Core.clock(message.created_at)));
        }

        function drawUnsent(item) {
            const actions = [];
            if (item.state === 'failed') {
                if (item.reason) actions.push(make('span', 'error', item.reason));
                else actions.push(makeButton('text resend', 'Gagal. Ketuk untuk kirim ulang.', () => resend(item)));
                if (item.reason && state.canWrite) actions.push(makeButton('text', 'Ubah', () => editAgain(item)));
                actions.push(makeButton('text', 'Hapus', () => { outbox.done(item.id); renderMessages(); }));
            }
            return make('div', 'msg staff mine', '',
                make('span', 'who', 'Anda'),
                make('div', 'bubble', item.text),
                actions.length ? make('div', 'state', '', ...actions) : make('span', 'time', 'Mengirim…'));
        }

        // place: 'bottom' = go to the newest; 'older' = messages were added above what is being read.
        function renderMessages(place = '') {
            const { room } = state;
            const { scrollTop, scrollHeight } = messagesBox;
            const nodes = [];
            if (!room.loaded) {
                nodes.push(room.error
                    ? make('div', 'empty', '', make('p', '', room.error), makeButton('', 'Coba lagi', () => { room.error = null; renderMessages(); loadNewest(); }))
                    : make('div', 'empty', 'Memuat…'));
            }
            if (room.older) nodes.push(makeButton('small older', 'Pesan sebelumnya', loadOlder));
            let day = '';
            for (const message of room.messages) {
                const label = Core.dayLabel(message.created_at, Date.now());
                if (label && label !== day) nodes.push(make('div', 'day', label));
                day = label || day;
                nodes.push(drawMessage(message));
            }
            nodes.push(...outbox.forRoom(room.slug).map(drawUnsent));
            if (!nodes.length) nodes.push(make('div', 'empty', 'Belum ada pesan di percakapan ini.'));
            messagesBox.replaceChildren(...nodes);
            if (place === 'bottom' || (state.atBottom && place !== 'older')) toBottom();
            else messagesBox.scrollTop = scrollTop + (place === 'older' ? messagesBox.scrollHeight - scrollHeight : 0);
            $('new-below').hidden = !room.below;
        }

        function toBottom() {
            messagesBox.scrollTop = messagesBox.scrollHeight;
            state.atBottom = true;
            if (state.room) state.room.below = false;
            $('new-below').hidden = true;
        }

        // Messages from the server. room.seen = newest id up to which nothing is missing; the own reply does not
        // move it, because a patient message may have arrived just before.
        function take(room, messages, received) {
            const news = received.filter(message => Number(message.id) > room.seen);
            if (room.loaded && !state.atBottom && news.some(message => String(message.sender_id) !== String(state.user.id))) room.below = true;
            room.messages = messages;
            for (const message of news) room.seen = Math.max(room.seen, Number(message.id));
            room.loaded = true;
            room.error = null;
            connection(null);
            renderMessages();
            syncComposer();
            shown(room);
        }

        function shown(room) {
            if (document.hidden) return;
            markRead(room);
            closeNotifications(room.slug);
        }

        // The newest messages as they are now, so that deleted ones disappear.
        async function loadNewest() {
            const { room } = state;
            const before = room.messages;
            try {
                const answer = await api.messages(room.slug, PAGE);
                if (state.room !== room) return;
                if (!answer.room.is_direct) {
                    unavailable();
                    return;
                }
                const { messages, gap } = Core.replaceNewest(room.messages, answer.messages, PAGE);
                const full = answer.messages.length === PAGE;
                // Came in by another way while this answer was on its way.
                const newest = Number(answer.messages.at(-1)?.id || 0);
                const meanwhile = room.messages.filter(message => !before.includes(message) && Number(message.id) > newest);
                if (!room.loaded || gap || !full) room.older = full;
                room.name = answer.room.name;
                room.patientId = answer.room.direct_patient_id;
                renderHead();
                take(room, Core.mergeMessages(messages, meanwhile), answer.messages);
            } catch (error) {
                roomFailed(room, error);
            }
        }

        function roomFailed(room, error) {
            if (error.ended || state.room !== room) return;
            if ([403, 404].includes(error.status)) {
                unavailable();
                return;
            }
            if (room.loaded) {
                connection(error);
            } else {
                room.error = error.message;
                renderMessages();
            }
        }

        // Only what came after the last known message.
        async function loadNew(room, timeout) {
            const received = [];
            for (;;) {
                const from = room.seen;
                const { messages } = await api.messages(room.slug, PAGE, from ? `&after=${from}` : '', timeout);
                if (state.room !== room) return received;
                received.push(...messages);
                if (messages.length) {
                    take(room, Core.mergeMessages(room.messages, messages), messages);
                } else {
                    connection(null);
                    shown(room);
                }
                if (messages.length < PAGE || room.seen === from) return received;
            }
        }

        let polling = false;
        async function poll() {
            const { room } = state;
            if (polling || !room) return;
            polling = true;
            try {
                if (room.loaded) await loadNew(room);
                else await loadNewest();
            } catch (error) {
                roomFailed(room, error);
            } finally {
                polling = false;
            }
        }

        async function loadOlder(event) {
            const { room } = state;
            const button = event.currentTarget;
            button.disabled = true;
            try {
                const { messages } = await api.messages(room.slug, PAGE, `&before=${room.messages[0].id}`);
                if (state.room !== room) return;
                room.older = messages.length === PAGE;
                room.messages = Core.mergeMessages(room.messages, messages);
                renderMessages('older');
            } catch (error) {
                button.disabled = false;
                if (!error.ended) toast(error.message);
            }
        }

        function markRead(room) {
            const before = room.read;
            if (room.seen <= before) return;
            room.read = room.seen;
            api.read(room.slug, room.seen)
                .then(() => { if (state.view === 'list') loadList(); })
                .catch(error => { if (error.status !== 400) room.read = before; }); // 400: deleted meanwhile
        }

        // ---- Writing and sending ----
        function syncComposer() {
            $('composer').hidden = !state.canWrite;
            $('read-only').hidden = state.canWrite;
            $('send').disabled = !reply.value.trim() || !state.room?.loaded || state.checking;
            reply.style.height = 'auto';
            reply.style.height = `${Math.min(140, reply.scrollHeight + 2)}px`;
        }

        function typed() {
            if (state.room) drafts.set(state.room.slug, reply.value);
            syncComposer();
            maybeReload();
        }

        function setReply(text) {
            reply.value = text;
            typed();
        }

        async function submit(event) {
            event.preventDefault();
            const { room } = state;
            if (!reply.value.trim() || !room?.loaded || state.checking) return;
            state.checking = true;
            syncComposer();
            try {
                if (!await mayAnswer(room) || state.room !== room) return;
                const text = reply.value.trim(); // typing went on during the check
                if (!text) return;
                const item = outbox.add(room.slug, text);
                setReply('');
                renderMessages('bottom');
                send(item);
            } finally {
                state.checking = false;
                syncComposer();
            }
        }

        // Did a colleague answer meanwhile? A check that fails does not stop the reply.
        async function mayAnswer(room) {
            const lastSeen = room.seen;
            let colleague;
            try {
                colleague = Core.newStaffReply(await loadNew(room, CHECK_MS), state.user?.id, lastSeen);
            } catch (error) {
                if (error.ended) return false;
                if (![403, 404].includes(error.status)) return true;
                roomFailed(room, error);
                return false;
            }
            if (!colleague || state.room !== room) return true;
            toBottom();
            return ask(`${colleague} baru saja membalas. Tetap kirim?`, 'Tetap kirim');
        }

        // One after the other, so that replies arrive in the order they were written.
        let queue = Promise.resolve();
        function send(item) {
            state.sending += 1;
            queue = queue.then(() => deliver(item)).finally(() => {
                state.sending -= 1;
                maybeReload();
            });
        }

        async function deliver({ id, slug, text }) {
            // Gone from the outbox: signed out, somebody else signed in, or removed.
            if (!state.user || !outbox.forRoom(slug).some(entry => entry.id === id)) return;
            let message = null;
            try {
                ({ message } = await api.send(slug, id, text));
                outbox.done(id);
            } catch (error) {
                // Refused for good: sending the same again cannot help.
                outbox.fail(id, [400, 403, 404].includes(error.status) ? error.message : '');
            }
            if (state.room?.slug !== slug) {
                if (state.view === 'list') loadList();
                return;
            }
            if (message) state.room.messages = Core.mergeMessages(state.room.messages, [message]);
            renderMessages();
        }

        function resend(item) {
            outbox.retry(item.id);
            renderMessages('bottom');
            send(item);
        }

        function editAgain(item) {
            outbox.done(item.id);
            setReply(reply.value.trim() ? `${item.text}\n${reply.value}` : item.text);
            renderMessages('bottom');
            reply.focus();
        }

        messagesBox.addEventListener('scroll', () => {
            state.atBottom = messagesBox.scrollHeight - messagesBox.scrollTop - messagesBox.clientHeight < 40;
            if (state.atBottom && state.room?.below) toBottom();
        }, { passive: true });
        if ('ResizeObserver' in window) new ResizeObserver(() => { if (state.atBottom) messagesBox.scrollTop = messagesBox.scrollHeight; }).observe(messagesBox);
        $('new-below').addEventListener('click', toBottom);
        $('composer').addEventListener('submit', submit);
        $('send').addEventListener('mousedown', event => event.preventDefault()); // keeps the keyboard open
        reply.addEventListener('input', typed);
        reply.addEventListener('keydown', event => {
            // A keyboard on a desk: Enter sends. On a phone it starts a new line.
            if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && window.matchMedia('(pointer: fine)').matches) submit(event);
        });

        return { showRoom, leaveRoom, renderHead, loadNewest, poll, syncComposer };
    }

    window.InboxRoom = { createRoom };
})();
