const r = require('../../services/PatientGynCardsRules');

const T = '2026-12-19';

test('age and group', () => {
    expect(r.ageOn('2007-12-20', T)).toBe(18);
    expect(r.ageOn('2007-12-19', T)).toBe(19);
    expect(r.ageOn('', T)).toBeNull();
    expect([9, 10, 19, 20, 39, 40, 49, 50, null].map(r.ageGroup))
        .toEqual(['under_10', '10_19', '10_19', '20_39', '20_39', '40_49', '40_49', '50_plus', '20_39']);
});

test('validYmd is a strict calendar check', () => {
    expect(r.validYmd('2027-01-09')).toBe('2027-01-09');
    expect(r.validYmd('2027-02-31')).toBeNull();
    expect(r.validYmd('-')).toBeNull();
    expect(r.validYmd('')).toBeNull();
    expect(r.validYmd(null)).toBeNull();
});

test('kontrol states', () => {
    const k = (p, extra = {}) => r.kontrolCard({ planning: p, bookingDates: [], visitSince: false, today: T, ...extra });
    expect(k({ kontrol_interval: '1_bulan', kontrol_date: '2027-01-09' })).toEqual({ date: '2027-01-09', state: 'upcoming', days: 21, booking_date: null });
    expect(k({ kontrol_interval: 'tanggal', kontrol_date: T }).days).toBe(0);
    expect(k({ kontrol_interval: '1_bulan', kontrol_date: '2026-12-01' })).toMatchObject({ state: 'overdue', days: 18 });
    expect(k({ kontrol_interval: '1_bulan', kontrol_date: '2026-09-20' })).toMatchObject({ state: 'overdue', days: 90 });
    expect(k({ kontrol_interval: '1_bulan', kontrol_date: '2026-09-19' })).toBeNull(); // 91 days
    expect(k({ kontrol_interval: '1_bulan', kontrol_date: '2026-12-01' }, { visitSince: true })).toBeNull();
    expect(k({ kontrol_interval: 'tidak_perlu', kontrol_date: '2027-01-09' })).toBeNull();
    expect(k({ kontrol_interval: '1_bulan', kontrol_date: '' })).toBeNull();
    expect(k({ kontrol_interval: '1_bulan', kontrol_date: '2027-02-31' })).toBeNull();
    expect(k(null)).toBeNull();
    expect(k({ kontrol_interval: '1_bulan', kontrol_date: '2027-01-09' }, { bookingDates: ['2027-01-10', '2026-12-26'] }))
        .toEqual({ date: '2027-01-09', state: 'booked', days: 21, booking_date: '2026-12-26' });
    expect(k({ kontrol_interval: '1_bulan', kontrol_date: '2026-09-19' }, { bookingDates: ['2026-12-26'] })).toBeNull(); // a booking alone never creates the card
    expect(k({ kontrol_interval: '1_bulan', kontrol_date: '2026-12-01' }, { bookingDates: ['2026-12-26'] }))
        .toEqual({ date: '2026-12-01', state: 'booked', days: 18, booking_date: '2026-12-26' });
    expect(k({ kontrol_interval: '1_bulan', kontrol_date: '2026-12-01' }, { bookingDates: ['2026-12-26'], visitSince: true })).toBeNull();
});

describe('cycleCard', () => {
    const c = (o) => r.cycleCard({ age: 30, logged: [], clinic: null, lastPregnancyEnd: null, today: T, ...o });

    test('age under 10 gives null', () => { expect(c({ age: 9 })).toBeNull(); });

    test('recent pregnancy end', () => {
        expect(c({ lastPregnancyEnd: '2026-08-01', clinic: { hpht: '2026-12-01', siklus_mens: '28', record_date: '2026-12-05' } })).toBeNull();
        expect(c({ lastPregnancyEnd: '2026-08-01', logged: ['2026-12-03'] })).toMatchObject({ source: 'patient', last_period: '2026-12-03' });
    });

    test('invitation and age rules', () => {
        expect(c({})).toEqual({ source: null, source_date: null, last_period: null, cycle_day: null, next_period: null, average_days: null, predict: false, can_log: 'page' });
        expect(c({ age: 55 })).toBeNull();
        expect(c({ age: 17 }).can_log).toBe('inline');
        expect(c({ age: null }).can_log).toBe('page');
        expect(c({ age: 52, logged: ['2025-11-01'] })).toBeNull();
    });

    test('patient log with average and prediction', () => {
        expect(c({ logged: ['2026-12-03', '2026-11-04', '2026-10-05'] }))
            .toEqual({ source: 'patient', source_date: '2026-12-03', last_period: '2026-12-03', cycle_day: 17, next_period: '2027-01-02', average_days: 30, predict: true, can_log: 'page' });
        expect(c({ logged: ['2026-12-03'] })).toMatchObject({ cycle_day: 17, next_period: null, average_days: null, predict: false });
        expect(c({ logged: ['2026-12-03', '2026-08-01'] }).average_days).toBeNull();
    });

    test('clinic candidate', () => {
        expect(c({ clinic: { hpht: '2026-12-10', siklus_mens: '28', metode_kb: 'iud', record_date: '2026-12-12' } }))
            .toMatchObject({ source: 'clinic', source_date: '2026-12-12', cycle_day: 10, next_period: '2027-01-07', predict: true });
        expect(c({ clinic: { hpht: '2026-12-10', siklus_mens: '28', metode_kb: 'suntik_3bln', record_date: '2026-12-12' } })).toMatchObject({ predict: false, next_period: null });
        expect(c({ logged: ['2026-11-01'], clinic: { hpht: '2026-12-10', siklus_mens: '', record_date: '2026-12-12' } }).source).toBe('clinic');
        expect(c({ clinic: { hpht: '2026-05-01', siklus_mens: '28', record_date: '2026-05-02' } }).source).toBeNull();
        expect(c({ clinic: { hpht: '2027-01-01', siklus_mens: '28', record_date: '2026-12-12' } }).source).toBeNull();
        expect(c({ clinic: { hpht: '-', siklus_mens: '-', record_date: '2026-12-12' } }).source).toBeNull();
    });

    test('tie goes to patient; old period has no day or prediction', () => {
        expect(c({ logged: ['2026-12-10'], clinic: { hpht: '2026-12-10', siklus_mens: '28', record_date: '2026-12-12' } }).source).toBe('patient');
        expect(c({ logged: ['2026-09-01', '2026-08-02'] })).toMatchObject({ last_period: '2026-09-01', cycle_day: null, next_period: null, predict: false });
    });
});

describe('cycleCard boundaries and late period', () => {
    const c = (o) => r.cycleCard({ age: 30, logged: [], clinic: null, lastPregnancyEnd: null, today: T, ...o });
    const ago = (n) => {
        const d = new Date(Date.UTC(2026, 11, 19 - n));
        return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
    };

    test('a late period is not shown as an estimate in the past', () => {
        const out = c({ logged: ['2026-11-01', '2026-10-04'] });
        expect(out.cycle_day).toBe(49);
        expect(out.average_days).toBe(28);
        expect(out.next_period).toBeNull();
    });

    test('60 days gives a cycle day, 61 days does not', () => {
        expect(c({ logged: [ago(60)] }).cycle_day).toBe(61);
        expect(c({ logged: [ago(61)] }).cycle_day).toBeNull();
    });

    test('a clinic HPHT of 183 days is used, 184 days is not', () => {
        expect(c({ clinic: { hpht: ago(183) } }).last_period).toBe(ago(183));
        expect(c({ clinic: { hpht: ago(184) } }).last_period).toBeNull();
    });

    test('implant and monthly injection never predict', () => {
        for (const metode_kb of ['implant', 'suntik_1bln']) {
            expect(c({ logged: [ago(10)], clinic: { metode_kb, siklus_mens: '28' } }).predict).toBe(false);
        }
    });

    test('a logged date in the future is ignored', () => {
        expect(c({ logged: ['2026-12-25'] }).last_period).toBeNull();
    });
});

describe('usgEntry and usgCard', () => {
    const full = {
        uterus_posisi: 'anteverted', uterus_length: '8', uterus_width: '5', uterus_depth: '4', uterus_volume: '60',
        mioma: 'ada', mioma_submukosa: true, mioma_intramural: true, mioma_size_1: '3.2', mioma_size_2: '2', mioma_multiple: 'ya',
        adenomyosis: 'tidak_ada',
        endometrium_thickness: '8', endo_trilaminar: true, endo_thick: true,
        ovarium_kanan_1: '3', ovarium_kanan_2: '2', ovarium_kanan_3: '1', folikel_kanan_min: '4', folikel_kanan_max: '9',
        ovarium_kiri_visible: true, ovarium_pco: true,
        ovarium_massa: true, massa_size_1: '4', massa_size_2: '3', massa_kista_sederhana: true,
        echo_anekoik: true, septa: 'tebal', dinding: 'tidak_teratur',
        kesan: 'Mioma uteri'
    };
    const entry = (usg, extra = {}) => r.usgEntry({ mr_id: 'DRD1', date: '2026-12-01', location_label: 'Klinik Privat', usg, ...extra });

    test('a full record gives the seven lines in order and the kesan', () => {
        const e = entry(full);
        expect(e.kesan).toBe('Mioma uteri');
        expect(e.mr_id).toBe('DRD1');
        expect(e.lines.map((l) => l.key)).toEqual(['rahim', 'mioma', 'adenomiosis', 'endometrium', 'ovarium_kanan', 'ovarium_kiri', 'massa']);
        expect(e.lines.map((l) => l.label)).toEqual(['Rahim', 'Mioma', 'Adenomiosis', 'Endometrium', 'Ovarium kanan', 'Ovarium kiri', 'Massa']);
        const v = Object.fromEntries(e.lines.map((l) => [l.key, l.value]));
        expect(v.rahim).toBe('Anteverted, 8 x 5 x 4 cm, 60 ml');
        expect(v.mioma).toBe('Ada (Submukosa, Intramural), ukuran 3.2 x 2 cm, multiple');
        expect(v.adenomiosis).toBe('Tidak');
        expect(v.endometrium).toBe('8 mm, Trilaminar, Tebal');
        expect(v.ovarium_kanan).toBe('3 x 2 x 1 cm, folikel 4 - 9 mm, PCO');
        expect(v.ovarium_kiri).toBe('Teridentifikasi, PCO');
        expect(v.massa).toBe('Ada, ukuran 4 x 3 cm, Kista sederhana');
    });

    test('only photos, technique and saved_at is not an entry', () => {
        expect(entry({ photos: [{ url: 'x' }], transvaginal: true, saved_at: 'x' })).toBeNull();
        expect(entry({ kesan: '-', mioma: '-', uterus_length: '-' })).toBeNull();
        expect(entry(null)).toBeNull();
    });

    test('echo, septa and dinding of a mass never appear', () => {
        const e = entry({ ovarium_massa: true, massa_size_1: '5', echo_anekoik: true, septa: 'tebal', dinding: 'tidak_teratur' });
        expect(e.lines.map((l) => l.key)).toEqual(['massa']);
        expect(e.lines[0].value).toBe('Ada, ukuran 5 cm');
        const text = JSON.stringify(e);
        for (const word of ['Anekoik', 'Septa', 'Tebal', 'Dinding', 'Tidak teratur', 'echo', 'septa', 'dinding']) {
            expect(text).not.toContain(word);
        }
    });

    test('a mass size without the Ada Massa tick is not shown', () => {
        expect(entry({ massa_size_1: '5' })).toBeNull();
    });

    test('PCO with no ovary line gets its own line after the ovary position', () => {
        const e = entry({ kesan: 'PCOS', ovarium_pco: true, ovarium_massa: true, massa_size_1: '3' });
        expect(e.lines.map((l) => l.key)).toEqual(['pco', 'massa']);
        expect(e.lines[0]).toEqual({ key: 'pco', label: 'PCO', value: 'Ya', previous: null });
        const withKiri = entry({ kesan: 'x', ovarium_pco: true, ovarium_kiri_visible: true });
        expect(withKiri.lines.map((l) => l.key)).toEqual(['ovarium_kiri']);
    });

    test('PCO alone is not an entry', () => {
        expect(entry({ ovarium_pco: true })).toBeNull();
    });

    test('word maps ignore inherited keys', () => {
        const e = entry({ uterus_posisi: 'constructor', mioma: 'toString', adenomyosis: 'constructor', uterus_length: '8' });
        expect(e.lines.map((l) => [l.key, l.value])).toEqual([['rahim', 'constructor, 8 cm']]);
    });

    describe('usgCard', () => {
        const visit = (mr_id, date, usg) => ({ mr_id, date, location_label: 'Klinik Privat', usg });
        test('previous on the latest line only, from the newest older entry that has the key', () => {
            const { latest, history } = r.usgCard([
                visit('DRD3', '2026-12-01', { mioma: 'ada', mioma_size_1: '3.2' }),
                visit('DRD2', '2026-09-01', { kesan: 'Normal' }),
                visit('DRD1', '2026-03-01', { mioma: 'ada', mioma_size_1: '2.5' })
            ]);
            expect(latest.mr_id).toBe('DRD3');
            expect(history.map((h) => h.mr_id)).toEqual(['DRD2', 'DRD1']);
            expect(latest.lines.find((l) => l.key === 'mioma').previous)
                .toEqual({ value: 'Ada, ukuran 2.5 cm', date: '2026-03-01', mr_id: 'DRD1' });
            for (const h of history) for (const l of h.lines) expect(l.previous).toBeNull();
        });

        test('equal values give no previous', () => {
            const { latest } = r.usgCard([
                visit('DRD2', '2026-12-01', { mioma: 'ada', mioma_size_1: '3' }),
                visit('DRD1', '2026-03-01', { mioma: 'ada', mioma_size_1: '3' })
            ]);
            expect(latest.lines[0].previous).toBeNull();
        });

        test('visits without an entry are skipped; empty input', () => {
            const { latest, history } = r.usgCard([visit('DRD2', '2026-12-01', { photos: [1] }), visit('DRD1', '2026-03-01', { kesan: 'Normal' })]);
            expect(latest.mr_id).toBe('DRD1');
            expect(history).toEqual([]);
            expect(r.usgCard([])).toEqual({ latest: null, history: [] });
            expect(r.usgCard(undefined)).toEqual({ latest: null, history: [] });
        });
    });
});

describe('eventKontrolCard (after a pregnancy ended or an operation)', () => {
    const r = require('../../services/PatientGynCardsRules');
    const card = (over) => r.eventKontrolCard({ kind: 'pasca_salin', eventDate: '2026-12-01', bookingDates: [], visitSince: false, today: '2026-12-10', ...over });

    test('nothing before day 7, then the due date is day 42 after a pregnancy', () => {
        expect(card({ today: '2026-12-07' })).toBeNull();
        expect(card({ today: '2026-12-08' })).toEqual({ date: '2027-01-12', state: 'upcoming', days: 35, booking_date: null, reason: 'pasca_salin' });
    });

    test('an operation is due on day 14', () => {
        expect(card({ kind: 'pasca_operasi', today: '2026-12-08' })).toMatchObject({ date: '2026-12-15', state: 'upcoming', days: 7, reason: 'pasca_operasi' });
        expect(card({ kind: 'pasca_operasi', today: '2026-12-20' })).toMatchObject({ state: 'overdue', days: 5 });
    });

    test('overdue for 90 days, then gone', () => {
        expect(card({ today: '2027-04-12' })).toMatchObject({ state: 'overdue', days: 90 });
        expect(card({ today: '2027-04-13' })).toBeNull();
    });

    test('a visit since the event removes it, a booking marks it booked', () => {
        expect(card({ visitSince: true })).toBeNull();
        expect(card({ bookingDates: ['2026-12-20', '2026-12-09'] })).toMatchObject({ state: 'booked', booking_date: '2026-12-20' });
    });

    test('the neutral kind keeps its name, bad input gives nothing', () => {
        expect(card({ kind: 'lanjutan' })).toMatchObject({ reason: 'lanjutan', date: '2027-01-12' });
        expect(card({ kind: 'apa_saja' })).toBeNull();
        expect(card({ eventDate: '2026-02-30' })).toBeNull();
        expect(card({ eventDate: '2026-12-11' })).toBeNull();
    });
});
