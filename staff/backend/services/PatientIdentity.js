'use strict';

/**
 * NIK of a patient: entered by the patient (registration, Profil, before a Klinik Privat booking) or by
 * staff, and the staff check against the KTP or Kartu Keluarga. Table patient_identities.
 *
 * The full NIK leaves this service only through reveal(), which the staff route writes to the activity log.
 * Nothing here logs a NIK or sends one to another service.
 *
 * Gates: PATIENT_NIK_LIVE=true, PATIENT_NIK_PATIENTS (ids, empty = everyone), PATIENT_NIK_BOOKING_LIVE=true.
 *
 * Check against BPJS (only with the patient's consent): the program on the Melinda computer takes the queue with
 * claimBpjs() and answers with saveBpjsResult(). Gates: PATIENT_NIK_BPJS_LIVE=true, PATIENT_NIK_BPJS_SECRET
 * (32 characters or more), PATIENT_NIK_BPJS_PATIENTS (ids, empty = everyone).
 */

const crypto = require('crypto');
const {
    ADULT_AGE, NO_NIK_REASONS, maskNik, ageOn, birthDateMatches, validateIdentity
} = require('../../../public/scripts/nik-rules.js');
const { todayWib } = require('./ClinicStartTime');

const MAX_CHANGES_PER_DAY = 3;
const CHECK_METHODS = ['ktp', 'kk'];
const NIK_REQUIRED = 'NIK_REQUIRED';
const OLDEST_BIRTH_DATE = '1900-01-01';
const BPJS_BATCH = 5;
const BPJS_MAX_ATTEMPTS = 10;
const BPJS_RETRY_MINUTES = [15, 60, 240, 1440];
const BPJS_RESULTS = ['match', 'mismatch', 'not_found'];
// The attempts and the next try stay: ticking off and on may not ask BPJS again and again.
const BPJS_EMPTY = `bpjs_claim = NULL, bpjs_name = NULL, bpjs_birth_date = NULL,
                 bpjs_result = NULL, bpjs_checked_at = NULL`;
const YMD = /^\d{4}-\d{2}-\d{2}$/;

const PATIENT_SQL = `SELECT id, full_name, DATE_FORMAT(birth_date, '%Y-%m-%d') AS birth_date
    FROM patients WHERE id = ?`;
const IDENTITY_SQL = `SELECT patient_id, nik, owner, no_nik_reason, entered_by_staff,
        DATE_FORMAT(change_day, '%Y-%m-%d') AS change_day, change_count,
        staff_checked_by, staff_checked_at, staff_check_method, checked_name,
        DATE_FORMAT(checked_birth_date, '%Y-%m-%d') AS checked_birth_date,
        bpjs_consent_at, bpjs_attempts, bpjs_next_at, bpjs_name, DATE_FORMAT(bpjs_birth_date, '%Y-%m-%d') AS bpjs_birth_date, bpjs_result, bpjs_checked_at
    FROM patient_identities WHERE patient_id = ?`;

/** The queue: consented, her own NIK, no valid staff check, and never compared or compared with older data. */
const BPJS_QUEUE_SQL = `SELECT pi.patient_id, pi.nik, p.full_name, DATE_FORMAT(p.birth_date, '%Y-%m-%d') AS birth_date, pi.bpjs_attempts,
        pi.staff_checked_at, pi.checked_name, DATE_FORMAT(pi.checked_birth_date, '%Y-%m-%d') AS checked_birth_date
    FROM patient_identities pi JOIN patients p ON p.id = pi.patient_id
    WHERE pi.bpjs_consent_at IS NOT NULL AND pi.owner = 'self' AND pi.nik IS NOT NULL AND p.birth_date IS NOT NULL
      AND (pi.staff_checked_at IS NULL OR NOT (pi.checked_name <=> p.full_name) OR NOT (pi.checked_birth_date <=> p.birth_date))
      AND pi.bpjs_next_at <= ? AND pi.bpjs_attempts < ${BPJS_MAX_ATTEMPTS}
      AND (pi.bpjs_result IS NULL OR NOT (pi.bpjs_name <=> p.full_name) OR NOT (pi.bpjs_birth_date <=> p.birth_date))
    ORDER BY pi.bpjs_next_at LIMIT 50`;

/** The shared secret while the check is on, else null. */
function bpjsSecret(env = process.env) {
    const secret = String(env.PATIENT_NIK_BPJS_SECRET || '');
    return String(env.PATIENT_NIK_BPJS_LIVE || '').toLowerCase() === 'true' && secret.length >= 32 ? secret : null;
}

class PatientIdentityError extends Error {
    constructor(message, { status = 400, code = 'INVALID_IDENTITY', field = null } = {}) {
        super(message);
        this.name = 'PatientIdentityError';
        this.status = status;
        this.code = code;
        this.field = field;
    }
}

/** For the patient list: everything the status needs, without the NIK itself. */
const STATUS_SQL = `SELECT p.id, p.full_name, DATE_FORMAT(p.birth_date, '%Y-%m-%d') AS birth_date,
        pi.owner, pi.staff_checked_at, pi.checked_name,
        DATE_FORMAT(pi.checked_birth_date, '%Y-%m-%d') AS checked_birth_date,
        pi.bpjs_name, DATE_FORMAT(pi.bpjs_birth_date, '%Y-%m-%d') AS bpjs_birth_date, pi.bpjs_result
    FROM patients p LEFT JOIN patient_identities pi ON pi.patient_id = p.id
    WHERE p.id IN (?)`;

const nameKey = value => String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();

function realBirthDate(value) {
    return typeof value === 'string' && YMD.test(value) && value >= OLDEST_BIRTH_DATE ? value : null;
}

/** A calendar date that exists, not in the future. */
function acceptedBirthDate(value, today) {
    const text = realBirthDate(value);
    if (!text || text > today) return null;
    const [y, m, d] = text.split('-').map(Number);
    const date = new Date(Date.UTC(y, m - 1, d));
    return date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? text : null;
}

function createPatientIdentity({ db, env = process.env, clock = () => new Date(), reviewAccounts = null, onPatientChanged = () => {} }) {
    const today = () => todayWib(clock());
    const ids = value => String(value || '').split(',').map(id => id.trim()).filter(Boolean);
    const listed = () => ids(env.PATIENT_NIK_PATIENTS);

    function isOpenFor(patientId) {
        if (String(env.PATIENT_NIK_LIVE || '').toLowerCase() !== 'true') return false;
        const pilot = listed();
        return pilot.length === 0 || pilot.includes(String(patientId));
    }

    function isBpjsOpenFor(patientId) {
        if (!bpjsSecret(env) || !isOpenFor(patientId)) return false;
        const pilot = ids(env.PATIENT_NIK_BPJS_PATIENTS);
        return pilot.length === 0 || pilot.includes(String(patientId));
    }

    /** Review (test) accounts are never forced, unless they are named in the pilot list. */
    async function isRequiredFor(patientId) {
        if (!isOpenFor(patientId)) return false;
        if (listed().includes(String(patientId))) return true;
        const accounts = reviewAccounts || require('./PatientReviewAccountService').getPatientReviewAccountService();
        return !(await accounts.findReviewRow(patientId));
    }

    const bookingLive = () => String(env.PATIENT_NIK_BOOKING_LIVE || '').toLowerCase() === 'true';

    async function load(patientId, conn = db, lock = false) {
        // The patients row is locked first: it also serializes the first insert of the identity row.
        const [patients] = await conn.query(PATIENT_SQL + (lock ? ' FOR UPDATE' : ''), [patientId]);
        if (!patients.length) throw new PatientIdentityError('Pasien tidak ditemukan.', { status: 404, code: 'NOT_FOUND' });
        const [rows] = await conn.query(IDENTITY_SQL + (lock ? ' FOR UPDATE' : ''), [patientId]);
        const patient = { ...patients[0], birth_date: realBirthDate(patients[0].birth_date) };
        return { patient, row: rows[0] || null };
    }

    function isComplete({ patient, row }) {
        if (!row || !patient.birth_date) return false;
        return validateIdentity(row, { birthDate: patient.birth_date, today: today() }).valid;
    }

    async function getForPatient(patientId) {
        if (!isOpenFor(patientId)) return { enabled: false };
        const state = await load(patientId);
        const { patient, row } = state;
        return {
            enabled: true,
            complete: isComplete(state),
            booking_required: bookingLive() && await isRequiredFor(patientId),
            birth_date: patient.birth_date,
            owner: row ? row.owner : null,
            nik_masked: row ? maskNik(row.nik) : null,
            no_nik_reason: row ? row.no_nik_reason : null,
            bpjs_check: isBpjsOpenFor(patientId),
            bpjs_consent: !!(row && row.bpjs_consent_at)
        };
    }

    async function bookingBlocked(patientId) {
        if (!bookingLive() || !await isRequiredFor(patientId)) return false;
        return !isComplete(await load(patientId));
    }

    function checked(body, birthDate) {
        const result = validateIdentity(body, { birthDate, today: today() });
        if (!result.valid) {
            throw new PatientIdentityError(result.message, { code: NIK_REQUIRED, field: result.field });
        }
        return result.value;
    }

    async function write(conn, patientId, row, value, { staffName = null, limited = false } = {}) {
        const same = row && row.owner === value.owner
            && (row.nik || null) === value.nik && (row.no_nik_reason || null) === value.no_nik_reason;
        if (same) return false;
        if (!row) {
            await conn.query(
                `INSERT INTO patient_identities (patient_id, nik, owner, no_nik_reason, entered_by_staff)
                 VALUES (?, ?, ?, ?, ?)`,
                [patientId, value.nik, value.owner, value.no_nik_reason, staffName]
            );
            return true;
        }
        const day = today();
        const used = row.change_day === day ? Number(row.change_count || 0) : 0;
        if (limited && used >= MAX_CHANGES_PER_DAY) {
            throw new PatientIdentityError('NIK sudah diubah 3 kali hari ini. Silakan coba lagi besok.', { status: 429, code: 'TOO_MANY_CHANGES' });
        }
        // A changed NIK is a new, unchecked one, and the consent was given for the old one.
        await conn.query(
            `UPDATE patient_identities
             SET nik = ?, owner = ?, no_nik_reason = ?, entered_by_staff = ?, change_day = ?, change_count = ?,
                 staff_checked_by = NULL, staff_checked_at = NULL, staff_check_method = NULL,
                 checked_name = NULL, checked_birth_date = NULL,
                 bpjs_consent_at = NULL, bpjs_next_at = NULL, bpjs_attempts = 0, ${BPJS_EMPTY}
             WHERE patient_id = ?`,
            [value.nik, value.owner, value.no_nik_reason, staffName, limited ? day : row.change_day,
                limited ? used + 1 : Number(row.change_count || 0), patientId]
        );
        return true;
    }

    /** `wanted` true puts the NIK in the queue, false withdraws it with its result, anything else keeps what is there. */
    async function setConsent(conn, patientId, owner, had, wanted, nextAt) {
        if (wanted === true && !had && owner === 'self' && isBpjsOpenFor(patientId)) {
            const now = clock();
            await conn.query(
                `UPDATE patient_identities SET bpjs_consent_at = ?, bpjs_next_at = ?, ${BPJS_EMPTY} WHERE patient_id = ?`,
                [now, nextAt && new Date(nextAt) > now ? nextAt : now, patientId]
            );
        } else if (wanted === false && had) {
            await conn.query(
                `UPDATE patient_identities SET bpjs_consent_at = NULL, ${BPJS_EMPTY} WHERE patient_id = ?`,
                [patientId]
            );
        }
    }

    async function writeByPatient(conn, patientId, row, value, wanted) {
        const changed = await write(conn, patientId, row, value, { limited: true });
        await setConsent(conn, patientId, value.owner, !changed && !!row.bpjs_consent_at, wanted, changed ? null : row.bpjs_next_at);
    }

    async function inTransaction(work) {
        const conn = await db.getConnection();
        try {
            await conn.beginTransaction();
            const result = await work(conn);
            await conn.commit();
            return result;
        } catch (error) {
            await conn.rollback();
            throw error;
        } finally {
            conn.release();
        }
    }

    /** The birth date is taken from the form only while the patient has none; an existing one is never changed here. */
    async function saveByPatient(patientId, body) {
        if (!isOpenFor(patientId)) throw new PatientIdentityError('Pengisian NIK belum dibuka.', { status: 403, code: 'NOT_OPEN' });
        const filledBirthDate = await inTransaction(async (conn) => {
            const { patient, row } = await load(patientId, conn, true);
            let birthDate = patient.birth_date;
            if (!birthDate) {
                birthDate = acceptedBirthDate(body && body.birth_date, today());
                if (!birthDate) throw new PatientIdentityError('Isi tanggal lahir yang benar.', { field: 'birth_date' });
            }
            const value = checked(body, birthDate);
            if (!patient.birth_date) {
                await conn.query('UPDATE patients SET birth_date = ?, age = ? WHERE id = ?',
                    [birthDate, ageOn(birthDate, today()), patientId]);
            }
            await writeByPatient(conn, patientId, row, value, body.bpjs_consent);
            return !patient.birth_date;
        });
        if (filledBirthDate) onPatientChanged(patientId);
        return getForPatient(patientId);
    }

    /** Registration checks before it writes anything -> the value to save, or null when nothing is asked. */
    async function checkRegistration(patientId, body, birthDate) {
        if (!isOpenFor(patientId)) return null;
        const given = body && (body.nik || body.owner);
        if (!given && !await isRequiredFor(patientId)) return null;
        return { ...checked(body, birthDate), bpjs_consent: body && body.bpjs_consent };
    }

    async function saveAtRegistration(patientId, value) {
        if (!value) return;
        await inTransaction(async (conn) => {
            const { row } = await load(patientId, conn, true);
            await writeByPatient(conn, patientId, row, value, value.bpjs_consent);
        });
    }

    /** Consent for a NIK that is already saved (Profil). */
    async function saveBpjsConsent(patientId, wanted) {
        if (typeof wanted !== 'boolean') throw new PatientIdentityError('Pilihan tidak dikenal.');
        // Withdrawing is always possible, also while the check is closed.
        if (wanted && !isBpjsOpenFor(patientId)) throw new PatientIdentityError('Pencocokan BPJS belum dibuka.', { status: 403, code: 'NOT_OPEN' });
        await inTransaction(async (conn) => {
            const { row } = await load(patientId, conn, true);
            if (!row || !row.nik || (wanted && row.owner !== 'self')) {
                throw new PatientIdentityError('NIK Anda belum diisi.', { status: 409, code: 'NIK_EMPTY' });
            }
            await setConsent(conn, patientId, row.owner, !!row.bpjs_consent_at, wanted, row.bpjs_next_at);
        });
        return getForPatient(patientId);
    }

    /** Up to 5 rows of the queue, each with a new random code. Taking a row plans its next try, so a lost answer is asked again. */
    async function claimBpjs() {
        const now = clock();
        const [rows] = await db.query(BPJS_QUEUE_SQL, [now]);
        const items = [];
        for (const row of rows) {
            if (items.length === BPJS_BATCH) break;
            if (!isBpjsOpenFor(row.patient_id) || !realBirthDate(row.birth_date) || checkIsCurrent(row, row)) continue;
            const ref = crypto.randomBytes(16).toString('hex');
            const attempts = Number(row.bpjs_attempts || 0);
            const wait = BPJS_RETRY_MINUTES[Math.min(attempts, BPJS_RETRY_MINUTES.length - 1)];
            const [taken] = await db.query(
                `UPDATE patient_identities
                 SET bpjs_claim = ?, bpjs_attempts = ?, bpjs_next_at = ?, bpjs_name = ?, bpjs_birth_date = ?,
                     bpjs_result = NULL, bpjs_checked_at = NULL
                 WHERE patient_id = ? AND nik = ? AND bpjs_consent_at IS NOT NULL AND bpjs_next_at <= ?`,
                [ref, attempts + 1, new Date(now.getTime() + wait * 60000), row.full_name, row.birth_date, row.patient_id, row.nik, now]
            );
            if (taken.affectedRows === 1) items.push({ ref, nik: row.nik, name: row.full_name, birth_date: row.birth_date });
        }
        return items;
    }

    /** False when the NIK or the consent changed after the row was taken, or the code is unknown. */
    async function saveBpjsResult(ref, outcome) {
        if (!/^[0-9a-f]{32}$/.test(String(ref || ''))) return false;
        if (outcome === 'error') {
            const [freed] = await db.query('UPDATE patient_identities SET bpjs_claim = NULL WHERE bpjs_claim = ?', [ref]);
            return freed.affectedRows === 1;
        }
        if (!BPJS_RESULTS.includes(outcome)) return false;
        const [saved] = await db.query(
            `UPDATE patient_identities SET bpjs_result = ?, bpjs_checked_at = ?, bpjs_claim = NULL
             WHERE bpjs_claim = ?`,
            [outcome, clock(), ref]
        );
        return saved.affectedRows === 1;
    }

    /** The BPJS result while it still belongs to the present name and birth date. */
    function bpjsResultOf(patient, row) {
        return row.bpjs_result && nameKey(row.bpjs_name) === nameKey(patient.full_name)
            && row.bpjs_birth_date === patient.birth_date ? row.bpjs_result : null;
    }

    /** A check counts only for the name and birth date it was made with. */
    function checkIsCurrent(patient, row) {
        return !!row.staff_checked_at
            && nameKey(row.checked_name) === nameKey(patient.full_name)
            && row.checked_birth_date === patient.birth_date;
    }

    async function getForStaff(patientId) {
        if (!isOpenFor(patientId)) return { enabled: false };
        const state = await load(patientId);
        const { patient, row } = state;
        if (!row) return { enabled: true, filled: false, complete: false, status: 'kosong', birth_date: patient.birth_date };

        let duplicates = [];
        if (row.nik && row.owner === 'self') {
            [duplicates] = await db.query(
                `SELECT patient_id FROM patient_identities
                 WHERE nik = ? AND owner = 'self' AND patient_id <> ? ORDER BY patient_id LIMIT 5`,
                [row.nik, patientId]
            );
        }
        const current = checkIsCurrent(patient, row);
        return {
            enabled: true,
            filled: true,
            complete: isComplete(state),
            birth_date: patient.birth_date,
            owner: row.owner,
            nik_masked: maskNik(row.nik),
            no_nik_reason: row.no_nik_reason,
            no_nik_reason_label: NO_NIK_REASONS[row.no_nik_reason] || null,
            birth_date_matches: row.owner === 'self' ? birthDateMatches(row.nik, patient.birth_date) : null,
            duplicate_patient_ids: duplicates.map(item => item.patient_id),
            entered_by_staff: row.entered_by_staff || null,
            status: statusOf(patient, row),
            checked: current,
            checked_by: current ? row.staff_checked_by : null,
            checked_at: current ? row.staff_checked_at : null,
            check_method: current ? row.staff_check_method : null,
            bpjs_result: bpjsResultOf(patient, row),
            bpjs_checked_at: bpjsResultOf(patient, row) ? row.bpjs_checked_at : null,
            bpjs_waiting: !!row.bpjs_consent_at && !bpjsResultOf(patient, row) && Number(row.bpjs_attempts || 0) < BPJS_MAX_ATTEMPTS
        };
    }

    /** kosong | tanpa_nik | perlu_diganti (mother's NIK at 17 or older) | dicek | beda_bpjs | cocok_bpjs | belum_dicek */
    function statusOf(patient, row) {
        if (!row || !row.owner) return 'kosong';
        if (row.owner === 'none') return 'tanpa_nik';
        if (row.owner === 'mother') {
            const age = ageOn(patient.birth_date, today());
            if (age === null || age >= ADULT_AGE) return 'perlu_diganti';
        }
        if (checkIsCurrent(patient, row)) return 'dicek';
        return { mismatch: 'beda_bpjs', match: 'cocok_bpjs' }[bpjsResultOf(patient, row)] || 'belum_dicek';
    }

    /** Map patient id -> status; patients for whom the feature is closed are left out. */
    async function statusesFor(patientIds) {
        const ids = [...new Set(patientIds.map(String))].filter(isOpenFor);
        if (!ids.length) return new Map();
        const [rows] = await db.query(STATUS_SQL, [ids]);
        return new Map(rows.map(row => [String(row.id), statusOf({ ...row, birth_date: realBirthDate(row.birth_date) }, row)]));
    }

    async function reveal(patientId) {
        if (!isOpenFor(patientId)) throw new PatientIdentityError('NIK belum dibuka.', { status: 403, code: 'NOT_OPEN' });
        const { row } = await load(patientId);
        if (!row || !row.nik) throw new PatientIdentityError('NIK belum diisi.', { status: 404, code: 'NOT_FOUND' });
        return row.nik;
    }

    async function saveByStaff(patientId, body, actorName) {
        if (!isOpenFor(patientId)) throw new PatientIdentityError('NIK belum dibuka.', { status: 403, code: 'NOT_OPEN' });
        await inTransaction(async (conn) => {
            const { patient, row } = await load(patientId, conn, true);
            const value = checked(body, patient.birth_date);
            await write(conn, patientId, row, value, { staffName: String(actorName || 'Staf').slice(0, 120) });
        });
        return getForStaff(patientId);
    }

    /** `method` null cancels the check. */
    async function setCheck(patientId, method, actorName) {
        if (!isOpenFor(patientId)) throw new PatientIdentityError('NIK belum dibuka.', { status: 403, code: 'NOT_OPEN' });
        if (method !== null && !CHECK_METHODS.includes(method)) {
            throw new PatientIdentityError('Pilih KTP atau Kartu Keluarga.', { field: 'method' });
        }
        await inTransaction(async (conn) => {
            const { patient, row } = await load(patientId, conn, true);
            if (!row || !row.nik) throw new PatientIdentityError('NIK belum diisi.', { status: 409, code: 'NIK_EMPTY' });
            await conn.query(
                `UPDATE patient_identities
                 SET staff_checked_by = ?, staff_checked_at = ?, staff_check_method = ?, checked_name = ?, checked_birth_date = ?
                 WHERE patient_id = ?`,
                method
                    ? [String(actorName || 'Staf').slice(0, 120), clock(), method, patient.full_name, patient.birth_date, patientId]
                    : [null, null, null, null, null, patientId]
            );
        });
        return getForStaff(patientId);
    }

    return {
        isOpenFor, isRequiredFor, getForPatient, bookingBlocked, statusesFor, saveByPatient, saveBpjsConsent, claimBpjs, saveBpjsResult,
        checkRegistration, saveAtRegistration, getForStaff, reveal, saveByStaff, setCheck
    };
}

let defaultService = null;
function getPatientIdentity() {
    if (!defaultService) {
        defaultService = createPatientIdentity({
            db: require('../db'),
            onPatientChanged: () => require('../utils/cache').delPattern('patients:')
        });
    }
    return defaultService;
}

module.exports = { MAX_CHANGES_PER_DAY, NIK_REQUIRED, bpjsSecret, PatientIdentityError, createPatientIdentity, getPatientIdentity };
