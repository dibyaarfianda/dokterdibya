'use strict';

// POP-Q of Pemeriksaan Ginekologi: reading the form, the resume lines, the PDF and publishing it.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { read } = require('../../../public/scripts/popq/popq-exam.js');
const { PRESETS } = require('../../../public/scripts/popq/popq-logic.js');
const { buildPopqReportPdf, longDate, ageAt } = require('../../services/popq/PopqReportPdf');
const { createPopqReportService } = require('../../services/popq/PopqReportService');
const { generateMedicalResume } = require('../../routes/medical-records');
const pdfGenerator = require('../../utils/pdf-generator');

const values = { Aa: 1, Ba: 2, C: -5, gh: 4, pb: 2.5, tvl: 10, Ap: -1, Bp: -1, D: -7 };
const popq = (extra = {}) => ({ enabled: true, uterus: true, values: { ...values, ...extra } });
const DOCTOR = 'UDZAQUCQWZ';

describe('reading the form', () => {
    test('off, incomplete and ready', () => {
        expect(read(undefined).state).toBe('off');
        expect(read({ ...popq(), enabled: false }).state).toBe('off');
        expect(read({ enabled: true, uterus: null, values: {} }).missing).toHaveLength(10);
        expect(read(popq({ Ba: null }))).toMatchObject({ state: 'incomplete', missing: ['Ba'], v: null });
        expect(read(popq())).toMatchObject({ state: 'ready', v: { uterus: true, Aa: 1, D: -7 } });
    });
    test('D is not needed without a uterus, and a stored D is dropped', () => {
        expect(read({ ...popq(), uterus: false })).toMatchObject({ state: 'ready', v: { D: null } });
        expect(read(popq({ D: null })).missing).toEqual(['D']);
    });
    test('refuses values outside the scale', () => {
        for (const bad of [4, -3.5, 0.3, '1', NaN]) expect(read(popq({ Aa: bad })).missing).toEqual(['Aa']);
    });
});

describe('resume', () => {
    test('prints POP-Q under the gynecology exam, also without exam text', () => {
        const text = generateMedicalResume({}, { pemeriksaan_ginekologi: { content: '', popq: popq() } });
        expect(text).toContain('IV. PEMERIKSAAN GINEKOLOGI');
        expect(text).toContain('- Aa +1, Ba +2, C -5\n- gh 4, pb 2,5, tvl 10\n- Ap -1, Bp -1, D -7\n- Uterus: ada\n');
        expect(text).toContain('Prolaps organ panggul stadium 3. Tepi terdepan: dinding anterior, 2 cm di bawah himen (+2 cm).');
    });
    test('prints the note of the doctor', () => {
        const text = generateMedicalResume({}, { pemeriksaan_ginekologi: { popq: { ...popq(), note: ' Nyeri  \r\n\r\n saat mengejan ' } } });
        expect(text).toContain('(+2 cm).\nCatatan: Nyeri\nsaat mengejan\n');
    });
    test('keeps every minus sign in the PDF text', () => {
        const text = generateMedicalResume({}, { pemeriksaan_ginekologi: { popq: popq() } });
        expect(text).not.toMatch(/[\u2212\u2060]/);
        expect(pdfGenerator.sanitizeTextForPdf(text)).toContain('Ap -1, Bp -1, D -7');
    });
    test('prints nothing when POP-Q is off or incomplete', () => {
        for (const p of [undefined, { ...popq(), enabled: false }, popq({ C: null })]) {
            expect(generateMedicalResume({}, { pemeriksaan_ginekologi: { content: 'Portio licin', popq: p } })).not.toContain('POP-Q');
        }
    });
});

describe('PDF', () => {
    test('one page for every example, signed or not', async () => {
        const meta = { patientName: 'Nama Pasien Yang Sangat Panjang Untuk Menguji Pemotongan Teks', mrId: 'DRD1', birthDate: '1983-03-16', visitDate: '2026-12-29', examiner: 'dr. X', parity: '' };
        for (const preset of PRESETS) {
            const pdf = await buildPopqReportPdf({ values: preset.values, meta });
            expect(pdf.toString('latin1').match(/\/Type \/Page\b/g)).toHaveLength(1);
        }
    }, 30000);
    test('a full note of 500 characters or many lines still fits on the page', async () => {
        const meta = { patientName: 'A', mrId: 'DRD1', visitDate: '2026-12-29', examiner: 'dr. X' };
        for (const note of ['W'.repeat(30).concat(' ').repeat(16).slice(0, 500), 'baris\n'.repeat(83).trim()]) {
            const pdf = await buildPopqReportPdf({ values: PRESETS[0].values, meta: { ...meta, note } });
            expect(pdf.toString('latin1').match(/\/Type \/Page\b/g)).toHaveLength(1);
        }
    });
    test('dates never move with the time zone', () => {
        expect(longDate('2026-03-01')).toBe('1 Maret 2026');
        expect(longDate(null)).toBe('');
        expect(ageAt('1983-03-16', '2026-03-15')).toBe(' (42 tahun)');
        expect(ageAt('1983-03-16', '2026-03-16')).toBe(' (43 tahun)');
    });
});

describe('publishing', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'popq-sign-'));
    fs.writeFileSync(path.join(dir, `${DOCTOR}.png`), 'signature');
    afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

    function setup({ visit = {}, exam = popq(), actor = DOCTOR, revisions, env = {}, resume = [{ id: 9 }], uploadError } = {}) {
        const calls = [];
        const query = jest.fn(async (sql, params) => {
            calls.push([sql.replace(/\s+/g, ' ').trim(), params]);
            if (/FROM sunday_clinic_records r JOIN/.test(sql)) return [[{ id: 5, patient_id: 'P1', mr_category: 'gyn_special', visit_location: 'klinik_private', visit_date: '2026-12-29', full_name: 'A', birth_date: '1983-03-16', ...visit }]];
            if (/record_type IN/.test(sql)) return [exam ? [{ record_type: 'pemeriksaan_ginekologi', record_data: JSON.stringify({ popq: exam }), doctor_name: 'Bidan B', version: 3 },
                { record_type: 'anamnesa', record_data: { gravida: '2', para: '2', abortus: '-' } }] : []];
            if (/medical_record_revisions/.test(sql)) return [revisions || [{ actor_id: actor, changed_paths: '[""]' }]];
            if (/record_type = 'resume_medis'/.test(sql)) return [resume];
            return [{ affectedRows: 1 }];
        });
        const connection = { query, beginTransaction: jest.fn(), commit: jest.fn(), rollback: jest.fn(), release: jest.fn() };
        const buildPdf = jest.fn(async () => Buffer.from('%PDF'));
        const uploadBuffer = jest.fn(async () => { if (uploadError) throw uploadError; });
        const service = createPopqReportService({ db: { query, getConnection: async () => connection }, r2Storage: { uploadBuffer }, buildPdf,
            logger: { warn: jest.fn(), error: jest.fn() }, env: { POPQ_REPORT_LIVE: 'true', DOCTOR_SIGNATURE_DIR: dir, ...env } });
        const ran = pattern => calls.filter(([sql]) => pattern.test(sql));
        return { service, buildPdf, uploadBuffer, connection, ran };
    }

    test('publishes a signed report when the doctor saved the examination', async () => {
        const t = setup({ exam: { ...popq(), note: 'Kontrol 3 bulan ' } });
        expect(await t.service.sync('DRD1')).toBe('published');
        const input = t.buildPdf.mock.calls[0][0];
        expect(input.meta.note).toBe('Kontrol 3 bulan');
        expect(input.signature.toString()).toBe('signature');
        expect(input.meta).toMatchObject({ examiner: 'dr. Dibya Arfianda, SpOG, M.Ked.Klin.', parity: 'G2 P2', visitDate: '2026-12-29', birthDate: '1983-03-16' });
        expect(t.ran(/^DELETE FROM patient_documents/)).toHaveLength(1);
        expect(t.ran(/^INSERT INTO patient_documents/)[0][1].slice(0, 3)).toEqual(['P1', 'DRD1', 'popq_report']);
        expect(t.connection.commit).toHaveBeenCalled();
    });
    test('never signs for another staff member', async () => {
        for (const actor of ['BIDAN00001', '', '../UDZAQUCQWZ', 'constructor']) {
            const t = setup({ actor });
            expect(await t.service.sync('DRD1')).toBe('published');
            expect(t.buildPdf.mock.calls[0][0]).toMatchObject({ signature: null, meta: { examiner: 'Bidan B' } });
        }
    });
    test('someone else may correct the date or the text; a changed POP-Q loses the signature', async () => {
        const doctor = { actor_id: DOCTOR, changed_paths: '["/content","/saved_at"]' };
        const signed = async revisions => {
            const t = setup({ revisions });
            expect(await t.service.sync('DRD1')).toBe('published');
            return Boolean(t.buildPdf.mock.calls[0][0].signature);
        };
        const other = paths => ({ actor_id: 'BIDAN00001', changed_paths: JSON.stringify(paths) });
        for (const paths of [['/record_datetime', '/record_date', '/record_time'], ['/content'], ['/content', '/saved_at']]) {
            expect(await signed([other(paths), doctor])).toBe(true);
        }
        for (const paths of [['/popq'], ['/popq/values/Aa'], ['/popq/note', '/record_date'], ['/content', '/popq/values/C'], [''], []]) {
            expect(await signed([other(paths), doctor])).toBe(false);
        }
        expect(await signed([other(['/content']), other(['/popq/values/Aa']), doctor])).toBe(false);
        expect(await signed([doctor, other([''])])).toBe(true);
        expect(await signed([{ ...doctor, changed_paths: ['/record_date'] }, other([''])])).toBe(false);
        expect(await signed([])).toBe(false);
    });
    test('a missing signature image leaves the line blank', async () => {
        const t = setup({ env: { DOCTOR_SIGNATURE_DIR: '/nonexistent' } });
        expect(await t.service.sync('DRD1')).toBe('published');
        expect(t.buildPdf.mock.calls[0][0].signature).toBeNull();
    });
    test('gate: closed, pilot and open', async () => {
        expect(await setup({ env: { POPQ_REPORT_LIVE: '' } }).service.sync('DRD1')).toBe('not_open');
        expect(await setup({ env: { POPQ_REPORT_PATIENTS: 'P2, P3' } }).service.sync('DRD1')).toBe('not_open');
        expect(await setup({ env: { POPQ_REPORT_PATIENTS: 'P2, P1' } }).service.sync('DRD1')).toBe('published');
    });
    test('off or incomplete removes an earlier report', async () => {
        for (const [exam, status] of [[{ ...popq(), enabled: false }, 'none'], [popq({ C: null }), 'incomplete'], [null, 'none']]) {
            const t = setup({ exam });
            expect(await t.service.sync('DRD1')).toBe(status);
            expect(t.ran(/^DELETE FROM patient_documents/)).toHaveLength(1);
            expect(t.buildPdf).not.toHaveBeenCalled();
        }
    });
    test('only gynecology visits of Klinik Privat', async () => {
        for (const visit of [{ visit_location: 'rsia_melinda' }, { mr_category: 'obstetri' }]) {
            const t = setup({ visit });
            expect(await t.service.sync('DRD1')).toBe('none');
            expect(t.uploadBuffer).not.toHaveBeenCalled();
        }
    });
    test('a failed upload is reported and removes the outdated report', async () => {
        const t = setup({ uploadError: new Error('r2') });
        expect(await t.service.sync('DRD1')).toBe('failed');
        expect(t.ran(/^DELETE FROM patient_documents/)).toHaveLength(1);
        expect(t.ran(/^INSERT/)).toHaveLength(0);
    });
    test('publishes nothing when the resume was reset meanwhile', async () => {
        const t = setup({ resume: [] });
        expect(await t.service.sync('DRD1')).toBe('none');
        expect(t.ran(/^INSERT/)).toHaveLength(0);
    });
});
