'use strict';

/**
 * NIK of a patient: entered by the patient (registration, Profil, before a Klinik Privat booking) or by
 * staff, and the staff check against the KTP or Kartu Keluarga. Table patient_identities.
 *
 * The full NIK leaves this service only through reveal(), which the staff route writes to the activity log.
 * Nothing here logs a NIK or sends one to another service.
 *
 * Gates: PATIENT_NIK_LIVE=true, PATIENT_NIK_PATIENTS (ids, empty = everyone), PATIENT_NIK_BOOKING_LIVE=true.
 */

const {
    ADULT_AGE, NO_NIK_REASONS, maskNik, ageOn, birthDateMatches, validateIdentity
} = require('../../../public/scripts/nik-rules.js');
const { todayWib } = require('./ClinicStartTime');

const MAX_CHANGES_PER_DAY = 3;
const CHECK_METHODS = ['ktp', 'kk'];
const NIK_REQUIRED = 'NIK_REQUIRED';
const OLDEST_BIRTH_DATE = '1900-01-01';
const YMD = /^\d{4}-\d{2}-\d{2}$/;

const PATIENT_SQL = `SELECT id, full_name, DATE_FORMAT(birth_date, '%Y-%m-%d') AS birth_date
    FROM patients WHERE id = ?`;
const IDENTITY_SQL = `SELECT patient_id, nik, owner, no_nik_reason, entered_by_staff,
        DATE_FORMAT(change_day, '%Y-%m-%d') AS change_day, change_count,
        staff_checked_by, staff_checked_at, staff_check_method, checked_name,
        DATE_FORMAT(checked_birth_date, '%Y-%m-%d') AS checked_birth_date
    FROM patient_identities WHERE patient_id = ?`;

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
        DATE_FORMAT(pi.checked_birth_date, '%Y-%m-%d') AS checked_birth_date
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
    const listed = () => String(env.PATIENT_NIK_PATIENTS || '').split(',').map(id => id.trim()).filter(Boolean);

    function isOpenFor(patientId) {
        if (String(env.PATIENT_NIK_LIVE || '').toLowerCase() !== 'true') return false;
        const pilot = listed();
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
            no_nik_reason: row ? row.no_nik_reason : null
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
        if (same) return;
        if (!row) {
            await conn.query(
                `INSERT INTO patient_identities (patient_id, nik, owner, no_nik_reason, entered_by_staff)
                 VALUES (?, ?, ?, ?, ?)`,
                [patientId, value.nik, value.owner, value.no_nik_reason, staffName]
            );
            return;
        }
        const day = today();
        const used = row.change_day === day ? Number(row.change_count || 0) : 0;
        if (limited && used >= MAX_CHANGES_PER_DAY) {
            throw new PatientIdentityError('NIK sudah diubah 3 kali hari ini. Silakan coba lagi besok.', { status: 429, code: 'TOO_MANY_CHANGES' });
        }
        // A changed NIK is a new, unchecked one.
        await conn.query(
            `UPDATE patient_identities
             SET nik = ?, owner = ?, no_nik_reason = ?, entered_by_staff = ?, change_day = ?, change_count = ?,
                 staff_checked_by = NULL, staff_checked_at = NULL, staff_check_method = NULL,
                 checked_name = NULL, checked_birth_date = NULL
             WHERE patient_id = ?`,
            [value.nik, value.owner, value.no_nik_reason, staffName, limited ? day : row.change_day,
                limited ? used + 1 : Number(row.change_count || 0), patientId]
        );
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
            await write(conn, patientId, row, value, { limited: true });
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
        return checked(body, birthDate);
    }

    async function saveAtRegistration(patientId, value) {
        if (!value) return;
        await inTransaction(async (conn) => {
            const { row } = await load(patientId, conn, true);
            await write(conn, patientId, row, value, { limited: true });
        });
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
            check_method: current ? row.staff_check_method : null
        };
    }

    /** kosong | tanpa_nik | perlu_diganti (mother's NIK at 17 or older) | dicek | belum_dicek */
    function statusOf(patient, row) {
        if (!row || !row.owner) return 'kosong';
        if (row.owner === 'none') return 'tanpa_nik';
        if (row.owner === 'mother') {
            const age = ageOn(patient.birth_date, today());
            if (age === null || age >= ADULT_AGE) return 'perlu_diganti';
        }
        return checkIsCurrent(patient, row) ? 'dicek' : 'belum_dicek';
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
        isOpenFor, isRequiredFor, getForPatient, bookingBlocked, statusesFor, saveByPatient,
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

module.exports = { MAX_CHANGES_PER_DAY, NIK_REQUIRED, PatientIdentityError, createPatientIdentity, getPatientIdentity };
