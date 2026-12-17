// Starts the patient portal health recorder and its jobs (spec 2026-12-17-portal-problem-detection-design.md).
const cron = require('node-cron');
const logger = require('../utils/logger');
const portalHealth = require('./PortalHealth');
const alerts = require('./PortalHealthAlerts');

const SUMMARY_CRON = '0 7 * * *';
const PURGE_CRON = '40 3 * * *';
const TIMEZONE = 'Asia/Jakarta';
let initialized = false;

// Every job body ends here so a failure is logged and never thrown into the timer.
function safely(name, job) {
    return async () => {
        try {
            await job();
        } catch (error) {
            logger.warn(`[PortalHealth] ${name} failed`, { code: error && error.code });
        }
    };
}

function initScheduler() {
    if (initialized) return;
    if (process.env.NODE_ENV === 'test') return;
    initialized = true;
    portalHealth.onFlush(safely('alerts', () => alerts.processAlerts()));
    portalHealth.start();
    cron.schedule(SUMMARY_CRON, safely('summary', () => alerts.sendDailySummary()), { timezone: TIMEZONE });
    cron.schedule(PURGE_CRON, safely('purge', () => alerts.purgeOld()), { timezone: TIMEZONE });
    logger.info(`[PortalHealth] recording; alerts ${alerts.alertsEnabled() ? 'on' : 'off'}; scheduled ${SUMMARY_CRON} and ${PURGE_CRON} (${TIMEZONE})`);
}

module.exports = { SUMMARY_CRON, PURGE_CRON, TIMEZONE, initScheduler };
