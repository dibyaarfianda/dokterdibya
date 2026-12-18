'use strict';

const crypto = require('crypto');
const { createEmergencyCardLinks, LINK_HOURS } = require('../../services/EmergencyCardLinks');

const NOW = new Date(2026, 11, 18, 19, 52, 0);
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');

/** A small in-memory stand-in for the emergency_card_links table. */
function makeDb() {
    const state = { rows: [], log: [], nextId: 1 };
    async function query(sql, params = []) {
        state.log.push({ sql, params });
        if (/^UPDATE emergency_card_links SET revoked_at/.test(sql)) {
            const [at, patientId] = params;
            const hit = state.rows.filter((r) => r.patient_id === patientId && r.revoked_at === null);
            hit.forEach((r) => { r.revoked_at = at; });
            return [{ affectedRows: hit.length }];
        }
        if (/^INSERT INTO emergency_card_links/.test(sql)) {
            const [patientId, tokenHash, createdAt, expiresAt] = params;
            state.rows.push({ id: state.nextId++, patient_id: patientId, token_hash: tokenHash, created_at: createdAt,
                expires_at: expiresAt, revoked_at: null, open_count: 0, last_opened_at: null });
            return [{ insertId: state.nextId - 1 }];
        }
        if (/^UPDATE emergency_card_links SET open_count/.test(sql)) {
            const [at, tokenHash, now] = params;
            const row = state.rows.find((r) => r.token_hash === tokenHash && r.revoked_at === null && r.expires_at > now);
            if (!row) return [{ affectedRows: 0 }];
            row.open_count += 1;
            row.last_opened_at = at;
            return [{ affectedRows: 1 }];
        }
        if (/^SELECT patient_id FROM emergency_card_links/.test(sql)) {
            return [state.rows.filter((r) => r.token_hash === params[0]).map((r) => ({ patient_id: r.patient_id }))];
        }
        if (/^SELECT expires_at, open_count, last_opened_at FROM emergency_card_links/.test(sql)) {
            const [patientId, now] = params;
            return [state.rows.filter((r) => r.patient_id === patientId && r.revoked_at === null && r.expires_at > now)
                .sort((a, b) => b.id - a.id).slice(0, 1)];
        }
        throw new Error('unexpected sql: ' + sql);
    }
    const connection = { query, beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {} };
    return { state, query, getConnection: async () => connection };
}

function service(db, at = NOW) {
    let clock = at;
    const links = createEmergencyCardLinks({ db, now: () => clock });
    return { links, setNow: (d) => { clock = d; } };
}

test('a link is valid for 6 hours', () => {
    expect(LINK_HOURS).toBe(6);
});

describe('create', () => {
    test('stores only the SHA-256 of the token and expires 6 hours later', async () => {
        const db = makeDb();
        const { links } = service(db);
        const made = await links.create('P1');

        expect(made.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(made.expires_at.getTime()).toBe(NOW.getTime() + 6 * 3600 * 1000);
        expect(db.state.rows).toHaveLength(1);
        expect(db.state.rows[0].token_hash).toBe(sha(made.token));
        expect(JSON.stringify(db.state.log)).not.toContain(made.token);
    });

    test('revokes the earlier link of that patient before adding the new one', async () => {
        const db = makeDb();
        const { links } = service(db);
        const first = await links.create('P1');
        const second = await links.create('P1');

        const secondCall = db.state.log.slice(2);
        expect(secondCall[0].sql).toMatch(/^UPDATE emergency_card_links SET revoked_at/);
        expect(secondCall[1].sql).toMatch(/^INSERT INTO emergency_card_links/);
        expect(await links.open(first.token)).toBeNull();
        expect(await links.open(second.token)).toEqual({ patient_id: 'P1' });
    });

    test('does not touch another patient\'s link', async () => {
        const db = makeDb();
        const { links } = service(db);
        const other = await links.create('P2');
        await links.create('P1');
        expect(await links.open(other.token)).toEqual({ patient_id: 'P2' });
    });
});

describe('open', () => {
    test('returns the patient and counts the opening', async () => {
        const db = makeDb();
        const { links } = service(db);
        const made = await links.create('P1');

        expect(await links.open(made.token)).toEqual({ patient_id: 'P1' });
        expect(db.state.rows[0].open_count).toBe(1);
        expect(db.state.rows[0].last_opened_at).toEqual(NOW);
    });

    test('one second after the 6 hours it answers null and the count does not rise', async () => {
        const db = makeDb();
        const { links, setNow } = service(db);
        const made = await links.create('P1');
        setNow(new Date(made.expires_at.getTime() + 1000));

        expect(await links.open(made.token)).toBeNull();
        expect(db.state.rows[0].open_count).toBe(0);
    });

    test('exactly at the expiry time it is already closed', async () => {
        const db = makeDb();
        const { links, setNow } = service(db);
        const made = await links.create('P1');
        setNow(new Date(made.expires_at.getTime()));
        expect(await links.open(made.token)).toBeNull();
    });

    test('a revoked link answers null', async () => {
        const db = makeDb();
        const { links } = service(db);
        const made = await links.create('P1');
        expect(await links.revoke('P1')).toEqual({ revoked: 1 });
        expect(await links.open(made.token)).toBeNull();
        expect(db.state.rows[0].open_count).toBe(0);
    });

    test.each([['abc'], [''], [null], [undefined], [42], [{}], ['x'.repeat(5000)], ['a'.repeat(42) + '!']])(
        'a malformed token %p answers null without a query',
        async (token) => {
            const db = makeDb();
            const { links } = service(db);
            expect(await links.open(token)).toBeNull();
            expect(db.state.log).toHaveLength(0);
        }
    );

    test('an unknown well-formed token answers null', async () => {
        const db = makeDb();
        const { links } = service(db);
        await links.create('P1');
        expect(await links.open('A'.repeat(43))).toBeNull();
    });
});

describe('current', () => {
    test('describes the active link and is null when there is none', async () => {
        const db = makeDb();
        const { links, setNow } = service(db);
        expect(await links.current('P1')).toBeNull();

        const made = await links.create('P1');
        await links.open(made.token);
        expect(await links.current('P1')).toEqual({ expires_at: made.expires_at, open_count: 1, last_opened_at: NOW });

        setNow(new Date(made.expires_at.getTime() + 1));
        expect(await links.current('P1')).toBeNull();
    });
});
