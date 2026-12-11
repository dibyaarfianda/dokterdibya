'use strict';

/**
 * What the clinic already knows about a patient, in the canonical question keys of the pre-anamnesa
 * catalog (spec sections 6 and 8.2). Read-only: this module never writes anything.
 *
 * Sources, newest wins: the newest saved anamnesa (any category, converted back from the ERM field
 * formats), `patients.allergy` (allergies only, when the anamnesa has none), and the ongoing
 * `pregnancies` row (HPHT only). An old anamnesa HPHT is visit-specific and is never a known value.
 */

const { BASELINE } = require('../constants/preAnamnesaCatalog');
const { loadCurrentPregnancies, datingOf } = require('./CurrentPregnancy');
const { formatDateLocal } = require('../utils/date');

const ALLERGY_KEYS = ['alergi_obat', 'alergi_makanan', 'alergi_lingkungan'];
const ALLERGY_PREFIX = { obat: 'alergi_obat', makanan: 'alergi_makanan', lingkungan: 'alergi_lingkungan' };
const KB_BY_LABEL = {
    'tidak pernah': 'tidak_pernah', pil: 'pil', 'suntik 1 bulan': 'suntik_1bln', 'suntik 3 bulan': 'suntik_3bln',
    implant: 'implant', iud: 'iud', kondom: 'kondom', sterilisasi: 'steril'
};

function parseJson(value) {
    if (value && typeof value === 'object') return value;
    if (typeof value !== 'string' || !value) return {};
    try {
        const parsed = JSON.parse(value);
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (e) {
        return {};
    }
}

function intIn(raw, min, max) {
    if (raw === null || raw === undefined) return undefined;
    const m = /^\s*(\d{1,3})(?:\s*(?:tahun|hari|th|hr))?\s*$/i.exec(String(raw));
    if (!m) return undefined;
    const n = Number(m[1]);
    return n >= min && n <= max ? n : undefined;
}

function yesNo(raw) {
    if (raw === true) return 'ya';
    if (raw === false) return 'tidak';
    if (typeof raw !== 'string') return undefined;
    const t = raw.trim().toLowerCase();
    if (t === 'ya') return 'ya';
    if (t === 'tidak') return 'tidak';
    return undefined;
}

function text(raw) {
    if (typeof raw !== 'string') return undefined;
    const t = raw.trim();
    return t === '' || t === '-' ? undefined : t.slice(0, 500);
}

function oneOf(raw, allowed) {
    if (typeof raw !== 'string') return undefined;
    const t = raw.trim().toLowerCase();
    return allowed.includes(t) ? t : undefined;
}

function multiFromLabels(raw, question) {
    const t = text(raw);
    if (!t) return undefined;
    const byLabel = new Map((question.options || []).map(o => [o.label.toLowerCase(), o.value]));
    const parts = t.split(',').map(p => p.trim().toLowerCase()).filter(Boolean);
    if (!parts.length || !parts.every(p => byLabel.has(p))) return undefined;
    return [...new Set(parts.map(p => byLabel.get(p)))];
}

/** One baseline question: the value the saved anamnesa holds for it, or undefined (unknown). */
function reverse(q, source) {
    const erms = Object.values(q.erm || {});
    for (const target of erms) {
        const raw = source[target.key];
        if (raw === undefined || raw === null || raw === '') continue;
        let value;
        switch (q.key) {
        case 'usia_menarche': value = intIn(raw, 7, 20); break;
        case 'siklus_hari': value = intIn(raw, 10, 120); break;
        case 'durasi_haid': value = intIn(raw, 1, 30); break;
        case 'gravida': case 'para': case 'abortus': case 'anak_hidup': value = intIn(raw, 0, 20); break;
        case 'ektopik_ke': value = intIn(raw, 1, 20); break;
        case 'jumlah_haid': value = oneOf(raw, ['sedikit', 'normal', 'banyak']); break;
        case 'nyeri_haid': value = oneOf(raw, ['tidak_ada', 'ringan', 'berat']); break;
        case 'cara_persalinan': value = oneOf(raw, ['belum_pernah', 'normal', 'sesar', 'vakum']); break;
        case 'ektopik': {
            const t = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
            value = t === 'pernah' ? 'ya' : t === 'tidak pernah' ? 'tidak' : undefined;
            break;
        }
        case 'kb': {
            const t = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
            value = KB_BY_LABEL[t] || oneOf(raw, Object.values(KB_BY_LABEL));
            break;
        }
        case 'penyakit': case 'keluarga': value = multiFromLabels(raw, q); break;
        default:
            if (q.type === 'yesno') value = yesNo(raw);
            else if (q.type === 'text') value = ALLERGY_KEYS.includes(q.key) ? (typeof raw === 'string' && raw.trim() ? raw.trim().slice(0, 500) : undefined) : text(raw);
            else value = undefined;
        }
        if (value !== undefined) return value;
    }
    return undefined;
}

function allergiesFromIdentity(raw) {
    const out = {};
    if (typeof raw !== 'string') return out;
    raw.split('\n').forEach(line => {
        const m = /^\s*(obat|makanan|lingkungan)\s*:\s*(.+?)\s*$/i.exec(line);
        if (!m) return;
        const key = ALLERGY_PREFIX[m[1].toLowerCase()];
        if (m[2] && m[2] !== '-' && !out[key]) out[key] = m[2].slice(0, 500);
    });
    return out;
}

async function loadKnown(db, patientId, { excludeMrId } = {}) {
    const exclude = excludeMrId !== undefined && excludeMrId !== null && excludeMrId !== '';
    const [recordRows] = await db.query(
        `SELECT record_data, created_at FROM medical_records
          WHERE patient_id = ? AND record_type = 'anamnesa'${exclude ? ' AND (mr_id IS NULL OR mr_id <> ?)' : ''} ORDER BY created_at DESC LIMIT 1`,
        exclude ? [patientId, excludeMrId] : [patientId]
    );
    const record = recordRows && recordRows[0] ? recordRows[0] : null;
    const values = {};
    const origins = {};

    if (record) {
        const data = parseJson(record.record_data);
        const source = { ...data, ...(data.anamnesa && typeof data.anamnesa === 'object' ? data.anamnesa : {}) };
        const origin = `anamnesa ${formatDateLocal(record.created_at)}`;
        BASELINE.forEach(q => {
            if (q.key === 'hpht' || q.type === 'pregnancy_list') return;
            const v = reverse(q, source);
            if (v !== undefined) { values[q.key] = v; origins[q.key] = origin; }
        });
    }

    if (ALLERGY_KEYS.some(k => values[k] === undefined)) {
        const [patientRows] = await db.query('SELECT allergy FROM patients WHERE id = ? LIMIT 1', [patientId]);
        const fromIdentity = allergiesFromIdentity(patientRows && patientRows[0] ? patientRows[0].allergy : null);
        ALLERGY_KEYS.forEach(k => {
            if (values[k] === undefined && fromIdentity[k]) { values[k] = fromIdentity[k]; origins[k] = 'formulir identitas'; }
        });
    }

    const [countRows] = await db.query('SELECT COUNT(*) AS total FROM pregnancies WHERE patient_id = ?', [patientId]);
    const hasPregnancyRows = Number(countRows && countRows[0] ? countRows[0].total : 0) > 0;
    const current = (await loadCurrentPregnancies(db, [patientId])).get(String(patientId));
    const dating = current && current.ongoing ? datingOf(current.ongoing) : null;
    const ongoingHpht = dating ? dating.hpht : null;

    return {
        values,
        origins,
        is_returning: Boolean(record),
        has_pregnancy_rows: hasPregnancyRows,
        ongoing_hpht: ongoingHpht
    };
}

module.exports = { loadKnown };
