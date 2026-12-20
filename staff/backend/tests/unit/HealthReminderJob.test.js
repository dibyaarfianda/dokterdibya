'use strict';

const { createHealthReminderJob } = require('../../services/HealthReminderJob');

const NOW = () => new Date(2026, 11, 19, 7, 30, 0);

function setup({ items = {}, patients = ['P1'], available = true, reminders = [], pushFails = false, env = { GYN_REMINDERS_LIVE: 'true' }, approved = true } = {}) {
    const state = { queries: [], notifications: [], reminders: reminders.map((r) => ({ ...r })), pushes: [] };
    const db = {
        async query(sql, params = []) {
            state.queries.push(sql);
            if (/DISTINCT patient_id FROM patient_health_events/.test(sql)) return [patients.map((patient_id) => ({ patient_id }))];
            if (/FROM patient_health_reminders WHERE patient_id/.test(sql)) {
                return [state.reminders.filter((r) => r.patient_id === params[0])];
            }
            if (/INSERT IGNORE INTO patient_health_reminders/.test(sql)) {
                const [patient_id, reminder_key, due_date] = params;
                if (state.reminders.some((r) => r.patient_id === patient_id && r.reminder_key === reminder_key && r.due_date === due_date)) return [{ affectedRows: 0 }];
                state.reminders.push({ patient_id, reminder_key, due_date, sent: /NOW\(\)/.test(sql) });
                return [{ affectedRows: 1 }];
            }
            if (/INSERT INTO patient_notifications/.test(sql)) {
                state.notifications.push(params);
                return [{ insertId: 1 }];
            }
            return [[]];
        }
    };
    const cards = {
        availability: () => ({ available }),
        async getCards(patientId) {
            if (!available) return { available: false };
            return items[patientId] || { available: true };
        }
    };
    const push = { async sendToPatient(...args) { state.pushes.push(args); if (pushFails) throw new Error('push down'); } };
    const logger = { info: jest.fn(), warn: jest.fn() };
    const job = createHealthReminderJob({ db, env, now: NOW, cards, push, logger, approved });
    return { job, state, logger };
}

const upcoming = (date) => ({ state: 'upcoming', date });
const threeDue = {
    available: true,
    screening: { next: upcoming('2026-12-30') },
    kb: { device: { device: 'iud_cu' }, check: upcoming('2027-01-05'), life: upcoming('2027-01-10') },
    hpv: null
};

describe('HealthReminderJob', () => {
    test('gate off: no query', async () => {
        for (const opts of [{ env: {} }, { approved: false }]) {
            const { job, state } = setup(opts);
            expect(await job.run()).toEqual({ sent: 0, skipped: 'off' });
            expect(state.queries).toHaveLength(0);
        }
    });

    test('RF5: three due items -> one sent today, next one on the next run', async () => {
        const { job, state } = setup({ items: { P1: threeDue } });
        const first = await job.run();
        expect(first).toMatchObject({ sent: 1, waiting: 2 });
        expect(state.notifications).toHaveLength(1);
        expect(state.notifications[0]).toEqual(['P1', 'Pengingat kesehatan', 'Jadwal skrining leher rahim Anda sudah dekat.', '/kesehatan-saya.html']);
        expect(state.reminders).toHaveLength(1);
        expect(state.pushes[0]).toEqual(['P1', 'Pengingat kesehatan', 'Jadwal skrining leher rahim Anda sudah dekat.', { type: 'reminder', url: '/kesehatan-saya.html' }]);

        const second = await job.run();
        expect(second.sent).toBe(1);
        expect(state.notifications).toHaveLength(2);
        expect(state.notifications[1][2]).toMatch(/kontrol USG IUD/);
    });

    test('past due: row with sent_at null, no notification, never retried', async () => {
        const { job, state } = setup({ items: { P1: { available: true, screening: { next: { state: 'overdue', date: '2026-12-01' } } } } });
        const r = await job.run();
        expect(r).toMatchObject({ sent: 0, skipped_past: 1 });
        expect(state.notifications).toHaveLength(0);
        expect(state.reminders).toHaveLength(1);
        expect(state.reminders[0].sent).toBe(false);
        expect((await job.run()).skipped_past).toBe(0);
    });

    test('more than 30 days ahead is not sent', async () => {
        const { job, state } = setup({ items: { P1: { available: true, screening: { next: upcoming('2027-02-15') } } } });
        expect((await job.run()).sent).toBe(0);
        expect(state.reminders).toHaveLength(0);
    });

    test('pregnant / unavailable patient gets nothing', async () => {
        const { job, state } = setup({ items: { P1: threeDue }, available: false });
        expect((await job.run()).sent).toBe(0);
        expect(state.notifications).toHaveLength(0);
        const pregnant = setup({ items: { P1: { available: false } } });
        expect((await pregnant.job.run()).sent).toBe(0);
    });

    test('already claimed by another process (INSERT IGNORE = 0 rows): nothing sent', async () => {
        const { job, state } = setup({ items: { P1: threeDue } });
        // simulate race: the row appears between SELECT and INSERT
        const original = job;
        state.reminders.push({ patient_id: 'P1', reminder_key: 'skrining', due_date: '2026-12-30' });
        const r = await original.run();
        expect(state.notifications.every((n) => !/skrining/.test(n[2]))).toBe(true);
        expect(r.sent).toBe(1);
    });

    test('push failure is logged, not thrown, row stays', async () => {
        const { job, state, logger } = setup({ items: { P1: threeDue }, pushFails: true });
        const r = await job.run();
        expect(r.sent).toBe(1);
        expect(state.reminders).toHaveLength(1);
        expect(logger.warn).toHaveBeenCalledWith('[HealthReminders] push failed', { message: 'push down' });
    });

    test('uses INSERT IGNORE on the unique key', async () => {
        const { job, state } = setup({ items: { P1: threeDue } });
        await job.run();
        expect(state.queries.some((q) => /INSERT IGNORE INTO patient_health_reminders/.test(q))).toBe(true);
    });
});
