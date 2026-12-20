'use strict';

const { createPregnancyReportPushJob, TITLE, LINK } = require('../../services/PregnancyReportPushJob');

const NOW = () => new Date(2026, 11, 20, 10, 0, 0);
const LIVE = { PREGNANCY_REPORT_PUSH_LIVE: 'true', BIRTH_DETAILS_PROMPT_LIVE: 'true' };

/**
 * ongoing: [{ id, patient_id, sequence, report_snoozed_until }]
 * ended:   [patient_id]  (coarse group 2 candidates)
 * statuses: { patientId: status() result }
 */
function setup({ ongoing = [], ended = [], statuses = {}, env = LIVE, pushes = [], pushFails = false, bellFails = false, failStatusFor = null } = {}) {
    const state = { queries: [], writes: [], notifications: [], pushes: pushes.map(p => ({ ...p })), sent: [], statusCalls: [] };
    const db = {
        async query(sql, params = []) {
            state.queries.push(sql);
            if (/^\s*(INSERT|UPDATE|DELETE)/i.test(sql)) state.writes.push(sql);
            if (/FROM pregnancies[\s\S]*status = 'ongoing'/.test(sql)) return [ongoing.map(r => ({ ...r }))];
            if (/FROM pregnancies[\s\S]*status = 'ended'/.test(sql)) return [ended.map(patient_id => ({ patient_id }))];
            if (/INSERT IGNORE INTO pregnancy_report_pushes/.test(sql)) {
                const [pregnancy_id, patient_id, cycle_key] = params;
                if (state.pushes.some(p => String(p.pregnancy_id) === String(pregnancy_id) && p.cycle_key === cycle_key)) return [{ affectedRows: 0 }];
                state.pushes.push({ pregnancy_id, patient_id, cycle_key, sent_at: null });
                return [{ affectedRows: 1 }];
            }
            if (/INSERT INTO patient_notifications/.test(sql)) {
                if (bellFails) throw new Error('db down');
                state.notifications.push({ sql, params });
                return [{ insertId: 1 }];
            }
            if (/UPDATE pregnancy_report_pushes SET sent_at/.test(sql)) {
                const [pregnancy_id, cycle_key] = params;
                const row = state.pushes.find(p => String(p.pregnancy_id) === String(pregnancy_id) && p.cycle_key === cycle_key);
                if (row) row.sent_at = 'now';
                return [{ affectedRows: row ? 1 : 0 }];
            }
            return [[]];
        }
    };
    const report = {
        async status(patientId) {
            state.statusCalls.push(patientId);
            if (patientId === failStatusFor) throw new Error('status down');
            return statuses[patientId] || { ask: false, kind: null };
        }
    };
    const push = {
        async sendToPatient(...args) {
            state.sent.push(args);
            if (pushFails) throw new Error('push down');
            return { success: true, sent: 1 };
        }
    };
    const logger = { info: jest.fn(), warn: jest.fn() };
    const job = createPregnancyReportPushJob({ db, env, now: NOW, report, push, logger });
    return { job, state, logger };
}

const askOngoing = { ask: true, kind: 'ongoing', hpht: '2026-03-01', reason: 'hpl' };
const askComplete = (pregnancyId) => ({ ask: true, kind: 'complete', hpht: null, reason: null, pregnancy_id: pregnancyId, need: { outcome: true } });

describe('PregnancyReportPushJob', () => {
    test('gate off: nothing queried or written, one log line', async () => {
        for (const env of [{}, { PREGNANCY_REPORT_PUSH_LIVE: 'false' }]) {
            const { job, state, logger } = setup({ env, ongoing: [{ id: 1, patient_id: 'P1', sequence: 1, report_snoozed_until: null }], statuses: { P1: askOngoing } });
            expect(await job.run()).toEqual({ sent: 0, skipped: 'off' });
            expect(state.queries).toHaveLength(0);
            expect(state.writes).toHaveLength(0);
            expect(logger.info).toHaveBeenCalledTimes(1);
        }
    });

    test('ongoing patient asked: claims "first", bell + push with the exact title and no outcome', async () => {
        const { job, state } = setup({
            ongoing: [{ id: 7, patient_id: 'P1', sequence: 2, report_snoozed_until: null }],
            statuses: { P1: askOngoing }
        });
        const result = await job.run();
        expect(result.sent).toBe(1);
        expect(state.pushes).toEqual([{ pregnancy_id: 7, patient_id: 'P1', cycle_key: 'first', sent_at: 'now' }]);
        expect(state.notifications).toHaveLength(1);
        const { sql, params } = state.notifications[0];
        expect(sql).toMatch(/'system'/);
        expect(sql).not.toMatch(/popup_on_open/);
        expect(params).toEqual(['P1', 'Mohon lengkapi data persalinan Ibu', '', '/patient-menu.html']);
        expect(TITLE).toBe('Mohon lengkapi data persalinan Ibu');
        expect(LINK).toBe('/patient-menu.html');
        expect(state.sent).toEqual([['P1', 'Mohon lengkapi data persalinan Ibu', 'Mohon lengkapi data persalinan Ibu', { type: 'system', url: '/patient-menu.html' }]]);
        const text = JSON.stringify([state.notifications, state.sent]);
        expect(text).not.toMatch(/lahir_hidup|lahir_mati|abortus|ektopik|keguguran|unknown/);
    });

    test('two runs the same day -> one notification', async () => {
        const opts = {
            ongoing: [{ id: 7, patient_id: 'P1', sequence: 1, report_snoozed_until: null }],
            statuses: { P1: askOngoing }
        };
        const { job, state } = setup(opts);
        await job.run();
        const second = await job.run();
        expect(second.sent).toBe(0);
        expect(state.notifications).toHaveLength(1);
        expect(state.sent).toHaveLength(1);
    });

    test('second process with an existing claim does not send', async () => {
        const { job, state } = setup({
            ongoing: [{ id: 7, patient_id: 'P1', sequence: 1, report_snoozed_until: null }],
            statuses: { P1: askOngoing },
            pushes: [{ pregnancy_id: 7, patient_id: 'P1', cycle_key: 'first', sent_at: null }]
        });
        expect((await job.run()).sent).toBe(0);
        expect(state.notifications).toHaveLength(0);
        expect(state.sent).toHaveLength(0);
    });

    test('after a snooze ran out the cycle is the snooze date -> sent again', async () => {
        const { job, state } = setup({
            ongoing: [{ id: 7, patient_id: 'P1', sequence: 1, report_snoozed_until: new Date(2026, 11, 18) }],
            statuses: { P1: askOngoing },
            pushes: [{ pregnancy_id: 7, patient_id: 'P1', cycle_key: 'first', sent_at: 'x' }]
        });
        expect((await job.run()).sent).toBe(1);
        expect(state.pushes.map(p => p.cycle_key)).toEqual(['first', '2026-12-18']);
    });

    test('uses the newest ongoing row of the patient for the claim', async () => {
        const { job, state } = setup({
            ongoing: [
                { id: 3, patient_id: 'P1', sequence: 1, report_snoozed_until: null },
                { id: 9, patient_id: 'P1', sequence: 2, report_snoozed_until: null }
            ],
            statuses: { P1: askOngoing }
        });
        await job.run();
        expect(state.statusCalls).toEqual(['P1']);
        expect(state.pushes.map(p => p.pregnancy_id)).toEqual([9]);
    });

    test('status ask false -> not sent', async () => {
        const { job, state } = setup({
            ongoing: [{ id: 7, patient_id: 'P1', sequence: 1, report_snoozed_until: null }],
            ended: ['P2'],
            statuses: { P1: { ask: false, kind: null }, P2: { ask: false, kind: null } }
        });
        const result = await job.run();
        expect(result.sent).toBe(0);
        expect(state.writes).toHaveLength(0);
        expect(state.sent).toHaveLength(0);
    });

    test('group 1 before group 2; complete cycle is once per pregnancy', async () => {
        const { job, state } = setup({
            ongoing: [{ id: 7, patient_id: 'P1', sequence: 1, report_snoozed_until: null }],
            ended: ['P2', 'P1'],
            statuses: { P1: askOngoing, P2: askComplete(55) }
        });
        expect((await job.run()).sent).toBe(2);
        expect(state.statusCalls).toEqual(['P1', 'P2']); // P1 not asked twice
        expect(state.pushes.map(p => [p.patient_id, p.pregnancy_id, p.cycle_key])).toEqual([
            ['P1', 7, 'first'],
            ['P2', 55, 'complete']
        ]);
        await job.run();
        expect(state.notifications).toHaveLength(2);
    });

    test('ongoing patient whose status asks to complete an ended pregnancy uses that pregnancy', async () => {
        const { job, state } = setup({
            ongoing: [{ id: 7, patient_id: 'P1', sequence: 2, report_snoozed_until: null }],
            statuses: { P1: askComplete(4) }
        });
        await job.run();
        expect(state.pushes.map(p => [p.pregnancy_id, p.cycle_key])).toEqual([[4, 'complete']]);
    });

    test('group 2 gate closed: no ended query, no complete push', async () => {
        const { job, state } = setup({
            env: { PREGNANCY_REPORT_PUSH_LIVE: 'true' },
            ended: ['P2'],
            statuses: { P2: askComplete(55) }
        });
        expect((await job.run()).sent).toBe(0);
        expect(state.queries.some(q => /status = 'ended'/.test(q))).toBe(false);
        expect(state.statusCalls).toEqual([]);
    });

    test('pilot list limits group 2 candidates', async () => {
        const { job, state } = setup({
            env: { ...LIVE, BIRTH_DETAILS_PROMPT_PATIENTS: 'P3' },
            ended: ['P2', 'P3'],
            statuses: { P2: askComplete(55), P3: askComplete(56) }
        });
        await job.run();
        expect(state.statusCalls).toEqual(['P3']);
    });

    test('limit 100: the 101st patient is not sent', async () => {
        const ongoing = [];
        const statuses = {};
        for (let i = 1; i <= 101; i += 1) {
            ongoing.push({ id: i, patient_id: `P${i}`, sequence: 1, report_snoozed_until: null });
            statuses[`P${i}`] = askOngoing;
        }
        const { job, state } = setup({ ongoing, ended: ['Q1'], statuses: { ...statuses, Q1: askComplete(999) } });
        expect((await job.run()).sent).toBe(100);
        expect(state.notifications).toHaveLength(100);
        expect(state.pushes.some(p => p.patient_id === 'P101')).toBe(false);
        expect(state.pushes.some(p => p.patient_id === 'Q1')).toBe(false);
        // next run reaches the rest
        const next = await job.run();
        expect(next.sent).toBe(2);
    });

    test('push failure is counted, not retried; claim stays', async () => {
        const { job, state, logger } = setup({
            ongoing: [{ id: 7, patient_id: 'P1', sequence: 1, report_snoozed_until: null }],
            statuses: { P1: askOngoing },
            pushFails: true
        });
        const result = await job.run();
        expect(result.sent).toBe(1);
        expect(result.push_failed).toBe(1);
        expect((await job.run()).sent).toBe(0);
        expect(state.sent).toHaveLength(1);
        expect(JSON.stringify(logger.warn.mock.calls)).not.toMatch(/Mohon/);
    });

    test('bell failure is counted, claim kept without sent_at, never retried', async () => {
        const { job, state } = setup({
            ongoing: [{ id: 7, patient_id: 'P1', sequence: 1, report_snoozed_until: null }],
            statuses: { P1: askOngoing },
            bellFails: true
        });
        const result = await job.run();
        expect(result.sent).toBe(0);
        expect(result.failed).toBe(1);
        expect(state.pushes).toEqual([{ pregnancy_id: 7, patient_id: 'P1', cycle_key: 'first', sent_at: null }]);
        expect(state.sent).toHaveLength(0);
        await job.run();
        expect(state.sent).toHaveLength(0);
    });

    test('a failing status check skips that patient only', async () => {
        const { job, state, logger } = setup({
            ongoing: [
                { id: 1, patient_id: 'P1', sequence: 1, report_snoozed_until: null },
                { id: 2, patient_id: 'P2', sequence: 1, report_snoozed_until: null }
            ],
            statuses: { P2: askOngoing },
            failStatusFor: 'P1'
        });
        expect((await job.run()).sent).toBe(1);
        expect(state.pushes.map(p => p.patient_id)).toEqual(['P2']);
        expect(logger.warn).toHaveBeenCalled();
    });
});
