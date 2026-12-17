const express = require('express');
const request = require('supertest');
jest.mock('../../db', () => ({ query: jest.fn() }));
jest.mock('../../middleware/auth', () => ({
    verifyStaffToken: (req, res, next) => {
        const token = req.headers.authorization;
        if (!token) return res.status(401).end();
        if (token === 'patient') return res.status(403).end();
        req.testRole = token; next();
    },
    requirePermission: permission => (req, res, next) => {
        if (permission === 'cost_estimates.write' && req.testRole === 'viewer') return res.status(403).end();
        if (permission === 'cost_estimates.publish' && req.testRole !== 'doctor') return res.status(403).end();
        next();
    }
}));
jest.mock('../../services/activityLogger', () => ({ log: jest.fn() }));
const db = require('../../db');
const { DRAFT_KEY, PUBLISHED_KEY, normalizeDraft } = require('../../services/EstimasiBiayaDraft');
const app = express();
app.use(express.json());
app.use('/api/estimasi-biaya', require('../../routes/estimasi-biaya-draft'));
app.get('/api/estimasi-biaya/public', (req, res) => res.json({ legacy: true }));
describe('staff estimate draft routes', () => {
    beforeEach(() => db.query.mockReset());
    test('staff authentication and edit permission required', async () => {
        expect((await request(app).get('/api/estimasi-biaya/draft')).status).toBe(401);
        expect((await request(app).post('/api/estimasi-biaya/preview').set('Authorization', 'patient').send({})).status).toBe(403);
        expect((await request(app).put('/api/estimasi-biaya/draft').set('Authorization', 'viewer').send({})).status).toBe(403);
        expect(db.query).not.toHaveBeenCalled();
    });
    test('legacy public route remains unaffected', async () => {
        expect((await request(app).get('/api/estimasi-biaya/public')).body).toEqual({ legacy: true });
    });
    test('draft save/load uses separate settings key and no patient mutations', async () => {
        db.query.mockResolvedValueOnce([{}]);
        const saved = await request(app).put('/api/estimasi-biaya/draft').set('Authorization', 'editor').send({ aliases: { 7: 'Paket A' } });
        expect(saved.status).toBe(200);
        expect(db.query.mock.calls[0][1][0]).toBe(DRAFT_KEY);
        db.query.mockResolvedValueOnce([[{ setting_value: JSON.stringify(saved.body.draft) }]]);
        const loaded = await request(app).get('/api/estimasi-biaya/draft').set('Authorization', 'viewer');
        expect(loaded.body.draft.aliases).toEqual({ 7: 'Paket A' });
        expect(loaded.headers['cache-control']).toContain('no-store');
        expect(db.query.mock.calls.every(([sql]) => !/billing|patients|stock/i.test(sql))).toBe(true);
    });
    test('database failure is generic and does not expose internal drug names', async () => {
        db.query.mockRejectedValueOnce(new Error('SECRET DRUG'));
        const result = await request(app).get('/api/estimasi-biaya/draft').set('Authorization', 'viewer');
        expect(result.status).toBe(500); expect(JSON.stringify(result.body)).not.toContain('SECRET');
    });
    test('empty preview reads mandatory master prices without writes and reports incomplete totals', async () => {
        db.query.mockResolvedValueOnce([[]]);
        const result = await request(app).post('/api/estimasi-biaya/preview').set('Authorization', 'viewer').send({});
        expect(result.status).toBe(200); expect(result.body.preview.total).toBeNull();
        expect(db.query.mock.calls).toHaveLength(1);
        expect(db.query.mock.calls[0][0]).toMatch(/^SELECT .* FROM tindakan WHERE id IN/);
        expect(db.query.mock.calls[0][1]).toEqual([1, 4, 59]);
    });
});

describe('publishing the staff draft to the patient portal', () => {
    const complete = () => normalizeDraft({ updated_at: '2026-12-12T01:00:00.000Z', aliases: { 7: 'Suplemen' },
        trimesters: Object.fromEntries(['t1', 't2', 't3'].map(key => [key, { template_id: 8, repeats: 1,
            medications: [{ obat_id: 7, name: 'SECRET', quantity: 30, unit: 'pcs' }], services: [{ tindakan_id: 9, quantity: 1, repeats: 1 }] }])) });
    let settings, changedDuringPublish;
    const publish = (body, role = 'doctor') => request(app).post('/api/estimasi-biaya/publish').set('Authorization', role).send(body);
    beforeEach(() => {
        settings = { [DRAFT_KEY]: JSON.stringify(complete()) }; changedDuringPublish = false;
        db.query.mockReset();
        db.query.mockImplementation(async (sql, params) => {
            if (sql.startsWith('INSERT INTO settings')) {
                if (changedDuringPublish) return [{ affectedRows: 0 }];
                settings[params[0]] = params[1]; return [{ affectedRows: 1 }];
            }
            if (sql.includes('FROM settings')) return [params.filter(key => settings[key]).map(key => ({ setting_key: key, setting_value: settings[key] }))];
            if (sql.includes('FROM obat')) return [[{ id: 7, name: 'Folavit', price: 1500, unit: 'pcs', is_active: 1 }]];
            if (sql.includes('FROM tindakan')) return [[{ id: 9, name: 'USG', price: 100000, category: 'LAYANAN', is_active: 1 }, ...[1, 4, 59].map(id => ({ id, price: 15000, is_active: 1 }))]];
            if (sql.includes('FROM sunday_clinic_prescription_templates')) return [[{ id: 8, is_active: 1 }]];
            throw new Error('Unexpected query');
        });
    });
    test('requires the publish permission, not only write', async () => {
        expect((await publish({ updated_at: complete().updated_at }, 'editor')).status).toBe(403);
        expect((await publish({ updated_at: complete().updated_at }, 'patient')).status).toBe(403);
        expect(db.query).not.toHaveBeenCalled();
    });
    test('publishes exactly the saved draft and the status follows later edits', async () => {
        const load = async () => (await request(app).get('/api/estimasi-biaya/draft').set('Authorization', 'viewer')).body.publication;
        expect(await load()).toEqual({ published_at: null, up_to_date: false });
        const result = await publish({ updated_at: complete().updated_at, aliases: { 7: 'IGNORED' } });
        expect(result.status).toBe(200);
        const published = JSON.parse(settings[PUBLISHED_KEY]);
        expect(published.aliases).toEqual({ 7: 'Suplemen' });
        expect(result.body.publication).toEqual({ published_at: published.published_at, up_to_date: true });
        expect(settings[DRAFT_KEY]).toBe(JSON.stringify(complete()));
        expect((await load()).up_to_date).toBe(true);
        const edited = complete(); edited.trimesters.t1.repeats = 2; settings[DRAFT_KEY] = JSON.stringify(edited);
        expect(await load()).toEqual({ published_at: published.published_at, up_to_date: false });
    });
    test('refuses a draft that differs from the one on screen, or that changes meanwhile', async () => {
        expect((await publish({ updated_at: '2026-12-11T01:00:00.000Z' })).status).toBe(409);
        expect((await publish({})).status).toBe(409);
        changedDuringPublish = true;
        expect((await publish({ updated_at: complete().updated_at })).status).toBe(409);
        expect(settings[PUBLISHED_KEY]).toBeUndefined();
    });
    test('refuses an incomplete or missing draft and keeps the live version', async () => {
        settings[PUBLISHED_KEY] = 'LIVE';
        const bad = complete(); bad.aliases = {}; settings[DRAFT_KEY] = JSON.stringify(bad);
        const result = await publish({ updated_at: bad.updated_at });
        expect(result.status).toBe(400);
        expect(result.body.message).toContain('Trimester 1');
        const unit = complete(); unit.trimesters.t1.medications[0].unit = 'tablet'; settings[DRAFT_KEY] = JSON.stringify(unit);
        expect((await publish({ updated_at: unit.updated_at })).body.message).toBe('Belum bisa diterbitkan. Trimester 1: Obat 1 (Folavit, satuan master: pcs): satuan resep berbeda dari satuan master; periksa jumlah dan satuan.');
        delete settings[DRAFT_KEY];
        expect((await publish({ updated_at: bad.updated_at })).status).toBe(400);
        expect(settings[PUBLISHED_KEY]).toBe('LIVE');
    });
    test('reports whether the published version still matches the master lists', async () => {
        let masters = { obatActive: 1, unit: 'pcs', bookActive: 1 };
        const base = db.query.getMockImplementation();
        db.query.mockImplementation(async (sql, params) => {
            if (sql.includes('FROM obat')) return [[{ id: 7, name: 'Folavit', price: 1500, unit: masters.unit, is_active: masters.obatActive }]];
            if (sql.includes('FROM tindakan')) return [[{ id: 9, name: 'USG', price: 100000, category: 'LAYANAN', is_active: 1 },
                { id: 1, price: 15000, is_active: 1 }, { id: 4, price: 15000, is_active: masters.bookActive }, { id: 59, price: 15000, is_active: 1 }]];
            return base(sql, params);
        });
        const status = async (role = 'viewer') => request(app).get('/api/estimasi-biaya/published-status').set('Authorization', role);
        expect((await request(app).get('/api/estimasi-biaya/published-status')).status).toBe(401);
        expect((await status('patient')).status).toBe(403);
        // Nothing published yet: nothing to warn about.
        expect((await status()).body.status).toEqual({ published_at: null, complete: true, problems: [] });
        await publish({ updated_at: complete().updated_at });
        const published = JSON.parse(settings[PUBLISHED_KEY]);
        expect((await status()).body.status).toEqual({ published_at: published.published_at, complete: true, problems: [] });
        // The medicine's unit changes and the book tariff is deactivated after publishing.
        masters = { obatActive: 1, unit: 'tablet', bookActive: 0 };
        const broken = (await status()).body.status;
        expect(broken.complete).toBe(false);
        expect(broken.problems).toEqual([
            'Trimester 1: Obat 1 (Folavit, satuan master: tablet): satuan resep berbeda dari satuan master; periksa jumlah dan satuan.',
            'Trimester 2: Obat 1 (Folavit, satuan master: tablet): satuan resep berbeda dari satuan master; periksa jumlah dan satuan.',
            'Trimester 3: Obat 1 (Folavit, satuan master: tablet): satuan resep berbeda dari satuan master; periksa jumlah dan satuan.',
            'Tarif "Buku Kontrol Obstetri" tidak aktif atau belum ada harganya.'
        ]);
        settings[PUBLISHED_KEY] = 'bad JSON';
        const damaged = (await status()).body.status;
        expect(damaged.complete).toBe(false);
        expect(damaged.problems).toHaveLength(1);
    });
    test('a damaged published row never blocks loading the draft', async () => {
        settings[PUBLISHED_KEY] = 'bad JSON';
        const result = await request(app).get('/api/estimasi-biaya/draft').set('Authorization', 'viewer');
        expect(result.status).toBe(200);
        expect(result.body.publication).toEqual({ published_at: null, up_to_date: false });
    });
});
