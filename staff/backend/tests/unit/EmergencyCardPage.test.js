const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '../../../../');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

function loadView() {
    const src = read('public/scripts/emergency-card-view.js').replace(/^export /gm, '');
    return new Function(`${src}; return { renderCard, cardTextLines, formatDay, formatMoment, pngFileName };`)();
}

const line = (key, label, value, extra = {}) => ({
    key, label, value, empty: false, source: null, old: false, wide: false, ...extra
});

function sampleCard(overrides = {}) {
    return {
        patient: { id: 'P2026000', name: 'Ny. Contoh Pasien', birth_date: '1996-03-14', age_years: 30 },
        headline: {
            state: 'Sedang hamil, usia kehamilan hari ini',
            big: '31 minggu 4 hari',
            old: false,
            pairs: [{ label: 'HPL', value: '15 Feb 2027' }, { label: 'Gravida, para, abortus', value: 'G2 P1 A0' }]
        },
        warnings: [
            line('drug_allergy', 'Alergi obat', 'Amoksisilin, ruam kulit', { source: 'Anamnesa 12 Des 2026' }),
            line('operations', 'Riwayat operasi', 'SC 1 kali', { source: 'Riwayat kehamilan' })
        ],
        fields: [
            line('fetus_count', 'Jumlah janin', 'Tunggal', { source: 'USG 12 Des 2026' }),
            line('placenta', 'Plasenta', 'Korpus belakang', { source: 'USG 12 Des 2026', wide: true }),
            line('blood_group', 'Golongan darah', 'Belum tercatat', { empty: true }),
            line('blood_pressure', 'Tensi terakhir', '110/70 mmHg', { source: '3 Mar 2026', old: true })
        ],
        footer: { visit_date: '2026-12-12', doctor: 'dr. Dibya' },
        ...overrides
    };
}

describe('emergency card view', () => {
    const view = loadView();

    test('escapes every value that comes from the record', () => {
        const card = sampleCard();
        card.patient.name = '<script>alert(1)</script>';
        card.warnings[0].value = '<img src=x onerror=1>';
        card.warnings[0].source = '<b>x</b>';
        card.headline.big = '<i>diag</i>';
        card.headline.pairs[0].value = '"><svg>';
        card.footer.doctor = '<u>dr</u>';
        const html = view.renderCard(card, {});
        expect(html).not.toMatch(/<script>|<img |<b>x|<i>diag|<svg>|<u>dr/);
        expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    });

    test('prints the "Baca dulu" block with the warnings inside it', () => {
        const html = view.renderCard(sampleCard(), {});
        const block = html.slice(html.indexOf('class="first"'), html.indexOf('class="grid"'));
        expect(block).toContain('Baca dulu');
        expect(block).toContain('Alergi obat');
        expect(block).toContain('Riwayat operasi');
        expect(block).not.toContain('Jumlah janin');
    });

    test('numbers the lines 1..n over warnings then fields, with no gap', () => {
        const html = view.renderCard(sampleCard(), {});
        const numbers = [...html.matchAll(/<span class="no">(\d+)<\/span>/g)].map((m) => Number(m[1]));
        expect(numbers).toEqual([1, 2, 3, 4, 5, 6]);
    });

    test('marks an old line with "Data lama." and an empty one with the empty class', () => {
        const html = view.renderCard(sampleCard(), {});
        expect(html).toMatch(/<span class="old">Data lama\.<\/span> 3 Mar 2026/);
        expect(html).toMatch(/<div class="val empty">Belum tercatat<\/div>/);
        expect((html.match(/Data lama\./g) || []).length).toBe(1);
    });

    test('marks an old headline diagnosis', () => {
        const card = sampleCard({
            headline: { state: 'Tidak ada kehamilan berjalan yang tercatat di klinik, diagnosis terakhir', big: 'Mioma uteri', old: true, pairs: [] }
        });
        const html = view.renderCard(card, {});
        expect(html).toMatch(/class="big long"/);
        expect(html).toMatch(/Mioma uteri[\s\S]{0,120}Data lama\./);
    });

    test('a wide field spans the grid', () => {
        expect(view.renderCard(sampleCard(), {})).toMatch(/class="field wide"[\s\S]{0,200}Plasenta/);
    });

    test('the subtitle depends on who reads it', () => {
        expect(view.renderCard(sampleCard(), {})).toContain('Ringkasan medis untuk bidan/dokter jaga');
        expect(view.renderCard(sampleCard(), { publicView: true }))
            .toContain('Ringkasan medis dari Klinik Privat dr. Dibya, Kediri');
    });

    test('prints birth date, age, patient number and the footer', () => {
        const html = view.renderCard(sampleCard(), {});
        expect(html).toContain('14 Mar 1996');
        expect(html).toContain('(30 tahun)');
        expect(html).toContain('P2026000');
        expect(html).toMatch(/Data dari kunjungan terakhir <b>12 Des 2026<\/b>, Klinik Privat\./);
        expect(html).toMatch(/Dokter yang merawat <b>dr\. Dibya<\/b>/);
    });

    test('leaves out what is missing instead of printing empty labels', () => {
        const card = sampleCard({ footer: null });
        card.patient.birth_date = null;
        card.patient.age_years = null;
        card.headline = { state: 'Tidak ada kehamilan berjalan yang tercatat di klinik', big: null, old: false, pairs: [] };
        const html = view.renderCard(card, {});
        expect(html).not.toContain('Lahir');
        expect(html).not.toContain('class="big');
        expect(html).not.toContain('class="pair"');
        expect(html).not.toContain('Data dari kunjungan terakhir');
        expect(html).not.toMatch(/null|undefined/);
    });

    test('has no buttons: the pages add their own', () => {
        expect(view.renderCard(sampleCard(), {})).not.toMatch(/<button/);
    });

    test('text lines for the picture carry every line, its number and the warnings first', () => {
        const lines = view.cardTextLines(sampleCard());
        const text = lines.map((l) => l.text).join('\n');
        expect(text).toContain('Ny. Contoh Pasien');
        expect(text).toContain('31 minggu 4 hari');
        expect(text).toContain('Baca dulu');
        expect(text.indexOf('Alergi obat')).toBeLessThan(text.indexOf('Jumlah janin'));
        expect(text).toMatch(/1\s+Alergi obat/);
        expect(text).toMatch(/6\s+Tensi terakhir/);
        expect(text).toContain('Data lama. 3 Mar 2026');
        expect(text).not.toMatch(/null|undefined/);
    });

    describe('chronology', () => {
        const timeline = {
            condition: { text: 'Hipertensi gestasional. Terapi <b>Metildopa</b>.', until: '2026-12-12', old: false },
            first_date: '2026-07-03', last_date: '2026-12-12', ai: true,
            visits: [
                { date: '2026-07-03', ga: '8 minggu', bp: '110/70', diagnosis: 'G2P1A0 8 minggu', text: 'Keluhan mual.' },
                { date: '2026-12-12', ga: null, bp: null, diagnosis: null, text: null }
            ]
        };

        test('stands after "Baca dulu", is escaped, says that it was chosen automatically, and is not numbered', () => {
            const html = view.renderCard(sampleCard({ timeline }), {});
            expect(html.indexOf('Kondisi saat ini')).toBeGreaterThan(html.indexOf('Riwayat operasi'));
            expect(html.indexOf('Kronologi kunjungan')).toBeGreaterThan(html.indexOf('Tensi terakhir'));
            expect(html).toContain('Terapi &lt;b&gt;Metildopa&lt;/b&gt;.');
            expect(html).toContain('Dipilih otomatis dari rekam medis dengan kata-kata aslinya, sampai kunjungan 12 Des 2026.');
            expect(html).toContain('2 kunjungan di Klinik Privat, 3 Jul 2026 sampai 12 Des 2026.');
            expect(html).toContain('Tidak ada catatan yang dapat ditampilkan.');
            expect([...html.matchAll(/<span class="no">(\d+)<\/span>/g)].map((m) => Number(m[1]))).toEqual([1, 2, 3, 4, 5, 6]);
            expect(html).not.toMatch(/null|undefined|<p[ >]/);
            expect(html).not.toMatch(/\bAI\b/);
        });

        test('every line of the condition is a block of its own, and escaped', () => {
            const html = view.renderCard(sampleCard({ timeline: { ...timeline, condition: { ...timeline.condition, text: 'Satu.\nDua <i>.' } } }), {});
            expect(html).toContain('<div class="now-line">Satu.</div><div class="now-line">Dua &lt;i&gt;.</div>');
        });

        test('an old last visit is not called "saat ini"', () => {
            const html = view.renderCard(sampleCard({ timeline: { ...timeline, condition: { ...timeline.condition, old: true } } }), {});
            expect(html).toContain('Kondisi pada kunjungan terakhir');
            expect(html).not.toContain('Kondisi saat ini');
        });

        test('without a choice nothing claims to be chosen, and a card without a chronology has none', () => {
            const html = view.renderCard(sampleCard({ timeline: { ...timeline, condition: null, ai: false } }), {});
            expect(html).toContain('Kronologi kunjungan');
            expect(html).not.toMatch(/\bAI\b|otomatis/);
            expect(view.renderCard(sampleCard(), {})).not.toMatch(/Kronologi|Kondisi/);
        });

        test('the picture carries it too, with its source', () => {
            const text = view.cardTextLines(sampleCard({ timeline })).map((l) => l.text).join('\n');
            expect(text).toContain('Kondisi saat ini');
            expect(text).toContain('Dipilih otomatis dari rekam medis');
            expect(text).not.toMatch(/\bAI\b/);
            expect(text).toContain('3 Jul 2026, 8 minggu, 110/70 mmHg');
            expect(text).not.toMatch(/null|undefined/);
        });
    });

    test('formats days and moments in WIB, whatever the device zone', () => {
        expect(view.formatDay('1996-03-14')).toBe('14 Mar 1996');
        expect(view.formatDay('')).toBe('');
        // 18:52 UTC on 18 Dec is 01.52 WIB on 19 Dec.
        expect(view.formatMoment('2026-12-18T18:52:00.000Z')).toBe('19 Des 2026 pukul 01.52 WIB');
        expect(view.formatMoment('nonsense')).toBe('');
        expect(view.pngFileName(new Date('2026-12-18T18:52:00.000Z'))).toBe('kartu-darurat-2026-12-19.png');
    });
});

describe('emergency card pages', () => {
    const pages = ['public/kartu-darurat.html', 'public/kartu.html'];

    test.each(pages)('%s locks the viewport, uses no vh and no dr. Dibya logo', (file) => {
        const html = read(file);
        expect(html).toMatch(/<meta name="viewport" content="[^"]*maximum-scale=1\.0, user-scalable=no/);
        expect(html).not.toMatch(/\d(vh|dvh|svh|lvh)\b/);
        expect(html).not.toMatch(/dibya[a-z]*logo|logodibya/i);
    });

    test('the stylesheet uses no vh either', () => {
        expect(read('public/styles/emergency-card.css')).not.toMatch(/\d(vh|dvh|svh|lvh)\b/);
    });

    test('the public page is not indexed and loads nothing that knows the reader', () => {
        const html = read('public/kartu.html');
        expect(html).toMatch(/<meta name="robots" content="noindex/);
        expect(html).toMatch(/<meta name="referrer" content="no-referrer">/);
        expect(html).not.toMatch(/patient-session|socket|push|analytics|gtag|tracking|patient-tool-shell|sw\.js|manifest/i);
        const scripts = [...html.matchAll(/<script[^>]*src="([^"]+)"/g)].map((m) => m[1]);
        // The shared date formatter is required on every page (displayDateTimeContract); it holds no session.
        const allowed = ['/scripts/kartu.js', '/scripts/date-time-format.js', '/scripts/date-time-inputs.js'];
        expect(scripts.filter((src) => !allowed.some((ok) => src.startsWith(ok)))).toEqual([]);
    });

    test('the public page script sends the code in the body, then drops it from the address', () => {
        const js = read('public/scripts/kartu.js');
        expect(js).toMatch(/\/api\/emergency-card\/open/);
        expect(js).toMatch(/history\.replaceState/);
        expect(js).not.toMatch(/localStorage|sessionStorage|document\.cookie/);
        expect(js).toContain('Kode tidak berlaku. Minta pasien membuat kode baru.');
    });

    test('the patient page uses the native shell and the patient endpoints', () => {
        const html = read('public/kartu-darurat.html');
        expect(html).toMatch(/class="home-sections-locked patient-tool-shell"/);
        expect(html).toContain('id="emergency-card"');
        const js = read('public/scripts/kartu-darurat.js');
        expect(js).toMatch(/\/api\/patient\/emergency-card/);
        expect(js).toContain('Kartu darurat belum dibuka untuk akun Anda.');
        expect(js).toContain('Coba lagi');
        expect(js).toContain('Cabut akses sekarang');
    });
});
