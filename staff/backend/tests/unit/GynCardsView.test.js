const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '../../../../');
const SRC = fs.readFileSync(path.join(root, 'public/scripts/gyn-cards-view.js'), 'utf8').replace(/^export /gm, '');
const mod = new Function(`${SRC}; return { APPROVED_STATIC_CONTENT, homeLines, renderPage, saveFirstPeriod, formatDate, formatDayDate, formatMonth, renderHealthCards, healthEntries, addHistoryRow };`)();

const entry = (over = {}) => ({
    mr_id: 'DRD0101', date: '2027-01-09', location_label: 'Klinik Privat', kesan: 'Rahim normal',
    lines: [{ key: 'rahim', label: 'Rahim', value: 'Antefleksi', previous: null }], ...over
});
const base = (over = {}) => ({
    success: true, available: true, age_group: '20_39', kontrol: null, cycle: null,
    usg: { latest: null, history: [] }, ...over
});
const byId = (lines, id) => lines.find((l) => l.id === id);

describe('date formats', () => {
    test('long and day formats from calendar parts', () => {
        expect(mod.formatDate('2027-01-09')).toBe('9 Januari 2027');
        expect(mod.formatDayDate('2027-01-09')).toBe('Sabtu, 9 Januari 2027');
    });
});

describe('homeLines', () => {
    test('kontrol states', () => {
        const mk = (kontrol) => byId(mod.homeLines(base({ kontrol })), 'kontrol');
        const today = mk({ date: '2027-01-09', state: 'upcoming', days: 0, booking_date: null });
        expect(today.title).toBe('Kontrol berikutnya');
        expect(today.desc).toContain('Hari ini');
        expect(today.action).toEqual({ label: 'Booking', href: '/booking-klinik.html' });
        expect(mk({ date: '2027-01-09', state: 'upcoming', days: 5, booking_date: null }).desc).toContain('5 hari lagi');
        const booked = mk({ date: '2027-01-02', state: 'booked', days: -3, booking_date: '2027-01-20' });
        expect(booked.desc).toContain('Sudah booking: 20 Januari 2027');
        expect(booked.desc).not.toMatch(/hari lagi|Hari ini/);
        expect(booked.action).toEqual({ label: 'Lihat', href: '/kesehatan-saya.html' });
        const overdue = mk({ date: '2027-01-02', state: 'overdue', days: -7, booking_date: null });
        expect(overdue.title).toBe('Jadwal kontrol sudah lewat');
        expect(overdue.action.href).toBe('/booking-klinik.html');
    });

    test('cycle with no data is a card with the invitation and the calendar button', () => {
        const line = byId(mod.homeLines(base({ cycle: { source: null, can_log: 'page' } })), 'cycle');
        expect(line.card).toBe(true);
        expect(line.title).toBe('Siklus haid');
        expect(line.value).toBeNull();
        expect(line.details).toEqual(['Catat hari pertama haid terakhir Anda']);
        expect(line.action).toEqual({ label: 'Kalender Kesuburan', href: '/fertility-calendar.html' });
        expect(line.log).toBe(false);
    });

    test('cycle with data is a card tied to Kalender Kesuburan', () => {
        const cycle = { source: 'patient', source_date: '2027-01-01', last_period: '2027-01-01', cycle_day: 9, next_period: '2027-01-29', average_days: 28, predict: true, can_log: 'page' };
        const line = byId(mod.homeLines(base({ cycle })), 'cycle');
        expect(line.value).toBe('Hari ke-9');
        expect(line.details).toEqual(['Haid terakhir 1 Januari 2027', 'Perkiraan haid berikutnya ± 29 Januari 2027', 'Rata-rata siklus 28 hari']);
        expect(line.action).toEqual({ label: 'Kalender Kesuburan', href: '/fertility-calendar.html' });
        const noNext = byId(mod.homeLines(base({ cycle: { ...cycle, next_period: null, average_days: null } })), 'cycle');
        expect(noNext.details).toEqual(['Haid terakhir 1 Januari 2027']);
    });

    test('cycle from the clinic names its source', () => {
        const cycle = { source: 'clinic', source_date: '2027-01-03', last_period: '2027-01-01', cycle_day: 9, next_period: null, average_days: null, predict: false, can_log: 'page' };
        expect(byId(mod.homeLines(base({ cycle })), 'cycle').details).toContain('Menurut catatan klinik 3 Januari 2027');
    });

    test('under 20 logs on the card and never gets the calendar link', () => {
        const line = byId(mod.homeLines(base({ cycle: { source: null, can_log: 'inline' } })), 'cycle');
        expect(line.log).toBe(true);
        expect(line.action).toBeNull();
        expect(JSON.stringify(line)).not.toContain('fertility-calendar');
    });

    test('usg line only when there is a latest entry', () => {
        expect(byId(mod.homeLines(base()), 'usg')).toBeUndefined();
        const line = byId(mod.homeLines(base({ usg: { latest: entry(), history: [] } })), 'usg');
        expect(line.desc).toBe('9 Januari 2027 · Klinik Privat · DRD0101');
    });

    test('no data at all gives no lines', () => {
        expect(mod.homeLines(base())).toEqual([]);
        expect(mod.homeLines(null)).toEqual([]);
    });
});

describe('renderPage', () => {
    const attrs = (href) => ` data-x="${href}"`;

    test('inline cycle renders a date input and never the calendar page', () => {
        const html = mod.renderPage(base({ cycle: { source: null, can_log: 'inline' } }), { linkAttrs: attrs });
        expect(html).toContain('<input type="date"');
        expect(html).toContain('Hari pertama haid terakhir');
        expect(html).not.toContain('fertility-calendar');
    });

    test('page cycle links to the calendar', () => {
        const html = mod.renderPage(base({ cycle: { source: null, can_log: 'page' } }), { linkAttrs: attrs });
        expect(html).toContain('/fertility-calendar.html');
        expect(html).not.toContain('<input type="date"');
    });

    test('kesan is escaped', () => {
        const html = mod.renderPage(base({ usg: { latest: entry({ kesan: '<script>x</script>' }), history: [] } }), { linkAttrs: attrs });
        expect(html).not.toContain('<script>x');
        expect(html).toContain('&lt;script&gt;x');
    });

    test('latest entry before history, each prints mr_id, previous shown', () => {
        const latest = entry({ mr_id: 'DRD0300', lines: [{ key: 'rahim', label: 'Rahim', value: 'Antefleksi', previous: { value: 'Retrofleksi', date: '2026-06-01', mr_id: 'DRD0200' } }] });
        const old = entry({ mr_id: 'DRD0200', date: '2026-06-01' });
        const html = mod.renderPage(base({ usg: { latest, history: [old] } }), { linkAttrs: attrs });
        expect(html.indexOf('DRD0300')).toBeGreaterThan(-1);
        expect(html.indexOf('DRD0300')).toBeLessThan(html.lastIndexOf('DRD0200'));
        expect(html).toContain('Hasil USG terakhir');
        expect(html).toContain('Sebelumnya: Retrofleksi (1 Juni 2026, DRD0200)');
    });

    test('no gyn-note element while the flag is false', () => {
        expect(mod.APPROVED_STATIC_CONTENT).toBe(false);
        const cycle = { source: 'clinic', source_date: '2027-01-01', last_period: '2027-01-01', cycle_day: 3, next_period: null, average_days: null, predict: false, can_log: 'page' };
        expect(mod.renderPage(base({ cycle }), { linkAttrs: attrs })).not.toContain('gyn-note');
    });

    test('booked with no booking date prints no colon', () => {
        const line = byId(mod.homeLines(base({ kontrol: { date: '2027-01-02', state: 'booked', days: -3, booking_date: null } })), 'kontrol');
        expect(line.desc).toContain('Sudah booking');
        expect(line.desc).not.toContain('Sudah booking:');
        const html = mod.renderPage(base({ kontrol: { date: '2027-01-02', state: 'booked', days: -3, booking_date: null } }), { linkAttrs: attrs });
        expect(html).toContain('Sudah booking');
        expect(html).not.toContain('Sudah booking:');
    });

    test('empty data renders nothing; history alone is still shown', () => {
        expect(mod.renderPage(base(), { linkAttrs: attrs })).toBe('');
        const html = mod.renderPage(base({ usg: { latest: null, history: [entry({ mr_id: 'DRD0555' })] } }), { linkAttrs: attrs });
        expect(html).toContain('DRD0555');
    });

    test('location_label, mr_id and line value are escaped', () => {
        const html = mod.renderPage(base({ usg: { latest: entry({
            location_label: '<script>a</script>', mr_id: '<script>b</script>',
            lines: [{ key: 'k', label: 'L', value: '<script>c</script>', previous: null }]
        }), history: [] } }), { linkAttrs: attrs });
        expect(html).not.toContain('<script>');
        expect(html).toContain('&lt;script&gt;a');
        expect(html).toContain('&lt;script&gt;b');
        expect(html).toContain('&lt;script&gt;c');
    });

    test('kontrol card copy and cycle details', () => {
        const html = mod.renderPage(base({
            kontrol: { date: '2027-01-09', state: 'upcoming', days: 3, booking_date: null },
            cycle: { source: 'clinic', source_date: '2027-01-01', last_period: '2027-01-01', cycle_day: 9, next_period: '2027-01-29', average_days: 28, predict: true, can_log: 'page' }
        }), { linkAttrs: attrs });
        expect(html).toContain('Kontrol berikutnya');
        expect(html).toContain('3 hari lagi');
        expect(html).toContain('Siklus haid');
        expect(html).toContain('Hari ke-9');
        expect(html).toContain('Perkiraan haid berikutnya ± 29 Januari 2027');
        expect(html).toContain('Rata-rata siklus 28 hari');
        expect(html).toContain('Menurut catatan klinik 1 Januari 2027');
    });
});

describe('saveFirstPeriod', () => {
    test('posts the date with the token', async () => {
        const fetchImpl = jest.fn(async () => ({ json: async () => ({ success: true }) }));
        const result = await mod.saveFirstPeriod('2027-01-01', { token: 'T', fetchImpl, today: '2027-01-02' });
        expect(result.ok).toBe(true);
        const [url, init] = fetchImpl.mock.calls[0];
        expect(url).toBe('/api/fertility-calendar');
        expect(init.method).toBe('POST');
        expect(init.headers.Authorization).toBe('Bearer T');
        expect(JSON.parse(init.body)).toEqual({ period_start_date: '2027-01-01' });
    });

    test('failure and thrown errors give a message', async () => {
        const bad = await mod.saveFirstPeriod('2027-01-01', { token: 'T', today: '2027-01-02', fetchImpl: async () => ({ json: async () => ({ success: false, message: 'Salah' }) }) });
        expect(bad).toEqual({ ok: false, success: false, message: 'Salah' });
        const err = await mod.saveFirstPeriod('2027-01-01', { token: 'T', today: '2027-01-02', fetchImpl: async () => { throw new Error('x'); } });
        expect(err.ok).toBe(false);
        expect(err.message).toBeTruthy();
        expect((await mod.saveFirstPeriod('', { token: 'T', fetchImpl: jest.fn(), today: '2027-01-02' })).ok).toBe(false);
    });

    test('no token: session message and no request', async () => {
        const fetchImpl = jest.fn();
        const result = await mod.saveFirstPeriod('2027-01-01', { fetchImpl, today: '2027-01-02' });
        expect(result).toEqual({ ok: false, success: false, message: 'Sesi berakhir. Silakan masuk lagi.' });
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    test('a date after today is refused without a request; today itself is allowed', async () => {
        const fetchImpl = jest.fn(async () => ({ json: async () => ({ success: true }) }));
        const future = await mod.saveFirstPeriod('2027-01-03', { token: 'T', fetchImpl, today: '2027-01-02' });
        expect(future).toEqual({ ok: false, success: false, message: 'Tanggal tidak boleh di masa depan.' });
        expect(fetchImpl).not.toHaveBeenCalled();
        const same = await mod.saveFirstPeriod('2027-01-02', { token: 'T', fetchImpl, today: '2027-01-02' });
        expect(same.ok).toBe(true);
        expect(fetchImpl).toHaveBeenCalledTimes(1);
    });
});

// ---- Stage 2: Skrining leher rahim, KB, Vaksin HPV ----

describe('stage 2 health cards', () => {
    const attrs = (href) => ` data-x="${href}"`;
    const staffEv = (over = {}) => ({ id: 11, kind: 'skrining_serviks', date: '2026-03-12', date_precision: 'day', source: 'staff', place: null, mr_id: 'DRD1702', ...over });
    const patientEv = (over = {}) => ({ id: 21, kind: 'skrining_serviks', date: '2026-03-01', date_precision: 'month', source: 'patient', place: 'Puskesmas Kota', mr_id: null, ...over });
    const page = (over) => mod.renderPage(base(over), { linkAttrs: attrs });
    const lines = (over) => mod.homeLines(base(over));

    test('month format', () => {
        expect(mod.formatMonth('2029-03-12')).toBe('Maret 2029');
    });

    test('screening card with next date, staff row without buttons', () => {
        const screening = { latest: staffEv({ method: 'pap', method_label: 'Pap smear', result: 'normal', result_label: 'Normal' }), next: { date: '2029-03-12', state: 'upcoming' }, advice: null, empty: false };
        const html = page({ screening });
        expect(html).toContain('Skrining leher rahim');
        expect(html).toContain('Pap smear · 12 Maret 2026 · Normal');
        expect(html).toContain('Klinik Privat, DRD1702');
        expect(html).toContain('Skrining berikutnya ± Maret 2029');
        expect(html).toContain('Tambah riwayat');
        expect(html).not.toContain('data-health-edit');
        expect(html).not.toContain('data-health-delete');
        expect(html).not.toContain('/booking-klinik.html');
        const line = byId(lines({ screening }), 'skrining');
        expect(line.title).toBe('Skrining leher rahim · ± Maret 2029');
        expect(line.action).toEqual({ label: 'Lihat', href: '/kesehatan-saya.html' });
    });

    test('overdue screening: text, Booking button, Beranda line', () => {
        const screening = { latest: staffEv({ method_label: 'IVA', result_label: 'Normal' }), next: { date: '2026-01-01', state: 'overdue' }, advice: null, empty: false };
        const html = page({ screening });
        expect(html).toContain('Sudah waktunya skrining');
        expect(html).toContain('/booking-klinik.html');
        expect(byId(lines({ screening }), 'skrining').title).toBe('Skrining leher rahim · Sudah waktunya skrining');
    });

    test('empty screening card and advice line', () => {
        expect(page({ screening: { latest: null, next: null, advice: null, empty: true } })).toContain('Belum ada catatan skrining leher rahim');
        const screening = { latest: staffEv({ method_label: 'Kolposkopi', result_label: 'Tidak normal' }), next: null, advice: 'Ikuti anjuran dokter', empty: false };
        const html = page({ screening });
        expect(html).toContain('Ikuti anjuran dokter');
        expect(html).not.toContain('berikutnya');
        expect(lines({ screening }).find((l) => l.id === 'skrining')).toBeUndefined();
    });

    test('patient row: month date, place escaped, Ubah and Hapus', () => {
        const screening = { latest: patientEv({ place: '<b>Puskesmas</b>', method_label: 'Pap smear', result_label: 'Tidak tahu' }), next: null, advice: 'Tanyakan hasilnya ke dokter', empty: false };
        const html = page({ screening });
        expect(html).toContain('Pap smear · Maret 2026 · Tidak tahu');
        expect(html).toContain('Menurut pasien, &lt;b&gt;Puskesmas&lt;/b&gt;');
        expect(html).not.toContain('<b>Puskesmas');
        expect(html).toContain('data-health-edit="21"');
        expect(html).toContain('data-health-delete="21"');
    });

    test('no note is ever rendered', () => {
        const screening = { latest: staffEv({ method_label: 'Pap smear', result_label: 'Normal', note: 'CATATAN-STAF', detail: { note: 'CATATAN-STAF' } }), next: null, advice: null, empty: false };
        expect(page({ screening })).not.toContain('CATATAN-STAF');
    });

    test('KB device with check and life ahead; Beranda uses the earlier', () => {
        const kb = {
            device: staffEv({ id: 31, kind: 'kb_pasang', date: '2026-07-05', device: 'iud_tembaga', device_label: 'IUD tembaga' }),
            removed: null, family: 'iud', missing_date: false,
            check: { date: '2027-07-05', state: 'upcoming' }, life: { date: '2036-07-05', state: 'upcoming' }
        };
        const html = page({ kb });
        expect(html).toContain('IUD tembaga · dipasang 5 Juli 2026');
        expect(html).toContain('Kontrol USG berikutnya ± Juli 2027');
        expect(html).toContain('Masa pakai sampai ± Juli 2036');
        expect(byId(lines({ kb }), 'kb').title).toBe('KB · kontrol USG ± Juli 2027');
        const implant = { ...kb, family: 'implan', check: null, life: { date: '2036-07-05', state: 'upcoming' } };
        expect(byId(lines({ kb: implant }), 'kb').title).toBe('KB · masa pakai sampai ± Juli 2036');
    });

    test('KB overdue texts and Booking', () => {
        const kb = {
            device: staffEv({ id: 31, kind: 'kb_pasang', date: '2016-07-05', device: 'iud_tembaga', device_label: 'IUD tembaga' }),
            removed: null, family: 'iud', missing_date: false,
            check: { date: '2017-07-05', state: 'overdue' }, life: { date: '2026-07-05', state: 'overdue' }
        };
        const html = page({ kb });
        expect(html).toContain('Sudah waktunya kontrol USG IUD');
        expect(html).toContain('Masa pakai sudah habis');
        expect(html).toContain('/booking-klinik.html');
        expect(byId(lines({ kb }), 'kb').title).toBe('KB · Sudah waktunya kontrol USG IUD');
        expect(byId(lines({ kb: { ...kb, check: null } }), 'kb').title).toBe('KB · Masa pakai sudah habis');
    });

    test('KB removed and missing date', () => {
        const removed = { device: null, family: 'implan', missing_date: false, check: null, life: null,
            removed: patientEv({ id: 41, kind: 'kb_lepas', date: '2026-02-10', date_precision: 'day', place: null }) };
        const html = page({ kb: removed });
        expect(html).toContain('Implan dilepas 10 Februari 2026');
        expect(html).toContain('data-health-delete="41"');
        expect(lines({ kb: removed }).find((l) => l.id === 'kb')).toBeUndefined();
        const missing = { device: null, removed: null, family: 'iud', missing_date: true, check: null, life: null };
        const m = page({ kb: missing });
        expect(m).toContain('Tanggal pemasangan belum tercatat');
        expect(m).toContain('Tambah riwayat');
    });

    test('HPV doses, next, complete and empty', () => {
        const dose1 = staffEv({ id: 51, kind: 'hpv_dosis', date: '2025-12-07', dose_no: 1 });
        const hpv = { doses: [dose1], planned: 2, next: { dose_no: 2, date: '2026-06-07', state: 'upcoming' }, complete: false, empty: false };
        const html = page({ hpv });
        expect(html).toContain('Vaksin HPV');
        expect(html).toContain('Dosis 1 · 7 Desember 2025 (Klinik Privat)');
        expect(html).toContain('Dosis 2 diperkirakan ± Juni 2026');
        expect(byId(lines({ hpv }), 'hpv').title).toBe('Vaksin HPV · dosis 2 ± Juni 2026');
        const late = { ...hpv, next: { dose_no: 2, date: '2026-06-07', state: 'overdue' } };
        expect(page({ hpv: late })).toContain('Dosis 2 sudah waktunya');
        expect(page({ hpv: late })).toContain('/booking-klinik.html');
        expect(byId(lines({ hpv: late }), 'hpv').title).toBe('Vaksin HPV · Dosis 2 sudah waktunya');
        const own = patientEv({ id: 52, kind: 'hpv_dosis', date: '2026-06-01', dose_no: 2 });
        const done = { doses: [dose1, own], planned: 2, next: null, complete: true, empty: false };
        const d = page({ hpv: done });
        expect(d).toContain('Dosis 2 · Juni 2026 (Menurut pasien)');
        expect(d).toContain('Vaksinasi HPV lengkap');
        expect(d).toContain('data-health-edit="52"');
        expect(d).not.toContain('data-health-edit="51"');
        expect(page({ hpv: { doses: [], planned: null, next: null, complete: false, empty: true } })).toContain('Belum ada catatan vaksin HPV');
    });

    test('unapproved schedule (no next/check/life): no date-ahead or overdue lines, no Beranda lines', () => {
        const data = {
            screening: { latest: staffEv({ method_label: 'Pap smear', result_label: 'Normal' }), next: null, advice: null, empty: false },
            kb: { device: staffEv({ id: 31, kind: 'kb_pasang', device_label: 'IUD tembaga' }), removed: null, family: 'iud', missing_date: false, check: null, life: null },
            hpv: { doses: [staffEv({ id: 51, kind: 'hpv_dosis', dose_no: 1 })], planned: 2, next: null, complete: false, empty: false }
        };
        const html = page(data);
        expect(html).not.toMatch(/berikutnya|±|sudah waktunya|Sudah waktunya|Masa pakai|diperkirakan/);
        expect(html).not.toContain('/booking-klinik.html');
        expect(lines(data)).toEqual([]);
    });

    test('older server without the keys draws nothing extra', () => {
        expect(mod.renderHealthCards(base())).toBe('');
        expect(page({})).toBe('');
        expect(lines({})).toEqual([]);
    });

    test('kesehatan-saya: a "Tambah riwayat <name>" button for each card sent as null', () => {
        const html = page({ screening: null, kb: null, hpv: null });
        expect(html).toContain('data-health-card="tambah"');
        expect(html).toContain('data-health-form-slot');
        expect(html).toMatch(/<button type="button" class="gyn-btn" data-health-add="skrining_serviks">Tambah riwayat skrining leher rahim<\/button>/);
        expect(html).toMatch(/data-health-add="kb">Tambah riwayat KB</);
        expect(html).toMatch(/data-health-add="hpv_dosis">Tambah riwayat vaksin HPV</);
        expect((html.match(/data-health-card="tambah"/g) || []).length).toBe(1);
        // A card that is present gets its own button, not a row button.
        const some = page({ screening: { latest: null, next: null, advice: null, empty: true }, kb: null, hpv: null });
        expect(some).not.toContain('Tambah riwayat skrining leher rahim');
        expect(some).toContain('Tambah riwayat KB');
        expect(some).toContain('Tambah riwayat vaksin HPV');
    });

    test('add row: nothing when every card is present, keys are missing, or not available', () => {
        const full = {
            screening: { latest: null, next: null, advice: null, empty: true },
            kb: { device: null, removed: null, family: 'iud', missing_date: true, check: null, life: null },
            hpv: { doses: [], planned: null, next: null, complete: false, empty: true }
        };
        expect(page(full)).not.toContain('data-health-card="tambah"');
        expect(mod.addHistoryRow(base())).toBe('');
        expect(mod.addHistoryRow({ available: false, screening: null, kb: null, hpv: null })).toBe('');
        expect(mod.renderPage({ available: false, screening: null, kb: null, hpv: null })).toBe('');
    });

    test('healthEntries maps ids to their card', () => {
        const map = mod.healthEntries({
            screening: { latest: patientEv() },
            kb: { device: null, removed: patientEv({ id: 41, kind: 'kb_lepas' }) },
            hpv: { doses: [patientEv({ id: 52, kind: 'hpv_dosis' })] }
        });
        expect(map['21'].group).toBe('skrining_serviks');
        expect(map['41'].group).toBe('kb');
        expect(map['52'].group).toBe('hpv_dosis');
    });
});

describe('kontrol after a pregnancy or an operation, and the pill alarm (20 Dec 2026)', () => {
    const attrs = (href) => ` data-href="${href}"`;
    const kontrol = (reason, state = 'upcoming') => ({ date: '2027-01-12', state, days: 24, booking_date: null, reason });

    test('titles follow the reason and never name how a pregnancy ended', () => {
        const title = (k) => byId(mod.homeLines(base({ kontrol: k })), 'kontrol').title;
        expect(title(kontrol('pasca_salin'))).toBe('Kontrol pasca salin');
        expect(title(kontrol('pasca_operasi'))).toBe('Kontrol pasca operasi');
        expect(title(kontrol('lanjutan'))).toBe('Kontrol lanjutan');
        expect(title(kontrol('pasca_salin', 'overdue'))).toBe('Sudah waktunya kontrol pasca salin');
        expect(title(kontrol('pasca_operasi', 'overdue'))).toBe('Sudah waktunya kontrol pasca operasi');
        expect(title(kontrol('lanjutan', 'overdue'))).toBe('Sudah waktunya kontrol');
        expect(title({ date: '2027-01-12', state: 'overdue', days: 2, booking_date: null })).toBe('Jadwal kontrol sudah lewat');
    });

    test('the card says the date is the latest advised day and offers Booking', () => {
        const html = mod.renderPage(base({ kontrol: kontrol('pasca_operasi') }), { linkAttrs: attrs });
        expect(html).toContain('Kontrol pasca operasi');
        expect(html).toContain('Disarankan paling lambat tanggal ini');
        expect(html).toContain('/booking-klinik.html');
        const plain = mod.renderPage(base({ kontrol: { date: '2027-01-12', state: 'upcoming', days: 24, booking_date: null } }), { linkAttrs: attrs });
        expect(plain).not.toContain('Disarankan paling lambat');
    });

    test('the pill card links to the alarm page; no pill card, the row under the cards does', () => {
        const pill = { device: null, removed: null, family: 'pil', check: null, life: null, missing_date: false, pill_alarm: true };
        const html = mod.renderPage(base({ kb: pill }), { linkAttrs: attrs });
        expect(html).toContain('Pil KB');
        expect(html).toContain('Atur alarm minum pil');
        expect(html).toContain('/jadwal-vitamin.html?tambah=pil-kb');
        expect(byId(mod.homeLines(base({ kb: pill })), 'kb')).toBeUndefined();
        const none = mod.renderPage(base({ kb: null }), { linkAttrs: attrs });
        expect(none).toContain('Alarm minum pil KB');
        expect(none).toContain('/jadwal-vitamin.html?tambah=pil-kb');
    });
});
