'use strict';

// Walk-in bookings in the day's queue: ordering, patients ahead, queue-near reminders.

const mockCache = { key: '2026-12-07', expiresAt: 0, settingsVersion: 1, payload: null };
const mockQuery = jest.fn();
const mockCreateNotification = jest.fn();
const mockListReminderSettings = jest.fn();
const mockMarkTriggered = jest.fn();
let mockSettings = [];
let queueVisible = 1;

jest.mock('../../services/sunday-clinic/shared', () => {
    const settingsModule = jest.requireActual('../../services/booking-session-settings');
    return {
        db: { query: (...args) => mockQuery(...args) },
        logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
        normalizeMrId: value => value || null,
        queueTodayCache: mockCache,
        QUEUE_CACHE_TTL_MS: 1000,
        summarizeMedifySyncStatus: () => null,
        createPatientNotification: (...args) => mockCreateNotification(...args),
        listActiveQueueReminderSettings: (...args) => mockListReminderSettings(...args),
        markQueueReminderTriggered: (...args) => mockMarkTriggered(...args),
        realtimeSync: null,
        getGmt7DayWindow: () => ({
            dateStr: '2026-12-07',
            startDateTime: '2026-12-07 00:00:00',
            endDateTime: '2026-12-08 00:00:00'
        }),
        getSessionSettings: async () => [],
        getSessionLabel: settingsModule.getSessionLabelFromSettings,
        getSlotTime: settingsModule.getSlotTimeFromSettings
    };
});
jest.mock('../../services/booking-session-settings', () => {
    const actual = jest.requireActual('../../services/booking-session-settings');
    return { ...actual, getSessionSettingsVersion: () => 1, getCachedSessionSettings: () => mockSettings };
});

const queue = require('../../services/sunday-clinic/queue');

function makeRes() {
    const res = { headers: {}, body: null };
    res.set = (key, value) => { res.headers[key] = value; return res; };
    res.json = body => { res.body = body; return res; };
    res.status = () => res;
    return res;
}

function appt(overrides) {
    return {
        id: 1, patient_id: 1, patient_name: 'Ayu Lestari', patient_phone: null,
        appointment_date: '2026-12-07', session: 1, slot_number: 1, booking_source: 'portal',
        chief_complaint: 'kontrol', consultation_category: 'obstetri', status: 'confirmed',
        mr_id: null, mr_category: null, visit_location: null, record_status: null,
        queue_status: null, exam_started_at: null,
        ...overrides
    };
}

const walkIn = overrides => appt({
    session: null, slot_number: null, booking_source: 'walk_in', ...overrides
});

// The fake database returns the rows in the order the SQL asks for, so the
// ORDER BY of the real query is what decides the queue order.
let dataset;
function sortLikeSql(rows, sql) {
    if (!/sa\.session IS NULL/.test(sql)) return rows.slice();
    return rows.slice().sort((a, b) => {
        const aNull = a.session == null ? 1 : 0;
        const bNull = b.session == null ? 1 : 0;
        if (aNull !== bNull) return aNull - bNull;
        if (a.session !== b.session) return (a.session || 0) - (b.session || 0);
        if (a.slot_number !== b.slot_number) return (a.slot_number || 0) - (b.slot_number || 0);
        return a.id - b.id;
    });
}

beforeEach(() => {
    mockCache.expiresAt = 0;
    mockCache.payload = null;
    mockSettings = [];
    queueVisible = 1;
    mockQuery.mockReset().mockImplementation(async sql => {
        if (sql.includes('SELECT is_queue_visible FROM clinic_queue_settings')) return [[{ is_queue_visible: queueVisible }]];
        if (sql.includes('sunday_clinic_medify_sync_jobs')) return [[]];
        if (sql.includes('WHERE patient_id = ?')) return [[{ id: 99, session: null, slot_number: null }]];
        return [sortLikeSql(dataset, sql)];
    });
    mockCreateNotification.mockReset().mockResolvedValue({ success: true });
    mockListReminderSettings.mockReset();
    mockMarkTriggered.mockReset().mockResolvedValue();
});

describe('walk-in queue', () => {
    beforeEach(() => {
        dataset = [
            walkIn({ id: 50, patient_id: 50, patient_name: 'Walk Lima' }),
            appt({ id: 11, patient_id: 11, session: 2, slot_number: 1 }),
            walkIn({ id: 40, patient_id: 40, patient_name: 'Walk Empat' }),
            appt({ id: 10, patient_id: 10, session: 1, slot_number: 2 })
        ];
    });

    test('staff queue orders slotted patients first, then walk-ins by id', async () => {
        const res = makeRes();
        await queue.getQueueToday({ query: {} }, res, jest.fn());
        expect(res.body.data.map(item => item.id)).toEqual([10, 11, 40, 50]);
        expect(mockQuery.mock.calls.every(([sql]) => !/ORDER BY sa\.session ASC/.test(sql) || /sa\.session IS NULL/.test(sql))).toBe(true);
    });

    test('walk-in items carry is_walk_in, Walk-in label and no slot time; slotted items are unchanged', async () => {
        const res = makeRes();
        await queue.getQueueToday({ query: {} }, res, jest.fn());
        const byId = Object.fromEntries(res.body.data.map(item => [item.id, item]));
        expect(byId[40]).toMatchObject({
            is_walk_in: true, session: null, session_label: 'Walk-in', slot_number: null, slot_time: null
        });
        expect(byId[10]).toMatchObject({ is_walk_in: false, session: 1, slot_number: 2, slot_time: '09:15' });
        expect(byId[10]).not.toHaveProperty('patients_ahead');
        expect(byId[10].session_label).not.toBe('Walk-in');
    });

    test('patients_ahead for a walk-in = unfinished slotted + unfinished walk-ins with a lower id', async () => {
        const res = makeRes();
        await queue.getQueueToday({ query: {} }, res, jest.fn());
        const byId = Object.fromEntries(res.body.data.map(item => [item.id, item]));
        expect(byId[40].patients_ahead).toBe(2);
        expect(byId[50].patients_ahead).toBe(3);
    });

    test('finished patients are not counted ahead of a walk-in', async () => {
        dataset = [
            appt({ id: 10, session: 1, slot_number: 1, queue_status: 'selesai_periksa' }),
            appt({ id: 11, session: 1, slot_number: 2, queue_status: 'lunas' }),
            appt({ id: 12, session: 1, slot_number: 3, queue_status: 'diperiksa' }),
            walkIn({ id: 40, queue_status: 'selesai_periksa' }),
            walkIn({ id: 50 })
        ];
        const res = makeRes();
        await queue.getQueueToday({ query: {} }, res, jest.fn());
        const byId = Object.fromEntries(res.body.data.map(item => [item.id, item]));
        expect(byId[50].patients_ahead).toBe(1);
        expect(byId[40].patients_ahead).toBe(1);
    });

    test('a slotted patient never counts walk-ins ahead', async () => {
        const res = makeRes();
        await queue.getQueueToday({ query: {} }, res, jest.fn());
        const slotted = res.body.data.filter(item => !item.is_walk_in);
        expect(slotted.every(item => !('patients_ahead' in item))).toBe(true);
        expect(res.body.data.slice(0, 2).map(item => item.is_walk_in)).toEqual([false, false]);
    });

    test('public queue (fresh) lists walk-ins last with Walk-in label, position and patients_ahead', async () => {
        const res = makeRes();
        await queue.getQueuePublic({ user: { id: 99 } }, res, jest.fn());
        const data = res.body.data;
        expect(data.map(item => item.queue_position)).toEqual([1, 2, 3, 4]);
        expect(data[0]).toEqual({
            queue_position: 1, session: 1, session_label: '09:00 - 11:30 (Pagi)', slot_number: 2, slot_time: '09:15',
            masked_name: 'A***', queue_status: 'menunggu', appointment_date: '2026-12-07',
            estimated_call_time: expect.any(String)
        });
        expect(data[2]).toEqual({
            queue_position: 3, session: null, session_label: 'Walk-in', slot_number: null, slot_time: null,
            masked_name: 'W***', queue_status: 'menunggu', appointment_date: '2026-12-07',
            is_walk_in: true, patients_ahead: 2, estimated_call_time: expect.any(String)
        });
        expect(data[3].patients_ahead).toBe(3);
        expect(mockQuery.mock.calls.filter(([sql]) => /FROM sunday_appointments sa/.test(sql))
            .every(([sql]) => /sa\.session IS NULL/.test(sql))).toBe(true);
    });

    test('public queue from the cache gives the same walk-in fields', async () => {
        // Fresh path: no cache, rows come from the database.
        mockCache.expiresAt = 0;
        mockCache.payload = null;
        const fresh = makeRes();
        await queue.getQueuePublic({ user: { id: 99 } }, fresh, jest.fn());
        // Fill the cache (as the staff queue does), then read through it.
        mockCache.expiresAt = 0;
        mockCache.payload = null;
        await queue.getQueueToday({ query: {} }, makeRes(), jest.fn());
        expect(mockCache.payload).not.toBeNull();
        expect(mockCache.expiresAt).toBeGreaterThan(Date.now());
        mockQuery.mockClear();
        const fromCache = makeRes();
        await queue.getQueuePublic({ user: { id: 99 } }, fromCache, jest.fn());
        expect(mockQuery.mock.calls.some(([sql]) => /FROM sunday_appointments sa/.test(sql))).toBe(false);
        expect(fromCache.body.data).toEqual(fresh.body.data);
        expect(fromCache.body.data.slice(2).map(item => [item.is_walk_in, item.patients_ahead]))
            .toEqual([[true, 2], [true, 3]]);
    });

    test('a walk-in own name is shown in full to its patient, others masked', async () => {
        const res = makeRes();
        await queue.getQueuePublic({ user: { id: 40 } }, res, jest.fn());
        expect(res.body.data.map(item => item.masked_name)).toEqual(['A***', 'A***', 'Walk Empat', 'W***']);
    });
});

describe('queue-near reminder', () => {
    afterEach(() => jest.useRealTimers());

    test('nothing is sent while the live queue is closed', async () => {
        queueVisible = 0;
        dataset = [appt({ id: 10, patient_id: 10 })];
        mockListReminderSettings.mockResolvedValue([{ patient_id: 10, threshold_ahead: 2 }]);
        await queue.processQueueReminderNotifications();
        expect(mockCreateNotification).not.toHaveBeenCalled();
    });

    test('a later session waits until 60 minutes before its start (WIB)', async () => {
        mockSettings = [{ session: 1, startTime: '09:00' }, { session: 2, startTime: '17:00' }];
        dataset = [
            appt({ id: 10, patient_id: 10, session: 1 }),
            appt({ id: 20, patient_id: 20, session: 2 })
        ];
        mockListReminderSettings.mockResolvedValue([
            { patient_id: 10, threshold_ahead: 2 }, { patient_id: 20, threshold_ahead: 2 }
        ]);
        const sentTo = () => mockCreateNotification.mock.calls.map(([n]) => n.patient_id);
        jest.useFakeTimers({ now: new Date('2026-12-07T15:59:00+07:00') });
        await queue.processQueueReminderNotifications();
        expect(sentTo()).toEqual([10]);
        mockCreateNotification.mockClear();
        jest.setSystemTime(new Date('2026-12-07T16:00:00+07:00'));
        await queue.processQueueReminderNotifications();
        expect(sentTo()).toEqual([10, 20]);
    });

    test('unfinished patients of earlier sessions count as ahead, finished ones do not', async () => {
        const sessionOne = statuses => statuses.map((queue_status, index) => appt({
            id: 10 + index, patient_id: 10 + index, session: 1, slot_number: index + 1, queue_status
        }));
        const viewer = appt({ id: 20, patient_id: 20, session: 2, slot_number: 1 });
        mockListReminderSettings.mockResolvedValue([{ patient_id: 20, threshold_ahead: 2 }]);

        dataset = [...sessionOne(['selesai_periksa', 'diperiksa', null, null]), viewer];
        await queue.processQueueReminderNotifications();
        expect(mockCreateNotification).not.toHaveBeenCalled();

        dataset = [...sessionOne(['selesai_periksa', 'lunas', 'diperiksa', null]), viewer];
        await queue.processQueueReminderNotifications();
        expect(mockCreateNotification).toHaveBeenCalledTimes(1);
        expect(mockCreateNotification.mock.calls[0][0].message).toContain('Tinggal 2 pasien lagi');
        expect(mockMarkTriggered).toHaveBeenCalledWith(20, '2026-12-07|2|1');
    });

    test('a later session never counts as ahead of an earlier one', async () => {
        dataset = [
            appt({ id: 10, patient_id: 10, session: 1, slot_number: 5 }),
            ...[1, 2, 3].map(slot => appt({ id: 20 + slot, patient_id: 20 + slot, session: 2, slot_number: slot }))
        ];
        mockListReminderSettings.mockResolvedValue([{ patient_id: 10, threshold_ahead: 2 }]);
        await queue.processQueueReminderNotifications();
        expect(mockCreateNotification.mock.calls[0][0].message).toContain('sudah hampir diperiksa');
    });

    test('the queue page, the Beranda panel and the server agree on the count', () => {
        const page = require('fs').readFileSync(require('path').join(__dirname, '../../../../public/antrian.html'), 'utf8').replace(/\r\n/g, '\n');
        const source = page.match(/ {8}function isQueueFinished\([\s\S]*?\n {8}\}/)[0] + page.match(/ {8}function countAhead\([\s\S]*?\n {8}\}/)[0];
        const { homeProgress } = require('../../../../public/scripts/patient-queue-view');
        const row = (session, slot_number, queue_status, extra = {}) => ({ session, slot_number, queue_status, ...extra });
        const data = [row(1, 1, 'lunas'), row(1, 2, 'diperiksa'), row(1, 3, 'menunggu'), row(2, 1, 'menunggu'), row(2, 2, 'menunggu'),
            row(3, 1, 'menunggu'), row(null, null, 'menunggu', { is_walk_in: true, patients_ahead: 5 })];
        const countAhead = new Function('_queueData', `${source}; return countAhead;`)(data);
        expect(countAhead({ session: 2, slot: 2 }, data[4])).toBe(3);
        expect(homeProgress(data, { session: 2, slot_number: 2 }).text).toBe('3 pasien lagi sebelum Anda');
        expect(countAhead({ session: 1, slot: 2 }, data[1])).toBe(0);
        expect(countAhead({ walkIn: true }, data[6])).toBe(5);
    });

    test('walk-ins get no reminder and do not form a session 0 group', async () => {
        dataset = [
            appt({ id: 10, patient_id: 10, session: 1, slot_number: 1 }),
            walkIn({ id: 40, patient_id: 40 })
        ];
        mockListReminderSettings.mockResolvedValue([
            { patient_id: 40, threshold_ahead: 5, last_notified_signature: null }
        ]);
        await queue.processQueueReminderNotifications();
        expect(mockCreateNotification).not.toHaveBeenCalled();
        expect(mockMarkTriggered).not.toHaveBeenCalled();
    });

    test('a slotted patient is reminded as before and walk-ins do not change the count', async () => {
        dataset = [
            appt({ id: 10, patient_id: 10, session: 1, slot_number: 1 }),
            appt({ id: 11, patient_id: 11, session: 1, slot_number: 2 }),
            walkIn({ id: 40, patient_id: 40 }),
            walkIn({ id: 41, patient_id: 41 })
        ];
        mockListReminderSettings.mockResolvedValue([
            { patient_id: 11, threshold_ahead: 2, last_notified_signature: null }
        ]);
        await queue.processQueueReminderNotifications();
        expect(mockCreateNotification).toHaveBeenCalledTimes(1);
        expect(mockCreateNotification.mock.calls[0][0].message).toContain('Tinggal 1 pasien lagi');
        expect(mockMarkTriggered).toHaveBeenCalledWith(11, '2026-12-07|1|2');
    });
});
