'use strict';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'unit-test-secret';

const mockGet = jest.fn();
jest.mock('../../services/r2Storage', () => ({
    isR2Configured: () => true,
    getFileBuffer: (...args) => mockGet(...args),
    R2_BUCKET_NAME: 'test'
}));

const fs = require('fs');
const path = require('path');
const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { JWT_SECRET } = require('../../middleware/auth');

const app = express();
app.use('/api/usg-photos', require('../../routes/usg-photos'));
app.use('/api/lab-results', require('../../routes/lab-results'));
app.use('/api/patient-documents', require('../../routes/patient-documents'));
app.use('/api/r2', require('../../routes/r2-proxy'));

const secret = JWT_SECRET || process.env.JWT_SECRET;
const bearer = claims => `Bearer ${jwt.sign(claims, secret)}`;
const staff = bearer({ id: 'S1', role: 'bidan', role_id: 4 });
const patient = bearer({ id: 'P1', role: 'patient' });

beforeEach(() => mockGet.mockReset().mockResolvedValue(Buffer.from('file')));

describe.each([
    ['/api/usg-photos/file/', 'usg-photos/a.JPG'],
    ['/api/usg-photos/file/', 'usg/28122025/DRD0001_1.jpg'],
    ['/api/lab-results/file/', 'lab-results/a.pdf']
])('%s%s', (route, key) => {
    test('needs a staff login', async () => {
        expect((await request(app).get(route + key)).status).toBe(401);
        expect((await request(app).get(route + key).set('Authorization', patient)).status).toBe(403);
        expect(mockGet).not.toHaveBeenCalled();
    });

    test('serves staff, never from a shared cache', async () => {
        const res = await request(app).get(route + key).set('Authorization', staff);
        expect(res.status).toBe(200);
        expect(res.headers['cache-control']).toMatch(/^private/);
        expect(mockGet).toHaveBeenCalledWith(key);
    });
});

test.each([
    '/api/usg-photos/file/invoices/01012026/DRD0001inv.pdf',
    '/api/usg-photos/file/lab-results/a.pdf',
    '/api/usg-photos/file/usg-photos/%2e%2e/invoices/a.pdf',
    '/api/lab-results/file/usg-photos/a.JPG',
    '/api/lab-results/file/resume-medis/a.pdf'
])('%s stays outside the folder even for staff', async url => {
    expect((await request(app).get(url).set('Authorization', staff)).status).toBe(404);
    expect(mockGet).not.toHaveBeenCalled();
});

test.each(['profile-photos', 'home-photos', 'birth-photos'])('/api/r2/%s stays available to image tags', async folder => {
    expect((await request(app).get(`/api/r2/${folder}/a.png`)).status).toBe(200);
});

test.each([
    'usg-photos/a.JPG', 'usg/1/a.jpg', 'lab-results/a.pdf', 'invoices/01012026/DRD0001inv.pdf',
    'etikets/01012026/DRD0001e.pdf', 'resume-medis/a.pdf', 'patient-documents/a.pdf',
    'stock-opname-photos/12/100-aaaaaaaaaaaaaaaa.webp',
    'profile-photos/%2e%2e/invoices/a.pdf'
])('/api/r2/%s is refused', async key => {
    expect((await request(app).get(`/api/r2/${key}`)).status).toBe(404);
    expect(mockGet).not.toHaveBeenCalled();
});

test('staff pages never put a protected file address straight into src or href', () => {
    const root = path.join(__dirname, '../../../public/scripts');
    for (const file of [
        'sunday-clinic/components/gyn_repro/usg-gyn_repro.js',
        'sunday-clinic/components/obstetri/usg-obstetri.js',
        'sunday-clinic/components/shared/usg-ginekologi.js',
        'sunday-clinic/components/shared/penunjang.js',
        'medify-sync.js',
        'pages/stock-opname-page.js',
        'pages/drug-audit-opname.js'
    ]) {
        const source = fs.readFileSync(path.join(root, file), 'utf8');
        expect(source).toMatch(/protected-media\.js/);
        expect(source).not.toMatch(/(?:src|href)="\$\{[^}]*(?:photo\.url|file\.url|f\.url|thumbnailUrl)/);
    }
});

test('protected-media covers the shelf photo file routes and nothing wider', () => {
    const source = fs.readFileSync(path.join(__dirname, '../../../public/scripts/protected-media.js'), 'utf8');
    const literal = source.match(/const PROTECTED = (\/.+\/);/)[1];
    // eslint-disable-next-line no-eval
    const PROTECTED = eval(literal);
    for (const ok of ['/api/usg-photos/file/a.jpg', '/api/stock-opname/photos/12/file', '/api/drug-audit/opname/photos/12/file']) {
        expect(PROTECTED.test(ok)).toBe(true);
    }
    for (const no of ['/api/stock-opname/photos/12', '/api/stock-opname/photos/x/file', '/api/stock-opname/sessions/1/file',
        '/api/drug-audit/photos/12/file', '/api/r2/stock-opname-photos/1/a.webp']) {
        expect(PROTECTED.test(no)).toBe(false);
    }
});
