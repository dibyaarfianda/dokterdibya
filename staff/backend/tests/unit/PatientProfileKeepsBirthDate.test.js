'use strict';

// PUT /api/patients/profile: a save that does not send the birth date must not erase it.
// (The portal's Profil page sends only name, email and phone.)

process.env.JWT_SECRET = process.env.JWT_SECRET || 'unit-test-secret';

const mockRow = {};
// A one-row "patients" table: applies the SET clause of the route's own UPDATE to the row.
const mockQuery = jest.fn(async (sql, params = []) => {
    if (/^\s*UPDATE patients\b/.test(sql)) {
        const set = sql.slice(sql.indexOf('SET') + 3, sql.lastIndexOf('WHERE'));
        const values = [...params];
        for (const part of set.split(/,(?![^(]*\))/).map(s => s.trim())) {
            const column = part.slice(0, part.indexOf('=')).trim();
            const expression = part.slice(part.indexOf('=') + 1).trim();
            if (expression === 'NOW()') continue;
            const value = values.shift();
            const keepsWhenNull = new RegExp(`^COALESCE\\(\\?, ${column}\\)$`).test(expression);
            if (expression !== '?' && !keepsWhenNull) throw new Error(`Unexpected SET expression: ${part}`);
            if (!(keepsWhenNull && value === null)) mockRow[column] = value;
        }
        return [{ affectedRows: 1 }];
    }
    if (/^\s*SELECT id FROM patients WHERE email/.test(sql)) return [[]];
    if (/FROM patients WHERE id = \?/.test(sql)) return [[{ ...mockRow }]];
    return [[]];
});
jest.mock('../../db', () => ({ query: (...args) => mockQuery(...args) }));

const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');

const app = express();
app.use(express.json());
app.use('/api/patients', require('../../routes/patients-auth'));

const token = jwt.sign({ id: 'P0000001', role: 'patient', user_type: 'patient' }, process.env.JWT_SECRET);
const save = body => request(app).put('/api/patients/profile').set('Authorization', `Bearer ${token}`).send(body);

beforeEach(() => {
    Object.assign(mockRow, {
        id: 'P0000001', full_name: 'Siti Contoh', email: 'siti@example.test', phone: '628110000000',
        photo_url: null, birth_date: '1995-04-10', age: 31
    });
});

describe('PUT /api/patients/profile', () => {
    test('keeps birth date and age when only name, email and phone are sent', async () => {
        const response = await save({ fullname: 'Siti Contoh', email: 'siti@example.test', phone: '628119999999' });

        expect(response.status).toBe(200);
        expect(mockRow).toMatchObject({ phone: '628119999999', birth_date: '1995-04-10', age: 31 });
    });

    test('keeps the birth date when it is sent empty', async () => {
        await save({ phone: '628119999999', birth_date: '', age: null });

        expect(mockRow).toMatchObject({ birth_date: '1995-04-10', age: 31 });
    });

    test('still saves a birth date and age that are sent', async () => {
        await save({ birth_date: '1996-05-11', age: 30 });

        expect(mockRow).toMatchObject({ birth_date: '1996-05-11', age: 30 });
    });

    test('a new birth date without an age recalculates the age', async () => {
        const year = new Date().getFullYear() - 20;
        await save({ birth_date: `${year}-01-01` });

        expect(mockRow).toMatchObject({ birth_date: `${year}-01-01`, age: 20 });
    });

    test('says success, which the Profil page needs to close the form', async () => {
        const response = await save({ phone: '628119999999' });

        expect(response.body).toMatchObject({ success: true, user: { phone: '628119999999' } });
    });
});
