'use strict';

const express = require('express');
const request = require('supertest');

jest.mock('../../middleware/auth', () => {
    const authenticate = (req, res, next) => {
        const role = req.get('X-Test-Role');
        if (!req.get('Authorization')) return res.status(401).json({ success: false });
        req.user = { id: 'staff-1', role };
        return next();
    };
    return {
        verifyToken: authenticate,
        verifyStaffToken: (req, res, next) => authenticate(req, res, () => {
            if (req.user.role === 'patient') return res.status(403).json({ success: false });
            return next();
        }),
        requireDoctorRoleOnly: (req, res, next) => {
            if (req.user?.role !== 'dokter') return res.status(403).json({ success: false });
            return next();
        }
    };
});

jest.mock('../../services/SundayClinicClosingSchemaValidator', () => ({
    sundayClinicClosingSchemaGuard: (req, res, next) => next()
}));

jest.mock('../../services/sunday-clinic/closing', () => ({
    getClosingPreview: (req, res) => res.json({ success: true, data: { status: 'open' } }),
    postClosing: (req, res) => res.status(201).json({ success: true, data: { status: 'closed' } }),
    getClosings: (req, res) => res.json({ success: true, data: [] }),
    getClosingById: (req, res) => res.json({ success: true, data: { id: req.params.id } })
}));

const closingRoutes = require('../../routes/sunday-clinic/closing');

describe('Sunday Clinic closing route authorization', () => {
    const app = express();
    app.use(express.json());
    app.use('/api/sunday-clinic', closingRoutes);
    app.get('/api/sunday-clinic/sibling-probe', (req, res) => res.json({ success: true }));

    test('rejects anonymous and patient tokens on every read endpoint', async () => {
        for (const url of ['/api/sunday-clinic/closing/preview', '/api/sunday-clinic/closings', '/api/sunday-clinic/closings/9']) {
            expect((await request(app).get(url)).status).toBe(401);
            const patient = await request(app).get(url).set('Authorization', 'Bearer test').set('X-Test-Role', 'patient');
            expect(patient.status).toBe(403);
        }
    });

    test('lets every staff role read preview, history and detail without caching', async () => {
        for (const role of ['dokter', 'managerial', 'admin', 'front_office', 'bidan']) {
            const headers = { Authorization: 'Bearer test', 'X-Test-Role': role };
            const preview = await request(app).get('/api/sunday-clinic/closing/preview?date=2026-07-19').set(headers);
            expect(preview.status).toBe(200);
            expect(preview.headers['cache-control']).toContain('no-store');
            expect(preview.body).toMatchObject({ success: true, data: { status: 'open' } });
            expect((await request(app).get('/api/sunday-clinic/closings').set(headers)).status).toBe(200);
            expect((await request(app).get('/api/sunday-clinic/closings/9').set(headers)).status).toBe(200);
        }
    });

    test('only a doctor can close the day', async () => {
        const body = { date: '2026-07-19', fingerprint: 'x' };
        expect((await request(app).post('/api/sunday-clinic/closing').send(body)).status).toBe(401);
        for (const role of ['managerial', 'admin', 'front_office', 'bidan']) {
            const response = await request(app)
                .post('/api/sunday-clinic/closing')
                .set('Authorization', 'Bearer test')
                .set('X-Test-Role', role)
                .send(body);
            expect(response.status).toBe(403);
        }
        const doctor = await request(app)
            .post('/api/sunday-clinic/closing')
            .set('Authorization', 'Bearer test')
            .set('X-Test-Role', 'dokter')
            .send(body);
        expect(doctor.status).toBe(201);
    });

    test('does not apply doctor-only closing middleware to sibling Sunday Clinic routes', async () => {
        const response = await request(app)
            .get('/api/sunday-clinic/sibling-probe')
            .set('Authorization', 'Bearer test')
            .set('X-Test-Role', 'managerial');

        expect(response.status).toBe(200);
        expect(response.body).toEqual({ success: true });
    });
});
