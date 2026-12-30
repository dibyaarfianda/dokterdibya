jest.mock('node-cron', () => ({ schedule: jest.fn() }));
jest.mock('../../db', () => ({ query: jest.fn() }));
jest.mock('../../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));

const fs = require('fs');
const path = require('path');
const cron = require('node-cron');
const logger = require('../../utils/logger');
const { staffInboxPush } = require('../../services/StaffInboxPush');
const scheduler = require('../../services/StaffInboxReminderScheduler');

let remind;
beforeEach(() => {
    jest.clearAllMocks();
    remind = jest.spyOn(staffInboxPush, 'remindEnding').mockResolvedValue({ sent: 1, failed: 0 });
});
afterEach(() => jest.restoreAllMocks());

test('registers one job at 09:00 in Jakarta time, not under jest', () => {
    scheduler.initScheduler();
    expect(cron.schedule).not.toHaveBeenCalled();
    const env = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
        scheduler.initScheduler();
        scheduler.initScheduler();
    } finally {
        process.env.NODE_ENV = env;
    }
    expect(cron.schedule.mock.calls).toEqual([['0 9 * * *', expect.any(Function), { timezone: 'Asia/Jakarta' }]]);
    cron.schedule.mock.calls[0][1]();
    expect(remind).toHaveBeenCalledTimes(1);
});

test('one run at a time; a failed run logs its code only and does not stop the next', async () => {
    let finish;
    remind.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const first = scheduler.runReminders();
    expect(await scheduler.runReminders()).toEqual({ skipped: true });
    finish({ sent: 1, failed: 0 });
    expect(await first).toEqual({ sent: 1, failed: 0 });
    remind.mockRejectedValueOnce(Object.assign(new Error('row of Ani'), { code: 'ER_X' }));
    expect(await scheduler.runReminders()).toEqual({ error: true });
    expect(logger.error.mock.calls).toEqual([[expect.any(String), { code: 'ER_X' }]]);
    expect(await scheduler.runReminders()).toEqual({ sent: 1, failed: 0 });
});

test('the server starts it next to the other schedulers', () => {
    const server = fs.readFileSync(path.resolve(__dirname, '../../server.js'), 'utf8');
    expect(server).toContain("require('./services/StaffInboxReminderScheduler').initScheduler();");
});
