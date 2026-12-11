#!/usr/bin/env node
/**
 * Fill pregnancy reference ranges (Williams Obstetrics, Appendix I) into published lab reports
 * and publish them again (the patient gets "Hasil Lab Diperbarui").
 *
 * Only empty references (or earlier Williams auto-fills) are changed; staff-typed references stay.
 * The values themselves were already reviewed and published, so changed rows stay reviewed.
 *
 * Usage (from staff/backend):
 *   node scripts/apply-pregnancy-lab-references.js --actor <staff user id> --mr DRD1745 --mr DRD1747   (dry run)
 *   node scripts/apply-pregnancy-lab-references.js --actor <staff user id> --mr DRD1745 --apply
 */
const { canonicalCode } = require('../services/lab-report/domain');
const { pregnancyReferenceContext, loadExamPregnancy, applyPregnancyReferences } = require('../services/lab-report/pregnancy-reference');

const parse = value => typeof value === 'string' ? JSON.parse(value) : value;

function argValues(argv, name) {
    const values = [];
    argv.forEach((arg, i) => { if (arg === name && argv[i + 1]) values.push(argv[i + 1]); });
    return values;
}

async function run(db, service, { mrIds, actor, apply, log = console.log }) {
    if (!mrIds.length) throw new Error('Sebutkan minimal satu --mr DRDxxxx');
    if (!actor) throw new Error('Sebutkan --actor <id staff> (dicatat di revisi laporan)');
    const results = [];
    for (const mrId of mrIds) {
        const [rows] = await db.query("SELECT id, patient_id, mr_id, version, published_version, report_data FROM lab_reports WHERE mr_id = ? AND status = 'published'", [mrId]);
        if (rows.length !== 1) { log(`${mrId}: dilewati (${rows.length} laporan terbit)`); results.push({ mrId, skipped: true }); continue; }
        const row = rows[0];
        if (Number(row.published_version) !== Number(row.version)) { log(`${mrId}: dilewati (ada draf belum terbit)`); results.push({ mrId, skipped: true }); continue; }
        const data = parse(row.report_data);
        // Same code the save will store (normalizeReport), so aliases such as 'shypilis' match the reference table.
        data.parameters = data.parameters.map(p => ({ ...p, code: canonicalCode(p.code?.startsWith('custom_') ? p.name : p.code || p.name) }));
        const context = pregnancyReferenceContext(await loadExamPregnancy(db, { patientId: row.patient_id, mrId }), data.examined_at);
        if (!context) { log(`${mrId}: dilewati (tidak ada kehamilan pada tanggal pemeriksaan)`); results.push({ mrId, skipped: true }); continue; }
        const { parameters, changed, basis } = applyPregnancyReferences(data.parameters, context);
        const before = new Map(data.parameters.map(p => [p.code, p]));
        log(`${mrId} (lap. ${row.id}): trimester ${context.trimester}, ${context.ga_weeks}+${context.ga_days} mgg, ${changed} parameter`);
        parameters.forEach(p => {
            const old = before.get(p.code);
            if (old !== p) log(`   ${p.name}: ${p.raw_value} | rujukan "${old.reference}" -> "${p.reference}" | satuan "${old.unit}" -> "${p.unit}"`);
        });
        if (!changed) { results.push({ mrId, changed: 0 }); continue; }
        if (!apply) { results.push({ mrId, changed, dryRun: true }); continue; }
        const next = { ...data, reference_basis: basis, parameters: parameters.map(p => (before.get(p.code) !== p ? { ...p, reviewed: true } : p)) };
        const saved = await service.save({ id: row.id, patient_id: row.patient_id, mr_id: mrId, data: next, version: row.version, actor: { id: actor } });
        const published = await service.publish({ id: row.id, version: saved.version, actor: { id: actor } });
        log(`   terbit ulang v${published.published_version}${published.notification_warning ? ' (notifikasi gagal)' : ''}`);
        results.push({ mrId, changed, version: published.published_version });
    }
    return results;
}

module.exports = { run };

if (require.main === module) {
    require('dotenv').config({ quiet: true });
    const db = require('../db');
    const { LabReportService } = require('../services/lab-report/service');
    const argv = process.argv.slice(2);
    run(db, new LabReportService({ pool: db }), { mrIds: argValues(argv, '--mr'), actor: argValues(argv, '--actor')[0], apply: argv.includes('--apply') })
        .catch(error => { console.error(error.message); process.exitCode = 1; })
        .finally(() => db.end());
}
