const express = require('express');
const http = require('http');
const { createPatientWhatsAppConsent, maskPhone } = require('../../services/PatientWhatsAppConsent');
const { createPatientWhatsAppConsentRouter } = require('../../routes/patient-whatsapp-consent');
const { isPatientAllowedRoute } = require('../../security/patientRouteAccess');

const whatsapp = { formatPhoneNumber: p => (p ? ('62' + String(p).replace(/\D/g, '').replace(/^62/, '').replace(/^0/, '')) : null) };

function fakeDb(patient) {
    const calls = [];
    return {
        calls,
        async query(sql, params) {
            calls.push({ sql, params });
            if (/^\s*SELECT/i.test(sql)) return [patient ? [patient] : []];
            return [{ affectedRows: 1 }];
        }
    };
}

describe('maskPhone', () => {
    test.each([
        ['081234567890', '0812••••7890'],
        ['6281234567890', '0812••••7890'],
        ['+6281234567890', '0812••••7890'],
        ['81234567890', '0812••••7890'],
        ['08123456', null],
        ['', null],
        [null, null]
    ])('%s', (input, expected) => expect(maskPhone(input)).toBe(expected));
});

describe('PatientWhatsAppConsent service', () => {
    test('getConsent returns null for a never-asked patient', async () => {
        const svc = createPatientWhatsAppConsent({ db: fakeDb({ wa_consent: null, phone: '081234567890' }), whatsapp });
        expect(await svc.getConsent(5)).toEqual({ consent: null, phone_masked: '0812••••7890' });
    });

    test('getConsent maps 1/0 and no number', async () => {
        let svc = createPatientWhatsAppConsent({ db: fakeDb({ wa_consent: 1, phone: null }), whatsapp });
        expect(await svc.getConsent(5)).toEqual({ consent: true, phone_masked: null });
        svc = createPatientWhatsAppConsent({ db: fakeDb({ wa_consent: 0, phone: '081234567890' }), whatsapp });
        expect((await svc.getConsent(5)).consent).toBe(false);
    });

    test('unknown patient is 404', async () => {
        const svc = createPatientWhatsAppConsent({ db: fakeDb(null), whatsapp });
        await expect(svc.getConsent(5)).rejects.toMatchObject({ status: 404 });
    });

    test('set true writes consent and clears the opt-out', async () => {
        const db = fakeDb({ wa_consent: null, phone: '081234567890' });
        const svc = createPatientWhatsAppConsent({ db, whatsapp });
        const out = await svc.setConsent(5, { consent: true, source: 'profile' });
        expect(out).toEqual({ consent: true, phone_masked: '0812••••7890' });
        const upd = db.calls.find(c => /UPDATE patients/i.test(c.sql));
        expect(upd.sql).toMatch(/wa_consent = \?/);
        expect(upd.sql).toMatch(/wa_consent_at = NOW\(\)/);
        expect(upd.params).toEqual([1, 'profile', 5]);
        const del = db.calls.find(c => /DELETE FROM wa_opt_outs/i.test(c.sql));
        expect(del.params).toEqual(['6281234567890']);
    });

    test('set false writes 0 and issues no DELETE', async () => {
        const db = fakeDb({ wa_consent: 1, phone: '081234567890' });
        const svc = createPatientWhatsAppConsent({ db, whatsapp });
        const out = await svc.setConsent(5, { consent: false, source: 'prompt' });
        expect(out.consent).toBe(false);
        expect(db.calls.find(c => /UPDATE patients/i.test(c.sql)).params).toEqual([0, 'prompt', 5]);
        expect(db.calls.some(c => /DELETE/i.test(c.sql))).toBe(false);
    });

    test('invalid source (including stop) and non-boolean consent are rejected without writes', async () => {
        const db = fakeDb({ wa_consent: null, phone: '081234567890' });
        const svc = createPatientWhatsAppConsent({ db, whatsapp });
        await expect(svc.setConsent(5, { consent: true, source: 'stop' })).rejects.toMatchObject({ status: 400, code: 'INVALID_SOURCE' });
        await expect(svc.setConsent(5, { consent: true })).rejects.toMatchObject({ code: 'INVALID_SOURCE' });
        await expect(svc.setConsent(5, { consent: 'true', source: 'booking' })).rejects.toMatchObject({ status: 400, code: 'INVALID_CONSENT' });
        await expect(svc.setConsent(5, { source: 'booking' })).rejects.toMatchObject({ code: 'INVALID_CONSENT' });
        expect(db.calls).toHaveLength(0);
    });

    test('consent true without a number is NO_PHONE; false still allowed', async () => {
        const db = fakeDb({ wa_consent: null, phone: '' });
        const svc = createPatientWhatsAppConsent({ db, whatsapp: { formatPhoneNumber: () => null } });
        await expect(svc.setConsent(5, { consent: true, source: 'booking' }))
            .rejects.toMatchObject({ status: 400, code: 'NO_PHONE', message: 'Lengkapi nomor WhatsApp di profil terlebih dahulu.' });
        expect(db.calls.some(c => /UPDATE/i.test(c.sql))).toBe(false);
        await expect(svc.setConsent(5, { consent: false, source: 'booking' })).resolves.toMatchObject({ consent: false });
    });
});

describe('patient-whatsapp-consent routes', () => {
    async function call(method, body, service, { patientId = 7 } = {}) {
        const app = express();
        app.use(express.json());
        const verify = (req, res, next) => { req.patient = { id: patientId }; next(); };
        app.use('/c', createPatientWhatsAppConsentRouter({ service, verifyPatientToken: verify, logger: { error() {} } }));
        const server = http.createServer(app).listen(0);
        try {
            const { port } = server.address();
            const res = await fetch(`http://127.0.0.1:${port}/c?patient_id=99`, {
                method,
                headers: { 'Content-Type': 'application/json' },
                body: body ? JSON.stringify(body) : undefined
            });
            return { status: res.status, headers: res.headers, json: await res.json() };
        } finally { server.close(); }
    }

    test('GET uses the token id, no-cache headers', async () => {
        const seen = [];
        const r = await call('GET', null, { getConsent: async id => { seen.push(id); return { consent: null, phone_masked: null }; } });
        expect(r.status).toBe(200);
        expect(r.json).toEqual({ success: true, consent: null, phone_masked: null });
        expect(seen).toEqual([7]);
        expect(r.headers.get('cache-control')).toMatch(/no-store/);
        expect(r.headers.get('pragma')).toBe('no-cache');
        expect(r.headers.get('expires')).toBe('0');
    });

    test('PUT ignores a body patient id and passes consent/source', async () => {
        const seen = [];
        const r = await call('PUT', { consent: true, source: 'booking', patient_id: 99 }, {
            setConsent: async (id, o) => { seen.push([id, o]); return { consent: true, phone_masked: '0812••••7890' }; }
        });
        expect(r.json.consent).toBe(true);
        expect(seen).toEqual([[7, { consent: true, source: 'booking' }]]);
    });

    test('service errors keep status/code; unexpected errors do not leak', async () => {
        const { PatientWhatsAppConsentError } = require('../../services/PatientWhatsAppConsent');
        let r = await call('PUT', {}, { setConsent: async () => { throw new PatientWhatsAppConsentError(400, 'INVALID_SOURCE', 'Sumber tidak valid.'); } });
        expect(r.status).toBe(400);
        expect(r.json).toEqual({ success: false, code: 'INVALID_SOURCE', message: 'Sumber tidak valid.' });
        r = await call('GET', null, { getConsent: async () => { throw new Error('secret db detail'); } });
        expect(r.status).toBe(500);
        expect(JSON.stringify(r.json)).not.toMatch(/secret/);
    });
});

describe('whitelist', () => {
    test('allows GET and PUT, refuses DELETE and POST', () => {
        expect(isPatientAllowedRoute('GET', '/api/patient/whatsapp-consent')).toBe(true);
        expect(isPatientAllowedRoute('PUT', '/api/patient/whatsapp-consent')).toBe(true);
        expect(isPatientAllowedRoute('DELETE', '/api/patient/whatsapp-consent')).toBe(false);
        expect(isPatientAllowedRoute('POST', '/api/patient/whatsapp-consent')).toBe(false);
    });
});
