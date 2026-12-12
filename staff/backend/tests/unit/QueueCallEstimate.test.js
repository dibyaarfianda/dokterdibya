'use strict';

const { estimateCallTimes } = require('../../services/QueueCallEstimate');

// 2026-12-12 19:00 WIB
const NOW = new Date('2026-12-12T12:00:00Z');
const wib = (hhmm) => new Date(`2026-12-12T${hhmm}:00+07:00`);
const SESSION = { session: 1, startTime: '18:00', slotDuration: 10, breakStartTime: null, breakDurationMinutes: null };

let nextId = 1;
const row = (overrides = {}) => ({
    id: nextId++, session: 1, is_walk_in: false, queue_status: 'menunggu',
    exam_started_at: null, exam_finished_at: null, ...overrides
});
const done = (start, finish) => row({ queue_status: 'selesai_periksa', exam_started_at: wib(start), exam_finished_at: wib(finish) });
// Exams of 12, 14 and 16 minutes with gaps of 2 and 4 minutes: cycle 14 + 3 = 17.
const trendRows = () => [done('18:00', '18:12'), done('18:14', '18:28'), done('18:32', '18:48')];
const times = (result, rows) => rows.map(r => result.estimates.get(r.id) ?? null);

beforeEach(() => { nextId = 1; });

test('no samples: the first patient is assumed to take 7 minutes', () => {
    const rows = [row(), row(), row()];
    const result = estimateCallTimes({ rows, sessionSettings: [SESSION], now: NOW });
    expect(times(result, rows)).toEqual(['19.00', '19.07', '19.14']);
    expect(result.basis).toEqual({ cycle_minutes: 7, samples: 0 });
});

test('one finished exam replaces the assumption: real duration only', () => {
    const waiting = [row(), row()];
    const result = estimateCallTimes({ rows: [done('18:00', '18:15'), ...waiting], sessionSettings: [SESSION], now: NOW });
    expect(result.basis).toEqual({ cycle_minutes: 15, samples: 1 });
    expect(times(result, waiting)).toEqual(['19.00', '19.15']);
});

test('two finished exams: average of 12 and 14 minutes plus the gap of 2', () => {
    const waiting = [row(), row()];
    const result = estimateCallTimes({ rows: [done('18:00', '18:12'), done('18:14', '18:28'), ...waiting], sessionSettings: [SESSION], now: NOW });
    expect(result.basis).toEqual({ cycle_minutes: 15, samples: 2 });
    expect(times(result, waiting)).toEqual(['19.00', '19.15']);
});

test('before any exam finished, the patient being examined is expected to take 7 minutes', () => {
    const exam = row({ queue_status: 'diperiksa', exam_started_at: wib('18:58') });
    const waiting = [row()];
    const result = estimateCallTimes({ rows: [exam, ...waiting], sessionSettings: [SESSION], now: NOW });
    expect(times(result, waiting)).toEqual(['19.05']);
});

test('three samples: cycle is the average duration plus the average gap', () => {
    const waiting = [row(), row(), row()];
    const result = estimateCallTimes({ rows: [...trendRows(), ...waiting], sessionSettings: [SESSION], now: NOW });
    expect(times(result, waiting)).toEqual(['19.00', '19.17', '19.34']);
    expect(result.basis).toEqual({ cycle_minutes: 17, samples: 3 });
});

test('a patient being examined pushes the first estimate to the expected end plus the gap', () => {
    const exam = row({ queue_status: 'diperiksa', exam_started_at: wib('18:55') });
    const waiting = [row(), row()];
    const result = estimateCallTimes({ rows: [...trendRows(), exam, ...waiting], sessionSettings: [SESSION], now: NOW });
    // Gaps are now 2, 4 and 7 (18:48 to 18:55): end 19:09 + 4.33 -> 19.14, cycle 18.
    expect(times(result, waiting)).toEqual(['19.14', '19.32']);
    expect(result.estimates.has(exam.id)).toBe(false);
});

test('an overdue exam is expected to end now', () => {
    const exam = row({ queue_status: 'diperiksa', exam_started_at: wib('18:55') });
    const waiting = [row()];
    const result = estimateCallTimes({ rows: [...trendRows(), exam, ...waiting], sessionSettings: [SESSION], now: wib('19:20') });
    // Expected end 19:09 has passed: now 19:20 + gap 4.33 -> 19.25.
    expect(times(result, waiting)).toEqual(['19.25']);
});

test('never earlier than the session start', () => {
    const rows = [row(), row()];
    const result = estimateCallTimes({ rows, sessionSettings: [{ ...SESSION, startTime: '19:30' }], now: NOW });
    expect(times(result, rows)).toEqual(['19.30', '19.37']);
});

test('an estimate inside the session break moves to the break end', () => {
    const rows = [row(), row(), row()];
    const settings = [{ ...SESSION, breakStartTime: '19:05', breakDurationMinutes: 20 }];
    expect(times(estimateCallTimes({ rows, sessionSettings: settings, now: NOW }), rows)).toEqual(['19.00', '19.25', '19.32']);
});

test('finished rows get no estimate; anamnesa rows do', () => {
    const paid = row({ queue_status: 'lunas' });
    const present = row({ queue_status: 'anamnesa' });
    const result = estimateCallTimes({ rows: [paid, present], sessionSettings: [SESSION], now: NOW });
    expect(times(result, [paid, present])).toEqual([null, '19.00']);
});

test('a walk-in follows the same cycle as scheduled patients', () => {
    const settings = [SESSION, { ...SESSION, session: 2, slotDuration: 20 }];
    const rows = [row({ session: null, is_walk_in: true }), row({ session: null, is_walk_in: true })];
    expect(times(estimateCallTimes({ rows, sessionSettings: settings, now: NOW }), rows)).toEqual(['19.00', '19.07']);
});

test('only the latest five durations count', () => {
    const finished = [
        done('16:00', '16:40'), // 40 minutes, then a 20 minute idle gap: both outside the window or the filter
        done('17:00', '17:10'), done('17:10', '17:20'), done('17:20', '17:30'),
        done('17:30', '17:40'), done('17:40', '17:50')
    ];
    const waiting = [row(), row()];
    const result = estimateCallTimes({ rows: [...finished, ...waiting], sessionSettings: [SESSION], now: NOW });
    expect(result.basis).toEqual({ cycle_minutes: 10, samples: 5 });
    expect(times(result, waiting)).toEqual(['19.00', '19.10']);
});

describe('review focus', () => {
    test('two patients marked diperiksa: the latest start drives the estimate', () => {
        const stale = row({ queue_status: 'diperiksa', exam_started_at: wib('17:00') });
        const current = row({ queue_status: 'diperiksa', exam_started_at: wib('18:55') });
        const waiting = [row()];
        const result = estimateCallTimes({ rows: [...trendRows(), stale, current, ...waiting], sessionSettings: [SESSION], now: NOW });
        expect(times(result, waiting)).toEqual(['19.14']);
    });

    test('diperiksa without a start time is expected to end now', () => {
        const exam = row({ queue_status: 'diperiksa' });
        const waiting = [row()];
        const result = estimateCallTimes({ rows: [exam, ...waiting], sessionSettings: [SESSION], now: NOW });
        expect(times(result, waiting)).toEqual(['19.00']);
    });

    test('string timestamps are read as WIB wall time', () => {
        const asString = (r) => ({
            ...r,
            exam_started_at: r.exam_started_at && `2026-12-12 ${String(r.exam_started_at.getUTCHours() + 7).padStart(2, '0')}:${String(r.exam_started_at.getUTCMinutes()).padStart(2, '0')}:00`,
            exam_finished_at: r.exam_finished_at && `2026-12-12 ${String(r.exam_finished_at.getUTCHours() + 7).padStart(2, '0')}:${String(r.exam_finished_at.getUTCMinutes()).padStart(2, '0')}:00`
        });
        const waiting = [row(), row()];
        const result = estimateCallTimes({ rows: [...trendRows().map(asString), ...waiting], sessionSettings: [SESSION], now: NOW });
        expect(times(result, waiting)).toEqual(['19.00', '19.17']);
        expect(result.basis).toEqual({ cycle_minutes: 17, samples: 3 });
    });

    test('impossible and very long exams are dropped', () => {
        const bad = [done('18:30', '18:10'), done('15:00', '18:00'), done('18:40', '18:41')];
        const waiting = [row(), row()];
        const result = estimateCallTimes({ rows: [...bad, ...waiting], sessionSettings: [SESSION], now: NOW });
        expect(result.basis).toEqual({ cycle_minutes: 7, samples: 0 });
        expect(times(result, waiting)).toEqual(['19.00', '19.07']);
    });

    test('a session without settings has no start floor', () => {
        const rows = [row({ session: 9 }), row({ session: 9 })];
        expect(times(estimateCallTimes({ rows, sessionSettings: [], now: NOW }), rows)).toEqual(['19.00', '19.07']);
    });
});
