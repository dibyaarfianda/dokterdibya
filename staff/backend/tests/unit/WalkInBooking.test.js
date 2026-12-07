jest.mock('../../db', () => ({ query: jest.fn() }));
const fs = require('fs');
const path = require('path');
const {
    isWalkIn, WALK_IN_LABEL, WALK_IN_FORBIDDEN_STATUSES, createWalkInBooking, WalkInError
} = require('../../services/WalkInBooking');
const { getSessionLabelFromSettings, getSlotTimeFromSettings } = require('../../services/booking-session-settings');

describe('walk-in booking basics', () => {
    test('isWalkIn: by source or by missing session', () => {
        expect(isWalkIn({ booking_source: 'walk_in', session: null })).toBe(true);
        expect(isWalkIn({ booking_source: 'portal', session: null })).toBe(true);
        expect(isWalkIn({ booking_source: 'portal', session: 2 })).toBe(false);
        expect(isWalkIn(null)).toBe(false);
    });

    test('constants', () => {
        expect(WALK_IN_LABEL).toBe('Walk-in');
        expect(WALK_IN_FORBIDDEN_STATUSES).toEqual(['pending', 'pending_confirmation']);
    });

    test('session label is "Walk-in" when there is no session, unchanged otherwise', () => {
        const settings = [{ session: 1, label: '08:00 - 10:30 (Pagi)' }];
        expect(getSessionLabelFromSettings(settings, null)).toBe('Walk-in');
        expect(getSessionLabelFromSettings(settings, undefined)).toBe('Walk-in');
        expect(getSessionLabelFromSettings(settings, '')).toBe('Walk-in');
        expect(getSessionLabelFromSettings(settings, 1)).toBe('08:00 - 10:30 (Pagi)');
        expect(getSlotTimeFromSettings(settings, null, null)).toBeNull();
    });

    test('the migration makes session and slot nullable on both tables and adds the source columns', () => {
        const sql = fs.readFileSync(path.join(__dirname, '../../migrations/20261207_walk_in_bookings.sql'), 'utf8');
        for (const table of ['sunday_appointments', 'sunday_appointments_archive']) {
            const match = sql.match(new RegExp(`ALTER TABLE ${table}\\s([\\s\\S]*?);`));
            expect(match).not.toBeNull();
            const body = match[1];
            expect(body).toMatch(/MODIFY session TINYINT\(4\) NULL/);
            expect(body).toMatch(/MODIFY slot_number TINYINT\(4\) NULL/);
            expect(body).toMatch(/ADD COLUMN IF NOT EXISTS booking_source ENUM\('portal','walk_in'\) NOT NULL DEFAULT 'portal'/);
            expect(body).toMatch(/ADD COLUMN IF NOT EXISTS created_by_staff VARCHAR\(64\) NULL/);
        }
        expect(sql).not.toMatch(/unique_slot/i);
    });
});

describe('createWalkInBooking', () => {
    const TODAY = '2026-12-07';

    function buildDb({ patient = { id: 'P1', full_name: 'Siti', phone: '0812' }, existing = [] } = {}) {
        const calls = [];
        const connection = {
            beginTransaction: jest.fn(async () => {}),
            commit: jest.fn(async () => {}),
            rollback: jest.fn(async () => {}),
            release: jest.fn(),
            query: jest.fn(async (sql, params) => {
                calls.push({ sql, params });
                if (/FROM patients/.test(sql)) return [patient ? [patient] : []];
                if (/FROM sunday_appointments/.test(sql)) return [existing];
                if (/INSERT INTO sunday_appointments/.test(sql)) return [{ insertId: 77 }];
                throw new Error('unexpected query: ' + sql);
            })
        };
        return { db: { getConnection: jest.fn(async () => connection) }, connection, calls };
    }
    const input = (over = {}) => ({
        patientId: 'P1', appointmentDate: TODAY, category: 'gyn_repro',
        chiefComplaint: 'kontrol', staffId: '5', today: TODAY, ...over
    });
    const expectCode = async (promise, code, status) => {
        await expect(promise).rejects.toBeInstanceOf(WalkInError);
        await expect(promise).rejects.toMatchObject({ code, status });
    };

    test('refuses an unknown patient', async () => {
        const { db, connection } = buildDb({ patient: null });
        await expectCode(createWalkInBooking(db, input()), 'PATIENT_NOT_FOUND', 404);
        expect(connection.rollback).toHaveBeenCalled();
        expect(connection.release).toHaveBeenCalled();
    });

    test('refuses a malformed date and a date before today (WIB); accepts today', async () => {
        for (const bad of ['2026-13-40', '07/12/2026', '2026-12-06', undefined]) {
            await expectCode(createWalkInBooking(buildDb().db, input({ appointmentDate: bad })), 'INVALID_DATE', 400);
        }
        await expect(createWalkInBooking(buildDb().db, input())).resolves.toMatchObject({ id: 77 });
    });

    test('refuses when the patient already has a live booking that date, message names the date', async () => {
        const { db, connection } = buildDb({ existing: [{ id: 3 }] });
        const promise = createWalkInBooking(db, input({ appointmentDate: '2026-12-08' }));
        await expectCode(promise, 'ALREADY_BOOKED', 409);
        await expect(promise).rejects.toThrow('2026-12-08');
        expect(connection.rollback).toHaveBeenCalled();
    });

    test('the duplicate check ignores cancelled and no_show rows', async () => {
        const { db, calls } = buildDb();
        await createWalkInBooking(db, input());
        const check = calls.find(c => /FROM sunday_appointments/.test(c.sql));
        expect(check.sql).toMatch(/status NOT IN \('cancelled', 'no_show'\)/);
        expect(check.params).toEqual(['P1', TODAY]);
    });

    test('inserts a confirmed walk-in with no session and no slot', async () => {
        const { db, calls, connection } = buildDb();
        const row = await createWalkInBooking(db, input({ chiefComplaint: '   ' }));
        const insert = calls.find(c => /INSERT INTO sunday_appointments/.test(c.sql));
        expect(insert.sql).toMatch(/confirmed_at/);
        expect(insert.params).toEqual([
            'P1', 'Siti', '0812', TODAY, null, null, '-', 'gyn_repro', 'confirmed', 'walk_in', '5'
        ]);
        expect(row).toMatchObject({ id: 77, status: 'confirmed', booking_source: 'walk_in', session: null, slot_number: null });
        expect(connection.commit).toHaveBeenCalled();
        expect(connection.release).toHaveBeenCalled();
    });

    test('falls back to obstetri for an invalid category and keeps a null phone', async () => {
        const { db, calls } = buildDb({ patient: { id: 'P1', full_name: 'Siti', phone: null } });
        await createWalkInBooking(db, input({ category: 'bogus' }));
        const insert = calls.find(c => /INSERT INTO sunday_appointments/.test(c.sql));
        expect(insert.params[2]).toBeNull();
        expect(insert.params[7]).toBe('obstetri');
    });

    test('locks the patient row before checking', async () => {
        const { db, calls } = buildDb();
        await createWalkInBooking(db, input());
        expect(calls[0].sql).toMatch(/SELECT[\s\S]*FROM patients WHERE id = \? FOR UPDATE/);
    });
});
