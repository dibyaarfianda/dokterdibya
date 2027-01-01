/* Surat Wanita app: talks to the server. The token lives only in this file's memory.
   Rejections: { status, code, message }; status 0 = no connection; ended = the app already reacted. */
(function () {
    'use strict';
    const INBOX = '/api/staff-inbox';
    const CHAT = '/api/community-chat';
    const TEAM_CHAT = '/api/chat'; // the same messages as the chat in the staff panel
    const { TEAM } = window.InboxCore;
    const TIMEOUT_MS = 20000;
    const NO_CONNECTION = 'Tidak ada koneksi.';
    const TOO_MANY = 'Terlalu banyak permintaan. Coba lagi sebentar.';

    const failure = (message, details) => Object.assign(new Error(message), details);

    async function request(url, { method = 'GET', body, headers = {}, timeout = TIMEOUT_MS } = {}) {
        const control = new AbortController();
        const timer = setTimeout(() => control.abort(), timeout);
        let response, text;
        try {
            response = await fetch(url, {
                method,
                cache: 'no-store',
                credentials: 'same-origin',
                signal: control.signal,
                headers: body ? { ...headers, 'Content-Type': 'application/json' } : headers,
                body: body && JSON.stringify(body)
            });
            text = await response.text();
        } catch {
            throw failure(NO_CONNECTION, { status: 0 });
        } finally {
            clearTimeout(timer);
        }
        let answer = null;
        try { answer = JSON.parse(text); } catch { /* a page of a proxy, not an answer of the server */ }
        if (response.ok && answer?.success) return answer;
        if (response.ok) throw failure(NO_CONNECTION, { status: 0 });
        throw failure(response.status === 429 ? TOO_MANY : answer?.message || 'Server sedang bermasalah. Coba lagi.', { status: response.status, code: answer?.code });
    }

    // onSession(session, changed): changed = the phone now belongs to someone else (signed in from another window).
    // onEnded(error): sign in again, or the app is switched off (404).
    function createApi({ onSession, onEnded }) {
        let token = null, expiresAt = 0, userId = null, exchanging = null;
        let epoch = 0; // grows at every sign-in and sign-out: work of the person before must stop

        const ended = () => failure('Sesi berganti.', { ended: true });
        const appOnly = { 'X-Staff-Inbox': '1' }; // on every request: without it the server takes some browsers for the old patient app

        function forget() {
            epoch += 1;
            token = userId = exchanging = null;
        }

        function keep(session) {
            token = session.token;
            expiresAt = Date.now() + (session.expires_in - 30) * 1000;
            userId = String(session.user.id);
        }

        // Runs work; its result only counts while the same person is signed in.
        async function guarded(work) {
            const mine = epoch;
            try {
                const result = await work();
                if (mine !== epoch) throw ended();
                return result;
            } catch (error) {
                if (mine !== epoch) throw ended();
                throw error;
            }
        }

        function endSession(error) {
            forget();
            onEnded(error);
            return Object.assign(error, { ended: true });
        }

        async function exchangeOnce() {
            let session;
            try {
                session = (await guarded(() => request(`${INBOX}/session`, { method: 'POST', headers: appOnly }))).data;
            } catch (error) {
                if (!error.ended && [401, 403, 404].includes(error.status)) throw endSession(error);
                throw error;
            }
            const changed = userId !== null && userId !== String(session.user.id);
            if (changed) forget();
            keep(session);
            onSession(session, changed);
            if (changed) throw ended();
            return session;
        }

        // Parallel calls share one exchange.
        function exchange() {
            if (!exchanging) {
                const running = exchangeOnce().finally(() => { if (exchanging === running) exchanging = null; });
                exchanging = running;
            }
            return exchanging;
        }

        // With the short staff token.
        const asStaff = (url, options) => guarded(async () => {
            const mine = epoch;
            if (userId === null) throw ended();
            if (!token || Date.now() > expiresAt) await exchange();
            const used = token;
            const run = () => {
                if (mine !== epoch) throw ended();
                return request(url, { ...options, headers: { ...appOnly, Authorization: `Bearer ${token}` } });
            };
            try {
                return await run();
            } catch (error) {
                if (error.status !== 401 || mine !== epoch) throw error;
                if (token === used) await exchange();
                return run();
            }
        });

        // With the cookie of this phone.
        const asPhone = (path, options) => guarded(async () => {
            const mine = epoch;
            if (userId === null) throw ended();
            try {
                return (await request(INBOX + path, { ...options, headers: appOnly })).data;
            } catch (error) {
                if (error.code === 'DEVICE_SESSION_ENDED' && mine === epoch) throw endSession(error);
                throw error;
            }
        });

        // The staff chat in the form of a conversation.
        const teamMessage = row => ({
            id: row.id, sender_type: 'staff', sender_id: row.user_id, sender_name: row.user_name,
            message: row.message, created_at: row.created_at, client_message_id: row.client_message_id
        });
        const teamChat = {
            messages: async (limit, marker, timeout) => ({
                room: { is_direct: true },
                messages: (await asStaff(`${TEAM_CHAT}/messages?limit=${limit}&own_ids=1${marker.replace('=', '_id=')}`, { timeout })).data.map(teamMessage)
            }),
            send: async (id, text) => ({
                message: teamMessage((await asStaff(`${TEAM_CHAT}/send`, { method: 'POST', body: { message: text, client_message_id: id } })).data)
            }),
            read: messageId => asStaff(`${TEAM_CHAT}/read`, { method: 'POST', body: { message_id: messageId } })
        };

        const room = slug => `${CHAT}/rooms/${encodeURIComponent(slug)}`;
        return {
            start: exchange,
            async login(form) {
                const session = (await request(`${INBOX}/devices`, { method: 'POST', body: form, headers: appOnly })).data;
                forget();
                keep(session);
                return session;
            },
            async logout() {
                await request(`${INBOX}/session`, { method: 'DELETE', headers: appOnly });
                forget();
            },
            conversations: async search => (await asStaff(`${CHAT}/inbox${search ? `?q=${encodeURIComponent(search)}` : ''}`)).conversations,
            team: async () => (await asStaff(`${TEAM_CHAT}/summary`)).data,
            // own_ids: the caller's own messages carry the id they were sent with.
            messages: (slug, limit, marker = '', timeout) => (slug === TEAM ? teamChat.messages(limit, marker, timeout) : asStaff(`${room(slug)}/messages?limit=${limit}&own_ids=1${marker}`, { timeout })),
            send: (slug, id, text) => (slug === TEAM ? teamChat.send(id, text)
                : asStaff(`${room(slug)}/messages`, { method: 'POST', body: { message: text, client_message_id: id } })),
            read: (slug, messageId) => (slug === TEAM ? teamChat.read(messageId)
                : asStaff(`${room(slug)}/read`, { method: 'POST', body: { message_id: messageId } })),
            devices: async () => (await asStaff(`${INBOX}/devices`)).data,
            removeDevice: id => asStaff(`${INBOX}/devices/${id}`, { method: 'DELETE' }),
            pushKey: async () => (await asPhone('/push/key')).public_key,
            pushOn: subscription => asPhone('/push', { method: 'PUT', body: { subscription } }),
            pushOff: () => asPhone('/push', { method: 'DELETE' }),
            pushProblem: problem => asPhone('/push/problem', { method: 'POST', body: problem }),
            pushTest: () => asPhone('/push/test', { method: 'POST' })
        };
    }

    window.InboxApi = { createApi };
})();
