'use strict';

jest.mock('node-cron', () => ({ schedule: jest.fn() }));
jest.mock('../../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../../services/StockOpnameSessionService', () => ({
    ensureWeeklySpotSession: jest.fn(),
    openDueSessions: jest.fn(),
    markMissedSessions: jest.fn()
}));

const cron = require('node-cron');
const logger = require('../../utils/logger');
const sessions = require('../../services/StockOpnameSessionService');
const scheduler = require('../../services/StockOpnameScheduler');

beforeEach(() => {
    jest.clearAllMocks();
    sessions.ensureWeeklySpotSession.mockResolvedValue({ created: false });
    sessions.openDueSessions.mockResolvedValue({ opened: 0 });
    sessions.markMissedSessions.mockResolvedValue({ missed: 0 });
});

describe('stock opname scheduler', () => {
    test('registers the weekly and the quarter-hour job once, in Jakarta time', () => {
        const env = process.env.NODE_ENV;
        process.env.NODE_ENV = 'production';
        try {
            scheduler.initScheduler();
            scheduler.initScheduler();
        } finally {
            process.env.NODE_ENV = env;
        }
        expect(cron.schedule).toHaveBeenCalledTimes(2);
        expect(cron.schedule.mock.calls.map(c => c[0])).toEqual(['5 0 * * 1', '*/15 * * * *']);
        for (const call of cron.schedule.mock.calls) expect(call[2]).toEqual({ timezone: 'Asia/Jakarta' });
    });

    test('does not register jobs under jest', () => {
        jest.isolateModules(() => {
            require('../../services/StockOpnameScheduler').initScheduler();
        });
        expect(cron.schedule).not.toHaveBeenCalled();
    });

    test('runWeekly creates the weekly spot session with the given time', async () => {
        const now = new Date('2026-12-21T00:05:00+07:00');
        await scheduler.runWeekly(now);
        expect(sessions.ensureWeeklySpotSession).toHaveBeenCalledWith(now);
    });

    test('runTick opens due sessions first, then marks missed ones', async () => {
        const order = [];
        sessions.openDueSessions.mockImplementation(async () => { order.push('open'); return { opened: 1 }; });
        sessions.markMissedSessions.mockImplementation(async () => { order.push('missed'); return { missed: 0 }; });
        const now = new Date('2026-12-21T10:00:00+07:00');
        await scheduler.runTick(now);
        expect(order).toEqual(['open', 'missed']);
        expect(sessions.openDueSessions).toHaveBeenCalledWith(now);
        expect(sessions.markMissedSessions).toHaveBeenCalledWith(now);
    });

    test('runTick never runs twice at the same time', async () => {
        let release;
        sessions.openDueSessions.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
        const first = scheduler.runTick(new Date());
        const second = await scheduler.runTick(new Date());
        expect(second).toEqual({ skipped: true });
        expect(sessions.openDueSessions).toHaveBeenCalledTimes(1);
        release({ opened: 0 });
        await first;
        await expect(scheduler.runTick(new Date())).resolves.not.toEqual({ skipped: true });
    });

    test('a failing job is logged, not thrown, and the next run still works', async () => {
        sessions.openDueSessions.mockRejectedValueOnce(new Error('db down'));
        await expect(scheduler.runTick(new Date())).resolves.toBeDefined();
        expect(logger.error).toHaveBeenCalled();
        // the two jobs are independent: a failed open never blocks marking missed sessions
        expect(sessions.markMissedSessions).toHaveBeenCalledTimes(1);
        await scheduler.runTick(new Date());
        expect(sessions.markMissedSessions).toHaveBeenCalledTimes(2);

        sessions.ensureWeeklySpotSession.mockRejectedValueOnce(new Error('db down'));
        await expect(scheduler.runWeekly(new Date())).resolves.toBeDefined();
    });
});
