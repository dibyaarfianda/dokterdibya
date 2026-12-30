/* Inbox Pasien app: logic without a screen. */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.InboxCore = api;
})(typeof window !== 'undefined' ? window : null, function () {
    'use strict';
    const MINUTE = 60000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
    const OUTBOX_KEY = 'inbox:outbox';
    const DRAFT_PREFIX = 'inbox:draft:';

    function waitLabel(fromMs, nowMs) {
        const ago = nowMs - fromMs;
        if (!Number.isFinite(ago)) return '';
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
        return { ms: date.getTime(), day: `${p.day}/${p.month}/${p.year}`, clock: `${p.hour}.${p.minute}` };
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
        const stored = attempt(() => JSON.parse(storage.getItem(OUTBOX_KEY)));
        let items = Array.isArray(stored) ? stored.filter(item => item && item.id && item.slug) : [];
        const save = () => attempt(() => storage.setItem(OUTBOX_KEY, JSON.stringify(items)));

        function setState(id, state) {
            const item = items.find(entry => entry.id === id);
            if (!item) return;
            item.state = state;
            save();
        }

        // Still 'sending' means the app closed before the answer came.
        const interrupted = items.filter(item => item.state === 'sending');
        interrupted.forEach(item => { item.state = 'failed'; });
        if (interrupted.length) save();

        return {
            add(slug, text) {
                const item = { id: uuid(), slug, text, state: 'sending' };
                items.push(item);
                save();
                return { ...item };
            },
            fail: id => setState(id, 'failed'),
            retry: id => setState(id, 'sending'),
            done(id) {
                items = items.filter(item => item.id !== id);
                save();
            },
            forRoom: slug => items.filter(item => item.slug === slug).map(item => ({ ...item })),
            clear() {
                items = [];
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
        waitLabel, clock, listTime, dayLabel, mergeMessages,
        createOutbox, createDrafts, newStaffReply, stripQuote
    });
});
