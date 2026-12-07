/**
 * Walk-in bookings (no session, no slot): the remaining backend readers.
 * Each block says whether it runs the code with a fake db (behaviour) or reads the
 * source for the SQL fragment (source contract: the SQL itself needs a real MySQL).
 */
const fs = require('fs');
const path = require('path');

const mockQuery = jest.fn();
jest.mock('../../db', () => ({ query: (...args) => mockQuery(...args), getConnection: jest.fn() }));
jest.mock('../../middleware/auth', () => ({
    verifyToken: (req, res, next) => { req.user = { id: 'staff-1' }; next(); },
    requireSuperadminOrAccountPermission: () => (req, res, next) => next(),
    requirePermission: () => (req, res, next) => next()
}));
jest.mock('../../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../../utils/notification', () => ({ sendWhatsAppAuto: jest.fn(async () => ({ success: true })) }));

const express = require('express');
const request = require('supertest');

const read = rel => fs.readFileSync(path.join(__dirname, '../..', rel), 'utf8');

beforeEach(() => {
    mockQuery.mockReset();
});

describe('appointmentReminder (behaviour, fake db)', () => {
    const reminder = require('../../services/appointmentReminder');

    afterEach(() => jest.useRealTimers());

    test('H-1 candidates are portal bookings only', async () => {
        mockQuery.mockResolvedValue([[]]);
        await reminder.sendH1Reminders();
        const [sql] = mockQuery.mock.calls[0];
        expect(sql).toContain("booking_source = 'portal'");
        expect(sql).toContain("status = 'confirmed'");
    });

    test('2-hour candidates are portal bookings only', async () => {
        jest.useFakeTimers({ now: new Date(2026, 10, 7, 6, 0, 0) });
        mockQuery.mockResolvedValue([[]]);
        await reminder.send2HourReminders();
        const [sql] = mockQuery.mock.calls[0];
        expect(sql).toContain("booking_source = 'portal'");
    });
});

describe('reminder status counts (source contract)', () => {
    test('pending H-1 and 2-hour counts exclude walk-ins, like the jobs that send them', () => {
        const src = read('routes/notifications.js');
        const [h1Query] = src.match(/SELECT COUNT\(\*\) as count FROM sunday_appointments\s+WHERE appointment_date = \?[\s\S]{0,80}?AND status = 'confirmed'\s+AND reminder_h1_sent_at IS NULL[^`]*/);
        const [twoHQuery] = src.match(/SELECT COUNT\(\*\) as count FROM sunday_appointments\s+WHERE appointment_date = \?[\s\S]{0,80}?AND status = 'confirmed'\s+AND reminder_2h_sent_at IS NULL[^`]*/);
        expect(h1Query).toContain("booking_source = 'portal'");
        expect(twoHQuery).toContain("booking_source = 'portal'");
    });
});

describe('patient activity log (source contract)', () => {
    test('booking details never become NULL for a walk-in and say Walk-in', () => {
        const src = read('routes/patient-activity.js');
        // CONCAT() is NULL when any argument is NULL, so a NULL session must be handled.
        expect(src).not.toContain("' Sesi ', sa.session,");
        expect(src).toContain("IF(sa.session IS NULL, ' Walk-in', CONCAT(' Sesi ', sa.session))");
    });
});

describe('appointment archive and restore (behaviour, fake db)', () => {
    const app = express();
    app.use(express.json());
    app.use('/api/appointment-archive', require('../../routes/appointment-archive'));

    const walkIn = {
        id: 77, patient_id: 'P1', patient_name: 'Wulan', patient_phone: null,
        appointment_date: '2026-11-07', session: null, slot_number: null,
        chief_complaint: '-', status: 'completed', notes: null, cancellation_reason: null,
        cancelled_by: null, cancelled_at: null, created_at: '2026-11-07 08:00:00', updated_at: '2026-11-07 09:00:00',
        booking_source: 'walk_in', created_by_staff: 'staff-9'
    };

    test('archiving a walk-in carries booking_source, created_by_staff and NULL session/slot', async () => {
        mockQuery
            .mockResolvedValueOnce([[walkIn]])
            .mockResolvedValueOnce([{ affectedRows: 1 }])
            .mockResolvedValueOnce([{ affectedRows: 1 }]);

        const res = await request(app).post('/api/appointment-archive/archive-single/77').send({});

        expect(res.status).toBe(200);
        const [sql, params] = mockQuery.mock.calls[1];
        expect(sql).toMatch(/INSERT INTO sunday_appointments_archive[\s\S]*booking_source, created_by_staff/);
        expect(params).toHaveLength((sql.match(/\?/g) || []).length);
        expect(params).toEqual(expect.arrayContaining(['walk_in', 'staff-9']));
        expect(params[5]).toBeNull();
        expect(params[6]).toBeNull();
    });

    test('restoring a walk-in skips the slot check and keeps source, staff and NULL session/slot', async () => {
        mockQuery
            .mockResolvedValueOnce([[{ ...walkIn, archived_at: '2026-11-20', archived_reason: 'x' }]])
            .mockResolvedValueOnce([{ affectedRows: 1 }])
            .mockResolvedValueOnce([{ affectedRows: 1 }]);

        const res = await request(app).post('/api/appointment-archive/restore/77').send({});

        expect(res.status).toBe(200);
        const sqls = mockQuery.mock.calls.map(c => c[0]);
        expect(sqls.some(s => /SELECT id FROM sunday_appointments WHERE appointment_date = \? AND session = \?/.test(s))).toBe(false);
        const insert = mockQuery.mock.calls.find(c => /INSERT INTO sunday_appointments\b/.test(c[0]));
        expect(insert[0]).toMatch(/booking_source, created_by_staff/);
        expect(insert[1]).toHaveLength((insert[0].match(/\?/g) || []).length);
        expect(insert[1]).toEqual(expect.arrayContaining(['walk_in', 'staff-9']));
        expect(insert[1][5]).toBeNull();
        expect(insert[1][6]).toBeNull();
    });

    test('restoring a portal booking still checks its slot', async () => {
        const portal = { ...walkIn, session: 1, slot_number: 3, booking_source: 'portal', created_by_staff: null };
        mockQuery
            .mockResolvedValueOnce([[portal]])
            .mockResolvedValueOnce([[{ id: 5 }]]);

        const res = await request(app).post('/api/appointment-archive/restore/77').send({});

        expect(res.status).toBe(400);
        expect(mockQuery.mock.calls[1][0]).toMatch(/session = \? AND slot_number = \?/);
    });

    test('archive list sorts walk-ins after session bookings', () => {
        expect(read('routes/appointment-archive.js'))
            .toContain("ORDER BY appointment_date DESC, session IS NULL ASC, session ASC, slot_number ASC");
    });
});

describe('DocBoard syncInternal (behaviour, fake db)', () => {
    const DocBoard = require('../../services/DocBoardService');

    function wire(appointments) {
        mockQuery.mockImplementation(async (sql) => {
            if (/FROM sunday_appointments sa/.test(sql)) return [appointments];
            if (/INSERT INTO docboard_events/.test(sql)) return [{ insertId: 9 }];
            if (/COUNT\(\*\) as cnt/.test(sql)) return [[{ cnt: appointments.length }]];
            if (/FROM appointments/.test(sql)) return [[]];
            return [[], []];
        });
    }

    test('orders slotted patients first, sends a NULL slot and labels the walk-in', async () => {
        wire([
            { id: 1, patient_name: 'Ani', patient_id: 'P1', session: 1, slot_number: 2, chief_complaint: 'kontrol', status: 'confirmed', mr_id: null },
            { id: 2, patient_name: 'Wulan', patient_id: 'P2', session: null, slot_number: null, chief_complaint: '-', status: 'confirmed', mr_id: null },
            { id: 3, patient_name: 'Sari', patient_id: 'P3', session: null, slot_number: null, chief_complaint: 'nyeri perut', status: 'confirmed', mr_id: null }
        ]);

        await DocBoard.syncInternal('2026-11-07');

        const select = mockQuery.mock.calls.find(c => /FROM sunday_appointments sa/.test(c[0]));
        expect(select[0]).toMatch(/ORDER BY sa\.session IS NULL, sa\.slot_number, sa\.id/);

        const inserts = mockQuery.mock.calls.filter(c => /INSERT INTO docboard_patients/.test(c[0]) && /sunday_appointment/.test(c[0]));
        expect(inserts).toHaveLength(3);
        // params: eventId, name, patientId, slot_number, chief_complaint, visitStatus, sourceId
        expect(inserts[0][1][3]).toBe(2);
        expect(inserts[1][1][3]).toBeNull();
        expect(inserts[1][1][4]).toBe('Walk-in');
        expect(inserts[2][1][3]).toBeNull();
        expect(inserts[2][1][4]).toBe('Walk-in: nyeri perut');
        for (const [, params] of inserts) expect(params).not.toContain(undefined);
    });

    test('a portal booking keeps its complaint text exactly', async () => {
        wire([{ id: 1, patient_name: 'Ani', patient_id: 'P1', session: 1, slot_number: 2, chief_complaint: 'kontrol', status: 'confirmed', mr_id: null }]);
        await DocBoard.syncInternal('2026-11-07');
        const insert = mockQuery.mock.calls.find(c => /INSERT INTO docboard_patients/.test(c[0]) && /sunday_appointment/.test(c[0]));
        expect(insert[1][4]).toBe('kontrol');
    });

    test('DocBoard reads put a NULL-slot clinic booking (walk-in) after slotted patients, other rows unchanged', () => {
        const src = read('services/DocBoardService.js');
        const orders = src.match(/FROM docboard_patients WHERE event_id = \? ORDER BY [^`]*`/g) || [];
        expect(orders).toHaveLength(2);
        for (const o of orders) {
            expect(o).toContain("(source_record_type = 'sunday_appointment' AND slot_number IS NULL), slot_number, slot_time, id");
        }
    });
});

describe('dashboard stats next-practice list (behaviour, fake db)', () => {
    test('a walk-in shows "Walk-in" as its time and is listed after slotted patients', async () => {
        jest.resetModules();
        jest.doMock('../../services/booking-session-settings', () => ({
            getSessionSettings: jest.fn(async () => []),
            getSlotTimeFromSettings: jest.fn((s, session, slot) => (session ? `09:${slot}0` : null))
        }));
        jest.doMock('../../utils/cache', () => ({ get: jest.fn(() => null), set: jest.fn() }));
        mockQuery.mockImplementation(async (sql) => {
            if (/a\.slot_number/.test(sql)) {
                return [[
                    { id: 1, patient_name: 'Ani', patient_phone: '08', chief_complaint: 'kontrol', session: 1, slot_number: 1, appointment_date: '2026-11-08' },
                    { id: 2, patient_name: 'Wulan', patient_phone: null, chief_complaint: '-', session: null, slot_number: null, appointment_date: '2026-11-08' }
                ]];
            }
            return [[{ total: 1, count: 1 }]];
        });
        const dashApp = express();
        dashApp.use('/api/dashboard-stats', require('../../routes/dashboard-stats'));

        const res = await request(dashApp).get('/api/dashboard-stats');

        expect(res.status).toBe(200);
        expect(res.body.appointments.map(a => a.slotWaktu)).toEqual(['09:10', 'Walk-in']);
        const listSql = mockQuery.mock.calls.map(c => c[0]).find(s => /a\.slot_number/.test(s));
        expect(listSql).toMatch(/ORDER BY a\.session IS NULL, a\.session ASC, a\.slot_number ASC, a\.id ASC/);
        jest.dontMock('../../services/booking-session-settings');
        jest.dontMock('../../utils/cache');
    });
});

describe('archive_old_appointments migration (source contract)', () => {
    const sql = read('migrations/20261207_walk_in_archive_procedure.sql');
    const items = list => list.split(',').map(x => x.trim()).filter(Boolean);

    test('INSERT and SELECT lists carry booking_source and created_by_staff and have equal length', () => {
        const insertList = sql.match(/INSERT INTO sunday_appointments_archive\s*\(([\s\S]*?)\)\s*SELECT/)[1];
        const afterInsert = sql.slice(sql.indexOf("SELECT", sql.indexOf("INSERT INTO sunday_appointments_archive")) + 6);
        const selectList = afterInsert.slice(0, afterInsert.search(/\sFROM sunday_appointments/));
        expect(items(insertList)).toEqual(expect.arrayContaining(['booking_source', 'created_by_staff']));
        expect(items(selectList)).toEqual(expect.arrayContaining(['booking_source', 'created_by_staff']));
        // CONCAT(...) is one select item; collapse it before counting
        const selectItems = items(selectList.replace(/CONCAT\([^)]*\)/, 'archived_reason_text'));
        expect(selectItems).toHaveLength(items(insertList).length);
        expect(items(insertList)).toHaveLength(19);
    });

    test('is re-runnable and keeps the original conditions for the INSERT...SELECT and the DELETE', () => {
        expect(sql).toContain('DROP PROCEDURE IF EXISTS archive_old_appointments');
        expect(sql).toContain('IN days_old INT');
        expect(sql).toContain('IN archive_status VARCHAR(50)');
        const cond = /WHERE appointment_date < DATE_SUB\(CURDATE\(\), INTERVAL days_old DAY\)\s+AND status IN \('cancelled', 'completed', 'no_show'\)\s+AND \(archive_status = 'all' OR status = archive_status\);/g;
        expect(sql.match(cond)).toHaveLength(2);
        expect(sql).toMatch(/DELETE FROM sunday_appointments\s+WHERE appointment_date < DATE_SUB/);
    });
});
