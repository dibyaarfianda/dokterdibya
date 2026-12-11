'use strict';

// Pregnancy reference ranges per trimester, from Williams Obstetrics, Appendix I
// "Serum and Blood Constituents" (Abbassi-Ghanavati & Greer). Values are written in the
// scale staff type results in the lab editor (see PANELS in lab-report-form.js):
// leukocytes and platelets per microliter, not x10^3.
// Not in the Williams table, so never filled: MCHC, GDA, blood group, rhesus, serology.
const { datingOf, dayNumber } = require('../CurrentPregnancy');

const SOURCE = 'Williams Obstetrics, Appendix I';
const PREGNANCY_REFERENCES = Object.freeze({
    hb: { unit: 'g/dL', ranges: ['11.6-13.9', '9.7-14.8', '9.5-15.0'] },
    hct: { unit: '%', ranges: ['31.0-41.0', '30.0-39.0', '28.0-40.0'] },
    rbc: { unit: '10^6/uL', ranges: ['3.42-4.55', '2.81-4.49', '2.71-4.43'] },
    wbc: { unit: '/uL', ranges: ['5700-13600', '5600-14800', '5900-16900'] },
    platelets: { unit: '/uL', ranges: ['174000-391000', '155000-409000', '146000-429000'] },
    mcv: { unit: 'fL', ranges: ['81-96', '82-97', '81-99'] },
    mch: { unit: 'pg', ranges: ['30-32', '30-33', '29-32'] },
    ast: { unit: 'U/L', ranges: ['3-23', '3-33', '4-32'] },
    alt: { unit: 'U/L', ranges: ['3-30', '2-33', '2-25'] },
    bun: { unit: 'mg/dL', ranges: ['7-12', '3-13', '3-11'] },
    creatinine: { unit: 'mg/dL', ranges: ['0.4-0.7', '0.4-0.8', '0.4-0.9'] }
});
const MAX_GA_DAYS = 45 * 7;

/** Days since HPHT -> 1, 2 or 3 (T1 < 14+0 wk, T2 14+0..27+6, T3 >= 28+0); null outside 0..45 weeks. */
function trimesterFor(gaDays) {
    if (!Number.isInteger(gaDays) || gaDays < 0 || gaDays > MAX_GA_DAYS) return null;
    return gaDays < 98 ? 1 : gaDays < 196 ? 2 : 3;
}

/** pregnancies row + exam 'YYYY-MM-DDTHH:mm' (WIB) -> context for the editor, or null. */
function pregnancyReferenceContext(pregnancy, examinedAt) {
    const dating = datingOf(pregnancy);
    const examDay = /^\d{4}-\d{2}-\d{2}/.test(String(examinedAt || '')) ? String(examinedAt).slice(0, 10) : null;
    if (!dating || !examDay) return null;
    const gaDays = dayNumber(examDay) - dayNumber(dating.hpht);
    const trimester = trimesterFor(gaDays);
    if (!trimester) return null;
    const references = {};
    Object.entries(PREGNANCY_REFERENCES).forEach(([code, entry]) => { references[code] = { unit: entry.unit, reference: entry.ranges[trimester - 1] }; });
    return {
        trimester, ga_weeks: Math.floor(gaDays / 7), ga_days: gaDays % 7,
        basis: `Wanita hamil trimester ${trimester} (usia kehamilan ${Math.floor(gaDays / 7)}+${gaDays % 7} minggu) - ${SOURCE}`,
        references,
        known: Object.fromEntries(Object.entries(PREGNANCY_REFERENCES).map(([code, entry]) => [code, entry.ranges.slice()]))
    };
}

/** The pregnancy a lab exam belongs to: the visit's linked pregnancy, else the patient's ongoing one. */
async function loadExamPregnancy(db, { patientId, mrId }) {
    const [visits] = await db.query(
        `SELECT p.id, p.hpht, p.hpl FROM sunday_clinic_records v JOIN pregnancies p ON p.id = v.pregnancy_id AND p.patient_id = v.patient_id
          WHERE v.mr_id = ? AND v.patient_id = ? LIMIT 1`, [mrId, patientId]);
    if (visits[0]) return visits[0];
    const [rows] = await db.query(
        `SELECT id, hpht, hpl FROM pregnancies WHERE patient_id = ? AND status = 'ongoing' ORDER BY sequence DESC, id DESC LIMIT 1`, [patientId]);
    return rows[0] || null;
}

/**
 * Fill pregnancy references into parameters. A reference is replaced only when it is empty or is one of
 * the Williams values for that code (an earlier auto-fill); a staff-typed reference is kept. Unit is filled
 * only when empty. Returns { parameters, changed }.
 */
function applyPregnancyReferences(parameters, context) {
    if (!context) return { parameters, changed: 0 };
    let changed = 0;
    const next = parameters.map(p => {
        const entry = context.references[p.code];
        if (!entry) return p;
        const current = String(p.reference || '').trim();
        const replaceable = !current || (context.known[p.code] || []).includes(current);
        const reference = replaceable ? entry.reference : current;
        const unit = String(p.unit || '').trim() ? p.unit : entry.unit;
        if (reference === current && unit === p.unit) return p;
        changed++;
        return { ...p, reference, unit, reviewed: false };
    });
    return { parameters: next, changed };
}

module.exports = { PREGNANCY_REFERENCES, SOURCE, trimesterFor, pregnancyReferenceContext, loadExamPregnancy, applyPregnancyReferences };
