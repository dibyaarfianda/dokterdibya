'use strict';

/*
 * When a visit really took place, for the title of the resume medis and the date on the POP-Q report.
 * `sunday_clinic_records.created_at` is not enough: staff open some visits days before the appointment, and
 * hospital visits are often typed in later. Never the time of saving.
 */
const SECTIONS = ['anamnesa', 'physical_exam', 'pemeriksaan_obstetri', 'pemeriksaan_ginekologi', 'usg', 'diagnosis', 'planning'];
const DATE_TIME = /^20\d{2}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d/;
const localDay = date => new Date(date.getTime() + 7 * 3600000).toISOString().slice(0, 10); // WIB
const day = value => String(value || '').slice(0, 10);

const minutes = value => Date.UTC(value.slice(0, 4), value.slice(5, 7) - 1, value.slice(8, 10), value.slice(11, 13), value.slice(14, 16)) / 60000;
const days = (from, to) => (minutes(`${to}T00:00`) - minutes(`${from}T00:00`)) / 1440;

/**
 * created: 'YYYY-MM-DDTHH:MM:SS', appointmentDate / savedOn: 'YYYY-MM-DD' or null, times: {record_type: record_datetime}.
 * Returns {date: 'YYYY-MM-DD', time: 'HH:MM', or '' when only the time of typing is known}.
 */
function pickVisitTime({ created, appointmentDate = null, location, source = null, times = {}, savedOn = null }) {
    const known = SECTIONS.map(type => times[type]).filter(value => DATE_TIME.test(value || '')).map(value => value.slice(0, 16));
    const opened = created.slice(0, 16), openedDay = day(created);
    const at = value => ({ date: day(value), time: value.slice(11, 16) });
    const on = date => known.find(value => day(value) === date);

    if (location !== 'klinik_private') {
        // Medify imports stamp every section with the import time in UTC, so 7 hours before the visit row.
        const slack = String(source || '').startsWith('medify_') ? 8 * 60 : 0;
        const examined = known.find(value => minutes(value) < minutes(opened) - slack);
        // A time before the visit was opened was entered by hand; a later one is the time of typing it in.
        if (examined) return at(examined);
        if (created.endsWith('T00:00:00')) return { date: openedDay, time: (on(openedDay) || '').slice(11, 16) };
        // Imported visit times have no seconds; 12:00:00 is the importer's stand-in for an unknown time.
        return { date: openedDay, time: created.endsWith(':00') && !created.endsWith('T12:00:00') ? opened.slice(11) : '' };
    }

    let date = openedDay;
    if (appointmentDate && appointmentDate !== date) {
        if (on(appointmentDate) || (!on(date) && savedOn && appointmentDate <= savedOn)) date = appointmentDate;
    } else if (!appointmentDate && known.length && !on(date)) {
        // Opened in advance without an appointment: the examination within the week. Later dates are late write-ups.
        const gap = days(date, day(known[0]));
        if (gap > 0 && gap <= 7) date = day(known[0]);
    }
    const time = (on(date) || (openedDay === date ? opened : '')).slice(11, 16);
    // Nobody is examined in the clinic at night: such a time is the time of writing.
    return { date, time: time >= '07:00' && time < '22:00' ? time : '' };
}

/** The visit time of one visit, or null when the visit does not exist. `connection` may be a pool or a transaction. */
async function visitTimeOf(connection, mrId) {
    const [visits] = await connection.query(
        `SELECT r.visit_location, r.import_source, DATE_FORMAT(r.created_at, '%Y-%m-%dT%H:%i:%s') AS created,
                DATE_FORMAT(a.appointment_date, '%Y-%m-%d') AS appointment_date,
                DATE_FORMAT(COALESCE(r.finalized_at, NOW()), '%Y-%m-%d') AS saved_on
         FROM sunday_clinic_records r LEFT JOIN sunday_appointments a ON a.id = r.appointment_id
         WHERE r.mr_id = ?`, [mrId]);
    if (visits.length !== 1) return null;
    const [rows] = await connection.query(
        `SELECT record_type, JSON_UNQUOTE(JSON_EXTRACT(record_data, '$.record_datetime')) AS record_datetime
         FROM medical_records WHERE mr_id = ? AND record_type IN (?)`, [mrId, SECTIONS]);
    const visit = visits[0];
    return pickVisitTime({ created: visit.created, appointmentDate: visit.appointment_date, location: visit.visit_location,
        source: visit.import_source,         savedOn: visit.saved_on, times: Object.fromEntries(rows.map(row => [row.record_type, row.record_datetime])) });
}

/** 'Resume Medis - Nama - 27/12/2026 17.37' */
function resumeTitle(patientName, visit) {
    const when = [visit.date.split('-').reverse().join('/'), visit.time.replace(':', '.')].filter(Boolean).join(' ');
    return `Resume Medis - ${patientName || 'Pasien'} - ${when}`;
}

/** Title of the resume of a visit; without a known visit the day of saving. */
async function resumeTitleOf(connection, mrId, patientName) {
    const visit = mrId ? await visitTimeOf(connection, mrId) : null;
    return resumeTitle(patientName, visit || { date: localDay(new Date()), time: '' });
}

module.exports = { pickVisitTime, visitTimeOf, resumeTitle, resumeTitleOf };
