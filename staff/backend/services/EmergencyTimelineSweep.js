'use strict';

/**
 * Kartu Darurat: goes through every patient with a finalized Klinik Privat visit and makes the summaries that
 * are missing or outdated. Up-to-date patients cost no AI call. Three patients at a time. Logs counts only.
 */

const AT_ONCE = 3;

async function sweep({ db, cards, patientIds, onDone } = {}) {
    let ids = patientIds;
    if (!ids) {
        const [rows] = await db.query(
            `SELECT patient_id FROM sunday_clinic_records
              WHERE status IN ('finalized','amended') AND COALESCE(visit_location, 'klinik_private') = 'klinik_private'
              GROUP BY patient_id ORDER BY MAX(created_at) DESC`);
        ids = (rows || []).map((row) => row.patient_id);
    }
    const queue = ids.slice();
    const totals = { patients: ids.length };
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
        while (queue.length) {
            const id = queue.shift();
            let outcome;
            try { outcome = await cards.refreshTimeline(id); } catch (_) { outcome = 'failed'; }
            totals[outcome] = (totals[outcome] || 0) + 1;
            if (onDone) onDone(id, outcome);
        }
    }));
    return totals;
}

async function runEmergencyTimelineSweep({ env = process.env } = {}) {
    if (env.EMERGENCY_CARD_LIVE !== 'true' || env.EMERGENCY_TIMELINE_LIVE !== 'true' || env.EMERGENCY_TIMELINE_AI_LIVE !== 'true') return null;
    const totals = await sweep({ db: require('../db'), cards: require('./EmergencyCard').getEmergencyCard() });
    require('../utils/logger').info('[EmergencyTimeline] nightly run', totals);
    return totals;
}

module.exports = { sweep, runEmergencyTimelineSweep };
