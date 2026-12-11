jest.mock('../../db', () => ({ query: jest.fn() }));
jest.mock('../../realtime-sync', () => ({ broadcast: jest.fn() }));
jest.mock('../../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock('../../services/booking-session-settings', () => ({
    getSessionSettings: jest.fn(),
    getCachedSessionSettings: jest.fn()
}));

const db = require('../../db');
const realtimeSync = require('../../realtime-sync');
const sessionSettings = require('../../services/booking-session-settings');
const { computeOpenWindow, wibMinuteOfDay, runAutoOpen, closeForClosing } = require('../../services/LiveQueueAutoToggle');

const SETTINGS = [
    { session: 1, isActive: true, startTime: '09:00', endTime: '11:30' },
    { session: 2, isActive: true, startTime: '12:00', endTime: '14:30' },
    { session: 3, isActive: false, startTime: '15:00', endTime: '17:30' }
];
const at = (hhmm) => new Date(`2026-12-13T${hhmm}:00+07:00`);

function mockDb({ booked = [{ session: 1 }, { session: 2 }], closing = [], update = { affectedRows: 1 } } = {}) {
    db.query.mockImplementation(async (sql) => {
        if (/FROM sunday_appointments/.test(sql)) return [booked];
        if (/FROM sunday_clinic_closings/.test(sql)) return [closing];
        if (/^\s*UPDATE/.test(sql)) {
            if (update instanceof Error) throw update;
            return [update];
        }
        if (/FROM clinic_queue_settings/.test(sql)) return [[{ is_queue_visible: 1, doctor_arrived: 0, is_on_break: 0 }]];
        return [[]];
    });
}

beforeEach(() => {
    jest.clearAllMocks();
    sessionSettings.getSessionSettings.mockResolvedValue(SETTINGS.filter(s => s.isActive));
    sessionSettings.getCachedSessionSettings.mockReturnValue(SETTINGS);
});

describe('computeOpenWindow', () => {
    test('spans earliest start - 60 to latest end', () => {
        expect(computeOpenWindow(SETTINGS, [1, 2])).toEqual({ openMinute: 480, closeMinute: 870 });
    });
    test('inactive but cached session still resolves', () => {
        expect(computeOpenWindow(SETTINGS, [3])).toEqual({ openMinute: 840, closeMinute: 1050 });
    });
    test('null when nothing resolves', () => {
        expect(computeOpenWindow(SETTINGS, [])).toBeNull();
        expect(computeOpenWindow(SETTINGS, [9])).toBeNull();
    });
});

test('wibMinuteOfDay', () => {
    expect(wibMinuteOfDay(new Date('2026-12-13T01:00:00Z'))).toBe(480);
});

describe('runAutoOpen', () => {
    const updates = () => db.query.mock.calls.filter(c => /^\s*UPDATE/.test(c[0]));

    test('no bookings', async () => {
        mockDb({ booked: [] });
        expect(await runAutoOpen({ now: at('08:00') })).toEqual({ opened: false, reason: 'no_bookings' });
        expect(updates()).toHaveLength(0);
    });
    test('07:59 outside window', async () => {
        mockDb();
        expect((await runAutoOpen({ now: at('07:59') })).reason).toBe('outside_window');
        expect(updates()).toHaveLength(0);
    });
    test('08:00 opens once', async () => {
        mockDb();
        expect(await runAutoOpen({ now: at('08:00') })).toEqual({ opened: true, reason: 'opened' });
        const [sql, params] = updates()[0];
        expect(sql).toMatch(/SET is_queue_visible = 1, auto_opened_date = \? WHERE id = 1 AND \(auto_opened_date IS NULL OR auto_opened_date <> \?\)/);
        expect(params).toEqual(['2026-12-13', '2026-12-13']);
        expect(realtimeSync.broadcast).toHaveBeenCalledTimes(1);
        expect(realtimeSync.broadcast).toHaveBeenCalledWith({ type: 'queue:settings_changed', is_queue_visible: true, doctor_arrived: false, is_on_break: false });
    });
    test('affectedRows 0 -> already_opened', async () => {
        mockDb({ update: { affectedRows: 0 } });
        expect(await runAutoOpen({ now: at('08:00') })).toEqual({ opened: false, reason: 'already_opened' });
        expect(realtimeSync.broadcast).not.toHaveBeenCalled();
    });
    test('closing exists -> closed', async () => {
        mockDb({ closing: [{ id: 1 }] });
        expect((await runAutoOpen({ now: at('08:00') })).reason).toBe('closed');
        expect(updates()).toHaveLength(0);
    });
    test('14:30 outside window', async () => {
        mockDb();
        expect((await runAutoOpen({ now: at('14:30') })).reason).toBe('outside_window');
    });
    test('missing column -> schema_missing, no throw', async () => {
        mockDb({ update: Object.assign(new Error('x'), { code: 'ER_BAD_FIELD_ERROR' }) });
        expect(await runAutoOpen({ now: at('08:00') })).toEqual({ opened: false, reason: 'schema_missing' });
    });
});

describe('closeForClosing', () => {
    test("today's closing turns it off", async () => {
        mockDb();
        expect(await closeForClosing('2026-12-13', { now: at('15:00') })).toBe(true);
        const upd = db.query.mock.calls.find(c => /^\s*UPDATE/.test(c[0]));
        expect(upd[0]).toMatch(/is_queue_visible = 0/);
        expect(realtimeSync.broadcast).toHaveBeenCalledTimes(1);
    });
    test('other date does nothing', async () => {
        mockDb();
        expect(await closeForClosing('2026-12-06', { now: at('15:00') })).toBe(false);
        expect(db.query).not.toHaveBeenCalled();
        expect(realtimeSync.broadcast).not.toHaveBeenCalled();
    });
});
