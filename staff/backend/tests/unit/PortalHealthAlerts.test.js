jest.mock('../../utils/logger', () => ({ warn: jest.fn(), info: jest.fn(), error: jest.fn() }));

const logger = require('../../utils/logger');
const alerts = require('../../services/PortalHealthAlerts');

const ON = { PORTAL_HEALTH_ALERTS: 'true', PORTAL_ALERT_TELEGRAM_BOT_TOKEN: '123:SECRET', PORTAL_ALERT_TELEGRAM_CHAT_ID: '99' };
const at = (h, m) => new Date(2026, 11, 18, h, m, 0);
const refusedRow = (over = {}) => ({
    id: 7, kind: 'refused', method: 'GET', route_key: '/api/x', count: 1, first_seen_at: at(10, 2), sample: '/patient-menu.html', ...over
});

// Answers each statement by what it does, and keeps the statements for assertions.
function fakeDb({ candidates = [], claim = 1, counter = [], summaryRows = [], summaryClaim = 1 } = {}) {
    const counts = [...counter];
    const calls = [];
    const query = jest.fn(async (sql, params) => {
        calls.push({ sql, params });
        if (/^\s*SELECT[\s\S]*alerted_at IS NULL/.test(sql)) return [candidates];
        if (/SET alerted_at = NOW\(\)/.test(sql)) return [{ affectedRows: claim }];
        if (/'alert_count'/.test(sql)) {
            const value = counts.length ? counts.shift() : 1;
            return [value === 1 ? { affectedRows: 1, insertId: 500 } : { affectedRows: 2, insertId: value }];
        }
        if (/INSERT IGNORE[\s\S]*'summary_sent'/.test(sql)) return [{ affectedRows: summaryClaim }];
        if (/^\s*SELECT[\s\S]*ORDER BY count DESC/.test(sql)) return [summaryRows];
        if (/^\s*DELETE/.test(sql)) return [{ affectedRows: 4 }];
        throw new Error('unexpected SQL: ' + sql);
    });
    return { query, calls };
}

describe('portal health alerts', () => {
    beforeEach(() => logger.warn.mockClear());

    test('alertsEnabled needs the switch and both Telegram values', () => {
        expect(alerts.alertsEnabled(ON)).toBe(true);
        expect(alerts.alertsEnabled({ ...ON, PORTAL_HEALTH_ALERTS: 'false' })).toBe(false);
        expect(alerts.alertsEnabled({ ...ON, PORTAL_ALERT_TELEGRAM_CHAT_ID: '' })).toBe(false);
        expect(alerts.alertsEnabled({})).toBe(false);
    });

    test('disabled: no query, nothing sent', async () => {
        const db = fakeDb({ candidates: [refusedRow()] });
        const send = jest.fn();
        expect(await alerts.processAlerts({ db, send, env: {} })).toBe(0);
        expect(db.query).not.toHaveBeenCalled();
        expect(send).not.toHaveBeenCalled();
    });

    test('first-ever refused key alerts once', async () => {
        const db = fakeDb({ candidates: [refusedRow()] });
        const send = jest.fn().mockResolvedValue(true);
        expect(await alerts.processAlerts({ db, send, env: ON, now: at(10, 3) })).toBe(1);
        expect(send).toHaveBeenCalledTimes(1);
        expect(send.mock.calls[0][0]).toBe(
            'Portal pasien: server menolak GET /api/x (dari /patient-menu.html), 1 kali sejak 10.02. Kemungkinan alamat belum didaftarkan untuk pasien.'
        );
        const claim = db.calls.find(call => /SET alerted_at/.test(call.sql));
        expect(claim.sql).toMatch(/WHERE id = \? AND alerted_at IS NULL/);
        expect(claim.params).toEqual([7]);
    });

    test('lost claim sends nothing and does not raise the day counter', async () => {
        const db = fakeDb({ candidates: [refusedRow()], claim: 0 });
        const send = jest.fn();
        expect(await alerts.processAlerts({ db, send, env: ON })).toBe(0);
        expect(send).not.toHaveBeenCalled();
        expect(db.calls.some(call => /'alert_count'/.test(call.sql))).toBe(false);
    });

    test('11th alert sends the "sisanya" line, 12th sends nothing', async () => {
        const db = fakeDb({ candidates: [refusedRow({ id: 1 }), refusedRow({ id: 2 }), refusedRow({ id: 3 })], counter: [10, 11, 12] });
        const send = jest.fn().mockResolvedValue(true);
        expect(await alerts.processAlerts({ db, send, env: ON })).toBe(2);
        expect(send.mock.calls[0][0]).toMatch(/server menolak/);
        expect(send.mock.calls[1][0]).toBe('Portal pasien: ada peringatan lain hari ini. Sisanya ada di ringkasan besok pagi.');
    });

    test('failed send does not throw and is not retried', async () => {
        const db = fakeDb({ candidates: [refusedRow()] });
        const send = jest.fn().mockResolvedValue(false);
        await expect(alerts.processAlerts({ db, send, env: ON })).resolves.toBe(0);
        expect(send).toHaveBeenCalledTimes(1);
    });

    test('a database error is swallowed', async () => {
        const db = { query: jest.fn().mockRejectedValue(Object.assign(new Error('x'), { code: 'ER_NO_SUCH_TABLE' })) };
        await expect(alerts.processAlerts({ db, send: jest.fn(), env: ON })).resolves.toBe(0);
        await expect(alerts.sendDailySummary({ db, send: jest.fn(), env: ON })).resolves.toBe(false);
        await expect(alerts.purgeOld({ db })).resolves.toBe(0);
    });

    test('candidate SQL asks for count >= 3 and excludes keys seen on an earlier day', async () => {
        const db = fakeDb();
        await alerts.processAlerts({ db, send: jest.fn(), env: ON, now: at(9, 0) });
        const select = db.calls[0];
        expect(select.sql).toMatch(/count >= \?/);
        expect(select.sql).toMatch(/NOT EXISTS/);
        expect(select.sql).toMatch(/e\.day < h\.day/);
        expect(select.sql).not.toMatch(/refused_other/);
        expect(select.sql).toMatch(/h\.route_key <> '\/other'/);
        expect(select.params).toEqual(['2026-12-18', 3]);
    });

    test('alert texts for unmatched and failing routes', () => {
        expect(alerts.alertText(refusedRow({ kind: 'not_found', count: 3, sample: null })))
            .toBe('Portal pasien: alamat GET /api/x tidak ada di server, 3 kali sejak 10.02.');
        expect(alerts.alertText(refusedRow({ kind: 'server_error', method: 'POST', count: 4, sample: null })))
            .toBe('Portal pasien: server gagal menjawab POST /api/x, 4 kali sejak 10.02.');
        expect(alerts.alertText(refusedRow({ sample: null }))).not.toMatch(/dari/);
    });

    test('summary: nothing yesterday is not sent and not claimed', async () => {
        const db = fakeDb({ summaryRows: [] });
        const send = jest.fn();
        expect(await alerts.sendDailySummary({ db, send, env: ON, now: at(7, 0) })).toBe(false);
        expect(send).not.toHaveBeenCalled();
        expect(db.calls.some(call => /summary_sent/.test(call.sql) && /INSERT/.test(call.sql))).toBe(false);
        expect(db.calls[0].params[0]).toBe('2026-12-17');
    });

    test('summary: rows give one message with header and counts', async () => {
        const db = fakeDb({ summaryRows: [
            { kind: 'refused', method: 'GET', route_key: '/api/x', count: 12, sample: '/patient-menu.html' },
            { kind: 'server_error', method: 'POST', route_key: '/api/y/:id', count: 2, sample: null },
            { kind: 'refused_other', method: 'GET', route_key: '/api/users', count: 1, sample: null }
        ] });
        const send = jest.fn().mockResolvedValue(true);
        expect(await alerts.sendDailySummary({ db, send, env: ON, now: at(7, 0) })).toBe(true);
        expect(send.mock.calls[0][0]).toBe([
            'Ringkasan portal pasien 17 Des 2026',
            'Ditolak: GET /api/x, 12 kali (dari /patient-menu.html)',
            'Server gagal: POST /api/y/:id, 2 kali',
            'Ditolak, bukan dari halaman portal: GET /api/users, 1 kali'
        ].join('\n'));
    });

    test('summary: a very long list is cut to fit one Telegram message', async () => {
        const summaryRows = Array.from({ length: 30 }, (_, i) => ({
            kind: 'refused', method: 'GET', route_key: '/api/' + 'k'.repeat(180) + i, count: 30 - i, sample: '/' + 's'.repeat(290)
        }));
        const db = fakeDb({ summaryRows });
        const send = jest.fn().mockResolvedValue(true);
        expect(await alerts.sendDailySummary({ db, send, env: ON, now: at(7, 0) })).toBe(true);
        expect(send.mock.calls[0][0].length).toBeLessThanOrEqual(3900);
        expect(send.mock.calls[0][0]).toMatch(/\n\(daftar dipotong\)$/);
    });

    test('summary: the second caller loses the claim', async () => {
        const db = fakeDb({ summaryRows: [{ kind: 'refused', method: 'GET', route_key: '/api/x', count: 1, sample: null }], summaryClaim: 0 });
        const send = jest.fn();
        expect(await alerts.sendDailySummary({ db, send, env: ON, now: at(7, 0) })).toBe(false);
        expect(send).not.toHaveBeenCalled();
    });

    test('purgeOld deletes rows older than 90 days', async () => {
        const db = fakeDb();
        expect(await alerts.purgeOld({ db, now: at(3, 40) })).toBe(4);
        expect(db.calls[0].params).toEqual(['2026-09-19']);
    });

    test('sendTelegram posts to the chat and never logs the token', async () => {
        const ok = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
        expect(await alerts.sendTelegram('halo', { fetchImpl: ok, env: ON })).toBe(true);
        expect(ok.mock.calls[0][0]).toBe('https://api.telegram.org/bot123:SECRET/sendMessage');
        expect(JSON.parse(ok.mock.calls[0][1].body)).toEqual({ chat_id: '99', text: 'halo' });

        const down = jest.fn().mockRejectedValue(new Error('connect https://api.telegram.org/bot123:SECRET/sendMessage failed'));
        expect(await alerts.sendTelegram('halo', { fetchImpl: down, env: ON })).toBe(false);
        const refused = jest.fn().mockResolvedValue({ ok: false, status: 401, json: async () => ({ ok: false }) });
        expect(await alerts.sendTelegram('halo', { fetchImpl: refused, env: ON })).toBe(false);
        expect(JSON.stringify(logger.warn.mock.calls)).not.toMatch(/SECRET/);
        expect(logger.warn).toHaveBeenCalledWith('Portal health Telegram failed', { status: 401 });
    });
});

describe('portal health scheduler', () => {
    test('does nothing under NODE_ENV=test and exposes its schedule', () => {
        const scheduler = require('../../services/PortalHealthScheduler');
        expect(scheduler.SUMMARY_CRON).toBe('0 7 * * *');
        expect(scheduler.PURGE_CRON).toBe('40 3 * * *');
        expect(scheduler.TIMEZONE).toBe('Asia/Jakarta');
        expect(() => scheduler.initScheduler()).not.toThrow();
    });
});
