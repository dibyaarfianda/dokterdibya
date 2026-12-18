'use strict';

jest.mock('../../db', () => ({ query: jest.fn(), getConnection: jest.fn() }));

const { generateMedicalResume } = require('../../routes/medical-records');
const C = require('../../constants/healthEvents');

let id = 0;
const ev = (kind, event_date, detail, extra = {}) => ({
    id: ++id, kind, event_date, date_precision: 'day', detail, source: 'staff', voided_at: null, ...extra
});
const anamnesa = { metode_kb: 'pil' };
const resume = (events) => generateMedicalResume({}, { anamnesa }, { obat: [], tindakan: [] }, events);
const HEADING = 'Skrining, KB & Vaksin HPV:';

describe('health events in the resume', () => {
    test('prints the block after the Riwayat KB lines', () => {
        const text = resume([
            ev('skrining_serviks', '2026-03-12', { method: 'pap', result: 'normal' }),
            ev('kb_pasang', '2026-03-12', { device: 'iud_tembaga', life_years: 10 }),
            ev('hpv_dosis', '2026-03-12', { dose_no: 1, planned_doses: 3 })
        ]);
        expect(text).toContain(`${HEADING}\n- Pap smear 12 Maret 2026: Normal\n- Pasang IUD tembaga 12 Maret 2026 (masa pakai 10 tahun)\n- Vaksin HPV dosis 1 dari 3: 12 Maret 2026\n`);
        expect(text.indexOf('Metode KB:')).toBeLessThan(text.indexOf(HEADING));
    });

    test('nothing without events, and the default argument still works', () => {
        expect(resume([])).not.toContain(HEADING);
        expect(generateMedicalResume({}, { anamnesa })).not.toContain(HEADING);
    });

    test('kontrol, lepas and lepas pasang', () => {
        const text = resume([
            ev('kb_kontrol', '2026-04-01', {}),
            ev('kb_lepas', '2026-05-02', { replaced: false }),
            ev('kb_lepas', '2026-06-03', { replaced: true })
        ]);
        expect(text).toContain('- Kontrol IUD/implan 1 April 2026\n- Lepas IUD/implan 2 Mei 2026\n- Lepas pasang IUD/implan 3 Juni 2026\n');
    });

    test('note only for staff rows, patient rows are marked, month dates have no day', () => {
        const text = resume([
            ev('skrining_serviks', '2026-03-12', { method: 'iva', result: 'tidak_normal', note: 'Lesi di jam 6' }),
            ev('skrining_serviks', '2024-01-01', { method: 'pap', result: 'tidak_tahu', note: 'rahasia' },
                { source: 'patient', date_precision: 'month' })
        ]);
        expect(text).toContain('- IVA 12 Maret 2026: Tidak normal\n  Catatan: Lesi di jam 6\n');
        expect(text).toContain('- Pap smear Januari 2024: Tidak tahu (menurut pasien)\n');
        expect(text).not.toContain('rahasia');
    });

    test('a patient row covered by a staff row of the same kind is not printed twice', () => {
        const text = resume([
            ev('skrining_serviks', '2026-03-12', { method: 'pap', result: 'normal' }),
            ev('skrining_serviks', '2026-03-10', { method: 'pap', result: 'normal' }, { source: 'patient' })
        ]);
        expect(text.match(/Pap smear/g)).toHaveLength(1);
        expect(text).not.toContain('menurut pasien');
    });

    test('every printed word comes from constants/healthEvents.js', () => {
        for (const [method, label] of Object.entries(C.METHOD_LABELS)) {
            for (const [result, resultLabel] of Object.entries(C.RESULT_LABELS)) {
                expect(resume([ev('skrining_serviks', '2026-03-12', { method, result })]))
                    .toContain(`- ${label} 12 Maret 2026: ${resultLabel}\n`);
            }
        }
        for (const [device, label] of Object.entries(C.DEVICE_LABELS)) {
            expect(resume([ev('kb_pasang', '2026-03-12', { device, life_years: 7 })]))
                .toContain(`- Pasang ${label} 12 Maret 2026 (masa pakai 7 tahun)\n`);
        }
    });
});
