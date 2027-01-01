/* Surat Wanita app: one conversation, writing and sending. */
(function () {
    'use strict';
    const Core = window.InboxCore;
    const { $, make, makeButton, avatar, patientPhoto, toast, ask, closeAsk, connection } = window.InboxUi;
    const PAGE = 30;
    const CHECK_MS = 6000;
    const reply = $('reply');
    const messagesBox = $('messages');

    function createRoom({ api, state, outbox, drafts, show, back, loadList, maybeReload, closeNotifications }) {
        const isTeam = slug => slug === Core.TEAM;
        const mayWrite = slug => state.canWrite || isTeam(slug); // the staff chat is open to all staff

        function showRoom(slug) {
            if (state.room?.slug !== slug) {
                state.room = { slug, name: '', patientId: '', messages: [], loaded: false, error: null, older: false, seen: 0, read: 0, below: false, polling: false, again: false };
                state.atBottom = true;
                reply.value = drafts.get(slug);
                reply.placeholder = isTeam(slug) ? 'Tulis ke semua staf…' : 'Balas pasien…';
                reply.maxLength = isTeam(slug) ? 1000 : 2000; // as the server takes them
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
            reply.value = ''; // kept as a draft
            messagesBox.replaceChildren();
        }

        function unavailable() {
            toast('Percakapan tidak tersedia.');
            leaveRoom();
            back();
        }

        let headPhoto = ''; // what stands there, so that a refresh does not load it again
        function renderHeadPhoto(name, address) {
            const drawing = `${name}|${address || ''}`;
            if (drawing === headPhoto) return;
            headPhoto = drawing;
            $('room-photo').replaceChildren(name ? avatar('avatar', name, address) : make('span', 'avatar'));
        }

        function renderHead() {
            const { room } = state;
            $('view-room').classList.toggle('team', isTeam(room.slug));
            if (isTeam(room.slug)) {
                $('room-name').textContent = 'Chat Staf';
                $('room-id').textContent = 'Semua staf';
                $('room-phone').hidden = true;
                renderHeadPhoto('');
                return;
            }
            const known = state.conversations?.find(item => item.slug === room.slug);
            const phone = String(known?.patient_phone || '').replace(/[^\d+]/g, '');
            $('room-name').textContent = known?.patient_name || room.name || 'Memuat…';
            $('room-id').textContent = known?.patient_id || room.patientId || '';
            renderHeadPhoto(known?.patient_name || room.name || '?', patientPhoto(known));
            $('room-phone').textContent = phone ? known.patient_phone : '';
            $('room-phone').hidden = !phone;
            // Numbers are kept as 62812… or 0812…
            $('room-phone').href = `tel:${phone.startsWith('62') ? '+' : ''}${phone}`;
        }

        // As in the staff panel: round, and only at the first of several messages in a row.
        const photoOf = message => avatar('photo', message.sender_name, `/api/users/${encodeURIComponent(message.sender_id)}/photo?size=small`);

        function drawMessage(message, follows) {
            const staff = message.sender_type === 'staff';
            const mine = staff && String(message.sender_id) === String(state.user.id);
            const quote = message.reply && make('q', '', '', make('b', '', message.reply.sender || ''), message.reply.text || '');
            // In the staff chat the others stand on the left.
            const right = staff && (mine || !isTeam(state.room.slug));
            const team = isTeam(state.room.slug);
            return make('div', `msg ${right ? 'staff' : 'patient'}${mine ? ' mine' : ''}${team ? ' team' : ''}`, '',
                team && !mine && !follows && photoOf(message),
                staff && !(team && follows) && make('span', 'who', mine ? 'Anda' : message.sender_nickname || message.sender_name || 'Staf'),
                make('div', 'bubble', '', quote, Core.stripQuote(message.message)),
                make('span', 'time', Core.clock(message.created_at)));
        }

        function drawUnsent(item) {
            const actions = [];
            if (item.state === 'failed') {
                if (item.reason) {
                    actions.push(make('span', 'error', item.reason));
                    if (mayWrite(item.slug)) actions.push(makeButton('text', 'Ubah', () => { takeBack(item); reply.focus(); }));
                } else {
                    const again = makeButton('text resend', 'Gagal. Ketuk untuk kirim ulang.', () => resend(item));
                    again.disabled = !state.room.loaded; // first see what a colleague may have answered
                    actions.push(again);
                }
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
            let day = '', before = null;
            for (const message of room.messages) {
                const label = Core.dayLabel(message.created_at, Date.now());
                if (label && label !== day) {
                    nodes.push(make('div', 'day', label));
                    before = null;
                }
                day = label || day;
                nodes.push(drawMessage(message, before === String(message.sender_id)));
                before = String(message.sender_id);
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

        async function getMessages(slug, marker, timeout) {
            const answer = await api.messages(slug, PAGE, marker, timeout);
            dropStored(slug, answer.messages);
            return answer;
        }

        // The newest messages as they are now, so that deleted ones disappear.
        async function loadNewest() {
            const { room } = state;
            const before = room.messages;
            try {
                const answer = await getMessages(room.slug);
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
        async function loadNew(room) {
            for (;;) {
                const from = room.seen;
                const { messages } = await getMessages(room.slug, from ? `&after=${from}` : '');
                if (state.room !== room) return;
                if (messages.length) {
                    take(room, Core.mergeMessages(room.messages, messages), messages);
                } else {
                    connection(null);
                    shown(room);
                }
                if (messages.length < PAGE || room.seen === from) return;
            }
        }

        // again: something is known to have arrived. A refresh already under way may have missed it.
        async function poll(again = false) {
            const { room } = state;
            if (!room) return;
            if (room.polling) {
                room.again ||= again;
                return;
            }
            room.polling = true;
            do {
                room.again = false;
                try {
                    if (room.loaded) await loadNew(room);
                    else await loadNewest();
                } catch (error) {
                    roomFailed(room, error);
                }
            } while (room.again && state.room === room);
            room.polling = false;
        }

        async function loadOlder(event) {
            const { room } = state;
            const button = event.currentTarget;
            button.disabled = true;
            try {
                const { messages } = await getMessages(room.slug, `&before=${room.messages[0].id}`);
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
            const open = mayWrite(state.room?.slug);
            $('composer').hidden = !open;
            $('read-only').hidden = open;
            $('send').disabled = !reply.value.trim() || !state.room?.loaded;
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

        // The text is taken at the tap; what is typed from now on is the next reply.
        function submit(event) {
            event.preventDefault();
            const { room } = state;
            const text = reply.value.trim();
            if (!text || !room?.loaded) return;
            send(outbox.add(room.slug, text), room.seen);
            setReply('');
            renderMessages('bottom');
        }

        function resend(item) {
            outbox.retry(item.id);
            send(item, state.room.seen);
            renderMessages('bottom');
        }

        // Out of the outbox, back into the box or the draft, in front of what was typed meanwhile.
        function takeBack({ id, slug, text }) {
            const before = typed => (typed.trim() ? `${text}\n${typed}` : text);
            outbox.done(id);
            if (state.room?.slug === slug) {
                setReply(before(reply.value));
                renderMessages('bottom');
            } else {
                drafts.set(slug, before(drafts.get(slug)));
            }
        }

        // One after the other, so that replies arrive in the order they were written.
        let queue = Promise.resolve();
        const turns = new Map(); // message id -> the send that is in charge of it
        const agreed = new Map(); // conversation -> newest message seen when "Tetap kirim" was tapped
        let askedFor = null; // message id of the open question

        // seen = newest message on the screen at the tap.
        function send(item, seen) {
            const turn = {};
            const inCharge = () => turns.get(item.id) === turn;
            turns.set(item.id, turn);
            state.sending += 1;
            queue = queue.then(() => deliver(item, seen, inCharge)).catch(() => {}).then(() => {
                if (inCharge()) finish(item, () => outbox.fail(item.id));
                state.sending -= 1;
                maybeReload();
            });
        }

        // The session is over: nothing is under way any more, and the next one does not wait for old requests.
        function stopSending() {
            queue = Promise.resolve();
            turns.clear();
            agreed.clear();
            outbox.failSending();
        }

        function finish({ id, slug }, change) {
            turns.delete(id);
            change();
            if (state.room?.slug === slug) renderMessages();
            else if (state.view === 'list') loadList();
        }

        // The server has it: whatever became of the answer, it was sent.
        function dropStored(slug, messages) {
            const ids = new Set(messages.map(message => message.client_message_id));
            for (const item of outbox.forRoom(slug)) {
                if (!ids.has(item.id)) continue;
                finish(item, () => outbox.done(item.id));
                if (askedFor === item.id) closeAsk(false); // nobody is in charge any more, so the text stays away
            }
        }

        async function deliver(item, seen, inCharge) {
            const { id, slug, text } = item;
            if (!inCharge()) return;
            let colleague = null;
            try {
                // Two answers to one patient are a problem; in the staff chat everybody writes.
                if (!isTeam(slug)) colleague = await colleagueSince(slug, Math.max(seen, agreed.get(slug) || 0));
            } catch (error) {
                if (error.ended) return; // written by the person before: never sent with the next one's token
                // Any other check that fails does not stop the reply.
            }
            // The answer is shown before the question; somebody who came back just now may not have it yet.
            if (inCharge() && colleague && state.room?.slug === slug && !state.room.loaded) await loadNewest();
            if (!inCharge()) return;
            if (colleague) {
                if (state.room?.slug !== slug || !state.room.loaded) {
                    finish(item, () => outbox.fail(id));
                    return;
                }
                toBottom();
                askedFor = id;
                const answer = ask(`${colleague} baru saja membalas. Tetap kirim?`, 'Tetap kirim');
                // The own reply stands below it and may be long.
                [...messagesBox.querySelectorAll('.msg.staff:not(.mine)')].at(-1)?.scrollIntoView({ block: 'nearest' });
                const yes = await answer;
                askedFor = null;
                if (!inCharge()) return;
                if (!yes) {
                    finish(item, () => takeBack(item));
                    return;
                }
                agreed.set(slug, state.room.seen);
            }
            let settle;
            try {
                const { message } = await api.send(slug, id, text);
                settle = () => {
                    outbox.done(id);
                    if (state.room?.slug === slug) state.room.messages = Core.mergeMessages(state.room.messages, [message]);
                };
            } catch (error) {
                // Refused for good: sending the same again cannot help.
                settle = () => outbox.fail(id, [400, 403, 404].includes(error.status) ? error.message : '');
            }
            if (inCharge()) finish(item, settle);
        }

        // Did a colleague answer after `since`? Shows what it finds when the conversation is still open.
        async function colleagueSince(slug, since) {
            const received = [];
            let page;
            do {
                const from = received.at(-1)?.id || since;
                page = (await getMessages(slug, from ? `&after=${from}` : '', CHECK_MS)).messages;
                received.push(...page);
            } while (since && page.length === PAGE);
            const { room } = state;
            if (received.length && room?.slug === slug && room.loaded) take(room, Core.mergeMessages(room.messages, received), received);
            return Core.newStaffReply(received, state.user.id, since);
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

        return { showRoom, leaveRoom, renderHead, loadNewest, poll, syncComposer, stopSending };
    }

    window.InboxRoom = { createRoom };
})();
