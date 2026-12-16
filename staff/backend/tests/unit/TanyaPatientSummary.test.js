const fs = require('fs');
const path = require('path');
const { buildSummary, loadTanyaPatientSummary, ageFrom } = require('../../services/TanyaPatientSummary');

describe('Tanya Dokter patient summary', () => {
    const today = new Date(2026, 11, 16);

    test('age counts the birthday in local (WIB) days', () => {
        expect(ageFrom('1990-12-16', today)).toBe(36);
        expect(ageFrom('1990-12-17', today)).toBe(35);
        expect(ageFrom(null, today)).toBeNull();
    });

    test('takes last visit, diagnosis, therapy and planning from the newest visit that has them', () => {
        const visits = [
            { mr_id: 'DRD0300', visit_date: new Date(2026, 11, 10, 9), visit_location: 'klinik_private', mr_category: 'obstetri' },
            { mr_id: 'DRD0200', visit_date: new Date(2026, 10, 1, 9), visit_location: 'rsia_melinda', mr_category: 'obstetri' }
        ];
        const records = [
            { mr_id: 'DRD0300', record_type: 'diagnosis', record_data: JSON.stringify({ diagnosis_utama: 'G1P0000 20 minggu', diagnosis_sekunder: '' }) },
            { mr_id: 'DRD0300', record_type: 'planning', record_data: JSON.stringify({ terapi: '', rencana: 'Kontrol 4 minggu' }) },
            { mr_id: 'DRD0200', record_type: 'planning', record_data: JSON.stringify({ terapi: 'Asam folat 1x1', rencana: 'Kontrol 2 minggu' }) }
        ];
        const summary = buildSummary({ birthDate: '1995-01-20', visits, records, today });
        expect(summary.age).toBe(31);
        expect(summary.last_visit).toMatchObject({ mr_id: 'DRD0300', date: '2026-12-10', category: 'obstetri' });
        expect(summary.last_diagnosis).toMatchObject({ text: 'G1P0000 20 minggu', mr_id: 'DRD0300' });
        expect(summary.last_therapy).toMatchObject({ text: 'Asam folat 1x1', mr_id: 'DRD0200', date: '2026-11-01' });
        expect(summary.last_planning).toMatchObject({ text: 'Kontrol 4 minggu', mr_id: 'DRD0300' });
    });

    test('reads legacy complete records and array therapy, ignores "-"', () => {
        const visits = [{ mr_id: 'DRD0100', visit_date: '2026-01-05' }];
        const records = [{
            mr_id: 'DRD0100',
            record_type: 'complete',
            record_data: { diagnosis: { diagnosis: '-' }, planning: { obat: ['Obat A', 'Obat B'], instruksi: 'USG ulang' } }
        }];
        const summary = buildSummary({ birthDate: null, age: 40, visits, records, today });
        expect(summary.age).toBe(40);
        expect(summary.last_diagnosis).toBeNull();
        expect(summary.last_therapy.text).toBe('Obat A\nObat B');
        expect(summary.last_planning.text).toBe('USG ulang');
    });

    test('a patient without visits gets empty fields', () => {
        const summary = buildSummary({ birthDate: '2000-05-01', visits: [], records: [], today });
        expect(summary.last_visit).toBeNull();
        expect(summary.last_diagnosis).toBeNull();
        expect(summary.visit_count).toBe(0);
    });

    test('loader filters medical records by patient id', async () => {
        const calls = [];
        const db = {
            query: jest.fn(async (sql, params) => {
                calls.push({ sql, params });
                if (/FROM sunday_clinic_records\s+WHERE patient_id = \?\s+ORDER/.test(sql)) {
                    return [[{ mr_id: 'DRD0001', visit_date: '2026-12-01', visit_location: 'klinik_private' }]];
                }
                if (/FROM medical_records/.test(sql)) return [[]];
                return [[{ total: 7 }]];
            })
        };
        const summary = await loadTanyaPatientSummary(db, { id: 'P1', birth_date: null, age: null });
        const recordCall = calls.find(call => /FROM medical_records/.test(call.sql));
        expect(recordCall.sql).toMatch(/patient_id = \? AND mr_id IN \(\?\)/);
        expect(recordCall.params).toEqual(['P1', ['DRD0001']]);
        expect(summary.visit_count).toBe(7);
    });

    test('staff thread endpoint returns the summary and the page renders the DRD history button', () => {
        const route = fs.readFileSync(path.join(__dirname, '../../routes/patient-questions.js'), 'utf8');
        const staffDetail = route.slice(route.indexOf("router.get('/staff/:id'"), route.indexOf("router.post('/staff/:id/reply'"));
        expect(staffDetail).toContain('loadTanyaPatientSummary(db');
        const patientDetail = route.slice(route.indexOf("router.get('/:id', verifyPatientToken"), route.indexOf("router.get('/staff/all'"));
        expect(patientDetail).not.toContain('patient_summary');

        const page = fs.readFileSync(path.join(__dirname, '../../../public/scripts/tanya-dokter.js'), 'utf8');
        expect(page).toContain('tanya-drd-history-btn');
        expect(page).toContain('showPatientMRList');
        expect(page).toContain('Diagnosis terakhir');
        expect(page).toContain('Kontrol terakhir');
    });
});
