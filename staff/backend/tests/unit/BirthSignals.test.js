'use strict';

const {
    computeBirthSignals, matchesPostnatalText, isPostnatalForm, birthPrefill
} = require('../../services/BirthSignals');
const { isCaesareanOperation } = require('../../constants/caesareanOperation');

const preg = { status: 'ongoing', hpht: '2026-03-17', hpl: '2026-12-22', report_snoozed_until: null };
const sc = (d, status = 'planned') => ({ surgery_date: d, location: 'rsia_melinda', status });
const codes = o => computeBirthSignals({ pregnancy: preg, today: '2026-12-13', schedules: [], visits: [], forms: [], ...o }).map(s => s.code);

test.each(['Post SC', 'Post SC 21 hari', 'post-partum spt B', 'Postpartum Perineal', 'Kontrol pasca SC 2 bulan', 'Post spontan', 'Masa nifas', 'P2002 Post SC'])
    ('%s is postnatal', t => expect(matchesPostnatalText(t)).toBe(true));
test.each(['R/ TB post op', 'R/ ADO + PDA post koreksi', 'Post Kistektomi Bilateral', 'Post Date', 'Post kuretase 3x', 'Post Foley Balon', 'Riwayat post SC', 'R/ Post SC', 'bekas SC', 'postscript', '', null])
    ('%s is not', t => expect(matchesPostnatalText(t)).toBe(false));
test('a later match is still found after a skipped one', () => {
    expect(matchesPostnatalText('Riwayat post SC, kini post partum')).toBe(true);
});

test('passed SC', () => expect(codes({ schedules: [sc('2026-12-01')] })).toEqual(['sc_passed']));
test('SC today is not passed yet', () => expect(codes({ schedules: [sc('2026-12-13')] })).toEqual([]));
test('sc_passed is silent when a later SC is active', () => expect(codes({ schedules: [sc('2026-12-01'), sc('2026-12-20')] })).toEqual([]));
test.each(['cancelled', 'postponed'])('%s schedule never counts', s => expect(codes({ schedules: [sc('2026-12-01', s)] })).toEqual([]));
test('SC before 20 weeks belongs to another pregnancy', () => expect(codes({ schedules: [sc('2026-07-01')] })).toEqual([]));
test('HPL day itself is silent, the day after asks', () => {
    expect(codes({ today: '2026-12-22' })).toEqual([]);
    expect(codes({ today: '2026-12-23' })).toEqual(['past_hpl']);
});
test('watch list waits 14 full days', () => {
    expect(codes({ today: '2027-01-05', hplGraceDays: 14 })).toEqual([]);
    expect(codes({ today: '2027-01-06', hplGraceDays: 14 })).toEqual(['past_hpl_14']);
});
test('snooze hides all until the day after it', () => {
    const p = { ...preg, report_snoozed_until: '2026-12-13' };
    expect(codes({ pregnancy: p, schedules: [sc('2026-12-01')] })).toEqual([]);
    expect(codes({ pregnancy: p, today: '2026-12-14', schedules: [sc('2026-12-01')] })).toEqual(['sc_passed']);
});
test('undated or ended pregnancy has no sign', () => {
    expect(codes({ pregnancy: { status: 'ongoing' }, schedules: [sc('2026-12-01')] })).toEqual([]);
    expect(codes({ pregnancy: { ...preg, status: 'ended' }, schedules: [sc('2026-12-01')] })).toEqual([]);
});
test('visit text and forms, only at 20 weeks or later', () => {
    expect(codes({ visits: [{ date: '2026-12-06', diagnosis: 'Post SC', complaint: '' }] })).toEqual(['postnatal_text']);
    expect(codes({ visits: [{ date: '2026-05-01', diagnosis: 'Post SC', complaint: '' }] })).toEqual([]);
    expect(codes({ forms: [{ date: '2026-12-13', complaints: ['pasca_salin'], answers: {} }] })).toEqual(['postnatal_form']);
    expect(codes({ forms: [{ date: '2026-05-01', complaints: ['pasca_salin'], answers: {} }] })).toEqual([]);
});
test('before 20 weeks today nothing is asked', () => {
    expect(codes({ today: '2026-06-01', visits: [{ date: '2026-06-01', diagnosis: 'Post SC', complaint: '' }] })).toEqual([]);
});
test('mysql Date inputs are normalised', () => {
    const p = { ...preg, hpht: new Date(2026, 2, 17), hpl: new Date(2026, 11, 22) };
    expect(codes({ pregnancy: p, schedules: [{ surgery_date: new Date(2026, 11, 1), location: 'rsia_melinda', status: 'planned' }] })).toEqual(['sc_passed']);
});
test('surgery form counts only for SC up to 6 weeks ago', () => {
    const f = waktu => isPostnatalForm({ complaints: ['pasca_operasi'], answers: { jenis_operasi: 'sesar', waktu_operasi: waktu } });
    expect(['kurang_1_minggu', '1_2_minggu', '3_6_minggu'].map(f)).toEqual([true, true, true]);
    expect(['lebih_6_minggu', 'tidak_tahu', undefined].map(f)).toEqual([false, false, false]);
    expect(isPostnatalForm({ complaints: ['pasca_operasi'], answers: { jenis_operasi: 'kuret', waktu_operasi: '1_2_minggu' } })).toBe(false);
});
test('texts and prefill', () => {
    const o = { pregnancy: preg, today: '2026-12-13', schedules: [sc('2026-12-01')], visits: [], forms: [] };
    expect(computeBirthSignals(o)[0].text).toBe('Rencana SC 1 Desember 2026 di RSIA Melinda sudah lewat.');
    expect(birthPrefill(o)).toEqual({ ended_on: '2026-12-01', delivery_method: 'SC (Caesar)', delivery_place: 'RSIA Melinda' });
});
test('other texts', () => {
    const o = { pregnancy: preg, today: '2026-12-23', visits: [{ date: '2026-12-06', diagnosis: 'Post SC' }], forms: [{ date: '2026-12-13', complaints: ['pasca_salin'], answers: {} }] };
    expect(computeBirthSignals(o).map(s => s.text)).toEqual([
        'HPL 22 Desember 2026 sudah lewat.',
        'Kunjungan ini tercatat setelah persalinan.',
        'Pasien memilih kontrol setelah melahirkan.'
    ]);
});
test('prefill is null without a passed SC', () => {
    expect(birthPrefill({ pregnancy: preg, today: '2026-12-13', schedules: [sc('2026-12-20')] })).toBeNull();
});
test('isCaesareanOperation classifies the operation, not a diagnosis', () => {
    expect(isCaesareanOperation(['SC', null])).toBe(true);
    expect(isCaesareanOperation([null, 'Operasi Caesar'])).toBe(true);
    expect(isCaesareanOperation(['bekas operasi'])).toBe(false);
    expect(isCaesareanOperation([])).toBe(false);
});

test('a future completed schedule does not silence an older passed SC', () => {
    expect(codes({ schedules: [sc('2026-12-01'), sc('2026-12-20', 'completed')] })).toEqual(['sc_passed']);
});
test('in_progress and completed count as passed; null or unknown status never counts', () => {
    expect(codes({ schedules: [sc('2026-12-01', 'completed')] })).toEqual(['sc_passed']);
    expect(codes({ schedules: [sc('2026-12-01', 'in_progress')] })).toEqual(['sc_passed']);
    expect(codes({ schedules: [sc('2026-12-01', null)] })).toEqual([]);
    expect(codes({ schedules: [sc('2026-12-01', 'weird')] })).toEqual([]);
    expect(codes({ schedules: [sc('2026-12-01'), sc('2026-12-20', null)] })).toEqual(['sc_passed']);
});
test('visit dated exactly HPHT+140 counts, HPHT+139 does not', () => {
    const v = date => [{ date, diagnosis: 'Post SC', complaint: '' }];
    expect(codes({ visits: v('2026-08-04') })).toEqual(['postnatal_text']);
    expect(codes({ visits: v('2026-08-03') })).toEqual([]);
});
