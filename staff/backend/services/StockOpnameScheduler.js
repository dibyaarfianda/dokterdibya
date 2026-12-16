'use strict';

const cron = require('node-cron');
const logger = require('../utils/logger');
const sessions = require('./StockOpnameSessionService');
const photos = require('./StockOpnamePhotoService');

const WEEKLY_CRON = '5 0 * * 1';
const TICK_CRON = '*/15 * * * *';
// Shelf photos older than 6 months, daily at a quiet hour.
const PHOTO_PURGE_CRON = '20 3 * * *';
const TIMEZONE = 'Asia/Jakarta';

let initialized = false;
let weeklyRunning = false;
let tickRunning = false;
let purgeRunning = false;

// The services are idempotent (unique week_key, row-locked state changes), so several PM2
// processes may run these jobs at once. Each job catches its own errors.
async function runWeekly(now = new Date()) {
    if (weeklyRunning) return { skipped: true };
    weeklyRunning = true;
    try {
        const result = await sessions.ensureWeeklySpotSession(now);
        if (result && result.created) logger.info('[StockOpname] weekly spot session created');
        return { result };
    } catch (error) {
        logger.error(`[StockOpname] weekly job failed: ${error.message}`);
        return { error: true };
    } finally {
        weeklyRunning = false;
    }
}

async function runTick(now = new Date()) {
    if (tickRunning) return { skipped: true };
    tickRunning = true;
    const outcome = {};
    try {
        try {
            outcome.opened = await sessions.openDueSessions(now);
        } catch (error) {
            outcome.error = true;
            logger.error(`[StockOpname] open job failed: ${error.message}`);
        }
        try {
            outcome.missed = await sessions.markMissedSessions(now);
        } catch (error) {
            outcome.error = true;
            logger.error(`[StockOpname] missed job failed: ${error.message}`);
        }
        return outcome;
    } finally {
        tickRunning = false;
    }
}

async function runPhotoPurge(now = new Date()) {
    if (purgeRunning) return { skipped: true };
    purgeRunning = true;
    try {
        const result = await photos.purgeExpiredPhotos(now);
        logger.info(`[StockOpname] photo cleanup: ${result.deleted} deleted, ${result.failed} failed`);
        return { result };
    } catch (error) {
        logger.error(`[StockOpname] photo cleanup failed: ${error.message}`);
        return { error: true };
    } finally {
        purgeRunning = false;
    }
}

function initScheduler() {
    if (initialized) return;
    if (process.env.NODE_ENV === 'test') return;
    initialized = true;
    cron.schedule(WEEKLY_CRON, () => { runWeekly(); }, { timezone: TIMEZONE });
    cron.schedule(TICK_CRON, () => { runTick(); }, { timezone: TIMEZONE });
    cron.schedule(PHOTO_PURGE_CRON, () => { runPhotoPurge(); }, { timezone: TIMEZONE });
    logger.info(`[StockOpname] scheduled ${WEEKLY_CRON}, ${TICK_CRON} and ${PHOTO_PURGE_CRON} (${TIMEZONE})`);
}

module.exports = { WEEKLY_CRON, TICK_CRON, PHOTO_PURGE_CRON, TIMEZONE, initScheduler, runWeekly, runTick, runPhotoPurge };
