const core = require('../../../../staff-inbox/core.js');

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function fakeStorage(initial = {}) {
    const map = new Map(Object.entries(initial));
    return {
        get length() { return map.size; },
        key: i => (i < map.size ? [...map.keys()][i] : null),
        getItem: k => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => map.set(k, String(v)),
        removeItem: k => map.delete(k),
        map
    };
}

const brokenStorage = () => {
    const fail = () => { throw new Error('SecurityError'); };
    return { get length() { return fail(); }, key: fail, getItem: fail, setItem: fail, removeItem: fail };
};

describe('waitLabel', () => {
    const now = Date.UTC(2026, 11, 30, 5, 0, 0);
    const s = 1000, m = 60 * s, h = 60 * m, d = 24 * h;
    test.each([
        [0, 'baru saja'], [59 * s, 'baru saja'], [60 * s, '1 menit'], [119 * s, '1 menit'],
        [59 * m, '59 menit'], [60 * m, '1 jam'], [23 * h, '23 jam'], [d - 1, '23 jam'],
        [24 * h, '1 hari'], [28 * d, '28 hari'], [-5 * m, 'baru saja']
    ])('%i ms ago is %s', (ago, label) => {
        expect(core.waitLabel(now - ago, now)).toBe(label);
    });
    test('unreadable input gives an empty string', () => {
        expect(core.waitLabel(NaN, now)).toBe('');
        expect(core.waitLabel(undefined, now)).toBe('');
        expect(core.waitLabel(now, 'x')).toBe('');
        expect(core.waitLabel(null, now)).toBe('');
    });
});

describe('WIB times', () => {
    const now = new Date('2026-12-30T10:00:00Z'); // 17.00 WIB

    test('clock reads ISO UTC and WIB database strings', () => {
        expect(core.clock('2026-12-30T02:05:00.000Z')).toBe('09:05');
        expect(core.clock('2026-12-30 09:05:00')).toBe('09:05');
        expect(core.clock('2026-12-30T09:05:00+07:00')).toBe('09:05');
        expect(core.clock('2026-12-29T17:00:00Z')).toBe('00:00');
    });

    test('listTime: today, yesterday, older', () => {
        expect(core.listTime('2026-12-30 08:30:00', now)).toBe('08:30');
        expect(core.listTime('2026-12-29 23:59:00', now)).toBe('Kemarin');
        expect(core.listTime('2026-12-28 23:59:00', now)).toBe('28-12-2026');
        expect(core.listTime('2025-12-30T02:00:00Z', now.getTime())).toBe('30-12-2025');
    });

    test('dayLabel changes at WIB midnight, 17:00 UTC', () => {
        expect(core.dayLabel('2026-12-29T16:59:00Z', now)).toBe('Kemarin');
        expect(core.dayLabel('2026-12-29T17:00:00Z', now)).toBe('Hari ini');
        const value = '2026-12-29T17:00:00Z';
        expect(core.dayLabel(value, new Date('2026-12-30T16:59:00Z'))).toBe('Hari ini');
        expect(core.dayLabel(value, new Date('2026-12-30T17:00:00Z'))).toBe('Kemarin');
        expect(core.dayLabel(value, new Date('2026-12-31T17:00:00Z'))).toBe('30-12-2026');
    });

    test('matches the shared formatter the staff panel uses', () => {
        const display = require('../../../../public/scripts/date-time-format.js');
        for (const value of ['2026-01-05T17:00:00.000Z', '2026-03-09 00:07:00', '2025-12-31T23:59:00+07:00']) {
            expect(core.clock(value)).toBe(display.time(value));
            expect(core.listTime(value, now)).toBe(display.date(value));
            expect(core.dayLabel(value, now)).toBe(display.date(value));
        }
    });

    test('unreadable values give an empty string', () => {
        for (const bad of [null, undefined, '', 'abc', '1', '2026-13-40 10:00:00', {}]) {
            expect(core.clock(bad)).toBe('');
            expect(core.listTime(bad, now)).toBe('');
            expect(core.dayLabel(bad, now)).toBe('');
        }
        expect(core.listTime('2026-12-30 08:30:00', 'abc')).toBe('');
        expect(core.dayLabel('2026-12-30 08:30:00', undefined)).toBe('');
    });
});

describe('mergeMessages', () => {
    test('unique by numeric id, ascending, incoming wins, inputs untouched', () => {
        const current = [{ id: 10, message: 'a' }, { id: '9', message: 'b' }];
        const incoming = [{ id: '10', message: 'a2' }, { id: 2, message: 'c' }, { id: 100, message: 'd' }];
        const before = JSON.stringify([current, incoming]);
        expect(core.mergeMessages(current, incoming).map(x => x.message)).toEqual(['c', 'b', 'a2', 'd']);
        expect(JSON.stringify([current, incoming])).toBe(before);
    });
});

describe('replaceNewest', () => {
    const list = (...ids) => ids.map(id => ({ id }));
    const ids = result => result.messages.map(m => m.id);

    test('a message deleted meanwhile disappears, older loaded ones stay', () => {
        const result = core.replaceNewest(list(1, 2, 3, 4, 5), list(3, 5, 6), 3);
        expect(ids(result)).toEqual([1, 2, 3, 5, 6]);
        expect(result.gap).toBe(false);
    });
    test('fewer than the limit is the whole conversation', () => {
        expect(ids(core.replaceNewest(list(1, 2, 3), list(2), 3))).toEqual([2]);
        expect(ids(core.replaceNewest(list(1, 2, 3), [], 3))).toEqual([]);
    });
    test('older ones are dropped when messages in between are missing', () => {
        const result = core.replaceNewest(list(1, 2, 3), list(7, 8, 9), 3);
        expect(ids(result)).toEqual([7, 8, 9]);
        expect(result.gap).toBe(true);
    });
});

describe('createOutbox', () => {
    test('add, fail, retry keeps the id, done removes; each change is stored', () => {
        const storage = fakeStorage();
        const outbox = core.createOutbox(storage);
        const stored = () => JSON.parse(storage.getItem('inbox:outbox'));
        const item = outbox.add('room-a', 'halo');
        expect(item).toEqual({ id: expect.stringMatching(UUID_V4), slug: 'room-a', text: 'halo', state: 'sending' });
        expect(stored()).toEqual([item]);
        outbox.fail(item.id);
        expect(stored()[0].state).toBe('failed');
        outbox.retry(item.id);
        expect(stored()).toEqual([item]);
        outbox.done(item.id);
        expect(stored()).toEqual([]);
        expect(outbox.forRoom('room-a')).toEqual([]);
    });

    test('forRoom gives copies in the order added', () => {
        const outbox = core.createOutbox(fakeStorage());
        outbox.add('a', '1');
        outbox.add('b', 'x');
        outbox.add('a', '2');
        const list = outbox.forRoom('a');
        expect(list.map(i => i.text)).toEqual(['1', '2']);
        list[0].text = 'changed';
        expect(outbox.forRoom('a')[0].text).toBe('1');
    });

    test('a send interrupted by closing the app loads as failed with the same id', () => {
        const storage = fakeStorage();
        const item = core.createOutbox(storage).add('a', 'halo');
        const reopened = core.createOutbox(storage);
        expect(reopened.forRoom('a')).toEqual([{ ...item, state: 'failed' }]);
        expect(JSON.parse(storage.getItem('inbox:outbox'))[0].state).toBe('failed');
    });

    test.each(['{broken', '{"a":1}', 'null', '[null,5]'])('broken stored value %s is ignored', raw => {
        const outbox = core.createOutbox(fakeStorage({ 'inbox:outbox': raw }));
        expect(outbox.forRoom('a')).toEqual([]);
        outbox.add('a', 'ok');
        expect(outbox.forRoom('a')).toHaveLength(1);
    });

    test.each([['throwing', brokenStorage()], ['missing', undefined]])('works in memory with %s storage', (_, storage) => {
        const outbox = core.createOutbox(storage);
        const item = outbox.add('a', 'halo');
        outbox.fail(item.id);
        expect(outbox.forRoom('a')[0].state).toBe('failed');
        outbox.clear();
        expect(outbox.forRoom('a')).toEqual([]);
    });

    test('two open windows do not erase each other\'s messages', () => {
        const storage = fakeStorage();
        const first = core.createOutbox(storage);
        const second = core.createOutbox(storage);
        const a = first.add('room', 'dari jendela 1');
        const b = second.add('room', 'dari jendela 2');
        expect(JSON.parse(storage.getItem('inbox:outbox')).map(i => i.id)).toEqual([a.id, b.id]);
        first.fail(a.id);
        second.done(b.id);
        expect(first.forRoom('room')).toEqual([{ ...a, state: 'failed' }]);
        second.clear();
        expect(first.forRoom('room')).toEqual([]);
    });

    test('a message is kept in memory when only writing fails', () => {
        const storage = fakeStorage({ 'inbox:outbox': '[]' });
        storage.setItem = () => { throw new Error('QuotaExceededError'); };
        const outbox = core.createOutbox(storage);
        const item = outbox.add('a', 'halo');
        outbox.fail(item.id);
        expect(outbox.forRoom('a')).toEqual([{ ...item, state: 'failed' }]);
    });

    test('a refusal keeps its reason until the message is sent again', () => {
        const storage = fakeStorage();
        const outbox = core.createOutbox(storage);
        const item = outbox.add('a', 'halo');
        outbox.fail(item.id, 'Pesan maksimal 2000 karakter.');
        expect(core.createOutbox(storage).forRoom('a')[0]).toEqual({ ...item, state: 'failed', reason: 'Pesan maksimal 2000 karakter.' });
        outbox.retry(item.id);
        expect(outbox.forRoom('a')).toEqual([item]);
        outbox.fail(item.id);
        expect(outbox.forRoom('a')[0].reason).toBeUndefined();
    });

    test('when the session ends, everything under way becomes failed; a kept reason stays', () => {
        const storage = fakeStorage();
        const outbox = core.createOutbox(storage);
        outbox.failSending();
        expect(storage.getItem('inbox:outbox')).toBeNull();
        const refused = outbox.add('a', 'satu');
        const waiting = outbox.add('b', 'dua');
        outbox.fail(refused.id, 'Ditolak');
        outbox.failSending();
        expect(outbox.forRoom('a')).toEqual([{ ...refused, state: 'failed', reason: 'Ditolak' }]);
        expect(outbox.forRoom('b')).toEqual([{ ...waiting, state: 'failed' }]);
    });

    test('forgetOwn drops what this window wrote, not what another window stored', () => {
        const storage = fakeStorage();
        const [first, second] = [core.createOutbox(storage), core.createOutbox(storage)];
        first.add('a', 'dari jendela ini');
        const other = second.add('a', 'dari jendela lain');
        first.forgetOwn();
        expect(first.forRoom('a')).toEqual([other]);
        expect(second.forRoom('a')).toEqual([other]);
    });

    test('forgetOwn also drops what could only be kept in memory', () => {
        const outbox = core.createOutbox(brokenStorage());
        outbox.add('a', 'halo');
        outbox.forgetOwn();
        expect(outbox.forRoom('a')).toEqual([]);
    });

    test('clear empties memory and storage', () => {
        const storage = fakeStorage({ other: '1' });
        const outbox = core.createOutbox(storage);
        outbox.add('a', 'halo');
        outbox.clear();
        expect([...storage.map.keys()]).toEqual(['other']);
    });

    test('ids are UUID v4 without crypto.randomUUID', () => {
        const original = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
        const real = globalThis.crypto;
        Object.defineProperty(globalThis, 'crypto', {
            configurable: true,
            value: { getRandomValues: array => real.getRandomValues(array) }
        });
        try {
            const outbox = core.createOutbox(fakeStorage());
            const ids = [outbox.add('a', '1').id, outbox.add('a', '2').id];
            ids.forEach(id => expect(id).toMatch(UUID_V4));
            expect(ids[0]).not.toBe(ids[1]);
        } finally {
            Object.defineProperty(globalThis, 'crypto', original);
        }
    });
});

describe('createDrafts', () => {
    test('get and set per conversation; blank removes the key', () => {
        const storage = fakeStorage();
        const drafts = core.createDrafts(storage);
        expect(drafts.get('a')).toBe('');
        drafts.set('a', ' halo ');
        expect(storage.getItem('inbox:draft:a')).toBe(' halo ');
        expect(core.createDrafts(storage).get('a')).toBe(' halo ');
        drafts.set('a', '   ');
        expect(storage.map.has('inbox:draft:a')).toBe(false);
        drafts.set('a', 'x');
        drafts.set('a', '');
        expect(storage.map.has('inbox:draft:a')).toBe(false);
        expect(drafts.get('a')).toBe('');
    });

    test('clear removes every draft and nothing else', () => {
        const storage = fakeStorage({ 'inbox:draft:a': '1', 'inbox:draft:b': '2', 'inbox:outbox': '[]', 'inbox:draft:c': '3', theme: 'x' });
        core.createDrafts(storage).clear();
        expect([...storage.map.keys()]).toEqual(['inbox:outbox', 'theme']);
    });

    test('forgetOwn drops what this window wrote, not what another window stored', () => {
        const storage = fakeStorage();
        const [first, second] = [core.createDrafts(storage), core.createDrafts(storage)];
        first.set('a', 'jendela ini');
        first.set('b', 'jendela ini');
        second.set('b', 'jendela lain');
        first.forgetOwn();
        expect(first.get('a')).toBe('');
        expect(first.get('b')).toBe('jendela lain');
        expect([...storage.map.keys()]).toEqual(['inbox:draft:b']);
    });

    test('works in memory when storage throws', () => {
        const drafts = core.createDrafts(brokenStorage());
        drafts.set('a', 'halo');
        expect(drafts.get('a')).toBe('halo');
        drafts.clear();
        expect(drafts.get('a')).toBe('');
    });
});

describe('newStaffReply', () => {
    const msg = (id, sender_id, sender_type, sender_name) => ({ id, sender_id, sender_type, sender_name });

    test('name of the newest reply by another staff member', () => {
        const list = [msg(12, 'S2', 'staff', 'Liza'), msg('11', 'S3', 'staff', 'Urfi'), msg(13, 'S1', 'staff', 'Saya'), msg(14, 'P1', 'patient', 'Ibu')];
        expect(core.newStaffReply(list, 'S1', 10)).toBe('Liza');
    });
    test('null for own, patient and already seen messages', () => {
        expect(core.newStaffReply([msg(11, 7, 'staff', 'Saya')], '7', 10)).toBeNull();
        expect(core.newStaffReply([msg(11, 'P1', 'patient', 'Ibu')], 'S1', 10)).toBeNull();
        expect(core.newStaffReply([msg(10, 'S2', 'staff', 'Liza')], 'S1', '10')).toBeNull();
        expect(core.newStaffReply([], 'S1', 10)).toBeNull();
    });
    test('falls back to Staf lain', () => {
        expect(core.newStaffReply([msg(11, 'S2', 'staff', '')], 'S1', 10)).toBe('Staf lain');
    });
});

describe('stripQuote', () => {
    test('removes only a leading quote marker', () => {
        expect(core.stripQuote('[[q:eyJhIjoxfQ==]]\nhalo')).toBe('halo');
        expect(core.stripQuote('[[q:YWI+/w==]]halo')).toBe('halo');
        expect(core.stripQuote('halo [[q:YWI=]]')).toBe('halo [[q:YWI=]]');
        expect(core.stripQuote(null)).toBe('');
    });
});
