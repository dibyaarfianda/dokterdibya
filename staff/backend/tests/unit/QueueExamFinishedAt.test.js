'use strict';

// The finish time of an examination is stamped when the queue status becomes
// selesai_periksa, only for a visit whose exam was started. Payment (lunas) never
// stamps it: that would count the cashier wait as examination time.

const mockCache = { key: '2026-12-12', expiresAt: 0, settingsVersion: 1, payload: null };
const mockQuery = jest.fn();

jest.mock('../../services/sunday-clinic/shared', () => ({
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
    getSessionSettings: async () => [],
    getSessionLabel: () => null,
    getSlotTime: () => null
}));

const queue = require('../../services/sunday-clinic/queue');

const finishStamps = () => mockQuery.mock.calls.filter(([sql]) => /exam_finished_at = COALESCE\(exam_finished_at, NOW\(\)\)/.test(sql));

beforeEach(() => {
    mockQuery.mockReset();
    mockQuery.mockResolvedValue([[]]);
});

test('selesai_periksa stamps the finish time of a started exam', async () => {
    await queue.updateQueueStatus('DRD1', 'selesai_periksa');
    const stamps = finishStamps();
    expect(stamps).toHaveLength(1);
    expect(stamps[0][0]).toMatch(/exam_started_at IS NOT NULL/);
    expect(stamps[0][1]).toEqual(['DRD1']);
});

test.each(['anamnesa', 'diperiksa', 'lunas'])('%s does not stamp a finish time', async (status) => {
    await queue.updateQueueStatus('DRD1', status);
    expect(finishStamps()).toHaveLength(0);
});
