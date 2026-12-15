jest.mock('node-cron', () => ({ schedule: jest.fn() }));
jest.mock('../../db', () => ({ query: jest.fn().mockResolvedValue([[]]) }));
jest.mock('../../utils/logger', () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn()
}));
jest.mock('../../services/SundayClinicSchemaValidator', () => ({
    validateSundayClinicSchema: jest.fn().mockResolvedValue(undefined)
}));
jest.mock('../../routes/patient-notifications', () => ({
    createPatientNotification: jest.fn()
}));
jest.mock('../../realtime-sync', () => ({
    broadcastToStaff: jest.fn()
}));

const cron = require('node-cron');
const db = require('../../db');
const fs = require('fs');
const path = require('path');
const { initSchedulers, runPracticeConfirmationExpiry, NO_CONFIRMATION_REASON } = require('../../services/appointmentScheduler');

beforeEach(() => {
    jest.clearAllMocks();
    db.query.mockResolvedValue([[]]);
});

test('attendance confirmation jobs run every practice day in Asia/Jakarta', () => {
    initSchedulers();

    const registeredSchedules = cron.schedule.mock.calls.map(([expression, _callback, options]) => ({
        expression,
        timezone: options?.timezone
    }));

    expect(registeredSchedules).toEqual(expect.arrayContaining([
        { expression: '0 18 * * *', timezone: 'Asia/Jakarta' },
        { expression: '0 7 * * *', timezone: 'Asia/Jakarta' },
        { expression: '* * * * *', timezone: 'Asia/Jakarta' }
    ]));
});

// 2026-10-11 is a Sunday. WIB = UTC+7.
const wib = (hhmm, date = '2026-10-11') => new Date(`${date}T${hhmm}:00+07:00`);

function expiryFixture(rows, { affected = 1 } = {}) {
    const fakeDb = {
        query: jest.fn(async (sql) => {
            if (/SELECT id, patient_id/.test(sql)) return [rows];
            if (/UPDATE sunday_appointments/.test(sql)) return [{ affectedRows: affected }];
            throw new Error(`Unexpected SQL: ${sql}`);
        })
    };
    return {
        db: fakeDb,
        notify: jest.fn().mockResolvedValue({}),
        logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
        updates: () => fakeDb.query.mock.calls.filter(([sql]) => /UPDATE sunday_appointments/.test(sql))
    };
}

const row = (id, over = {}) => ({
    id, patient_id: `P-${id}`, patient_name: `Pasien ${id}`, session: 1, slot_number: id,
    appointment_date: '2026-10-11', ...over
});

describe('runPracticeConfirmationExpiry', () => {
    test('does not cancel before the clinic start', async () => {
        const f = expiryFixture([row(1)]);
        const result = await runPracticeConfirmationExpiry({ now: wib('08:59'), db: f.db, clinicStart: async () => '09:00', notify: f.notify, logger: f.logger });
        expect(result).toEqual({ cancelled: 0 });
        expect(f.updates()).toHaveLength(0);
        expect(f.notify).not.toHaveBeenCalled();
    });

    test('cancels at the clinic start', async () => {
        const f = expiryFixture([row(1)]);
        const result = await runPracticeConfirmationExpiry({ now: wib('09:00'), db: f.db, clinicStart: async () => '09:00', notify: f.notify, logger: f.logger });
        expect(result).toEqual({ cancelled: 1 });
        expect(f.updates()).toHaveLength(1);
        expect(f.updates()[0][1]).toContain(NO_CONFIRMATION_REASON);
        expect(f.updates()[0][0]).toContain("status = 'pending_confirmation'");
        expect(f.notify).toHaveBeenCalledTimes(1);
        expect(f.notify.mock.calls[0][0].message).toContain('pukul 09.00 WIB');
    });

    test('a later-session patient follows the first session', async () => {
        const f = expiryFixture([row(1, { session: 2 })]);
        const result = await runPracticeConfirmationExpiry({ now: wib('09:00'), db: f.db, clinicStart: async () => '09:00', notify: f.notify, logger: f.logger });
        expect(result.cancelled).toBe(1);
    });

    test('start changed to 08:00 expires at 08:00', async () => {
        const f = expiryFixture([row(1)]);
        const result = await runPracticeConfirmationExpiry({ now: wib('08:00'), db: f.db, clinicStart: async () => '08:00', notify: f.notify, logger: f.logger });
        expect(result.cancelled).toBe(1);
    });

    test('a past date still pending is cancelled', async () => {
        const f = expiryFixture([row(1, { appointment_date: '2026-10-10' })]);
        const result = await runPracticeConfirmationExpiry({ now: wib('00:05'), db: f.db, clinicStart: async () => '09:00', notify: f.notify, logger: f.logger });
        expect(result.cancelled).toBe(1);
        expect(f.updates()[0][0]).not.toContain('appointment_date = CURDATE()');
    });

    test('reads the clinic start once per distinct date', async () => {
        const f = expiryFixture([row(1), row(2), row(3, { appointment_date: '2026-10-10' })]);
        const clinicStart = jest.fn(async () => '09:00');
        await runPracticeConfirmationExpiry({ now: wib('09:00'), db: f.db, clinicStart, notify: f.notify, logger: f.logger });
        expect(clinicStart).toHaveBeenCalledTimes(2);
    });

    test('a failing notification does not stop the others', async () => {
        const f = expiryFixture([row(1), row(2)]);
        f.notify.mockRejectedValueOnce(new Error('boom'));
        const result = await runPracticeConfirmationExpiry({ now: wib('09:00'), db: f.db, clinicStart: async () => '09:00', notify: f.notify, logger: f.logger });
        expect(result.cancelled).toBe(2);
        expect(f.updates()).toHaveLength(2);
        expect(f.notify).toHaveBeenCalledTimes(2);
    });

    test('a throwing clinicStart for one date does not lose the other date', async () => {
        const f = expiryFixture([row(1), row(2, { appointment_date: '2026-10-10' })]);
        const clinicStart = jest.fn(async (date) => { if (date === '2026-10-10') throw new Error('settings down'); return '09:00'; });
        const result = await runPracticeConfirmationExpiry({ now: wib('09:00'), db: f.db, clinicStart, notify: f.notify, logger: f.logger });
        expect(result.cancelled).toBe(1);
        expect(f.notify).toHaveBeenCalledTimes(1);
        expect(f.logger.warn).toHaveBeenCalled();
    });

    test('a throwing UPDATE for one row does not lose the others', async () => {
        const f = expiryFixture([row(1), row(2), row(3)]);
        const base = f.db.query.getMockImplementation();
        f.db.query.mockImplementation(async (sql, params) => {
            if (/UPDATE sunday_appointments/.test(sql) && params[1] === 2) throw new Error('deadlock');
            return base(sql, params);
        });
        const result = await runPracticeConfirmationExpiry({ now: wib('09:00'), db: f.db, clinicStart: async () => '09:00', notify: f.notify, logger: f.logger });
        expect(result.cancelled).toBe(2);
        expect(f.notify).toHaveBeenCalledTimes(2);
        expect(f.logger.warn).toHaveBeenCalled();
    });

    test('a row that is no longer pending at update time is not counted or notified', async () => {
        const f = expiryFixture([row(1)], { affected: 0 });
        const result = await runPracticeConfirmationExpiry({ now: wib('09:00'), db: f.db, clinicStart: async () => '09:00', notify: f.notify, logger: f.logger });
        expect(result.cancelled).toBe(0);
        expect(f.notify).not.toHaveBeenCalled();
    });
});

test('the cron callback runs the expiry through the default dependencies', async () => {
    initSchedulers();
    await new Promise(setImmediate);
    // Several jobs run every minute; the expiry one is the callback that issues the expiry SELECT.
    const everyMinute = cron.schedule.mock.calls.filter(([expression]) => expression === '* * * * *').map(([, callback]) => callback);
    db.query.mockReset();
    db.query.mockResolvedValue([[]]);
    for (const callback of everyMinute) await callback();
    expect(db.query.mock.calls.some(([sql]) => sql.includes('SELECT id, patient_id'))).toBe(true);
});

test('source no longer has the fixed 14:00 cron and both reason lists know the new reason', () => {
    const scheduler = fs.readFileSync(path.join(__dirname, '../../services/appointmentScheduler.js'), 'utf8');
    expect(scheduler).not.toContain("'0 14 * * *'");
    expect(NO_CONFIRMATION_REASON).toBe('Tidak konfirmasi kehadiran sebelum klinik mulai');
    const route = fs.readFileSync(path.join(__dirname, '../../routes/sunday-appointments.js'), 'utf8');
    const ui = fs.readFileSync(path.join(__dirname, '../../../public/scripts/kelola-appointment.js'), 'utf8');
    for (const src of [route, ui]) {
        expect(src).toContain(NO_CONFIRMATION_REASON);
        expect(src).toContain('Tidak konfirmasi kehadiran sebelum jam 09.00 WIB');
        expect(src).toContain('Tidak konfirmasi kehadiran sebelum jam 14.00 WIB');
    }
});
