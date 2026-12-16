/**
 * Patient summary for the staff Tanya Dokter thread: age, last visit (DRD),
 * last diagnosis, therapy and planning. Read-only.
 */

const VISIT_LIMIT = 20;

function wibDateText(value) {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) return value.trim();
    const date = value instanceof Date ? value : new Date(String(value).replace(' ', 'T'));
    if (Number.isNaN(date.getTime())) return null;
    // Server and MySQL run in WIB; format with local components (never toISOString).
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function ageFrom(birthDate, today) {
    const birth = wibDateText(birthDate);
    const now = wibDateText(today);
    if (!birth || !now || birth > now) return null;
    const [by, bm, bd] = birth.split('-').map(Number);
    const [cy, cm, cd] = now.split('-').map(Number);
    return cy - by - (cm < bm || (cm === bm && cd < bd) ? 1 : 0);
}

function parseData(raw) {
    if (!raw) return {};
    if (typeof raw === 'object') return raw;
    try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_) {
        return {};
    }
}

function textValue(value) {
    if (typeof value === 'string') {
        const text = value.trim();
        return text === '-' ? '' : text;
    }
    if (Array.isArray(value)) return value.filter(item => typeof item === 'string' && item.trim()).join('\n').trim();
    return '';
}

function diagnosisText(data) {
    const main = textValue(data.diagnosis_utama) || textValue(data.diagnosis);
    const secondary = textValue(data.diagnosis_sekunder);
    if (main && secondary) return `${main}\nSekunder: ${secondary}`;
    return main || secondary;
}

function planningText(data) {
    return {
        terapi: textValue(Object.prototype.hasOwnProperty.call(data, 'terapi') ? data.terapi : data.obat),
        rencana: textValue(Object.prototype.hasOwnProperty.call(data, 'rencana') ? data.rencana : data.instruksi)
    };
}

/**
 * visits: newest first, [{mr_id, visit_date, visit_location, mr_category}]
 * records: [{mr_id, record_type, record_data}] newest first within a visit.
 */
function buildSummary({ birthDate, age, visits = [], records = [], today = new Date() }) {
    const byMr = new Map();
    for (const row of records) {
        if (!byMr.has(row.mr_id)) byMr.set(row.mr_id, {});
        const sections = byMr.get(row.mr_id);
        if (!sections[row.record_type]) sections[row.record_type] = parseData(row.record_data);
    }

    const ref = visit => ({
        mr_id: visit.mr_id,
        date: wibDateText(visit.visit_date),
        visit_location: visit.visit_location || null
    });

    let diagnosis = null;
    let therapy = null;
    let planning = null;
    for (const visit of visits) {
        const sections = byMr.get(visit.mr_id) || {};
        const complete = sections.complete || {};
        if (!diagnosis) {
            const text = diagnosisText(sections.diagnosis || parseData(complete.diagnosis));
            if (text) diagnosis = { text, ...ref(visit) };
        }
        const plan = planningText(sections.planning || parseData(complete.planning));
        if (!therapy && plan.terapi) therapy = { text: plan.terapi, ...ref(visit) };
        if (!planning && plan.rencana) planning = { text: plan.rencana, ...ref(visit) };
        if (diagnosis && therapy && planning) break;
    }

    const computedAge = ageFrom(birthDate, today);
    const storedAge = Number.isInteger(Number(age)) && Number(age) > 0 ? Number(age) : null;
    return {
        age: computedAge ?? storedAge,
        birth_date: wibDateText(birthDate),
        visit_count: visits.length,
        last_visit: visits[0] ? { ...ref(visits[0]), category: visits[0].mr_category || null } : null,
        last_diagnosis: diagnosis,
        last_therapy: therapy,
        last_planning: planning
    };
}

async function loadTanyaPatientSummary(db, patient) {
    const [visits] = await db.query(
        `SELECT mr_id, mr_category, visit_location, created_at AS visit_date
           FROM sunday_clinic_records
          WHERE patient_id = ?
          ORDER BY created_at DESC
          LIMIT ${VISIT_LIMIT}`,
        [patient.id]
    );
    const mrIds = (visits || []).map(visit => visit.mr_id).filter(Boolean);
    let records = [];
    if (mrIds.length) {
        // mr_id is not unique per patient: always filter by patient_id too.
        const [rows] = await db.query(
            `SELECT mr_id, record_type, record_data
               FROM medical_records
              WHERE patient_id = ? AND mr_id IN (?)
                AND record_type IN ('diagnosis', 'planning', 'complete')
              ORDER BY created_at DESC, id DESC`,
            [patient.id, mrIds]
        );
        records = rows || [];
    }
    const [countRows] = await db.query(
        'SELECT COUNT(*) AS total FROM sunday_clinic_records WHERE patient_id = ?',
        [patient.id]
    );
    const summary = buildSummary({ birthDate: patient.birth_date, age: patient.age, visits: visits || [], records });
    summary.visit_count = Number(countRows?.[0]?.total) || summary.visit_count;
    return summary;
}

module.exports = { buildSummary, loadTanyaPatientSummary, ageFrom };
