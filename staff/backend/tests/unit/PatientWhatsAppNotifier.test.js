const { createPatientWhatsAppNotifier, PERSONAL_PURPOSES } = require('../../services/PatientWhatsAppNotifier');

const quiet = { warn: jest.fn(), error: jest.fn(), info: jest.fn() };
const whatsapp = {
    formatPhoneNumber: (phone) => {
        if (!phone) return null;
        let d = String(phone).replace(/\D/g, '');
        if (d.startsWith('0')) d = '62' + d.slice(1);
        else if (d.startsWith('8')) d = '62' + d;
        return d;
    }
};

function fakeDb({ patient = { full_name: 'Siti Aminah', wa_consent: 1, phone: '081234567890' }, counted = false, distinct = 0, reject = false } = {}) {
    const calls = [];
    const query = jest.fn(async (sql, params) => {
        calls.push({ sql, params });
        if (reject) throw new Error('db down');
        if (/FROM patients/.test(sql)) return [patient ? [patient] : []];
        if (/COUNT\(DISTINCT phone\)/.test(sql)) return [[{ n: distinct }]];
        if (/FROM wa_messages/.test(sql)) return [counted ? [{ 1: 1 }] : []];
        if (/INSERT IGNORE INTO wa_messages/.test(sql)) return [{ affectedRows: 1 }];
        return [[]];
    });
    return { query, calls, inserts: () => calls.filter(c => /INSERT/.test(c.sql)) };
}

const LIVE = { WA_NOTIFY_LIVE: 'true' };
const ARGS = { patientId: 'P1', purpose: 'tagihan_terbit', refType: 'sunday_billing', refId: 'DRD1' };

function make({ env = LIVE, dbOpts, sendResult = { status: 'sent', messageId: 'w1' } } = {}) {
    const db = fakeDb(dbOpts);
    const sender = { send: jest.fn(async () => sendResult) };
    const notifier = createPatientWhatsAppNotifier({ db, sender, env, logger: quiet, whatsapp });
    return { db, sender, notifier };
}

test('PERSONAL_PURPOSES lists the three personal notices', () => {
    expect(PERSONAL_PURPOSES).toEqual(['tagihan_terbit', 'jadwal_batal', 'konfirmasi_hadir']);
});

test('not_live when the switch is not "true"', async () => {
    const { db, sender, notifier } = make({ env: {} });
    expect(await notifier.notify(ARGS)).toEqual({ status: 'skipped', reason: 'not_live' });
    expect(db.query).not.toHaveBeenCalled();
    expect(sender.send).not.toHaveBeenCalled();
});

test('purpose_off for an unknown purpose and for one missing from WA_NOTIFY_PURPOSES', async () => {
    let m = make();
    expect(await m.notifier.notify({ ...ARGS, purpose: 'pengumuman_klinik' })).toEqual({ status: 'skipped', reason: 'purpose_off' });
    m = make({ env: { ...LIVE, WA_NOTIFY_PURPOSES: ' jadwal_batal , ,konfirmasi_hadir' } });
    expect(await m.notifier.notify(ARGS)).toEqual({ status: 'skipped', reason: 'purpose_off' });
    expect(m.sender.send).not.toHaveBeenCalled();
});

test('not_in_pilot when the patient is not listed', async () => {
    const { db, notifier } = make({ env: { ...LIVE, WA_NOTIFY_PATIENTS: 'P2, P3' } });
    expect(await notifier.notify(ARGS)).toEqual({ status: 'skipped', reason: 'not_in_pilot' });
    expect(db.query).not.toHaveBeenCalled();
});

test('pilot member passes', async () => {
    const { notifier } = make({ env: { ...LIVE, WA_NOTIFY_PATIENTS: 'P2, P1' } });
    expect((await notifier.notify(ARGS)).status).toBe('sent');
});

test('no_patient, no_consent, no_phone', async () => {
    expect(await make({ dbOpts: { patient: null } }).notifier.notify(ARGS)).toEqual({ status: 'skipped', reason: 'no_patient' });
    expect(await make({ dbOpts: { patient: { full_name: 'A', wa_consent: 0, phone: '0812' } } }).notifier.notify(ARGS)).toEqual({ status: 'skipped', reason: 'no_consent' });
    expect(await make({ dbOpts: { patient: { full_name: 'A', wa_consent: 1, phone: null } } }).notifier.notify(ARGS)).toEqual({ status: 'skipped', reason: 'no_phone' });
});

test('daily_limit logs a skipped row and does not send', async () => {
    const { db, sender, notifier } = make({ env: { ...LIVE, WA_DAILY_RECIPIENT_LIMIT: '5' }, dbOpts: { distinct: 5 } });
    expect(await notifier.notify(ARGS)).toEqual({ status: 'skipped', reason: 'daily_limit' });
    expect(sender.send).not.toHaveBeenCalled();
    const ins = db.inserts();
    expect(ins).toHaveLength(1);
    expect(ins[0].sql).toMatch(/INSERT IGNORE INTO wa_messages/);
    expect(ins[0].sql).toMatch(/'skipped', 'daily_limit'/);
    expect(ins[0].params).toEqual(['tagihan_terbit', 'sunday_billing', 'DRD1', 'P1', '6281234567890', 'tagihan_terbit']);
});

test('a phone already counted today is sent even at the limit', async () => {
    const { sender, notifier } = make({ env: { ...LIVE, WA_DAILY_RECIPIENT_LIMIT: '5' }, dbOpts: { distinct: 5, counted: true } });
    expect((await notifier.notify(ARGS)).status).toBe('sent');
    expect(sender.send).toHaveBeenCalledTimes(1);
});

test('default limit is 250', async () => {
    expect((await make({ dbOpts: { distinct: 249 } }).notifier.notify(ARGS)).status).toBe('sent');
    expect((await make({ dbOpts: { distinct: 250 } }).notifier.notify(ARGS)).reason).toBe('daily_limit');
});

test('sends the first name and sanitised other values', async () => {
    const { sender, notifier } = make();
    await notifier.notify({ ...ARGS, purpose: 'jadwal_batal', values: { nama: 'ignored', tanggal: 'Minggu,\n 8  Nov\t2026' } });
    expect(sender.send).toHaveBeenCalledWith({
        purpose: 'jadwal_batal', refType: 'sunday_billing', refId: 'DRD1', patientId: 'P1',
        phone: '081234567890', values: { nama: 'Siti', tanggal: 'Minggu, 8 Nov 2026' }
    });
});

test('falls back to "Ibu" when the name is empty', async () => {
    const { sender, notifier } = make({ dbOpts: { patient: { full_name: '  ', wa_consent: 1, phone: '0812345678' } } });
    await notifier.notify(ARGS);
    expect(sender.send.mock.calls[0][0].values.nama).toBe('Ibu');
});

test('the sender result is returned unchanged', async () => {
    const { notifier } = make({ sendResult: { status: 'skipped', reason: 'already_claimed' } });
    expect(await notifier.notify(ARGS)).toEqual({ status: 'skipped', reason: 'already_claimed' });
});

test('notify resolves failed/error when db.query rejects, without leaking the phone', async () => {
    const warn = jest.fn();
    const db = fakeDb({ reject: true });
    const notifier = createPatientWhatsAppNotifier({ db, sender: { send: jest.fn() }, env: LIVE, logger: { warn }, whatsapp });
    expect(await notifier.notify(ARGS)).toEqual({ status: 'failed', reason: 'error' });
    expect(warn).toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/0812|62812/);
});

test('notifySafely does not throw synchronously when notify rejects', async () => {
    const warn = jest.fn();
    const sender = { send: jest.fn(async () => { throw new Error('boom'); }) };
    const notifier = createPatientWhatsAppNotifier({ db: fakeDb(), sender, env: LIVE, logger: { warn }, whatsapp });
    expect(() => notifier.notifySafely(ARGS)).not.toThrow();
    await new Promise(r => setImmediate(r));
    expect(warn).toHaveBeenCalled();
});

test('recipientsLast24h counts distinct phones and isLive reads the env at call time', async () => {
    const env = {};
    const db = fakeDb({ distinct: 7 });
    const notifier = createPatientWhatsAppNotifier({ db, sender: { send: jest.fn() }, env, logger: quiet, whatsapp });
    expect(notifier.isLive()).toBe(false);
    env.WA_NOTIFY_LIVE = 'true';
    expect(notifier.isLive()).toBe(true);
    expect(await notifier.recipientsLast24h()).toBe(7);
    expect(db.calls[0].sql).toMatch(/status IN \('claimed','sent','delivered','read'\)/);
    expect(db.calls[0].sql).toMatch(/INTERVAL 24 HOUR/);
});

test('a caught error is logged by its code, never by its raw message (a duplicate-entry text can hold a phone)', async () => {
    const warn = jest.fn();
    const err = new Error("Duplicate entry '6281234567890-tagihan_terbit' for key 'uniq'");
    err.code = 'ER_DUP_ENTRY';
    const sender = { send: jest.fn(async () => { throw err; }) };
    const notifier = createPatientWhatsAppNotifier({ db: fakeDb(), sender, env: LIVE, logger: { warn }, whatsapp });
    expect(await notifier.notify(ARGS)).toEqual({ status: 'failed', reason: 'error' });
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toMatch(/ER_DUP_ENTRY/);
    expect(logged).not.toMatch(/6281|Duplicate entry/);
});
