/* Surat Wanita app: logic without a screen. */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.InboxCore = api;
})(typeof window !== 'undefined' ? window : null, function () {
    'use strict';
    const MINUTE = 60000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
    const OUTBOX_KEY = 'inbox:outbox';
    const DRAFT_PREFIX = 'inbox:draft:';
    const TEAM = '@staf'; // the one conversation of all staff; no slug of a patient has an @

    function waitLabel(fromMs, nowMs) {
        const ago = nowMs - fromMs;
        if (fromMs === null || !Number.isFinite(ago)) return '';
        if (ago < MINUTE) return 'baru saja';
        if (ago < HOUR) return `${Math.floor(ago / MINUTE)} menit`;
        if (ago < DAY) return `${Math.floor(ago / HOUR)} jam`;
        return `${Math.floor(ago / DAY)} hari`;
    }

    // Clinic time (WIB) whatever the phone is set to. A string without a zone is already WIB.
    function wib(value) {
        if (typeof value === 'string') {
            const m = value.match(/^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d(?:\.\d+)?)(Z|[+-]\d\d:\d\d)?$/);
            if (!m) return null;
            value = `${m[1]}T${m[2]}${m[3] || '+07:00'}`;
        } else if (typeof value !== 'number' && !(value instanceof Date)) {
            return null;
        }
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return null;
        const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
            timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit',
            hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
        }).formatToParts(date).map(part => [part.type, part.value]));
        return { ms: date.getTime(), day: `${p.day}-${p.month}-${p.year}`, clock: `${p.hour}:${p.minute}` };
    }

    function clock(value) {
        return wib(value)?.clock ?? '';
    }

    function dayName(value, now, today) {
        const then = wib(value), current = wib(now);
        if (!then || !current) return '';
        if (then.day === current.day) return today(then);
        return then.day === wib(current.ms - DAY).day ? 'Kemarin' : then.day;
    }

    const listTime = (value, now) => dayName(value, now, then => then.clock);
    const dayLabel = (value, now) => dayName(value, now, () => 'Hari ini');

    function mergeMessages(current, incoming) {
        const byId = new Map();
        for (const message of [...current, ...incoming]) byId.set(Number(message.id), message);
        return [...byId.keys()].sort((a, b) => a - b).map(id => byId.get(id));
    }

    // newest = the last `limit` messages as the server has them now. A message deleted meanwhile disappears;
    // older loaded ones stay, unless messages between them and `newest` were never loaded (gap).
    function replaceNewest(current, newest, limit) {
        if (newest.length < limit) return { messages: newest, gap: false };
        const from = Number(newest[0].id);
        const older = current.filter(message => Number(message.id) < from);
        const gap = older.length > 0 && older.length === current.length;
        return { messages: gap ? newest : [...older, ...newest], gap };
    }

    // The server accepts only a lowercase UUID; randomUUID is missing outside secure contexts.
    function uuid() {
        const crypto = globalThis.crypto;
        if (crypto.randomUUID) return crypto.randomUUID();
        const bytes = crypto.getRandomValues(new Uint8Array(16));
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
        return hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
    }

    // Storage may be missing, full or blocked (private mode); the app keeps working in memory.
    function attempt(action) {
        try { return action(); } catch { return undefined; }
    }

    function createOutbox(storage) {
        let items = [];
        let inMemoryOnly = false; // the last write failed: storage is behind
        const own = new Set(); // written in this window

        // Another window of the app may have changed the list, so it is read again before each use.
        function load() {
            if (inMemoryOnly) return;
            const stored = attempt(() => JSON.parse(storage.getItem(OUTBOX_KEY) || '[]'));
            if (stored !== undefined) items = Array.isArray(stored) ? stored.filter(item => item && item.id && item.slug) : [];
        }

        function change(edit) {
            load();
            items = edit(items);
            inMemoryOnly = !attempt(() => { storage.setItem(OUTBOX_KEY, JSON.stringify(items)); return true; });
        }

        const setState = (id, state, reason) => change(list => list.map(item => {
            if (item.id !== id) return item;
            const { reason: _old, ...rest } = item;
            return { ...rest, state, ...(reason ? { reason } : {}) };
        }));

        function failSending() {
            load();
            if (!items.some(item => item.state === 'sending')) return;
            change(list => list.map(item => (item.state === 'sending' ? { ...item, state: 'failed' } : item)));
        }

        // Still 'sending' means the app closed before the answer came.
        failSending();

        return {
            add(slug, text) {
                const item = { id: uuid(), slug, text, state: 'sending' };
                own.add(item.id);
                change(list => [...list, item]);
                return { ...item };
            },
            fail: (id, reason) => setState(id, 'failed', reason),
            retry: id => setState(id, 'sending'),
            failSending,
            done: id => change(list => list.filter(item => item.id !== id)),
            forRoom(slug) {
                load();
                return items.filter(item => item.slug === slug).map(item => ({ ...item }));
            },
            // Somebody else signed in elsewhere: what they stored stays, what this window holds goes.
            forgetOwn() {
                items = [];
                inMemoryOnly = false;
                change(list => list.filter(item => !own.has(item.id)));
                own.clear();
            },
            clear() {
                items = [];
                inMemoryOnly = false;
                attempt(() => storage.removeItem(OUTBOX_KEY));
            }
        };
    }

    function createDrafts(storage) {
        const memory = new Map();
        return {
            get(slug) {
                if (memory.has(slug)) return memory.get(slug);
                return attempt(() => storage.getItem(DRAFT_PREFIX + slug)) || '';
            },
            set(slug, text) {
                const value = String(text ?? '').trim() ? String(text) : '';
                memory.set(slug, value);
                attempt(() => value
                    ? storage.setItem(DRAFT_PREFIX + slug, value)
                    : storage.removeItem(DRAFT_PREFIX + slug));
            },
            // As in the outbox.
            forgetOwn() {
                attempt(() => memory.forEach((text, slug) => {
                    if (storage.getItem(DRAFT_PREFIX + slug) === text) storage.removeItem(DRAFT_PREFIX + slug);
                }));
                memory.clear();
            },
            clear() {
                memory.clear();
                attempt(() => {
                    // Collect first: removing while walking by index skips keys.
                    Array.from({ length: storage.length }, (_, i) => storage.key(i))
                        .filter(key => key.startsWith(DRAFT_PREFIX))
                        .forEach(key => storage.removeItem(key));
                });
            }
        };
    }

    function newStaffReply(incoming, myId, lastSeenId) {
        let newest = null;
        let newestId = Number(lastSeenId) || 0;
        for (const message of incoming) {
            if (Number(message.id) > newestId && message.sender_type === 'staff' && String(message.sender_id) !== String(myId)) {
                newest = message;
                newestId = Number(message.id);
            }
        }
        return newest ? newest.sender_name || 'Staf lain' : null;
    }

    // Old messages carry a quote marker in front of the text.
    function stripQuote(text) {
        return String(text ?? '').replace(/^\[\[q:[A-Za-z0-9+/=]+\]\]\n?/, '');
    }

    return Object.freeze({
        TEAM,
        waitLabel, clock, listTime, dayLabel, mergeMessages, replaceNewest,
        createOutbox, createDrafts, newStaffReply, stripQuote
    });
});
