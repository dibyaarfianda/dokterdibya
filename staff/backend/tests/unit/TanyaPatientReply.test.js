'use strict';

jest.mock('../../db', () => ({ query: jest.fn() }));
jest.mock('../../middleware/auth', () => ({
    verifyPatientToken: (req, res, next) => { req.patient = { id: 'P0001' }; next(); },
    verifyStaffToken: (req, res, next) => next(),
    isDelegatedAccountPermission: () => false
}));
jest.mock('../../services/r2Storage', () => ({}));
jest.mock('../../services/whatsappService', () => ({}));
jest.mock('../../services/TanyaPatientSummary', () => ({ loadTanyaPatientSummary: jest.fn() }));

const express = require('express');
const request = require('supertest');
const db = require('../../db');
const router = require('../../routes/patient-questions');
const { isPatientAllowedRoute } = require('../../security/patientRouteAccess');

const app = express();
app.use(express.json());
app.use('/api/patient-questions', router);

const reply = (id, body) => request(app).post(`/api/patient-questions/${id}/reply`).send(body);
const statements = () => db.query.mock.calls.map(call => call[0].replace(/\s+/g, ' ').trim());
const inserts = () => statements().filter(sql => sql.startsWith('INSERT INTO question_replies'));

function questionIs(question) {
    db.query.mockImplementation(async sql => {
        if (/FROM patient_questions/.test(sql)) return [question ? [question] : []];
        return [{ affectedRows: 1 }];
    });
}

describe('patient reply in a Tanya Dokter thread', () => {
    beforeEach(() => db.query.mockReset());

    test('the patient guard lets the reply through, and still no staff address', () => {
        expect(isPatientAllowedRoute('POST', '/api/patient-questions/Q123/reply')).toBe(true);
        expect(isPatientAllowedRoute('GET', '/api/patient-questions/Q123/reply')).toBe(false);
        expect(isPatientAllowedRoute('POST', '/api/patient-questions/staff/Q123/reply')).toBe(false);
        expect(isPatientAllowedRoute('POST', '/api/patient-questions/staff/Q123/close')).toBe(false);
    });

    test('a reply to an answered thread is saved as the patient and the thread waits for the doctor again', async () => {
        questionIs({ id: 'Q1', status: 'answered' });
        const res = await reply('Q1', { message: '  Terima kasih dok, apakah boleh minum obatnya malam?  ' });

        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        const insert = db.query.mock.calls.find(call => /INSERT INTO question_replies/.test(call[0]));
        expect(insert[0]).toMatch(/'patient'/);
        expect(insert[1]).toEqual(['Q1', 'P0001', 'Terima kasih dok, apakah boleh minum obatnya malam?']);
        const reopen = db.query.mock.calls.find(call => /UPDATE patient_questions/.test(call[0]));
        expect(reopen[0]).toMatch(/SET status = 'open'/);
        expect(reopen[0]).toMatch(/status = 'answered'/);
        expect(reopen[1]).toEqual(['Q1']);
    });

    test('the thread is looked up for this patient only', async () => {
        questionIs(null);
        const res = await reply('Q9', { message: 'halo' });

        expect(res.status).toBe(404);
        expect(res.body.message).toBe('Pertanyaan tidak ditemukan');
        const lookup = db.query.mock.calls[0];
        expect(lookup[0]).toMatch(/patient_id = \?/);
        expect(lookup[1]).toEqual(['Q9', 'P0001']);
        expect(inserts()).toEqual([]);
    });

    test('a closed thread takes no more replies', async () => {
        questionIs({ id: 'Q1', status: 'closed' });
        const res = await reply('Q1', { message: 'halo' });

        expect(res.status).toBe(400);
        expect(res.body.message).toBe('Percakapan ini sudah selesai');
        expect(inserts()).toEqual([]);
    });

    test.each([
        ['missing', {}],
        ['blank', { message: '   ' }],
        ['not text', { message: { a: 1 } }]
    ])('an empty reply is refused (%s)', async (_name, body) => {
        questionIs({ id: 'Q1', status: 'answered' });
        const res = await reply('Q1', body);

        expect(res.status).toBe(400);
        expect(res.body.message).toBe('Balasan tidak boleh kosong');
        expect(db.query).not.toHaveBeenCalled();
    });

    test('a reply over 2000 characters is refused', async () => {
        questionIs({ id: 'Q1', status: 'answered' });
        const res = await reply('Q1', { message: 'a'.repeat(2001) });

        expect(res.status).toBe(400);
        expect(res.body.message).toBe('Balasan terlalu panjang (maksimal 2000 karakter)');
        expect(db.query).not.toHaveBeenCalled();
    });

    test('a database failure answers 500 without details', async () => {
        db.query.mockRejectedValue(new Error('ER_SOMETHING secret'));
        const error = jest.spyOn(console, 'error').mockImplementation(() => {});
        const res = await reply('Q1', { message: 'halo' });
        error.mockRestore();

        expect(res.status).toBe(500);
        expect(res.body).toEqual({ success: false, message: 'Server error' });
    });
});
