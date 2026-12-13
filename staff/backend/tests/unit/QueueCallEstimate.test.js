'use strict';

const { estimateCallTimes, isScreeningLikely } = require('../../services/QueueCallEstimate');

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
// Starts at 18:00, 18:14 and 18:32: two start-to-start cycles of 14 and 18 minutes.
// Cycle = (10 x 14 + 14 + 18) / 12 = 14.33 -> 14.
const trendRows = () => [done('18:00', '18:12'), done('18:14', '18:28'), done('18:32', '18:48')];
const times = (result, rows) => rows.map(r => result.estimates.get(r.id) ?? null);

beforeEach(() => { nextId = 1; });

const run = (rows, extra = {}) => estimateCallTimes({ rows, sessionSettings: [SESSION], now: NOW, ...extra });

test('no cycle of today yet: the base cycle of 14 minutes', () => {
    const rows = [row(), row(), row()];
    const result = run(rows);
    expect(times(result, rows)).toEqual(['19.00', '19.14', '19.28']);
    expect(result.basis).toEqual({ cycle_minutes: 14, samples: 0 });
});

test('one exam started is no cycle yet', () => {
    const waiting = [row()];
    expect(run([done('18:00', '18:15'), ...waiting]).basis).toEqual({ cycle_minutes: 14, samples: 0 });
});

test('one cycle of today is blended with the base at weight 10', () => {
    const waiting = [row(), row()];
    // (10 x 14 + 20) / 11 = 14.55 -> 15
    const result = run([done('18:00', '18:15'), done('18:20', '18:30'), ...waiting]);
    expect(result.basis).toEqual({ cycle_minutes: 15, samples: 1 });
    expect(times(result, waiting)).toEqual(['19.00', '19.15']);
});

test('the cycle is start to start: exam length and finish times do not matter', () => {
    const waiting = [row()];
    const short = run([done('18:00', '18:03'), done('18:20', '18:22'), ...waiting]);
    const unfinished = run([
        row({ queue_status: 'lunas', exam_started_at: wib('18:00') }),
        row({ queue_status: 'lunas', exam_started_at: wib('18:20') }), ...waiting]);
    expect(short.basis).toEqual({ cycle_minutes: 15, samples: 1 });
    expect(unfinished.basis).toEqual({ cycle_minutes: 15, samples: 1 });
});

test('two cycles of today', () => {
    const waiting = [row(), row(), row()];
    const result = run([...trendRows(), ...waiting]);
    expect(result.basis).toEqual({ cycle_minutes: 14, samples: 2 });
    expect(times(result, waiting)).toEqual(['19.00', '19.14', '19.28']);
});

test('many cycles of today pull the estimate toward today', () => {
    // 11 starts every 10 minutes: (10 x 14 + 10 x 10) / 20 = 12
    const finished = Array.from({ length: 11 }, (_, i) => {
        const start = `${17 + Math.floor(i / 6)}:${String((i % 6) * 10).padStart(2, '0')}`;
        return row({ queue_status: 'lunas', exam_started_at: wib(start) });
    });
    const waiting = [row(), row()];
    const result = run([...finished, ...waiting]);
    expect(result.basis).toEqual({ cycle_minutes: 12, samples: 10 });
    expect(times(result, waiting)).toEqual(['19.00', '19.12']);
});

test('a long idle stretch counts as 45 minutes at most', () => {
    const waiting = [row()];
    // 16:00 -> 17:30 is 90 minutes, capped: (10 x 14 + 45) / 11 = 16.8 -> 17
    const result = run([done('16:00', '16:10'), done('17:30', '17:40'), ...waiting]);
    expect(result.basis).toEqual({ cycle_minutes: 17, samples: 1 });
});

test('a patient being examined: the next call is one cycle after that start', () => {
    const exam = row({ queue_status: 'diperiksa', exam_started_at: wib('18:58') });
    const waiting = [row(), row()];
    const result = run([exam, ...waiting]);
    expect(times(result, waiting)).toEqual(['19.12', '19.26']);
    expect(result.estimates.has(exam.id)).toBe(false);
});

test('the start of the patient being examined is a cycle sample too', () => {
    const exam = row({ queue_status: 'diperiksa', exam_started_at: wib('18:55') });
    const waiting = [row(), row()];
    // Cycles 14, 18 and 23: (140 + 55) / 13 = 15 -> 18:55 + 15
    const result = run([...trendRows(), exam, ...waiting]);
    expect(result.basis).toEqual({ cycle_minutes: 15, samples: 3 });
    expect(times(result, waiting)).toEqual(['19.10', '19.25']);
});

test('an overdue exam is expected to end now', () => {
    const exam = row({ queue_status: 'diperiksa', exam_started_at: wib('18:55') });
    const waiting = [row()];
    expect(times(run([...trendRows(), exam, ...waiting], { now: wib('19:20') }), waiting)).toEqual(['19.20']);
});

test('never earlier than the session start', () => {
    const rows = [row(), row()];
    const result = run(rows, { sessionSettings: [{ ...SESSION, startTime: '19:30' }] });
    expect(times(result, rows)).toEqual(['19.30', '19.44']);
});

test('an estimate inside the session break moves to the break end', () => {
    const rows = [row(), row(), row()];
    const settings = [{ ...SESSION, breakStartTime: '19:05', breakDurationMinutes: 20 }];
    expect(times(run(rows, { sessionSettings: settings }), rows)).toEqual(['19.00', '19.25', '19.39']);
});

test('finished rows get no estimate; anamnesa rows do', () => {
    const paid = row({ queue_status: 'lunas' });
    const present = row({ queue_status: 'anamnesa' });
    expect(times(run([paid, present]), [paid, present])).toEqual([null, '19.00']);
});

test('a walk-in follows the same cycle as scheduled patients', () => {
    const settings = [SESSION, { ...SESSION, session: 2, slotDuration: 20 }];
    const rows = [row({ session: null, is_walk_in: true }), row({ session: null, is_walk_in: true })];
    expect(times(run(rows, { sessionSettings: settings }), rows)).toEqual(['19.00', '19.14']);
});

describe('review focus', () => {
    test('two patients marked diperiksa: the latest start drives the estimate', () => {
        const stale = row({ queue_status: 'diperiksa', exam_started_at: wib('17:00') });
        const current = row({ queue_status: 'diperiksa', exam_started_at: wib('18:55') });
        const waiting = [row()];
        // Cycles 45 (60 capped), 14, 18, 23: (140 + 100) / 14 = 17.1 -> 18:55 + 17
        expect(times(run([...trendRows(), stale, current, ...waiting]), waiting)).toEqual(['19.12']);
    });

    test('diperiksa without a start time is expected to end now', () => {
        const exam = row({ queue_status: 'diperiksa' });
        const waiting = [row()];
        expect(times(run([exam, ...waiting]), waiting)).toEqual(['19.00']);
    });

    test('string timestamps are read as WIB wall time', () => {
        const asString = (r) => ({
            ...r,
            exam_started_at: `2026-12-12 ${String(r.exam_started_at.getUTCHours() + 7).padStart(2, '0')}:${String(r.exam_started_at.getUTCMinutes()).padStart(2, '0')}:00`
        });
        const exam = asString(row({ queue_status: 'diperiksa', exam_started_at: wib('18:55') }));
        const waiting = [row()];
        const result = run([...trendRows().map(asString), exam, ...waiting]);
        expect(result.basis).toEqual({ cycle_minutes: 15, samples: 3 });
        expect(times(result, waiting)).toEqual(['19.10']);
    });

    test('unreadable start times and starts after now are ignored', () => {
        const bad = [
            row({ queue_status: 'lunas', exam_started_at: 'abc' }),
            row({ queue_status: 'lunas', exam_started_at: wib('18:00') }),
            row({ queue_status: 'lunas', exam_started_at: wib('23:00') })
        ];
        const waiting = [row(), row()];
        const result = run([...bad, ...waiting]);
        expect(result.basis).toEqual({ cycle_minutes: 14, samples: 0 });
        expect(times(result, waiting)).toEqual(['19.00', '19.14']);
    });

    test('two starts in the same minute do not shrink the cycle below 1 minute', () => {
        const rows = Array.from({ length: 40 }, () => row({ queue_status: 'lunas', exam_started_at: wib('18:00') }));
        expect(run([...rows, row()]).basis.cycle_minutes).toBeGreaterThanOrEqual(1);
    });

    test('a session without settings has no start floor', () => {
        const rows = [row({ session: 9 }), row({ session: 9 })];
        expect(times(run(rows, { sessionSettings: [] }), rows)).toEqual(['19.00', '19.14']);
    });
});

describe('fetal anomaly scan: 5 minutes more', () => {
    // HPHT that makes the pregnancy `days` days old on 2026-12-12
    const hphtDaysAgo = (days) => new Date(Date.UTC(2026, 11, 12) - days * 86400000).toISOString().slice(0, 10);
    const likely = (input) => isScreeningLikely({ now: NOW, ...input });

    test('patients behind a likely scan are called 5 minutes later', () => {
        const rows = [row({ screening_likely: true }), row(), row()];
        expect(times(run(rows), rows)).toEqual(['19.00', '19.19', '19.33']);
    });

    test('a likely scan being examined ends 5 minutes later', () => {
        const exam = row({ queue_status: 'diperiksa', exam_started_at: wib('18:58'), screening_likely: true });
        const waiting = [row()];
        expect(times(run([exam, ...waiting]), waiting)).toEqual(['19.17']);
    });

    test('18 to 23 weeks of pregnancy is likely, outside is not', () => {
        expect(likely({ pregnancyHpht: hphtDaysAgo(125) })).toBe(false); // 17w6d
        expect(likely({ pregnancyHpht: hphtDaysAgo(126) })).toBe(true);  // 18w0d
        expect(likely({ pregnancyHpht: hphtDaysAgo(167) })).toBe(true);  // 23w6d
        expect(likely({ pregnancyHpht: hphtDaysAgo(168) })).toBe(false); // 24w0d
    });

    test('a mysql DATE (WIB midnight) reads as the same calendar day', () => {
        const asDate = (days) => new Date(`${hphtDaysAgo(days)}T00:00:00+07:00`);
        expect(likely({ pregnancyHpht: asDate(126) })).toBe(true);
        expect(likely({ pregnancyHpht: asDate(125) })).toBe(false);
        expect(isScreeningLikely({ pregnancyHpht: asDate(126), now: new Date('2026-12-11T17:30:00Z') })).toBe(true); // 00:30 WIB
    });

    test('a complaint that asks for the scan is likely at any age', () => {
        expect(likely({ chiefComplaint: 'Ingin USG skrining kelainan janin' })).toBe(true);
        expect(likely({ chiefComplaint: 'usg SCREENING' })).toBe(true);
        expect(likely({ chiefComplaint: 'cek anomali', pregnancyHpht: hphtDaysAgo(200) })).toBe(true);
    });

    test('pap smear / IVA screening, other complaints and no data are not', () => {
        expect(likely({ chiefComplaint: 'Ingin skrining pap smear atau IVA, pemeriksaan sebelumnya belum pernah' })).toBe(false);
        expect(likely({ chiefComplaint: 'Kontrol rutin, tidak ada keluhan' })).toBe(false);
        expect(likely({ chiefComplaint: '-' })).toBe(false);
        expect(likely({})).toBe(false);
        expect(likely({ pregnancyHpht: 'abc' })).toBe(false);
    });
});
