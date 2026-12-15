'use strict';

const { runKonfirmasiHadir } = require('../../services/WhatsAppConfirmationNotice');

function setup({ rows = [{ id: 1, patient_id: 'P1', appointment_date: '2026-12-16' }, { id: 2, patient_id: 'P2', appointment_date: '2026-12-16' }], notify } = {}) {
    const db = { query: jest.fn(async () => [rows]) };
    const n = notify || jest.fn(async () => ({ status: 'sent' }));
    const clinicStart = jest.fn(async () => '09:00');
    const sleep = jest.fn(async () => {});
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const notDisabledSql = 'NOT EXISTS (SELECT 1 FROM disabled_practice_dates dpd)';
    return { db, notDisabledSql, notifier: { notify: n }, clinicStart, sleep, logger, n };
}

describe('runKonfirmasiHadir', () => {
    test('notifies each pending portal booking of tomorrow with the clinic start', async () => {
        const s = setup();
        const result = await runKonfirmasiHadir(s);
        expect(result).toEqual({ total: 2, sent: 2, skipped: 0, failed: 0 });
        expect(s.n).toHaveBeenCalledTimes(2);
        expect(s.n).toHaveBeenCalledWith({
            patientId: 'P1', purpose: 'konfirmasi_hadir', refType: 'sunday_appointment', refId: 1,
            values: { jam: 'pukul 09.00' }
        });
        expect(s.clinicStart).toHaveBeenCalledWith('2026-12-16');
        expect(s.sleep).toHaveBeenCalledTimes(1);
        const sql = s.db.query.mock.calls[0][0];
        expect(sql).toMatch(/booking_source = 'portal'/);
        expect(sql).toMatch(/INTERVAL 1 DAY/);
        expect(sql).toMatch(/pending_confirmation/);
        expect(sql).toMatch(/disabled_practice_dates/);
    });

    test('one rejecting notify does not stop the others', async () => {
        const notify = jest.fn()
            .mockRejectedValueOnce(new Error('boom'))
            .mockResolvedValueOnce({ status: 'sent' });
        const s = setup({ notify });
        const result = await runKonfirmasiHadir(s);
        expect(result).toEqual({ total: 2, sent: 1, skipped: 0, failed: 1 });
    });

    test('failed and skipped results are counted', async () => {
        const notify = jest.fn()
            .mockResolvedValueOnce({ status: 'failed' })
            .mockResolvedValueOnce({ status: 'skipped', reason: 'no_consent' });
        const result = await runKonfirmasiHadir(setup({ notify }));
        expect(result).toEqual({ total: 2, sent: 0, skipped: 1, failed: 1 });
    });

    test('zero rows never asks for the clinic start', async () => {
        const s = setup({ rows: [] });
        const result = await runKonfirmasiHadir(s);
        expect(result).toEqual({ total: 0, sent: 0, skipped: 0, failed: 0 });
        expect(s.clinicStart).not.toHaveBeenCalled();
    });

    test('a query error resolves instead of throwing', async () => {
        const s = setup();
        s.db.query.mockRejectedValue(new Error('db down'));
        await expect(runKonfirmasiHadir(s)).resolves.toEqual({ total: 0, sent: 0, skipped: 0, failed: 0 });
        expect(s.logger.warn).toHaveBeenCalled();
    });
});
