'use strict';

// The patient queue payload carries an estimated call time per waiting row,
// from a fresh query and from the cached staff queue alike.

const mockCache = { key: '2026-12-12', expiresAt: 0, settingsVersion: 1, payload: null };
const mockQuery = jest.fn();
const SESSION = {
    session: 1, isActive: true, name: 'Malam', startTime: '18:00', endTime: '21:00', slotDuration: 10,
    maxSlots: 10, breakStartTime: null, breakDurationMinutes: null, label: '18:00 - 21:00 (Malam)'
};

jest.mock('../../services/sunday-clinic/shared', () => {
    const settingsModule = jest.requireActual('../../services/booking-session-settings');
    return {
        db: { query: (...args) => mockQuery(...args) },
        logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
        normalizeMrId: value => value || null,
        queueTodayCache: mockCache,
        QUEUE_CACHE_TTL_MS: 1000,
        summarizeMedifySyncStatus: () => null,
        createPatientNotification: jest.fn(),
        listActiveQueueReminderSettings: jest.fn(async () => []),
        markQueueReminderTriggered: jest.fn(),
        realtimeSync: null,
        getGmt7DayWindow: () => ({
            dateStr: '2026-12-12', startDateTime: '2026-12-12 00:00:00', endDateTime: '2026-12-13 00:00:00'
        }),
        getSessionSettings: async () => [SESSION],
        getSessionLabel: settingsModule.getSessionLabelFromSettings,
        getSlotTime: settingsModule.getSlotTimeFromSettings
    };
});
jest.mock('../../services/booking-session-settings', () => {
    const actual = jest.requireActual('../../services/booking-session-settings');
    return { ...actual, getSessionSettingsVersion: () => 1, getCachedSessionSettings: () => [SESSION] };
});

const queue = require('../../services/sunday-clinic/queue');

function makeRes() {
    const res = { headers: {}, body: null };
    res.set = (key, value) => { res.headers[key] = value; return res; };
    res.json = body => { res.body = body; return res; };
    res.status = () => res;
    return res;
}

const wib = (hhmm) => new Date(`2026-12-12T${hhmm}:00+07:00`);
const appt = (overrides) => ({
    id: 1, patient_id: 1, patient_name: 'Ayu Lestari', session: 1, slot_number: 1, booking_source: 'portal',
    status: 'confirmed', mr_id: null, record_status: null, queue_status: null,
    exam_started_at: null, exam_finished_at: null, ...overrides
});
const rows = () => [
    appt({ id: 11, slot_number: 1, mr_id: 'DRD1', queue_status: 'lunas', exam_started_at: wib('18:00'), exam_finished_at: wib('18:12') }),
    appt({ id: 12, slot_number: 2, mr_id: 'DRD2', queue_status: 'lunas', exam_started_at: wib('18:14'), exam_finished_at: wib('18:28') }),
    appt({ id: 13, slot_number: 3, mr_id: 'DRD3', queue_status: 'selesai_periksa', exam_started_at: wib('18:32'), exam_finished_at: wib('18:48') }),
    appt({ id: 14, slot_number: 4, chief_complaint: 'Ingin USG skrining kelainan janin' }),
    appt({ id: 15, slot_number: 5 })
];

beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] }).setSystemTime(wib('19:00'));
    mockQuery.mockReset();
    mockCache.expiresAt = 0;
    mockCache.payload = null;
});
afterEach(() => jest.useRealTimers());

function expectEstimates(body) {
    expect(body.data.map(row => row.estimated_call_time)).toEqual([null, null, null, '19.00', '19.19']);
    expect(body.estimate_basis).toEqual({ cycle_minutes: 14, samples: 2 });
    for (const row of body.data) {
        expect(row).not.toHaveProperty('exam_started_at');
        expect(row).not.toHaveProperty('exam_finished_at');
        expect(row).not.toHaveProperty('chief_complaint');
        expect(row).not.toHaveProperty('pregnancy_hpht');
        expect(row).not.toHaveProperty('id');
        expect(row.slot_time).toBeTruthy();
    }
}

test('fresh query: waiting rows carry the estimate, finished rows do not', async () => {
    mockQuery.mockResolvedValueOnce([rows()]);
    const res = makeRes();
    await queue.getQueuePreview({ user: { id: 99 }, query: {} }, res, jest.fn());
    expect(mockQuery.mock.calls[0][0]).toMatch(/exam_finished_at/);
    expect(mockQuery.mock.calls[0][0]).toMatch(/pregnancy_hpht/);
    expectEstimates(res.body);
});

test('cached staff queue: the same estimate is computed from the cached rows', async () => {
    mockQuery.mockResolvedValueOnce([rows()]).mockResolvedValue([[]]);
    const staffRes = makeRes();
    await queue.getQueueToday({ query: {} }, staffRes, jest.fn());
    expect(staffRes.body.data[0].exam_finished_at).toEqual(wib('18:12'));
    mockQuery.mockClear();

    const res = makeRes();
    await queue.getQueuePreview({ user: { id: 99 }, query: {} }, res, jest.fn());
    expect(mockQuery).not.toHaveBeenCalled();
    expectEstimates(res.body);
});
