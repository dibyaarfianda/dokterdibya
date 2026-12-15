const C = require('../../services/ClinicStartTime');

const S = [
  { session: 1, dayOfWeek: 0, startTime: '09:00' },
  { session: 2, dayOfWeek: 0, startTime: '16:00' },
  { session: 3, dayOfWeek: 6, startTime: '13:00' },
];

test('earliest session of that weekday', () => {
  expect(C.clinicStartFromSettings(S, '2026-12-20')).toBe('09:00'); // Sunday
  expect(C.clinicStartFromSettings(S, '2026-12-19')).toBe('13:00'); // Saturday
});

test('weekday without a session falls back to 14:00', () => {
  expect(C.clinicStartFromSettings(S, '2026-12-16')).toBe('14:00');
  expect(C.clinicStartFromSettings(null, '2026-12-20')).toBe('14:00');
  expect(C.FALLBACK_START).toBe('14:00');
});

test('a changed start time is used at once', async () => {
  const api = { getSessionSettings: jest.fn()
    .mockResolvedValueOnce(S)
    .mockResolvedValueOnce([{ session: 1, dayOfWeek: 0, startTime: '08:00' }]) };
  expect(await C.getClinicStart('2026-12-20', { settingsApi: api })).toBe('09:00');
  expect(await C.getClinicStart('2026-12-20', { settingsApi: api })).toBe('08:00');
});

test('strict passes through to the settings read; default stays lenient', async () => {
  const api = { getSessionSettings: jest.fn().mockResolvedValue(S) };
  await C.getClinicStart('2026-12-20', { settingsApi: api, strict: true });
  expect(api.getSessionSettings).toHaveBeenLastCalledWith({ strict: true });
  await C.getClinicStart('2026-12-20', { settingsApi: api });
  expect(api.getSessionSettings).toHaveBeenLastCalledWith({ strict: false });
  const failing = { getSessionSettings: jest.fn().mockRejectedValue(new Error('db down')) };
  await expect(C.getClinicStart('2026-12-20', { settingsApi: failing, strict: true })).rejects.toThrow('db down');
});

test('hasClinicStarted compares in WIB', () => {
  const at = (iso) => new Date(iso);
  expect(C.hasClinicStarted('2026-12-20', '09:00', at('2026-12-20T01:59:00Z'))).toBe(false);
  expect(C.hasClinicStarted('2026-12-20', '09:00', at('2026-12-20T02:00:00Z'))).toBe(true);
  expect(C.hasClinicStarted('2026-12-20', '09:00', at('2026-12-20T17:30:00Z'))).toBe(true);
  expect(C.hasClinicStarted('2026-12-21', '09:00', at('2026-12-20T10:00:00Z'))).toBe(false);
});

test('past date counts as started', () => {
  expect(C.hasClinicStarted('2026-12-19', '23:00', new Date('2026-12-20T00:00:00Z'))).toBe(true);
});

test('display form', () => { expect(C.displayStart('09:00')).toBe('09.00'); });

test('todayWib and wibMinutes', () => {
  const d = new Date('2026-12-20T17:30:00Z'); // 00:30 WIB on the 21st
  expect(C.todayWib(d)).toBe('2026-12-21');
  expect(C.wibMinutes(d)).toBe(30);
});
