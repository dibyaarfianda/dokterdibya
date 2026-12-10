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
const logger = require('../../utils/logger');
const { createPatientNotification } = require('../../routes/patient-notifications');
const { initSchedulers, markPastBookingsNoShow } = require('../../services/appointmentScheduler');

beforeEach(() => {
    jest.clearAllMocks();
    db.query.mockResolvedValue([[]]);
});

test('no-show job is scheduled 00:30 WIB', () => {
    initSchedulers();
    expect(cron.schedule.mock.calls.map(([e, , o]) => [e, o && o.timezone]))
        .toContainEqual(['30 0 * * *', 'Asia/Jakarta']);
});

test('marks only past confirmed/pending bookings without a visit, no notification', async () => {
    db.query.mockResolvedValueOnce([{ affectedRows: 3 }]);
    await expect(markPastBookingsNoShow()).resolves.toBe(3);
    const sql = db.query.mock.calls[0][0];
    expect(sql).toMatch(/UPDATE sunday_appointments\s+sa\s+SET sa\.status = 'no_show'/);
    expect(sql).toMatch(/sa\.appointment_date < CURDATE\(\)/);
    expect(sql).toMatch(/sa\.status IN \('confirmed', 'pending'\)/);
    expect(sql).toMatch(/NOT EXISTS[\s\S]*scr\.appointment_id = sa\.id/);
    expect(sql).toMatch(/NOT EXISTS[\s\S]*scr\.patient_id = sa\.patient_id[\s\S]*DATE\(scr\.created_at\) = sa\.appointment_date/);
    expect(createPatientNotification).not.toHaveBeenCalled();
});

test('a failing query is logged, never thrown from the cron callback', async () => {
    initSchedulers();
    const cb = cron.schedule.mock.calls.find(([e]) => e === '30 0 * * *')[1];
    db.query.mockRejectedValueOnce(new Error('db down'));
    await expect(cb()).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalled();
});
