const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '../../../../');
const SRC = fs.readFileSync(path.join(root, 'public/scripts/gyn-cards-view.js'), 'utf8').replace(/^export /gm, '');
const mod = new Function(`${SRC}; return { APPROVED_STATIC_CONTENT, homeLines, renderPage, saveFirstPeriod, formatDate, formatDayDate };`)();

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
