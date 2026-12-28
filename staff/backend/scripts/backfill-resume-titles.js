#!/usr/bin/env node
// Gives existing resume documents the visit date and time in their title (services/sunday-clinic/visitTime.js).
//   node scripts/backfill-resume-titles.js            dry run
//   node scripts/backfill-resume-titles.js --apply    writes, in one transaction
// Only the date at the end of the title changes; the name in it, updated_at, published_at and views stay. A visit
// whose USG is dated after the visit is skipped: it was probably used twice, so its date needs a person.
require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const db = require('../db');
const { visitTimeOf, resumeTitle } = require('../services/sunday-clinic/visitTime');

const TITLE = /^(Resume Medis - .+) - (\d{1,2}[/-]\d{1,2}[/-]\d{4})( \d{2}\.\d{2})?$/;
const iso = text => text.split(/[/-]/).reverse().map(part => part.padStart(2, '0')).join('-');

async function main() {
    const apply = process.argv.includes('--apply');
    const [docs] = await db.query(
        `SELECT d.id, d.mr_id, d.title, d.file_name, LEFT(JSON_UNQUOTE(JSON_EXTRACT(u.record_data, '$.record_datetime')), 10) AS usg_day
         FROM patient_documents d LEFT JOIN medical_records u ON u.mr_id = d.mr_id AND u.record_type = 'usg'
         WHERE d.document_type = 'resume_medis' ORDER BY d.id`);
    const plan = [], held = [], unknown = [], dateOnly = [];
    let dates = 0;
    for (let i = 0; i < docs.length; i += 20) {
        await Promise.all(docs.slice(i, i + 20).map(async doc => {
            const parts = TITLE.exec(doc.title);
            const visit = parts && await visitTimeOf(db, doc.mr_id);
            if (!visit) { unknown.push(doc.mr_id); return; }
            const [[place]] = await db.query('SELECT visit_location FROM sunday_clinic_records WHERE mr_id = ?', [doc.mr_id]);
            if (place.visit_location === 'klinik_private' && /^20\d\d-/.test(doc.usg_day || '') && doc.usg_day > visit.date) { held.push(doc.mr_id); return; }
            const title = parts[1] + resumeTitle('', visit).slice('Resume Medis - Pasien'.length);
            if (!visit.time) dateOnly.push(doc.mr_id);
            if (title === doc.title) return;
            if (iso(parts[2]) !== visit.date) dates += 1;
            plan.push({ ...doc, next: title });
        }));
    }
    console.log(JSON.stringify({ documents: docs.length, change: plan.length, wrongDate: dates, dateOnly: dateOnly.length, held, unknown }));
    if (!apply || !plan.length) return;
    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();
        for (const doc of plan) {
            const [result] = await connection.query(
                `UPDATE patient_documents SET file_name = IF(file_name = title, ?, file_name), title = ?, updated_at = updated_at
                 WHERE id = ? AND title = ?`, [doc.next, doc.next, doc.id, doc.title]);
            if (result.affectedRows !== 1) throw new Error(`Document ${doc.id} changed meanwhile`);
        }
        await connection.commit();
        console.log(`${plan.length} titles written`);
    } catch (error) { await connection.rollback(); throw error; } finally { connection.release(); }
}
main().then(() => process.exit(0), error => { console.error(error.message); process.exit(1); });
