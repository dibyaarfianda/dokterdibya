const crypto = require('crypto');
const {
    verifySignature,
    createWhatsAppWebhookService,
    AUTO_REPLY_TEXT,
    MAX_INBOUND_TEXT
} = require('../../services/WhatsAppWebhookService');

function fakeDb() {
    const calls = [];
    const query = jest.fn(async (sql, params) => {
        calls.push({ sql, params });
        return [{ affectedRows: 1 }];
    });
    const find = (re) => calls.filter(c => re.test(c.sql));
    return { query, calls, find };
}

const quiet = { warn: jest.fn(), error: jest.fn(), info: jest.fn() };
const formatPhone = (p) => {
    let d = String(p).replace(/\D/g, '');
    if (d.startsWith('0')) d = '62' + d.slice(1);
    return d;
};

const REPLY_TEXT = 'Pesan Anda kami terima dan dapat dibaca staf klinik, tetapi nomor ini tidak membalas chat. Untuk bertanya, gunakan Tanya Dokter di portal Sisiwanita. Untuk keadaan darurat, segera ke IGD.';

function build(db = fakeDb(), sendText = jest.fn(async () => ({ success: true }))) {
    return { db, sendText, svc: createWhatsAppWebhookService({ db, logger: quiet, formatPhone, sendText }) };
}

function statusPayload(...statuses) {
    return { entry: [{ changes: [{ value: { statuses } }] }] };
}
function messagePayload(...messages) {
    return { entry: [{ changes: [{ value: { messages } }] }] };
}

describe('verifySignature', () => {
    const secret = 'topsecret';
    const body = Buffer.from('{"a":1}');
    const good = 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');

    test('accepts matching HMAC', () => {
        expect(verifySignature(body, good, secret)).toBe(true);
    });
    test('rejects wrong signature', () => {
        const bad = 'sha256=' + crypto.createHmac('sha256', 'other').update(body).digest('hex');
        expect(verifySignature(body, bad, secret)).toBe(false);
        expect(verifySignature(body, 'sha256=abc', secret)).toBe(false);
    });
    test('rejects missing header', () => {
        expect(verifySignature(body, undefined, secret)).toBe(false);
    });
    test('rejects empty secret', () => {
        expect(verifySignature(body, good, '')).toBe(false);
        expect(verifySignature(body, good, undefined)).toBe(false);
    });
});

describe('WhatsAppWebhookService.handlePayload', () => {
    test('status updates never move backwards', async () => {
        const { svc, db } = build();
        const res = await svc.handlePayload(statusPayload(
            { id: 'wamid.A', status: 'delivered' },
            { id: 'wamid.A', status: 'read' },
            { id: 'wamid.A', status: 'delivered' }
        ));
        expect(res).toEqual({ statuses: 3, inbound: 0, optOuts: 0, autoReplies: 0, doctor: 0 });
        const updates = db.find(/UPDATE wa_messages/);
        expect(updates).toHaveLength(3);
        const second = updates[2];
        expect(second.sql).toMatch(/FIELD\(status/);
        expect(second.params).toContain('delivered');
        expect(second.params).toContain('wamid.A');
        expect(second.sql).toMatch(/status <> 'failed'/);
    });

    test('failed overwrites and stores error title', async () => {
        const { svc, db } = build();
        await svc.handlePayload(statusPayload(
            { id: 'wamid.B', status: 'failed', errors: [{ title: 'Message undeliverable' }] }
        ));
        const [u] = db.find(/UPDATE wa_messages/);
        expect(u.params).toEqual(expect.arrayContaining(['failed', 'Message undeliverable', 'wamid.B']));
        expect(u.sql).not.toMatch(/FIELD\(status/);
    });

    test('ignores unknown status values', async () => {
        const { svc, db } = build();
        const res = await svc.handlePayload(statusPayload({ id: 'wamid.C', status: 'deleted' }));
        expect(res.statuses).toBe(0);
        expect(db.calls).toHaveLength(0);
    });

    test.each(['STOP', ' berhenti ', 'Stop', 'Stop.', 'STOP!', 'Berhenti 🙏', '"stop"', 'unsubscribe', 'Unsubscribe.'])('inbound %j opts out', async (text) => {
        const { svc, db } = build();
        const res = await svc.handlePayload(messagePayload(
            { id: 'wamid.in1', from: '6281234567890', type: 'text', text: { body: text } }
        ));
        expect(res).toEqual({ statuses: 0, inbound: 1, optOuts: 1, autoReplies: 0, doctor: 0 });
        const [o] = db.find(/INSERT IGNORE INTO wa_opt_outs/);
        expect(o.params).toEqual(['6281234567890', 'inbound_stop']);
    });

    test('non-exact STOP text does not opt out', async () => {
        const { svc, db } = build();
        const res = await svc.handlePayload(messagePayload(
            { id: 'wamid.in2', from: '6281234567890', type: 'text', text: { body: 'stop dulu ya' } }
        ));
        expect(res).toEqual({ statuses: 0, inbound: 1, optOuts: 0, autoReplies: 1, doctor: 0 });
        expect(db.find(/wa_opt_outs/)).toHaveLength(0);
    });

    test('a failing inbound insert cannot lose a STOP (opt-out runs first)', async () => {
        const db = fakeDb();
        db.query.mockImplementation(async (sql, params) => {
            db.calls.push({ sql, params });
            if (/INSERT IGNORE INTO wa_messages/.test(sql)) throw Object.assign(new Error('secret 6281234567890'), { code: 'ER_X' });
            return [{ affectedRows: 1 }];
        });
        const logger = { warn: jest.fn(), error: jest.fn(), info: jest.fn() };
        const svc = createWhatsAppWebhookService({ db, logger, formatPhone, sendText: jest.fn(async () => ({ success: true })) });
        const res = await svc.handlePayload(messagePayload(
            { id: 'wamid.in9', from: '6281234567890', type: 'text', text: { body: 'STOP' } }
        ));
        expect(res.optOuts).toBe(1);
        expect(db.find(/INSERT IGNORE INTO wa_opt_outs/)).toHaveLength(1);
        const order = db.calls.map(c => (/wa_opt_outs/.test(c.sql) ? 'opt' : 'msg'));
        expect(order[0]).toBe('opt');
        expect(JSON.stringify(logger.warn.mock.calls)).not.toMatch(/secret|6281/);
        expect(JSON.stringify(logger.warn.mock.calls)).toMatch(/ER_X/);
    });

    test('the auto reply text is the approved one', () => {
        expect(AUTO_REPLY_TEXT).toBe(REPLY_TEXT);
        expect(MAX_INBOUND_TEXT).toBe(4096);
    });

    test('a patient text is stored with its type, also for STOP', async () => {
        const { svc, db } = build();
        await svc.handlePayload(messagePayload(
            { id: 'wamid.in3', from: '081234567890', type: 'text', text: { body: 'Dok, besok praktek?' } },
            { id: 'wamid.in4', from: '081234567890', type: 'text', text: { body: 'STOP' } }
        ));
        const ins = db.find(/INSERT IGNORE INTO wa_messages/);
        expect(ins).toHaveLength(2);
        for (const c of ins) {
            expect(c.sql).toMatch(/'inbound'/);
            expect(c.sql).toMatch(/'received'/);
            expect(c.sql).toMatch(/body_text, message_type/);
        }
        expect(ins[0].params).toEqual(['6281234567890', 'wamid.in3', 'Dok, besok praktek?', 'text']);
        expect(ins[1].params).toEqual(['6281234567890', 'wamid.in4', 'STOP', 'text']);
    });

    test('a long text is cut at 4096 characters without splitting an emoji', async () => {
        const { svc, db } = build();
        await svc.handlePayload(messagePayload(
            { id: 'wamid.long', from: '6281234567890', type: 'text', text: { body: '😀'.repeat(5000) } }
        ));
        const [ins] = db.find(/INSERT IGNORE INTO wa_messages/);
        expect(Array.from(ins.params[2])).toHaveLength(4096);
        expect(ins.params[2].endsWith('😀')).toBe(true);
    });

    test('a photo as the first message is stored by type and gets the auto reply', async () => {
        const { svc, db, sendText } = build();
        const res = await svc.handlePayload(messagePayload(
            { id: 'wamid.img', from: '6281234567890', type: 'image', image: { id: 'media1' } }
        ));
        const [ins] = db.find(/INSERT IGNORE INTO wa_messages/);
        expect(ins.params).toEqual(['6281234567890', 'wamid.img', null, 'image']);
        expect(res).toEqual({ statuses: 0, inbound: 1, optOuts: 0, autoReplies: 1, doctor: 0 });
        expect(sendText).toHaveBeenCalledWith('6281234567890', REPLY_TEXT);
        expect(db.find(/wa_opt_outs/)).toHaveLength(0);
    });

    test('a message without a type is stored as unknown', async () => {
        const { svc, db } = build();
        await svc.handlePayload(messagePayload({ id: 'wamid.u', from: '6281234567890' }));
        expect(db.find(/INSERT IGNORE INTO wa_messages/)[0].params).toEqual(['6281234567890', 'wamid.u', null, 'unknown']);
    });

    test('STOP clears portal consent for all three number forms (shared numbers covered by one UPDATE)', async () => {
        const { svc, db } = build();
        await svc.handlePayload(messagePayload(
            { id: 'wamid.s1', from: '6281234567890', type: 'text', text: { body: 'stop' } }
        ));
        const ups = db.find(/UPDATE patients/);
        expect(ups).toHaveLength(1);
        expect(ups[0].sql).toMatch(/wa_consent = 0/);
        expect(ups[0].sql).toMatch(/wa_consent_source = 'stop'/);
        expect(ups[0].sql).toMatch(/WHERE wa_consent = 1/);
        const forms = ['6281234567890', '081234567890', '81234567890'];
        expect(ups[0].params).toEqual([forms, forms]);
    });

    test('first non-stop text gets exactly one automatic reply with the fixed text', async () => {
        const { svc, db, sendText } = build();
        const res = await svc.handlePayload(messagePayload(
            { id: 'wamid.h1', from: '6281234567890', type: 'text', text: { body: 'halo' } }
        ));
        const [r] = db.find(/wa_auto_replies/);
        expect(r.sql).toMatch(/INSERT IGNORE INTO wa_auto_replies/);
        expect(r.params).toEqual(['6281234567890']);
        expect(db.find(/UPDATE wa_auto_replies/)).toHaveLength(0);
        expect(sendText).toHaveBeenCalledTimes(1);
        expect(sendText).toHaveBeenCalledWith('6281234567890', REPLY_TEXT);
        expect(res.autoReplies).toBe(1);
        expect(db.find(/UPDATE patients/)).toHaveLength(0);
    });

    test('known number: UPDATE after 24 h sends, inside the window does not', async () => {
        for (const [upd, expected] of [[1, 1], [0, 0]]) {
            const db = fakeDb();
            db.query.mockImplementation(async (sql, params) => {
                db.calls.push({ sql, params });
                if (/INSERT IGNORE INTO wa_auto_replies/.test(sql)) return [{ affectedRows: 0 }];
                if (/UPDATE wa_auto_replies/.test(sql)) return [{ affectedRows: upd }];
                return [{ affectedRows: 1 }];
            });
            const { svc, sendText } = build(db);
            const res = await svc.handlePayload(messagePayload(
                { id: 'wamid.h2', from: '6281234567890', type: 'text', text: { body: 'halo lagi' } }
            ));
            const [u] = db.find(/UPDATE wa_auto_replies/);
            expect(u.sql).toMatch(/replied_at < NOW\(\) - INTERVAL 24 HOUR/);
            expect(u.params).toEqual(['6281234567890']);
            await Promise.resolve();
            expect(sendText).toHaveBeenCalledTimes(expected);
            expect(res.autoReplies).toBe(expected);
        }
    });

    test('handlePayload resolves while the send is still pending; sync throw does not escape', async () => {
        const never = jest.fn(() => new Promise(() => {}));
        const { svc } = build(fakeDb(), never);
        const res = await svc.handlePayload(messagePayload(
            { id: 'wamid.p', from: '6281234567890', type: 'text', text: { body: 'halo' } }
        ));
        expect(res.autoReplies).toBe(1);
        expect(never).toHaveBeenCalledTimes(1);
        const thrower = jest.fn(() => { throw Object.assign(new Error('x'), { code: 'E_SYNC' }); });
        const logger = { warn: jest.fn(), error: jest.fn(), info: jest.fn() };
        const svc2 = createWhatsAppWebhookService({ db: fakeDb(), logger, formatPhone, sendText: thrower });
        await expect(svc2.handlePayload(messagePayload(
            { id: 'wamid.q', from: '6281234567890', type: 'text', text: { body: 'halo' } }
        ))).resolves.toEqual(expect.objectContaining({ inbound: 1 }));
        await new Promise(r => setImmediate(r));
        expect(JSON.stringify(logger.warn.mock.calls)).toMatch(/E_SYNC/);
    });

    test('STOP gets no automatic reply and no reservation', async () => {
        const { svc, db, sendText } = build();
        await svc.handlePayload(messagePayload(
            { id: 'wamid.s2', from: '6281234567890', type: 'text', text: { body: 'STOP' } }
        ));
        expect(sendText).not.toHaveBeenCalled();
        expect(db.find(/wa_auto_replies/)).toHaveLength(0);
    });

    test('duplicate delivery (insert ignored) triggers no reply attempt', async () => {
        const db = fakeDb();
        db.query.mockImplementation(async (sql, params) => {
            db.calls.push({ sql, params });
            return [{ affectedRows: /INSERT IGNORE INTO wa_messages/.test(sql) ? 0 : 1 }];
        });
        const { svc, sendText } = build(db);
        await svc.handlePayload(messagePayload(
            { id: 'wamid.dup', from: '6281234567890', type: 'text', text: { body: 'halo' } }
        ));
        expect(sendText).not.toHaveBeenCalled();
        expect(db.find(/wa_auto_replies/)).toHaveLength(0);
    });

    test('a rejecting or failing sendText does not reject handlePayload and logs the code only', async () => {
        for (const sendText of [
            jest.fn(async () => { throw Object.assign(new Error('x 6281234567890 halo'), { code: 'E_NET' }); }),
            jest.fn(async () => ({ success: false, errorCode: 131047, error: 'text 6281234567890' }))
        ]) {
            const logger = { warn: jest.fn(), error: jest.fn(), info: jest.fn() };
            const svc = createWhatsAppWebhookService({ db: fakeDb(), logger, formatPhone, sendText });
            await expect(svc.handlePayload(messagePayload(
                { id: 'wamid.f', from: '6281234567890', type: 'text', text: { body: 'halo' } }
            ))).resolves.toEqual(expect.objectContaining({ inbound: 1 }));
            await new Promise(r => setImmediate(r));
            const logged = JSON.stringify(logger.warn.mock.calls);
            expect(logged).toMatch(/E_NET|131047/);
            expect(logged).not.toMatch(/6281|halo/);
        }
    });

    test('ignores messages without id or sender and empty entries', async () => {
        const { svc, db } = build();
        const zero = { statuses: 0, inbound: 0, optOuts: 0, autoReplies: 0, doctor: 0 };
        await expect(svc.handlePayload({ entry: [] })).resolves.toEqual(zero);
        await expect(svc.handlePayload(messagePayload({ type: 'image' }))).resolves.toEqual(zero);
        await expect(svc.handlePayload(messagePayload({ type: 'text', id: 'wamid.x', text: { body: 'a' } }))).resolves.toEqual(zero);
        await expect(svc.handlePayload({})).resolves.toEqual(zero);
        expect(db.calls).toHaveLength(0);
    });

    test('one failing event is logged without body and processing continues', async () => {
        const db = fakeDb();
        let n = 0;
        db.query.mockImplementation(async () => {
            if (n++ === 0) throw new Error('boom 6281');
            return [{ affectedRows: 1 }];
        });
        const logger = { warn: jest.fn(), error: jest.fn(), info: jest.fn() };
        const svc = createWhatsAppWebhookService({ db, logger, formatPhone, sendText: jest.fn(async () => ({ success: true })) });
        const res = await svc.handlePayload(statusPayload(
            { id: 'wamid.D', status: 'sent' },
            { id: 'wamid.E', status: 'read' }
        ));
        expect(res.statuses).toBe(1);
        expect(logger.warn).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(logger.warn.mock.calls)).not.toMatch(/6281/);
    });
});
