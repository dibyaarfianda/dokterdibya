'use strict';

// Every booked patient gets the queue reminder unless she switched it off.
const mockQuery = jest.fn();
jest.mock('../../db', () => ({ query: (...args) => mockQuery(...args) }));
jest.mock('../../services/OperationalSchemaValidator', () => ({ validateOperationalSchemaScope: jest.fn(async () => true) }));
jest.mock('../../middleware/auth', () => new Proxy({}, { get: () => (req, res, next) => next() }));

const { listActiveQueueReminderSettings, markQueueReminderTriggered } = require('../../routes/patient-notifications');

beforeEach(() => mockQuery.mockReset());

test('a patient without a settings row gets the defaults; an explicit off excludes her', async () => {
    const row = { enabled: 1, background_push_enabled: 1, threshold_ahead: 4, last_notified_signature: 'x', last_notified_at: null };
    mockQuery.mockResolvedValue([[
        { ...row, patient_id: 'P1' },
        { ...row, patient_id: 'P2', enabled: 0 },
        { ...row, patient_id: 'P3', background_push_enabled: 0 }
    ]]);
    const result = await listActiveQueueReminderSettings(['P1', 'P2', 'P3', 'P4', 'P4']);
    expect(result.map(r => [r.patient_id, r.threshold_ahead, r.last_notified_signature]))
        .toEqual([['P1', 4, 'x'], ['P4', 2, null]]);
});

test('marking as sent creates the row when the patient has none, so it is sent once', async () => {
    mockQuery.mockResolvedValue([{ affectedRows: 1 }]);
    await markQueueReminderTriggered('P4', '2026-12-07|1|2');
    const [sql, params] = mockQuery.mock.calls[0];
    expect(sql).toMatch(/INSERT INTO patient_queue_reminder_settings[\s\S]*ON DUPLICATE KEY UPDATE/);
    expect(sql).not.toMatch(/enabled = /);
    expect(params).toEqual(['P4', '2026-12-07|1|2']);
});
