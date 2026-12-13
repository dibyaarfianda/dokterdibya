'use strict';

const { markPatientDelivered } = require('../../services/MarkDelivered');

function makeDb({ patient = true, maxChild = null, insertId = 41, pregnancies = [], linkedBirths = [] } = {}) {
    const calls = [];
    const conn = {
        async query(sql, params) {
            calls.push({ sql, params });
            if (sql.includes('FROM patients')) return [patient ? [{ id: 'P1', full_name: 'Ibu Ani' }] : []];
            if (/FROM pregnancies WHERE patient_id = \?/.test(sql)) return [pregnancies];
            if (/FROM birth_congratulations\s+WHERE patient_id = \? AND pregnancy_id = \?/.test(sql)) {
                return [linkedBirths.filter(b => b.pregnancy_id === params[1])];
            }
            if (sql.includes('MAX(child_number)')) return [[{ max_child: maxChild }]];
            if (sql.includes('INSERT INTO birth_congratulations')) return [{ insertId }];
            throw new Error('unexpected sql: ' + sql);
        },
        beginTransaction: jest.fn(async () => { calls.push({ sql: 'BEGIN' }); }),
        commit: jest.fn(async () => { calls.push({ sql: 'COMMIT' }); }),
        rollback: jest.fn(async () => { calls.push({ sql: 'ROLLBACK' }); }),
        release: jest.fn()
    };
    return { calls, conn, getConnection: async () => conn };
}

const actor = { id: 's1' };
const birth = { ended_on: '2026-11-18', delivery_method: 'SC (Caesar)', delivery_indication: 'Letak sungsang', delivery_place: 'RSIA Melinda', babies: [{ weight_g: 2965, sex: 'P', alive: true }] };
const MISSING = 'Isi tanggal dan cara lahir. Muat ulang halaman bila formulir tidak muncul.';

describe('markPatientDelivered', () => {
    test('inserts the birth and ends the pregnancy as lahir_hidup in one transaction', async () => {
        const db = makeDb({ maxChild: 1, insertId: 41 });
        const episodes = { endOngoing: jest.fn(async () => ({ pregnancy: { id: 3 } })) };
        const out = await markPatientDelivered({ db, episodes, patientId: 'P1', actor, today: '2026-11-21', birth });
        expect(episodes.endOngoing).toHaveBeenCalledWith(
            'P1',
            { outcome: 'lahir_hidup', ...birth, linkTable: 'birth_congratulations', linkId: 41 },
            actor,
            db.conn
        );
        const insert = db.calls.find(c => /INSERT INTO birth_congratulations/.test(c.sql));
        expect(insert.sql).not.toMatch(/CURDATE/);
        expect(insert.params).toEqual(['P1', 2, '2026-11-18']);
        expect(out).toEqual({
            status: 200,
            body: {
                success: true,
                child_number: 2,
                message: 'Pasien Ibu Ani berhasil ditandai sudah melahirkan (anak ke-2)'
            }
        });
        expect(db.calls.map(c => c.sql).filter(s => ['BEGIN', 'COMMIT', 'ROLLBACK'].includes(s))).toEqual(['BEGIN', 'COMMIT']);
        expect(db.conn.release).toHaveBeenCalledTimes(1);
    });

    test('first child gets number 1', async () => {
        const db = makeDb({ maxChild: null });
        const episodes = { endOngoing: jest.fn(async () => ({})) };
        const out = await markPatientDelivered({ db, episodes, patientId: 'P1', actor, today: '2026-11-21', birth });
        expect(out.body.child_number).toBe(1);
    });

    test('unknown patient -> 404, nothing inserted, rolled back', async () => {
        const db = makeDb({ patient: false });
        const episodes = { endOngoing: jest.fn() };
        const out = await markPatientDelivered({ db, episodes, patientId: 'P1', actor, today: '2026-11-21', birth });
        expect(out).toEqual({ status: 404, body: { success: false, message: 'Pasien tidak ditemukan' } });
        expect(episodes.endOngoing).not.toHaveBeenCalled();
        expect(db.calls.some(c => c.sql.includes('INSERT'))).toBe(false);
        expect(db.conn.release).toHaveBeenCalledTimes(1);
    });

    test('pregnancy write failure rolls back and rethrows', async () => {
        const db = makeDb();
        const episodes = { endOngoing: jest.fn(async () => { throw new Error('boom'); }) };
        await expect(markPatientDelivered({ db, episodes, patientId: 'P1', actor, today: '2026-11-21', birth })).rejects.toThrow('boom');
        expect(db.conn.rollback).toHaveBeenCalled();
        expect(db.conn.commit).not.toHaveBeenCalled();
        expect(db.conn.release).toHaveBeenCalledTimes(1);
    });
});

describe('markPatientDelivered after a reported birth', () => {
    test('a birth card already linked to the ongoing pregnancy is reused: no insert, pregnancy ended with that card', async () => {
        const db = makeDb({
            maxChild: 1,
            pregnancies: [{ id: 2, status: 'ended' }, { id: 7, status: 'ongoing' }],
            linkedBirths: [{ id: 55, child_number: 1, pregnancy_id: 7 }]
        });
        const episodes = { endOngoing: jest.fn(async () => ({ pregnancy: { id: 7 } })) };
        const out = await markPatientDelivered({ db, episodes, patientId: 'P1', actor, today: '2026-11-21', birth });
        expect(db.calls.some(c => c.sql.includes('INSERT'))).toBe(false);
        expect(db.calls.some(c => c.sql.includes('MAX(child_number)'))).toBe(false);
        expect(episodes.endOngoing).toHaveBeenCalledWith(
            'P1',
            { outcome: 'lahir_hidup', ...birth, linkTable: 'birth_congratulations', linkId: 55 },
            actor,
            db.conn
        );
        expect(out.status).toBe(200);
        expect(out.body.child_number).toBe(1);
        expect(out.body.message).toBe('Pasien Ibu Ani berhasil ditandai sudah melahirkan (anak ke-1)');
    });

    test('twins already reported: links the lowest child number', async () => {
        const db = makeDb({
            pregnancies: [{ id: 7, status: 'ongoing' }],
            linkedBirths: [{ id: 60, child_number: 2, pregnancy_id: 7 }, { id: 61, child_number: 3, pregnancy_id: 7 }]
        });
        const episodes = { endOngoing: jest.fn(async () => ({})) };
        const out = await markPatientDelivered({ db, episodes, patientId: 'P1', actor, today: '2026-11-21', birth });
        expect(episodes.endOngoing.mock.calls[0][1].linkId).toBe(60);
        expect(out.body.child_number).toBe(2);
    });

    test('pregnancies are locked before the birth rows are read', async () => {
        const db = makeDb({ pregnancies: [{ id: 7, status: 'ongoing' }], linkedBirths: [{ id: 55, child_number: 1, pregnancy_id: 7 }] });
        const episodes = { endOngoing: jest.fn(async () => ({})) };
        await markPatientDelivered({ db, episodes, patientId: 'P1', actor, today: '2026-11-21', birth });
        const sqls = db.calls.map(c => c.sql || '');
        const preg = sqls.findIndex(s => /FROM pregnancies WHERE patient_id = \?[\s\S]*FOR UPDATE/.test(s));
        const birthRead = sqls.findIndex(s => /FROM birth_congratulations[\s\S]*pregnancy_id = \?[\s\S]*FOR UPDATE/.test(s));
        expect(preg).toBeGreaterThan(-1);
        expect(birthRead).toBeGreaterThan(preg);
    });

    test('an ongoing pregnancy without a linked card still inserts a new card', async () => {
        const db = makeDb({ maxChild: 1, insertId: 70, pregnancies: [{ id: 7, status: 'ongoing' }], linkedBirths: [{ id: 9, child_number: 1, pregnancy_id: 2 }] });
        const episodes = { endOngoing: jest.fn(async () => ({})) };
        const out = await markPatientDelivered({ db, episodes, patientId: 'P1', actor, today: '2026-11-21', birth });
        expect(db.calls.some(c => c.sql.includes('INSERT INTO birth_congratulations'))).toBe(true);
        expect(episodes.endOngoing.mock.calls[0][1].linkId).toBe(70);
        expect(out.body.child_number).toBe(2);
    });
});

describe('markPatientDelivered with episode errors', () => {
    test('a status error from endOngoing is rethrown intact after rollback (route maps it)', async () => {
        const { PregnancyEpisodeError } = require('../../services/PregnancyEpisodeService');
        const { pregnancyErrorResponse } = require('../../services/PregnancyErrorResponse');
        const db = makeDb();
        const episodes = { endOngoing: jest.fn(async () => { throw new PregnancyEpisodeError(400, 'Tanggal selesai tidak boleh sebelum HPHT kehamilan tersebut'); }) };
        let err;
        try { await markPatientDelivered({ db, episodes, patientId: 'P1', actor, today: '2026-11-21', birth }); } catch (e) { err = e; }
        expect(err).toBeInstanceOf(PregnancyEpisodeError);
        expect(db.conn.rollback).toHaveBeenCalled();
        expect(pregnancyErrorResponse(err, 'Gagal menandai pasien melahirkan'))
            .toMatchObject({ status: 400, body: { success: false, message: 'Tanggal selesai tidak boleh sebelum HPHT kehamilan tersebut' } });
    });
});

describe('markPatientDelivered takes the facts', () => {
    const ongoing = { id: 3, status: 'ongoing', hpht: '2026-03-01' };
    const run = (over, dbOpts = {}) => {
        const db = makeDb({ pregnancies: [ongoing], ...dbOpts });
        const episodes = { endOngoing: jest.fn(async () => ({ pregnancy: { id: 3 } })) };
        return { db, episodes, promise: markPatientDelivered({ db, episodes, patientId: 'P1', actor, today: '2026-11-21', birth: over === undefined ? undefined : over }) };
    };

    test('a reused linked card is not updated', async () => {
        const db = makeDb({ pregnancies: [ongoing], linkedBirths: [{ id: 55, child_number: 1, pregnancy_id: 3 }] });
        const episodes = { endOngoing: jest.fn(async () => ({})) };
        await markPatientDelivered({ db, episodes, patientId: 'P1', actor, today: '2026-11-21', birth });
        expect(db.calls.some(c => /UPDATE birth_congratulations/.test(c.sql))).toBe(false);
        expect(episodes.endOngoing.mock.calls[0][1]).toMatchObject({ ...birth, outcome: 'lahir_hidup', linkId: 55 });
    });

    test.each([
        ['undefined', undefined],
        ['empty object', {}],
        ['no ended_on', { delivery_method: 'SC (Caesar)', delivery_indication: 'x' }],
        ['no delivery_method', { ended_on: '2026-11-18' }],
        ['blank delivery_method', { ended_on: '2026-11-18', delivery_method: '  ' }],
        ['invalid delivery_method', { ended_on: '2026-11-18', delivery_method: 'Sesar' }],
        ['not an object', 'abc']
    ])('%s -> 400 and no connection is taken', async (_name, input) => {
        const { db, episodes, promise } = run(input);
        const getConnection = jest.spyOn(db, 'getConnection');
        const out = await promise;
        expect(out.status).toBe(400);
        expect(out.body.success).toBe(false);
        expect(getConnection).not.toHaveBeenCalled();
        expect(db.calls).toHaveLength(0);
        expect(episodes.endOngoing).not.toHaveBeenCalled();
    });

    test('missing date or method uses the reload hint message', async () => {
        for (const input of [undefined, {}, { ended_on: '2026-11-18' }, { delivery_method: 'Vakum' }]) {
            const out = await run(input).promise;
            expect(out).toEqual({ status: 400, body: { success: false, message: MISSING } });
        }
    });

    test('an invalid calendar date and a date after today are 400 before any connection', async () => {
        for (const ended_on of ['2026-02-30', '18-11-2026', '2026-13-01']) {
            const { db, promise } = run({ ...birth, ended_on });
            const out = await promise;
            expect(out).toEqual({ status: 400, body: { success: false, message: 'Tanggal lahir tidak valid.' } });
            expect(db.calls).toHaveLength(0);
        }
        const { db, promise } = run({ ...birth, ended_on: '2026-11-22' });
        expect(await promise).toEqual({ status: 400, body: { success: false, message: 'Tanggal lahir tidak boleh di masa depan.' } });
        expect(db.calls).toHaveLength(0);
    });

    test('19 and 46 weeks since HPHT -> 400, rolled back, nothing written', async () => {
        const msg = 'Tanggal lahir tidak sesuai dengan usia kehamilan ini. Periksa kembali tanggalnya.';
        for (const ended_on of ['2026-07-12', '2027-01-17']) {
            const db = makeDb({ pregnancies: [ongoing] });
            const episodes = { endOngoing: jest.fn() };
            const out = await markPatientDelivered({ db, episodes, patientId: 'P1', actor, today: '2027-02-01', birth: { ...birth, ended_on } });
            expect(out).toEqual({ status: 400, body: { success: false, message: msg } });
            expect(db.conn.rollback).toHaveBeenCalled();
            expect(db.conn.commit).not.toHaveBeenCalled();
            expect(db.calls.some(c => /^\s*(INSERT|UPDATE)/.test(c.sql))).toBe(false);
            expect(episodes.endOngoing).not.toHaveBeenCalled();
            expect(db.conn.release).toHaveBeenCalledTimes(1);
        }
    });

    test('20 and 45 weeks are accepted (HPL-only dating works too)', async () => {
        for (const [row, ended_on] of [[ongoing, '2026-07-19'], [ongoing, '2027-01-10'], [{ id: 3, status: 'ongoing', hpl: '2026-12-06' }, '2026-11-18']]) {
            const db = makeDb({ pregnancies: [row] });
            const episodes = { endOngoing: jest.fn(async () => ({})) };
            const out = await markPatientDelivered({ db, episodes, patientId: 'P1', actor, today: '2027-02-01', birth: { ...birth, ended_on } });
            expect(out.status).toBe(200);
        }
    });

    test('HPL-only row: a date before the derived HPHT -> 400 rolled back; a valid date and an undated row are accepted', async () => {
        const hplOnly = { id: 3, status: 'ongoing', hpl: '2026-12-06' };
        const db = makeDb({ pregnancies: [hplOnly] });
        const episodes = { endOngoing: jest.fn() };
        const out = await markPatientDelivered({ db, episodes, patientId: 'P1', actor, today: '2026-11-21', birth: { ...birth, ended_on: '2026-02-20' } });
        expect(out).toEqual({ status: 400, body: { success: false, message: 'Tanggal lahir tidak sesuai dengan usia kehamilan ini. Periksa kembali tanggalnya.' } });
        expect(db.conn.rollback).toHaveBeenCalled();
        expect(db.conn.commit).not.toHaveBeenCalled();
        expect(episodes.endOngoing).not.toHaveBeenCalled();
        for (const row of [hplOnly, { id: 3, status: 'ongoing' }]) {
            const ok = makeDb({ pregnancies: [row] });
            const eps = { endOngoing: jest.fn(async () => ({})) };
            const res = await markPatientDelivered({ db: ok, episodes: eps, patientId: 'P1', actor, today: '2026-11-21', birth });
            expect(res.status).toBe(200);
            expect(eps.endOngoing).toHaveBeenCalledTimes(1);
        }
    });

    test('no ongoing row: the week check is skipped and endOngoing is still called', async () => {
        const db = makeDb({ pregnancies: [{ id: 2, status: 'ended', hpht: '2020-01-01' }] });
        const episodes = { endOngoing: jest.fn(async () => ({ attached: true })) };
        const out = await markPatientDelivered({ db, episodes, patientId: 'P1', actor, today: '2026-11-21', birth });
        expect(out.status).toBe(200);
        expect(episodes.endOngoing).toHaveBeenCalledTimes(1);
    });

    test.each([
        ['an older pregnancy', 2, [{ id: 2, status: 'ended' }, ongoing]],
        ['a closed pregnancy, nothing ongoing', 3, [{ id: 3, status: 'ended' }]],
        ['null', null, [ongoing]],
        ['an empty text', '', [ongoing]],
        ['a text', 'abc', [ongoing]],
        ['a list', [3], [ongoing]]
    ])('pregnancy_id %s is not the ongoing one -> 409, rolled back, no card', async (_name, pregnancy_id, pregnancies) => {
        const { db, episodes, promise } = run({ ...birth, pregnancy_id }, { pregnancies });
        expect(await promise).toEqual({ status: 409, body: { success: false, message: 'Data kehamilan sudah berubah. Muat ulang halaman.' } });
        expect(db.conn.rollback).toHaveBeenCalledTimes(1);
        expect(db.conn.commit).not.toHaveBeenCalled();
        expect(db.calls.some(c => /^\s*(INSERT|UPDATE)/.test(c.sql))).toBe(false);
        expect(episodes.endOngoing).not.toHaveBeenCalled();
        expect(db.conn.release).toHaveBeenCalledTimes(1);
    });

    test.each([3, '3'])('pregnancy_id %p of the ongoing pregnancy is accepted and not passed on', async pregnancy_id => {
        const { episodes, promise } = run({ ...birth, pregnancy_id });
        expect((await promise).status).toBe(200);
        expect(episodes.endOngoing.mock.calls[0][1]).not.toHaveProperty('pregnancy_id');
    });

    test('a client body cannot change the outcome or the link table', async () => {
        const db = makeDb({ pregnancies: [ongoing] });
        const episodes = { endOngoing: jest.fn(async () => ({})) };
        await markPatientDelivered({ db, episodes, patientId: 'P1', actor, today: '2026-11-21', birth: { ...birth, outcome: 'abortus', linkTable: 'patients', linkId: 1 } });
        expect(episodes.endOngoing.mock.calls[0][1]).toMatchObject({ outcome: 'lahir_hidup', linkTable: 'birth_congratulations', linkId: 41 });
    });

    test('the indication error of the episode service reaches the client as 400 with rollback', async () => {
        const { PregnancyEpisodeError } = require('../../services/PregnancyEpisodeService');
        const { pregnancyErrorResponse } = require('../../services/PregnancyErrorResponse');
        const db = makeDb({ pregnancies: [ongoing] });
        const failing = { endOngoing: jest.fn(async () => { throw new PregnancyEpisodeError(400, 'Indikasi wajib diisi untuk persalinan SC/Vakum/Forceps'); }) };
        let err;
        try { await markPatientDelivered({ db, episodes: failing, patientId: 'P1', actor, today: '2026-11-21', birth: { ...birth, delivery_indication: '' } }); } catch (e) { err = e; }
        expect(db.conn.rollback).toHaveBeenCalled();
        expect(db.conn.commit).not.toHaveBeenCalled();
        expect(pregnancyErrorResponse(err, 'x')).toMatchObject({ status: 400, body: { message: 'Indikasi wajib diisi untuk persalinan SC/Vakum/Forceps' } });
    });
});
