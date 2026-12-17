jest.mock('../../utils/logger', () => ({ warn: jest.fn(), info: jest.fn(), error: jest.fn() }));

const logger = require('../../utils/logger');
const {
    KINDS, routeKey, wibDay, isFromPortal, refererPath, record, flush, start, stop, onFlush, _reset
} = require('../../services/PortalHealth');

const reqWith = headers => ({ headers });

describe('portal health recorder', () => {
    let db;

    beforeEach(() => {
        _reset();
        logger.warn.mockClear();
        db = { query: jest.fn().mockResolvedValue([{ affectedRows: 1 }]) };
    });

    test('routeKey hides changing and personal parts', () => {
        expect(routeKey('/api/patient/visits/DRD1700/bill?_t=1')).toBe('/api/patient/visits/:id/bill');
        expect(routeKey('/api/patient-documents/42/view')).toBe('/api/patient-documents/:id/view');
        expect(routeKey('/api/patient/premium/orders/PRM-1111-2222')).toBe('/api/patient/premium/orders/:id');
        expect(routeKey('/api/x/siti%40mail.com/y')).toBe('/api/x/:id/y');
        expect(routeKey('/api/x/siti@mail.com/y')).toBe('/api/x/:id/y');
        expect(routeKey('/api/patient-documents/share/a1b2c3d4e5f6g7h8')).toBe('/api/patient-documents/share/:id');
        expect(routeKey('/api/patient-notifications/popup-pending')).toBe('/api/patient-notifications/popup-pending');
        expect(routeKey('/api/x/' + 'q'.repeat(40))).toBe('/api/x/:id');
        expect(routeKey('/api/' + 'a/'.repeat(200)).length).toBeLessThanOrEqual(190);
    });

    test('wibDay uses local date parts', () => {
        expect(wibDay(new Date(2026, 11, 5, 0, 30))).toBe('2026-12-05');
    });

    test('record adds up and flush writes one batch', async () => {
        record(KINDS.REFUSED, 'get', '/api/a/1', '/patient-menu.html');
        record(KINDS.REFUSED, 'GET', '/api/a/2');
        expect(await flush(db)).toBe(1);
        expect(db.query.mock.calls[0][0]).toMatch(/INSERT INTO portal_health_daily/);
        expect(db.query.mock.calls[0][0]).toMatch(/count = count \+ VALUES\(count\)/);
        const rows = db.query.mock.calls[0][1][0];
        expect(rows).toHaveLength(1);
        expect(rows[0][0]).toBe(wibDay());
        expect(rows[0].slice(1, 5)).toEqual(['refused', 'GET', '/api/a/:id', 2]);
        expect(rows[0][7]).toBe('/patient-menu.html');
        expect(await flush(db)).toBe(0);
        expect(db.query).toHaveBeenCalledTimes(1);
    });

    test('more than 300 keys a day go to /other', async () => {
        const word = i => String.fromCharCode(97 + (i % 26)) + String.fromCharCode(97 + Math.floor(i / 26));
        for (let i = 0; i < 305; i += 1) record(KINDS.NOT_FOUND, 'GET', `/api/made-up-${word(i)}`);
        await flush(db);
        const rows = db.query.mock.calls[0][1][0];
        expect(rows).toHaveLength(301);
        const other = rows.find(row => row[3] === '/other');
        expect(other[4]).toBe(5);
    });

    test('a failing database never throws and warns once', async () => {
        db.query.mockRejectedValue(Object.assign(new Error('no table'), { code: 'ER_NO_SUCH_TABLE' }));
        record(KINDS.OK, 'GET', '/api/a');
        await expect(flush(db)).resolves.toBe(0);
        record(KINDS.OK, 'GET', '/api/a');
        await expect(flush(db)).resolves.toBe(0);
        expect(logger.warn).toHaveBeenCalledTimes(1);
        expect(logger.warn).toHaveBeenCalledWith('Portal health not recorded', { code: 'ER_NO_SUCH_TABLE' });
    });

    test('record never throws on bad input', () => {
        expect(() => record('ok', undefined, undefined)).not.toThrow();
        expect(() => record(undefined, null, { not: 'a string' })).not.toThrow();
    });

    test('isFromPortal reads Origin, then Referer', () => {
        expect(isFromPortal(reqWith({ origin: 'https://sisiwanita.id' }))).toBe(true);
        expect(isFromPortal(reqWith({ referer: 'https://www.dokterdibya.com/patient-menu.html?x=1' }))).toBe(true);
        expect(isFromPortal(reqWith({ origin: 'capacitor://localhost' }))).toBe(true);
        expect(isFromPortal(reqWith({ origin: 'https://evil.example', referer: 'https://sisiwanita.id/' }))).toBe(false);
        expect(isFromPortal(reqWith({ referer: 'https://sisiwanita.id.evil.example/' }))).toBe(false);
        expect(isFromPortal(reqWith({}))).toBe(false);
        expect(isFromPortal(reqWith({ referer: 'not a url' }))).toBe(false);
    });

    test('refererPath drops host and query', () => {
        expect(refererPath(reqWith({ referer: 'https://sisiwanita.id/patient-menu.html?x=1#y' }))).toBe('/patient-menu.html');
        expect(refererPath(reqWith({}))).toBeNull();
        expect(refererPath(reqWith({ referer: 'garbage' }))).toBeNull();
    });

    test('the source page path is cleaned like a route key', () => {
        expect(refererPath(reqWith({ referer: 'https://sisiwanita.id/riwayat/DRD1234/siti%40mail.com?x=1' }))).toBe('/riwayat/:id/:id');
    });

    test('a flood of successful or probing paths cannot use up the keys for real problems', async () => {
        const word = i => String.fromCharCode(97 + (i % 26)) + String.fromCharCode(97 + Math.floor(i / 26));
        for (let i = 0; i < 400; i += 1) record(KINDS.OK, 'GET', `/api/flood-${word(i)}`);
        for (let i = 0; i < 400; i += 1) record(KINDS.REFUSED_OTHER, 'GET', `/api/probe-${word(i)}`);
        record(KINDS.REFUSED, 'GET', '/api/patient-notifications/popup-pending');
        record(KINDS.SERVER_ERROR, 'GET', '/api/patient/visits');
        await flush(db);
        const rows = db.query.mock.calls[0][1][0];
        expect(rows.find(row => row[1] === 'refused')[3]).toBe('/api/patient-notifications/popup-pending');
        expect(rows.find(row => row[1] === 'server_error')[3]).toBe('/api/patient/visits');
    });

    test('records made during a write are kept for the next flush', async () => {
        let release;
        db.query.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve([{}]); }));
        record(KINDS.OK, 'GET', '/api/a');
        const first = flush(db);
        record(KINDS.OK, 'GET', '/api/b');
        release();
        await first;
        expect(await flush(db)).toBe(1);
        expect(db.query.mock.calls[1][1][0][0][3]).toBe('/api/b');
    });

    test('onFlush listeners run after a flush from the timer path', async () => {
        const listener = jest.fn().mockResolvedValue();
        onFlush(listener);
        record(KINDS.OK, 'GET', '/api/a');
        const { _tick } = require('../../services/PortalHealth');
        await _tick(db);
        expect(listener).toHaveBeenCalledTimes(1);
    });

    test('start does nothing under NODE_ENV=test', () => {
        jest.useFakeTimers();
        start();
        expect(jest.getTimerCount()).toBe(0);
        stop();
        jest.useRealTimers();
    });
});
