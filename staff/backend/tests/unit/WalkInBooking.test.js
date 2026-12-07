jest.mock('../../db', () => ({ query: jest.fn() }));
const fs = require('fs');
const path = require('path');
const { isWalkIn, WALK_IN_LABEL, WALK_IN_FORBIDDEN_STATUSES } = require('../../services/WalkInBooking');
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
