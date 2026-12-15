const { createWhatsAppTemplateSender } = require('../../services/WhatsAppTemplateSender');
const { resolveTemplate } = require('../../config/whatsapp-templates');

function fakeDb({ optedOut = [], claimAffected = 1, queuedAffected = 1 } = {}) {
    const calls = [];
    const query = jest.fn(async (sql, params) => {
        calls.push({ sql, params });
        if (/SELECT 1 FROM wa_opt_outs/.test(sql)) {
            return [optedOut.includes(params[0]) ? [{ 1: 1 }] : []];
        }
        if (/INSERT IGNORE INTO wa_messages/.test(sql)) return [{ affectedRows: claimAffected }];
        if (/UPDATE wa_messages/.test(sql) && /status = 'queued'/.test(sql)) return [{ affectedRows: queuedAffected }];
        if (/UPDATE wa_messages/.test(sql)) return [{ affectedRows: 1 }];
        return [[]];
    });
    const inserts = () => calls.filter(c => /INSERT/.test(c.sql));
    const updates = () => calls.filter(c => /UPDATE wa_messages/.test(c.sql));
    return { query, calls, inserts, updates };
}

function fakeWhatsapp({ enabled = true, result = { success: true, method: 'meta', messageId: 'wamid.X' } } = {}) {
    return {
        meta: { enabled },
        formatPhoneNumber: (phone) => {
            if (!phone) return null;
            let d = String(phone).replace(/\D/g, '');
            if (d.startsWith('0')) d = '62' + d.slice(1);
            else if (d.startsWith('8')) d = '62' + d;
            return d;
        },
        sendViaMetaCloud: jest.fn(async () => result)
    };
}

const quiet = { warn: jest.fn(), error: jest.fn(), info: jest.fn() };
const INPUT = {
    purpose: 'janji_h1',
    refType: 'sunday_appointment',
    refId: 42,
    patientId: 'P1',
    phone: '081234567890',
    values: { nama: 'Ani', tanggal: 'Minggu, 8 November 2026', jam: '09:30' }
};

function make(dbOpts, waOpts) {
    const db = fakeDb(dbOpts);
    const whatsapp = fakeWhatsapp(waOpts);
    return { db, whatsapp, sender: createWhatsAppTemplateSender({ db, whatsapp, logger: quiet }) };
}

test('skips without a log row when Meta is not configured', async () => {
    const { db, whatsapp, sender } = make({}, { enabled: false });
    expect(sender.isConfigured()).toBe(false);
    expect(await sender.send(INPUT)).toEqual({ status: 'failed', reason: 'meta_not_configured' });
    expect(db.inserts()).toHaveLength(0);
    expect(whatsapp.sendViaMetaCloud).not.toHaveBeenCalled();
});

test.each([null, undefined, ''])('fails with missing_ref and writes nothing for refId %j', async (refId) => {
    const db = fakeDb();
    const wa = fakeWhatsapp();
    const sender = createWhatsAppTemplateSender({ db, whatsapp: wa, logger: quiet });
    const res = await sender.send({ ...INPUT, refId });
    expect(res).toEqual({ status: 'failed', reason: 'missing_ref' });
    expect(db.calls).toHaveLength(0);
    expect(wa.sendViaMetaCloud).not.toHaveBeenCalled();
});

test('skips empty or invalid phone', async () => {
    const { db, sender } = make();
    expect(await sender.send({ ...INPUT, phone: '' })).toEqual({ status: 'skipped', reason: 'invalid_phone' });
    expect(await sender.send({ ...INPUT, phone: '12345' })).toEqual({ status: 'skipped', reason: 'invalid_phone' });
    expect(db.inserts()).toHaveLength(0);
});

test('opt-out matches across phone formats', async () => {
    const { db, whatsapp, sender } = make({ optedOut: ['6281234567890'] });
    const res = await sender.send({ ...INPUT, phone: '0812-3456-7890' });
    expect(res).toEqual({ status: 'skipped', reason: 'opted_out' });
    const ins = db.inserts();
    expect(ins).toHaveLength(1);
    expect(ins[0].sql).toMatch(/INSERT IGNORE/);
    expect(ins[0].sql).toMatch(/'skipped', 'opted_out'/);
    expect(ins[0].params).toContain('6281234567890');
    expect(whatsapp.sendViaMetaCloud).not.toHaveBeenCalled();
});

test('second claim for same purpose and ref is skipped', async () => {
    const { whatsapp, sender } = make({ claimAffected: 0 });
    expect(await sender.send(INPUT)).toEqual({ status: 'skipped', reason: 'already_claimed' });
    expect(whatsapp.sendViaMetaCloud).not.toHaveBeenCalled();
});

test('sends template and records message id', async () => {
    const { db, whatsapp, sender } = make();
    expect(await sender.send(INPUT)).toEqual({ status: 'sent', messageId: 'wamid.X' });
    expect(whatsapp.sendViaMetaCloud).toHaveBeenCalledWith('6281234567890', null, {
        templateName: 'janji_h1',
        templateLanguage: 'id',
        templateComponents: [{
            type: 'body',
            parameters: [
                { type: 'text', text: 'Ani' },
                { type: 'text', text: 'Minggu, 8 November 2026' },
                { type: 'text', text: '09:30' }
            ]
        }]
    });
    const claim = db.inserts()[0];
    expect(claim.sql).toMatch(/'claimed'/);
    expect(claim.params).toContain('42');
    const upd = db.updates()[0];
    expect(upd.sql).toMatch(/status = 'sent'/);
    expect(upd.params).toContain('wamid.X');
});

test('records Meta error as failed', async () => {
    const { db, sender } = make({}, { result: { success: false, error: 'x'.repeat(600) } });
    const res = await sender.send(INPUT);
    expect(res.status).toBe('failed');
    const upd = db.updates()[0];
    expect(upd.sql).toMatch(/status = 'failed'/);
    const msg = upd.params.find(p => typeof p === 'string' && p.startsWith('xxx'));
    expect(msg).toHaveLength(500);
});

test('unknown purpose fails without a log row', async () => {
    const { db, sender } = make();
    expect(await sender.send({ ...INPUT, purpose: 'nope' })).toEqual({ status: 'failed', reason: 'unknown_template' });
    expect(db.inserts()).toHaveLength(0);
});

test('test purpose uses base template', () => {
    expect(resolveTemplate('test_kontrol_h3').name).toBe('kontrol_h3');
    expect(resolveTemplate('unknown')).toBeNull();
});

describe('queued rows and retry', () => {
    function makeRetry(dbOpts, results) {
        const db = fakeDb(dbOpts);
        const whatsapp = fakeWhatsapp();
        const queue = [...results];
        whatsapp.sendViaMetaCloud = jest.fn(async () => queue.length > 1 ? queue.shift() : queue[0]);
        const sleep = jest.fn(async () => {});
        const sender = createWhatsAppTemplateSender({ db, whatsapp, logger: quiet, sleep });
        return { db, whatsapp, sleep, sender };
    }
    const OK = { success: true, method: 'meta', messageId: 'wamid.Q' };

    test('fromQueue claims the queued row by UPDATE without INSERT and sends', async () => {
        const { db, whatsapp, sender } = makeRetry({}, [OK]);
        expect(await sender.send({ ...INPUT, fromQueue: true })).toEqual({ status: 'sent', messageId: 'wamid.Q' });
        expect(db.inserts()).toHaveLength(0);
        const claim = db.updates()[0];
        expect(claim.sql).toMatch(/status\s*=\s*'claimed'/);
        expect(claim.sql).toMatch(/status = 'queued'/);
        expect(claim.sql).toMatch(/created_at = NOW\(\)/);
        expect(claim.sql).toMatch(/phone = \?/);
        expect(claim.params).toEqual(['6281234567890', 'janji_h1', '42']);
        expect(whatsapp.sendViaMetaCloud).toHaveBeenCalledTimes(1);
    });

    test('fromQueue row already taken is skipped', async () => {
        const { whatsapp, sender } = makeRetry({ queuedAffected: 0 }, [OK]);
        expect(await sender.send({ ...INPUT, fromQueue: true })).toEqual({ status: 'skipped', reason: 'already_claimed' });
        expect(whatsapp.sendViaMetaCloud).not.toHaveBeenCalled();
    });

    test('fromQueue opted-out number marks the queued row skipped, no INSERT', async () => {
        const { db, whatsapp, sender } = makeRetry({ optedOut: ['6281234567890'] }, [OK]);
        expect(await sender.send({ ...INPUT, fromQueue: true })).toEqual({ status: 'skipped', reason: 'opted_out' });
        expect(db.inserts()).toHaveLength(0);
        const upd = db.updates()[0];
        expect(upd.sql).toMatch(/status = 'skipped'/);
        expect(upd.sql).toMatch(/error_message = 'opted_out'/);
        expect(upd.sql).toMatch(/status = 'queued'/);
        expect(upd.params).toEqual(['janji_h1', '42']);
        expect(whatsapp.sendViaMetaCloud).not.toHaveBeenCalled();
    });

    test('429 then success retries once after the delay', async () => {
        const { whatsapp, sleep, sender } = makeRetry({}, [{ success: false, error: 'rate', httpStatus: 429, errorCode: '130429' }, OK]);
        expect(await sender.send(INPUT)).toEqual({ status: 'sent', messageId: 'wamid.Q' });
        expect(whatsapp.sendViaMetaCloud).toHaveBeenCalledTimes(2);
        expect(sleep).toHaveBeenCalledTimes(1);
        expect(sleep).toHaveBeenCalledWith(60000);
    });

    test('500 twice fails after exactly two calls', async () => {
        const { db, whatsapp, sender } = makeRetry({}, [{ success: false, error: 'boom', httpStatus: 500, errorCode: null }]);
        const res = await sender.send(INPUT);
        expect(res.status).toBe('failed');
        expect(whatsapp.sendViaMetaCloud).toHaveBeenCalledTimes(2);
        expect(db.updates().some(u => /status = 'failed'/.test(u.sql))).toBe(true);
    });

    test('non-retryable error code fails at once and stores the code', async () => {
        const { db, whatsapp, sleep, sender } = makeRetry({}, [{ success: false, error: 'blocked', httpStatus: 400, errorCode: '131049' }]);
        const res = await sender.send(INPUT);
        expect(res).toMatchObject({ status: 'failed', errorCode: '131049' });
        expect(whatsapp.sendViaMetaCloud).toHaveBeenCalledTimes(1);
        expect(sleep).not.toHaveBeenCalled();
        const upd = db.updates().find(u => /status = 'failed'/.test(u.sql));
        expect(upd.sql).toMatch(/error_code = \?/);
        expect(upd.params).toContain('131049');
    });

    test('fromQueue also retries on 429', async () => {
        const { whatsapp, sender } = makeRetry({}, [{ success: false, error: 'rate', httpStatus: 429 }, OK]);
        expect((await sender.send({ ...INPUT, fromQueue: true })).status).toBe('sent');
        expect(whatsapp.sendViaMetaCloud).toHaveBeenCalledTimes(2);
    });
});

describe('account-level failures of queued rows', () => {
    const { isAccountLevelFailure, ACCOUNT_LEVEL_META_ERROR_CODES } = require('../../services/WhatsAppTemplateSender');

    function makeOne(dbOpts, result) {
        const db = fakeDb(dbOpts);
        const whatsapp = fakeWhatsapp({ result });
        const sender = createWhatsAppTemplateSender({ db, whatsapp, logger: quiet, sleep: async () => {} });
        return { db, whatsapp, sender };
    }

    test('classification: 401/403/429/5xx, no HTTP status and listed codes are account-level; recipient codes are not', () => {
        expect(isAccountLevelFailure({ httpStatus: 401 })).toBe(true);
        expect(isAccountLevelFailure({ httpStatus: 403 })).toBe(true);
        expect(isAccountLevelFailure({ httpStatus: 429 })).toBe(true);
        expect(isAccountLevelFailure({ httpStatus: 503 })).toBe(true);
        expect(isAccountLevelFailure({ httpStatus: null })).toBe(true);
        expect(isAccountLevelFailure({ httpStatus: 400, errorCode: '132015' })).toBe(true);
        expect(isAccountLevelFailure({ httpStatus: 400, errorCode: 190 })).toBe(true);
        expect(isAccountLevelFailure({ httpStatus: 400, errorCode: '131026' })).toBe(false);
        expect(isAccountLevelFailure({ httpStatus: 400, errorCode: '131049' })).toBe(false);
        expect(isAccountLevelFailure({ httpStatus: 400, errorCode: null })).toBe(false);
        expect(ACCOUNT_LEVEL_META_ERROR_CODES).not.toContain('131026');
        expect(ACCOUNT_LEVEL_META_ERROR_CODES).not.toContain('131049');
    });

    test('fromQueue + 401: the claimed row goes back to queued (status only), never failed', async () => {
        const { db, sender } = makeOne({}, { success: false, error: 'expired', errorCode: '190', httpStatus: 401 });
        const res = await sender.send({ ...INPUT, fromQueue: true });
        expect(res).toMatchObject({ status: 'failed', requeued: true, errorCode: '190', httpStatus: 401 });
        const updates = db.updates();
        expect(updates.some(u => /status = 'failed'/.test(u.sql))).toBe(false);
        const back = updates.find(u => /SET status = 'queued'/.test(u.sql));
        expect(back.sql).toMatch(/status = 'claimed'/);
        expect(back.sql).not.toMatch(/error_message|error_code|created_at/);
        expect(back.params).toEqual(['janji_h1', '42']);
    });

    test('a personal notice (not from the queue) with 401 is still recorded as failed', async () => {
        const { db, sender } = makeOne({}, { success: false, error: 'expired', errorCode: '190', httpStatus: 401 });
        const res = await sender.send(INPUT);
        expect(res.status).toBe('failed');
        expect(res.requeued).toBeUndefined();
        expect(db.updates().some(u => /status = 'failed'/.test(u.sql))).toBe(true);
    });

    test('fromQueue + per-recipient code stays failed', async () => {
        const { db, sender } = makeOne({}, { success: false, error: 'undeliverable', errorCode: '131026', httpStatus: 400 });
        const res = await sender.send({ ...INPUT, fromQueue: true });
        expect(res.requeued).toBeUndefined();
        expect(db.updates().some(u => /status = 'failed'/.test(u.sql))).toBe(true);
    });
});
