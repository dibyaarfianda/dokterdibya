'use strict';

/**
 * Re-date ongoing pregnancies from USG (spec docs/superpowers/specs/2026-12-12-pregnancy-dating-from-usg-design.md).
 *   node scripts/recompute-pregnancy-usg-dating.js            dry run: lists pregnancies whose HPL would change
 *   node scripts/recompute-pregnancy-usg-dating.js --apply    writes through PregnancyEpisodeService.refreshUsgDating
 * Prints ids and dates only (no names or clinical text). Re-runnable: an already USG-dated pregnancy is unchanged.
 */

const { usgDatingFor, dayNumber } = require('../services/PregnancyUsgDating');
const { toDateString } = require('../services/PregnancyEnd');

const SYSTEM_ACTOR = { id: 'system:usg-dating' };

function parseArguments(args) {
    const unsupported = args.filter(argument => argument !== '--apply');
    if (unsupported.length > 0) throw new Error(`Argumen tidak dikenal: ${unsupported.join(', ')}`);
    return { apply: args.includes('--apply') };
}

async function run({ db, apply = false, episodes = null, logger = console }) {
    const [rows] = await db.query(
        "SELECT id, patient_id, hpht, hpl FROM pregnancies WHERE status = 'ongoing' ORDER BY patient_id, id"
    );
    const summary = { mode: apply ? 'apply' : 'dry-run', ongoing: rows.length, no_usg: 0, unchanged: 0, changed: 0, failed: 0, changes: [] };
    for (const row of rows) {
        try {
            const pregnancy = { id: row.id, hpht: toDateString(row.hpht), hpl: toDateString(row.hpl) };
            const usg = await usgDatingFor(db, row.patient_id, pregnancy);
            if (!usg) { summary.no_usg += 1; continue; }
            if (usg.hpl === pregnancy.hpl && usg.hpht === pregnancy.hpht) { summary.unchanged += 1; continue; }
            const shift = pregnancy.hpl ? dayNumber(usg.hpl) - dayNumber(pregnancy.hpl) : null;
            summary.changes.push({
                pregnancy_id: row.id, patient_id: row.patient_id, old_hpl: pregnancy.hpl, new_hpl: usg.hpl,
                shift_days: shift, source: usg.source, trimester: usg.trimester, mr_id: usg.mr_id
            });
            summary.changed += 1;
            if (apply) await episodes.refreshUsgDating(row.patient_id, SYSTEM_ACTOR);
        } catch (error) {
            summary.failed += 1;
            logger.error(`[recompute-pregnancy-usg-dating] gagal untuk kehamilan ${row.id}: ${(error && error.code) || 'ERROR'}`);
        }
    }
    summary.changes.sort((a, b) => Math.abs(b.shift_days || 0) - Math.abs(a.shift_days || 0));
    return summary;
}

async function main() {
    const db = require('../db');
    try {
        const { apply } = parseArguments(process.argv.slice(2));
        const { createPregnancyEpisodeService } = require('../services/PregnancyEpisodeService');
        const summary = await run({ db, apply, episodes: createPregnancyEpisodeService({ db }) });
        console.log(JSON.stringify(summary, null, 2));
        if (summary.failed > 0) process.exitCode = 1;
    } catch (error) {
        console.error(`[recompute-pregnancy-usg-dating] ${(error && error.code) || error.message}`);
        process.exitCode = 1;
    } finally {
        await db.end();
    }
}

if (require.main === module) {
    main();
}

module.exports = { run, parseArguments };
