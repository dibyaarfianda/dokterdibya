'use strict';

// Daily push to phones that are about to be signed out of the Inbox Pasien app.
const cron = require('node-cron');
const logger = require('../utils/logger');
const { staffInboxPush } = require('./StaffInboxPush');

const CRON_EXPRESSION = '0 9 * * *';
const TIMEZONE = 'Asia/Jakarta';
let initialized = false;
let running = false;

async function runReminders() {
    if (running) return { skipped: true };
    running = true;
    try {
        return await staffInboxPush.remindEnding();
    } catch (error) {
        logger.error('[StaffInboxReminder] failed', { code: error?.code || 'unknown' });
        return { error: true };
    } finally {
        running = false;
    }
}

function initScheduler() {
    if (initialized) return;
    if (process.env.NODE_ENV === 'test') return;
    initialized = true;
    cron.schedule(CRON_EXPRESSION, () => { runReminders(); }, { timezone: TIMEZONE });
    logger.info(`[StaffInboxReminder] scheduled ${CRON_EXPRESSION} (${TIMEZONE})`);
}

module.exports = { CRON_EXPRESSION, TIMEZONE, initScheduler, runReminders };
