'use strict';

/**
 * Ongoing-pregnancy dating from USG (user decision 2026-12-12).
 * Spec: docs/superpowers/specs/2026-12-12-pregnancy-dating-from-usg-design.md
 *
 * 1. Newest visit of this pregnancy (any location) with a valid trimester_1.edd.
 * 2. Else newest klinik_private visit whose current_trimester tab holds a valid edd (no other tab).
 * 3. Else null (anamnesa dating stays).
 * Dates are 'YYYY-MM-DD'; day maths in UTC day numbers, never toISOString on local dates.
 */

const { toDateString } = require('./PregnancyEnd');

const DAY_MS = 24 * 60 * 60 * 1000;
const FULL_TERM_DAYS = 280;
const MAX_GA_DAYS = 315;
const SCOPE_TOLERANCE_DAYS = 14;
const KLINIK_PRIVATE = 'klinik_private';
const TAB_OF = { first: 'trimester_1', second: 'trimester_2', screening: 'screening', third: 'trimester_3' };

function dayNumber(str) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(str || ''));
    if (!m) return null;
    const day = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const d = new Date(day);
    if (d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) return null;
    return Math.round(day / DAY_MS);
}

function fromDayNumber(n) {
    const d = new Date(n * DAY_MS);
    const pad = v => String(v).padStart(2, '0');
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function parseData(value) {
    if (!value) return null;
    if (typeof value === 'object') return value;
    try { return JSON.parse(value); } catch (_) { return null; }
}

/** A tab's edd -> { hpht, hpl } when it is a real date and the visit lies 0–315 days after its HPHT; else null. */
function validDating(edd, visitDate) {
    const hplDay = dayNumber(typeof edd === 'string' ? edd.trim() : null);
    const visitDay = dayNumber(visitDate);
    if (hplDay === null || visitDay === null) return null;
    const hphtDay = hplDay - FULL_TERM_DAYS;
    const ga = visitDay - hphtDay;
    if (ga < 0 || ga > MAX_GA_DAYS) return null;
    return { hpht: fromDayNumber(hphtDay), hpl: fromDayNumber(hplDay) };
}

function tabEdd(usg, tabKey) {
    const tab = usg && typeof usg === 'object' ? usg[tabKey] : null;
    return tab && typeof tab === 'object' ? tab.edd : null;
}

/**
 * visits: newest first [{ mr_id, visit_location, visit_date: 'YYYY-MM-DD', usg: record_data|null }]
 * -> { hpht, hpl, source: 'trimester_1'|'current_trimester', trimester, mr_id, visit_date } or null.
 */
function pickUsgDating(visits) {
    const list = Array.isArray(visits) ? visits : [];
    for (const v of list) {
        const dating = validDating(tabEdd(v.usg, 'trimester_1'), v.visit_date);
        if (dating) return { ...dating, source: 'trimester_1', trimester: 'first', mr_id: v.mr_id, visit_date: v.visit_date };
    }
    for (const v of list) {
        if (v.visit_location !== KLINIK_PRIVATE || !v.usg) continue;
        const key = v.usg.current_trimester;
        if (!TAB_OF[key]) continue;
        const dating = validDating(tabEdd(v.usg, TAB_OF[key]), v.visit_date);
        if (dating) return { ...dating, source: 'current_trimester', trimester: key, mr_id: v.mr_id, visit_date: v.visit_date };
    }
    return null;
}

/** Visits of this pregnancy with their newest USG record, newest first. */
async function loadVisits(conn, patientId, pregnancy) {
    const hpht = toDateString(pregnancy.hpht);
    const from = hpht && dayNumber(hpht) !== null ? fromDayNumber(dayNumber(hpht) - SCOPE_TOLERANCE_DAYS) : null;
    const [visitRows] = await conn.query(
        `SELECT mr_id, visit_location, DATE_FORMAT(created_at, '%Y-%m-%d') AS visit_date
           FROM sunday_clinic_records
          WHERE patient_id = ?
            AND (pregnancy_id = ?
                 OR (pregnancy_id IS NULL AND mr_category = 'obstetri' AND ? IS NOT NULL AND DATE(created_at) >= ?))
          ORDER BY created_at DESC, id DESC`,
        [patientId, pregnancy.id, from, from]
    );
    const visits = visitRows || [];
    if (!visits.length) return [];
    const [usgRows] = await conn.query(
        `SELECT mr_id, record_data, version, id FROM medical_records
          WHERE patient_id = ? AND record_type = 'usg' AND mr_id IN (?)`,
        [patientId, visits.map(v => v.mr_id)]
    );
    const newest = new Map();
    for (const r of usgRows || []) {
        const prev = newest.get(r.mr_id);
        const newer = !prev || (Number(r.version) || 0) > (Number(prev.version) || 0)
            || ((Number(r.version) || 0) === (Number(prev.version) || 0) && (Number(r.id) || 0) > (Number(prev.id) || 0));
        if (newer) newest.set(r.mr_id, r);
    }
    return visits.map(v => ({
        mr_id: v.mr_id,
        visit_location: v.visit_location,
        visit_date: v.visit_date,
        usg: newest.has(v.mr_id) ? parseData(newest.get(v.mr_id).record_data) : null
    }));
}

async function usgDatingFor(conn, patientId, pregnancy) {
    if (!pregnancy || !pregnancy.id) return null;
    return pickUsgDating(await loadVisits(conn, patientId, pregnancy));
}

module.exports = { pickUsgDating, validDating, usgDatingFor, loadVisits, dayNumber, FULL_TERM_DAYS };
