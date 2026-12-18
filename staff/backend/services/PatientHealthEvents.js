'use strict';

/**
 * Kesehatan Saya stage 2: database access for patient_health_events (screening, KB, HPV doses).
 * Every query is filtered by patient_id. Validation and the staff-wins rule live in
 * PatientHealthEventRules; this file only reads, writes and shapes rows.
 */

const rules = require('./PatientHealthEventRules');
const { ageOn } = require('./PatientGynCardsRules');

const NOT_FOUND = 'Catatan tidak ditemukan.';
const ALREADY_VOIDED = 'Catatan sudah dihapus.';
const REASON_MAX = 255;
const CONFIRM_REASON = 'Dikonfirmasi klinik';

class HealthEventError extends Error {
    constructor(status, message) {
        super(message);
        this.name = 'HealthEventError';
        this.status = status;
    }
}

function pad(n) {
    return String(n).padStart(2, '0');
}

// mysql2 may return DATE columns as Date objects: read local (WIB) components, never toISOString.
function dateText(value) {
    if (value instanceof Date) return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
    return String(value || '').slice(0, 10);
}

function parseDetail(value) {
    if (value && typeof value === 'object') return value;
    if (typeof value !== 'string' || !value) return {};
    try {
        const parsed = JSON.parse(value);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (_) {
        return {};
    }
}

function hydrate(row) {
    return { ...row, event_date: dateText(row.event_date), detail: parseDetail(row.detail) };
}

function dayNumber(ymd) {
    const [y, m, d] = ymd.split('-').map(Number);
    return Math.round(Date.UTC(y, m - 1, d) / 86400000);
}

function createPatientHealthEvents({ db, now = () => new Date() } = {}) {
    function today() {
        const d = now();
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    }

    async function withTransaction(work) {
        const conn = await db.getConnection();
        try {
            await conn.beginTransaction();
            const result = await work(conn);
            await conn.commit();
            return result;
        } catch (err) {
            try { await conn.rollback(); } catch (e) { /* keep original error */ }
            throw err;
        } finally {
            conn.release();
        }
    }

    async function readOne(runner, id, patientId, { forUpdate = false } = {}) {
        const [rows] = await runner.query(
            `SELECT * FROM patient_health_events WHERE id = ? AND patient_id = ?${forUpdate ? ' FOR UPDATE' : ''}`,
            [id, patientId]
        );
        return rows && rows[0] ? hydrate(rows[0]) : null;
    }

    function validated(input, source) {
        const result = rules.validateEvent(input, { source, today: today() });
        if (!result.ok) throw new HealthEventError(400, result.error);
        return result.value;
    }

    async function insertEvent(runner, patientId, value, { source, actorId, mrId }) {
        const [res] = await runner.query(
            `INSERT INTO patient_health_events
                (patient_id, kind, event_date, date_precision, detail, source, mr_id, place, created_by, updated_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                patientId, value.kind, value.event_date, value.date_precision, JSON.stringify(value.detail), source,
                source === 'staff' && mrId ? String(mrId) : null,
                source === 'patient' ? value.place : null,
                actorId == null ? null : String(actorId), actorId == null ? null : String(actorId)
            ]
        );
        return readOne(runner, res.insertId, patientId);
    }

    async function listForPatient(patientId) {
        const [rows] = await db.query(
            `SELECT * FROM patient_health_events
              WHERE patient_id = ? AND voided_at IS NULL
              ORDER BY event_date DESC, id DESC`,
            [patientId]
        );
        return (rows || []).map(hydrate);
    }

    async function create(patientId, input, { source, actorId, mrId } = {}) {
        const value = validated(input, source);
        return insertEvent(db, patientId, value, { source, actorId, mrId });
    }

    async function ownRow(id, patientId, source) {
        const row = await readOne(db, id, patientId);
        if (!row || row.source !== source) throw new HealthEventError(404, NOT_FOUND);
        if (row.voided_at) throw new HealthEventError(409, ALREADY_VOIDED);
        return row;
    }

    async function update(id, patientId, input, { source, actorId } = {}) {
        await ownRow(id, patientId, source);
        const value = validated(input, source);
        await db.query(
            `UPDATE patient_health_events
                SET kind = ?, event_date = ?, date_precision = ?, detail = ?, place = ?, updated_by = ?
              WHERE id = ? AND patient_id = ? AND source = ? AND voided_at IS NULL`,
            [
                value.kind, value.event_date, value.date_precision, JSON.stringify(value.detail),
                source === 'patient' ? value.place : null,
                actorId == null ? null : String(actorId), id, patientId, source
            ]
        );
        return readOne(db, id, patientId);
    }

    async function voidEvent(id, patientId, { source, actorId, reason } = {}) {
        await ownRow(id, patientId, source);
        const text = typeof reason === 'string' ? reason.trim().slice(0, REASON_MAX) : '';
        await db.query(
            `UPDATE patient_health_events
                SET voided_at = NOW(), voided_by = ?, void_reason = ?
              WHERE id = ? AND patient_id = ? AND source = ? AND voided_at IS NULL`,
            [actorId == null ? null : String(actorId), text || null, id, patientId, source]
        );
    }

    async function confirm(id, patientId, input, { actorId, mrId } = {}) {
        return withTransaction(async (conn) => {
            const row = await readOne(conn, id, patientId, { forUpdate: true });
            if (!row || row.source !== 'patient' || row.voided_at) throw new HealthEventError(404, NOT_FOUND);
            const body = input && typeof input === 'object' ? input : {};
            // A month-only patient date is not a real day: staff must give the actual date.
            if (row.date_precision === 'month' && !body.event_date) {
                throw new HealthEventError(400, 'Isi tanggal pemeriksaan yang sebenarnya.');
            }
            const merged = {
                kind: body.kind || row.kind,
                event_date: body.event_date || row.event_date,
                detail: { ...(body.kind && body.kind !== row.kind ? {} : row.detail), ...(body.detail || {}) }
            };
            const value = validated(merged, 'staff');
            const created = await insertEvent(conn, patientId, value, { source: 'staff', actorId, mrId });
            await conn.query(
                `UPDATE patient_health_events
                    SET voided_at = NOW(), voided_by = ?, void_reason = ?
                  WHERE id = ? AND patient_id = ? AND source = 'patient' AND voided_at IS NULL`,
                [actorId == null ? null : String(actorId), CONFIRM_REASON, id, patientId]
            );
            return created;
        });
    }

    async function billSuggestions(patientId) {
        const [mainRows] = await db.query(
            `SELECT b.mr_id AS mr_id, COALESCE(b.accounting_date, DATE(b.created_at)) AS bill_date,
                    i.id AS item_id, i.item_name AS item_name
               FROM sunday_clinic_billings b
               JOIN sunday_clinic_billing_items i ON i.billing_id = b.id
              WHERE b.patient_id = ? AND b.status IN ('confirmed', 'paid')`,
            [patientId]
        );
        const [additionalRows] = await db.query(
            `SELECT b.mr_id AS mr_id, COALESCE(b.accounting_date, DATE(b.created_at)) AS bill_date,
                    i.id AS item_id, i.item_name AS item_name
               FROM sunday_clinic_additional_billings b
               JOIN sunday_clinic_additional_billing_items i ON i.additional_billing_id = b.id
              WHERE b.patient_id = ? AND b.status IN ('confirmed', 'paid')`,
            [patientId]
        );
        const [dismissedRows] = await db.query(
            'SELECT item_table, item_id FROM patient_health_bill_dismissals WHERE patient_id = ?',
            [patientId]
        );
        const dismissed = new Set((dismissedRows || []).map((r) => `${r.item_table}:${r.item_id}`));
        const staffEvents = (await listForPatient(patientId)).filter((e) => e.source === 'staff');

        const out = [];
        const consider = (table, row) => {
            const suggestion = rules.billSuggestion(row.item_name);
            if (!suggestion) return;
            if (dismissed.has(`${table}:${row.item_id}`)) return;
            const date = dateText(row.bill_date);
            const day = dayNumber(date);
            const satisfied = staffEvents.some((e) => e.kind === suggestion.kind
                && Math.abs(dayNumber(rules.effectiveDay(e)) - day) <= 1);
            if (satisfied) return;
            out.push({ item_table: table, item_id: row.item_id, mr_id: row.mr_id || null, date, item_name: row.item_name, suggestion });
        };
        (mainRows || []).forEach((r) => consider('main', r));
        (additionalRows || []).forEach((r) => consider('additional', r));
        return out.sort((a, b) => (a.date === b.date ? 0 : (a.date < b.date ? 1 : -1)));
    }

    async function dismiss(patientId, itemTable, itemId, actorId) {
        let sql;
        if (itemTable === 'main') {
            sql = `SELECT i.id FROM sunday_clinic_billing_items i
                     JOIN sunday_clinic_billings b ON b.id = i.billing_id
                    WHERE i.id = ? AND b.patient_id = ? LIMIT 1`;
        } else if (itemTable === 'additional') {
            sql = `SELECT i.id FROM sunday_clinic_additional_billing_items i
                     JOIN sunday_clinic_additional_billings b ON b.id = i.additional_billing_id
                    WHERE i.id = ? AND b.patient_id = ? LIMIT 1`;
        } else {
            throw new HealthEventError(404, NOT_FOUND);
        }
        const [found] = await db.query(sql, [itemId, patientId]);
        if (!found || !found[0]) throw new HealthEventError(404, NOT_FOUND);
        await db.query(
            `INSERT IGNORE INTO patient_health_bill_dismissals (patient_id, item_table, item_id, dismissed_by)
             VALUES (?, ?, ?, ?)`,
            [patientId, itemTable, itemId, actorId == null ? null : String(actorId)]
        );
    }

    async function patientAge(patientId) {
        const [rows] = await db.query(
            `SELECT DATE_FORMAT(birth_date, '%Y-%m-%d') AS birth_date FROM patients WHERE id = ? LIMIT 1`,
            [patientId]
        );
        const age = ageOn(rows && rows[0] ? rows[0].birth_date : null, today());
        return typeof age === 'number' ? age : null;
    }

    return { listForPatient, create, update, voidEvent, confirm, billSuggestions, dismiss, patientAge };
}

let shared;
function getPatientHealthEvents() {
    if (!shared) shared = createPatientHealthEvents({ db: require('../db') });
    return shared;
}

module.exports = { createPatientHealthEvents, getPatientHealthEvents, HealthEventError, hydrate };
