'use strict';

const { DELIVERY_METHODS, gaWeeksAt } = require('./PregnancyEpisodeRules');
const { datingOf } = require('./CurrentPregnancy');

const MIN_BIRTH_GA_WEEKS = 20;
const MAX_BIRTH_GA_WEEKS = 45;
const MISSING_FACTS = 'Isi tanggal dan cara lahir. Muat ulang halaman bila formulir tidak muncul.';
const PREGNANCY_CHANGED = 'Data kehamilan sudah berubah. Muat ulang halaman.';
const BIRTH_FIELDS = ['ended_on', 'delivery_method', 'delivery_indication', 'delivery_place', 'babies'];

function bad(message) {
    return { status: 400, body: { success: false, message } };
}

function validCalendarDay(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const [y, m, d] = value.split('-').map(Number);
    const date = new Date(Date.UTC(y, m - 1, d));
    return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/**
 * Checks that need no database. Returns an error result for the route, or null when the
 * facts are usable. Only the whitelisted birth fields are ever passed on.
 */
function checkBirthFacts(birth, today) {
    const b = birth && typeof birth === 'object' && !Array.isArray(birth) ? birth : {};
    const endedOn = typeof b.ended_on === 'string' ? b.ended_on.trim() : '';
    const method = typeof b.delivery_method === 'string' ? b.delivery_method.trim() : '';
    if (!endedOn || !method) return { error: bad(MISSING_FACTS) };
    if (!validCalendarDay(endedOn)) return { error: bad('Tanggal lahir tidak valid.') };
    if (!DELIVERY_METHODS.includes(method)) return { error: bad('Cara lahir tidak valid.') };
    if (today && endedOn > today) return { error: bad('Tanggal lahir tidak boleh di masa depan.') };
    const facts = {};
    for (const key of BIRTH_FIELDS) {
        if (b[key] !== undefined) facts[key] = b[key];
    }
    facts.ended_on = endedOn;
    facts.delivery_method = method;
    return { facts };
}

/** birth.pregnancy_id (optional) is the pregnancy the screen showed; anything but that ongoing row is a mismatch. */
function isOtherPregnancy(birth, ongoing) {
    const id = birth.pregnancy_id;
    if (id === undefined) return false;
    if (!ongoing || !['number', 'string'].includes(typeof id)) return true;
    return String(id) !== String(ongoing.id);
}

/**
 * Mark a patient as delivered: creates the birth_congratulations row (or reuses the card already
 * linked to the ongoing pregnancy, e.g. a patient self-report) and ends the patient's ongoing
 * pregnancy (lahir_hidup) in one transaction, with the real birth date and delivery method.
 * birth = { ended_on, delivery_method, delivery_indication, delivery_place, babies, pregnancy_id }.
 * Returns { status, body } for the route to send; throws on unexpected errors (after rollback).
 */
async function markPatientDelivered({ db, episodes, patientId, actor, today, birth }) {
    const checked = checkBirthFacts(birth, today);
    if (checked.error) return checked.error;
    const facts = checked.facts;

    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();

        const [patientRows] = await conn.query('SELECT id, full_name FROM patients WHERE id = ?', [patientId]);
        if (patientRows.length === 0) {
            await conn.rollback();
            return { status: 404, body: { success: false, message: 'Pasien tidak ditemukan' } };
        }

        // Lock order: pregnancies first, then birth rows (same order as PregnancyEpisodeService).
        const [pregnancyRows] = await conn.query(
            'SELECT id, status, hpht, hpl FROM pregnancies WHERE patient_id = ? ORDER BY sequence ASC, id ASC FOR UPDATE',
            [patientId]
        );
        const ongoingRows = (pregnancyRows || []).filter(p => p.status === 'ongoing');
        const ongoing = ongoingRows.length ? ongoingRows[ongoingRows.length - 1] : null;

        // A screen loaded before the pregnancy was closed must not record a second birth.
        if (isOtherPregnancy(birth, ongoing)) {
            await conn.rollback();
            return { status: 409, body: { success: false, message: PREGNANCY_CHANGED } };
        }

        // The date must fit this pregnancy (20 to 45 weeks since HPHT). Without an ongoing row
        // (twins, a retry) there is nothing to measure against; the episode service decides.
        const dating = ongoing ? datingOf(ongoing) : null;
        if (dating) {
            const weeks = gaWeeksAt(dating.hpht, facts.ended_on);
            // weeks === null: the date is before the (derived) HPHT, which is also out of range.
            if (weeks === null || weeks < MIN_BIRTH_GA_WEEKS || weeks > MAX_BIRTH_GA_WEEKS) {
                await conn.rollback();
                return bad('Tanggal lahir tidak sesuai dengan usia kehamilan ini. Periksa kembali tanggalnya.');
            }
        }

        // A birth already reported by the patient (or typed in by staff) is linked to the ongoing
        // pregnancy: reuse that card instead of creating a second, empty one that re-asks the mother.
        let linkedBirths = [];
        if (ongoing) {
            const [rows] = await conn.query(
                `SELECT id, child_number FROM birth_congratulations
                  WHERE patient_id = ? AND pregnancy_id = ?
                  ORDER BY child_number ASC, id ASC
                  FOR UPDATE`,
                [patientId, ongoing.id]
            );
            linkedBirths = rows || [];
        }

        let childNumber;
        let birthId;
        if (linkedBirths.length > 0) {
            // Twins: the lowest child number is the link; the other cards already point to this pregnancy.
            childNumber = linkedBirths[0].child_number;
            birthId = linkedBirths[0].id;
        } else {
            // Determine child_number (support multiple children)
            const [existingBirths] = await conn.query(
                'SELECT MAX(child_number) as max_child FROM birth_congratulations WHERE patient_id = ?',
                [patientId]
            );
            childNumber = (existingBirths[0].max_child || 0) + 1;

            // Minimal birth_congratulations entry (patient fills the rest)
            const [insert] = await conn.query(
                `INSERT INTO birth_congratulations (patient_id, child_number, birth_date, is_published, patient_data_submitted, patient_dismissed, created_at)
                 VALUES (?, ?, ?, 0, 0, 0, NOW())`,
                [patientId, childNumber, facts.ended_on]
            );
            birthId = insert.insertId;
        }

        await episodes.endOngoing(
            patientId,
            { outcome: 'lahir_hidup', ...facts, linkTable: 'birth_congratulations', linkId: birthId },
            actor,
            conn
        );

        await conn.commit();
        return {
            status: 200,
            body: {
                success: true,
                child_number: childNumber,
                message: `Pasien ${patientRows[0].full_name} berhasil ditandai sudah melahirkan (anak ke-${childNumber})`
            }
        };
    } catch (error) {
        try { await conn.rollback(); } catch (e) { /* keep original error */ }
        throw error;
    } finally {
        conn.release();
    }
}

module.exports = { markPatientDelivered };
