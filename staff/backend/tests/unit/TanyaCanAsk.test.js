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

const app = express();
app.use('/api/patient-questions', router);

// The fake database holds this patient's threads and answers the route's queries from them.
function threadsAre(threads) {
    db.query.mockImplementation(async sql => {
        const text = sql.replace(/\s+/g, ' ');
        if (/FROM patient_questions/.test(text) && /SELECT id/.test(text)) {
            const waiting = /status = 'open'/.test(text);
            return [threads.filter(t => (waiting ? t.status === 'open' : t.status !== 'closed')).map(t => ({ id: t.id }))];
        }
        if (/COUNT\(\*\)/.test(text)) return [[{ count: threads.filter(t => t.thisWeek).length }]];
        if (/SELECT created_at FROM patient_questions/.test(text)) return [[{ created_at: new Date() }]];
        return [[]];
    });
}

const canAsk = async () => (await request(app).get('/api/patient-questions/can-ask')).body;

describe('who may ask a new Tanya Dokter question', () => {
    beforeEach(() => db.query.mockReset());

    test('an answered thread from an earlier week does not block a new question', async () => {
        threadsAre([{ id: 'Q1', status: 'answered', thisWeek: false }]);
        expect(await canAsk()).toMatchObject({ success: true, canAsk: true });
    });

    test('a thread still waiting for the doctor blocks, and names that thread', async () => {
        threadsAre([{ id: 'Q1', status: 'answered', thisWeek: false }, { id: 'Q2', status: 'open', thisWeek: false }]);
        expect(await canAsk()).toMatchObject({ canAsk: false, reason: 'thread_open', openThreadId: 'Q2' });
    });

    test('the weekly quota still applies to an answered thread of this week', async () => {
        threadsAre([{ id: 'Q1', status: 'answered', thisWeek: true }]);
        expect(await canAsk()).toMatchObject({ canAsk: false, reason: 'weekly_quota', used: 1, limit: 1 });
    });
});
