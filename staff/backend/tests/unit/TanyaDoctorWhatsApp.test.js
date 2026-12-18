'use strict';

const fs = require('fs');
const path = require('path');
const { saveDoctorAnswer } = require('../../services/TanyaDoctorAnswer');
const {
    createTanyaDoctorForward, PURPOSE_FORWARD, questionIdFromRef, followUpRef, questionParam
} = require('../../services/TanyaDoctorForward');
const { createTanyaDoctorInbound, REPLIES } = require('../../services/TanyaDoctorInbound');
const { findProblems, loadForwardStatus } = require('../../services/TanyaForwardStatus');
const { createWhatsAppWebhookService } = require('../../services/WhatsAppWebhookService');
const { WHATSAPP_TEMPLATES, buildBodyComponents } = require('../../config/whatsapp-templates');

const read = (...parts) => fs.readFileSync(path.join(__dirname, '..', '..', ...parts), 'utf8');
const quiet = { warn: jest.fn(), error: jest.fn(), info: jest.fn() };
const ON = { TANYA_WA_NOTIFY_ENABLED: 'true', TANYA_WA_DOCTOR_PHONE: '0811-1111-111', TANYA_WA_DOCTOR_USER_ID: 'DOC1' };
const DOCTOR = '628111111111';
const formatPhone = (p) => {
    const d = String(p || '').replace(/\D/g, '');
    if (!d) return null;
    return d.startsWith('0') ? `62${d.slice(1)}` : d;
};

describe('saveDoctorAnswer', () => {
    const run = async (question, extra = {}) => {
        const calls = [];
        const db = { query: jest.fn(async (sql, params) => { calls.push([sql.replace(/\s+/g, ' ').trim(), params]); return [{}]; }) };
        await saveDoctorAnswer({ db, question, senderId: 'DOC1', senderName: 'dr. A', message: 'Jawab', logger: quiet, ...extra });
        return calls;
    };

    test('writes the reply, marks an open question answered, tells the patient', async () => {
        const calls = await run({ id: 'QST1', patient_id: 'P1', status: 'open' });
        expect(calls[0][0]).toMatch(/^INSERT INTO question_replies .*'doctor'/);
        expect(calls[0][1]).toEqual(['QST1', 'DOC1', 'Jawab', null]);
        expect(calls[1][0]).toBe("UPDATE patient_questions SET status = 'answered' WHERE id = ?");
        expect(calls[2][0]).toMatch(/^INSERT INTO patient_notifications .*'system'/);
        expect(calls[2][1]).toEqual(['P1', 'dr. A Menjawab', '/tanya-dokter.html?questionId=QST1']);
    });

    test('an already answered question keeps its status', async () => {
        const calls = await run({ id: 'QST1', patient_id: 'P1', status: 'answered' });
        expect(calls.map(c => c[0]).some(sql => sql.startsWith('UPDATE patient_questions'))).toBe(false);
    });

    test('a failing notification does not undo the answer', async () => {
        const db = { query: jest.fn(async (sql) => { if (/patient_notifications/.test(sql)) throw new Error('x'); return [{}]; }) };
        await expect(saveDoctorAnswer({
            db, question: { id: 'Q', patient_id: 'P', status: 'open' }, senderId: 'D', senderName: 'd', message: 'm', logger: quiet
        })).resolves.toBeUndefined();
    });

    test('the staff panel route uses it', () => {
        const route = read('routes', 'patient-questions.js');
        expect(route).toContain('await saveDoctorAnswer({');
        expect(route.match(/INSERT INTO question_replies/g)).toHaveLength(1); // only the patient's own reply
    });
});

describe('TanyaDoctorForward', () => {
    const make = (env = ON, sendResult = { status: 'sent', messageId: 'wamid.1' }) => {
        const sender = { isConfigured: jest.fn(() => true), send: jest.fn(async () => sendResult) };
        return { sender, forward: createTanyaDoctorForward({ sender, env, logger: quiet }) };
    };
    const question = { id: 'QST9', assigned_doctor_id: 'DOC1' };

    test('the template is registered with the three parameters, in order', () => {
        expect(WHATSAPP_TEMPLATES.tanya_dokter_baru.params).toEqual(['nama', 'kode', 'pertanyaan']);
        expect(PURPOSE_FORWARD).toBe('tanya_dokter_baru');
    });

    test('a question goes to the doctor phone, one row per question', async () => {
        const { sender, forward } = make();
        await forward.forwardQuestion({ question, patientName: 'Siti', text: 'Dok,\nsaya mual\n\nterus', hasImage: false });
        expect(sender.send).toHaveBeenCalledWith({
            purpose: 'tanya_dokter_baru', refType: 'patient_question', refId: 'QST9', phone: '0811-1111-111',
            values: { nama: 'Siti', kode: 'QST9', pertanyaan: 'Dok, saya mual terus' }
        });
    });

    test('a follow-up has its own ref, which still names the question', async () => {
        const { sender, forward } = make();
        await forward.forwardFollowUp({ question, replyId: 12, patientName: 'Siti', text: 'Sudah minum obat' });
        expect(sender.send.mock.calls[0][0]).toMatchObject({ refType: 'question_reply', refId: 'QST9:r12' });
        expect(followUpRef('QST9', 12)).toBe('QST9:r12');
        expect(questionIdFromRef('QST9:r12')).toBe('QST9');
        expect(questionIdFromRef('QST9')).toBe('QST9');
        expect('QST9:r12345678901234567890'.length).toBeLessThanOrEqual(40);
    });

    test('long text is cut, a photo is mentioned, empty text and name still send', () => {
        const long = questionParam('a'.repeat(700), false);
        expect(long).toBe('a'.repeat(560) + ' ... (lanjutan di panel staf)');
        expect(questionParam('a'.repeat(600), false)).toBe('a'.repeat(600));
        expect(questionParam('Lihat foto', true)).toBe('Lihat foto [dengan foto]');
        expect(questionParam('   ', true)).toBe('(tanpa teks) [dengan foto]');
        expect(questionParam(null, false)).toBe('(tanpa teks)');
        // Meta refuses empty parameters: every value must be non-empty.
        expect(() => buildBodyComponents(WHATSAPP_TEMPLATES.tanya_dokter_baru,
            { nama: 'Pasien', kode: 'Q', pertanyaan: questionParam('', false) })).not.toThrow();
    });

    test('an empty patient name becomes "Pasien"', async () => {
        const { sender, forward } = make();
        await forward.forwardQuestion({ question, patientName: '  ', text: 'x' });
        expect(sender.send.mock.calls[0][0].values.nama).toBe('Pasien');
    });

    test('off, no phone, or another doctor: nothing is sent', async () => {
        for (const env of [{}, { ...ON, TANYA_WA_NOTIFY_ENABLED: 'false' }, { ...ON, TANYA_WA_DOCTOR_PHONE: '' }]) {
            const { sender, forward } = make(env);
            expect((await forward.forwardQuestion({ question, patientName: 'S', text: 'x' })).status).toBe('skipped');
            expect(sender.send).not.toHaveBeenCalled();
        }
        const { sender, forward } = make();
        const other = await forward.forwardQuestion({ question: { id: 'Q2', assigned_doctor_id: 'DOC2' }, patientName: 'S', text: 'x' });
        expect(other).toEqual({ status: 'skipped', reason: 'other_doctor' });
        expect(sender.send).not.toHaveBeenCalled();
    });

    test('a sender crash never throws and never logs the text or the phone', async () => {
        const sender = { isConfigured: () => true, send: jest.fn(async () => { throw new Error('boom 0811 rahasia'); }) };
        const logger = { warn: jest.fn() };
        const forward = createTanyaDoctorForward({ sender, env: ON, logger });
        expect(await forward.forwardQuestion({ question, patientName: 'Siti', text: 'rahasia' })).toEqual({ status: 'failed', reason: 'error' });
        expect(JSON.stringify(logger.warn.mock.calls)).not.toMatch(/rahasia|0811|Siti/);
    });

    test('configProblem: only while the switch is on', () => {
        expect(make({}).forward.configProblem()).toBeNull();
        expect(make({ ...ON, TANYA_WA_DOCTOR_PHONE: '' }).forward.configProblem()).toBe('Nomor WhatsApp dokter belum diisi.');
        const { sender, forward } = make();
        expect(forward.configProblem()).toBeNull();
        sender.isConfigured.mockReturnValue(false);
        expect(forward.configProblem()).toBe('WhatsApp Meta belum dikonfigurasi.');
    });

    test('the Fonnte path and the old webhook routes are gone from the question route', () => {
        const route = read('routes', 'patient-questions.js');
        expect(route).not.toMatch(/whatsappService|sendAuto|generateWaLink|Fonnte\b.*send|TANYA_WA_WEBHOOK_SECRET/);
        expect(route).not.toContain("'/whatsapp/webhook'");
        expect(route).toContain('forward.forwardQuestion(');
        expect(route).toContain('forward.forwardFollowUp(');
    });
});

describe('TanyaDoctorInbound', () => {
    function world({ question = { id: 'QST9', patient_id: 'P1', status: 'open', assigned_doctor_id: 'DOC1', patient_name: 'Siti' },
        forwards = { 'wamid.out1': 'QST9', 'wamid.out2': 'QST9:r12' }, doctor = { new_id: 'DOC1', name: 'dr. Dibya' }, env = ON } = {}) {
        const seen = new Set();
        const calls = [];
        const db = {
            query: jest.fn(async (sql, params) => {
                const flat = sql.replace(/\s+/g, ' ').trim();
                calls.push([flat, params]);
                if (flat.startsWith('INSERT IGNORE INTO wa_messages')) {
                    const id = params[2];
                    if (seen.has(id)) return [{ affectedRows: 0 }];
                    seen.add(id);
                    return [{ affectedRows: 1 }];
                }
                if (flat.startsWith('SELECT ref_id FROM wa_messages')) {
                    return [forwards[params[0]] ? [{ ref_id: forwards[params[0]] }] : []];
                }
                if (/FROM patient_questions/.test(flat)) return [question && question.id === params[0] ? [question] : []];
                if (/FROM users/.test(flat)) return [doctor && doctor.new_id === params[0] ? [doctor] : []];
                return [{ affectedRows: 1 }];
            })
        };
        const sendText = jest.fn(async () => ({ success: true }));
        const inbound = createTanyaDoctorInbound({ db, env, sendText, formatPhone, logger: quiet });
        const answers = () => calls.filter(c => c[0].startsWith('INSERT INTO question_replies'));
        return { db, calls, sendText, inbound, answers };
    }
    const text = (id, body, contextId) => ({ id, from: DOCTOR, type: 'text', text: { body }, ...(contextId ? { context: { id: contextId } } : {}) });

    test('only the configured number is the doctor, and only while the switch is on', () => {
        expect(world().inbound.isDoctorPhone(DOCTOR)).toBe(true);
        expect(world().inbound.isDoctorPhone('628222222222')).toBe(false);
        expect(world({ env: {} }).inbound.isDoctorPhone(DOCTOR)).toBe(false);
        expect(world({ env: { ...ON, TANYA_WA_DOCTOR_PHONE: '' } }).inbound.isDoctorPhone('')).toBe(false);
        expect(world({ env: { ...ON, TANYA_WA_NOTIFY_ENABLED: 'false' } }).inbound.isDoctorPhone(DOCTOR)).toBe(false);
    });

    test('a reply (Balas) to the forwarded question becomes the answer', async () => {
        const w = world();
        const result = await w.inbound.handle(text('wamid.in1', '  Minum air hangat ya.  ', 'wamid.out1'), DOCTOR);
        expect(result).toEqual({ action: 'answered' });
        expect(w.answers()[0][1]).toEqual(['QST9', 'DOC1', 'Minum air hangat ya.', null]);
        expect(w.sendText).toHaveBeenCalledWith(DOCTOR, 'Jawaban untuk Siti terkirim.');
        // The answer text is not kept in wa_messages.
        const row = w.calls.find(c => c[0].startsWith('INSERT IGNORE INTO wa_messages'));
        expect(row[0]).toContain("'received', NULL");
        expect(row[1]).toEqual(['tanya_dokter_jawab', DOCTOR, 'wamid.in1', 'text']);
    });

    test('a reply to a forwarded follow-up answers the same question', async () => {
        const w = world();
        await w.inbound.handle(text('wamid.in2', 'Lanjutkan obatnya', 'wamid.out2'), DOCTOR);
        expect(w.answers()[0][1][0]).toBe('QST9');
    });

    test('Meta delivering the same message twice saves one answer and sends one confirmation', async () => {
        const w = world();
        await w.inbound.handle(text('wamid.in1', 'Jawab', 'wamid.out1'), DOCTOR);
        expect(await w.inbound.handle(text('wamid.in1', 'Jawab', 'wamid.out1'), DOCTOR)).toEqual({ action: 'duplicate' });
        expect(w.answers()).toHaveLength(1);
        expect(w.sendText).toHaveBeenCalledTimes(1);
    });

    test('without Balas: the old format QSTxxxx: jawaban still works', async () => {
        const w = world();
        expect(await w.inbound.handle(text('wamid.in3', 'qst9: boleh, lanjut'), DOCTOR)).toEqual({ action: 'answered' });
        expect(w.answers()[0][1]).toEqual(['QST9', 'DOC1', 'boleh, lanjut', null]);
    });

    test('without Balas and without a code: the doctor is told how to answer', async () => {
        const w = world();
        expect(await w.inbound.handle(text('wamid.in4', 'Halo'), DOCTOR)).toEqual({ action: 'need_reply' });
        expect(w.sendText).toHaveBeenCalledWith(DOCTOR, 'Untuk menjawab, tekan lama pesan pertanyaannya lalu pilih Balas.');
        expect(w.answers()).toHaveLength(0);
    });

    test('a reply to some other clinic message is not an answer', async () => {
        const w = world();
        expect(await w.inbound.handle(text('wamid.in5', 'Oke', 'wamid.unknown'), DOCTOR)).toEqual({ action: 'need_reply' });
        expect(w.answers()).toHaveLength(0);
    });

    test('a photo or voice note as the answer is refused', async () => {
        const w = world();
        const photo = { id: 'wamid.in6', from: DOCTOR, type: 'image', image: { id: 'm1' }, context: { id: 'wamid.out1' } };
        expect(await w.inbound.handle(photo, DOCTOR)).toEqual({ action: 'not_text' });
        expect(w.sendText).toHaveBeenCalledWith(DOCTOR, 'Hanya jawaban berupa teks yang dapat dikirim.');
        expect(w.answers()).toHaveLength(0);
    });

    test('a closed question gets no answer', async () => {
        const w = world({ question: { id: 'QST9', patient_id: 'P1', status: 'closed', assigned_doctor_id: 'DOC1' } });
        expect(await w.inbound.handle(text('wamid.in7', 'Jawab', 'wamid.out1'), DOCTOR)).toEqual({ action: 'closed' });
        expect(w.sendText).toHaveBeenCalledWith(DOCTOR, 'Pertanyaan ini sudah ditutup. Jawaban tidak dikirim.');
        expect(w.answers()).toHaveLength(0);
    });

    test('a question that no longer exists', async () => {
        const w = world({ question: null });
        expect(await w.inbound.handle(text('wamid.in8', 'Jawab', 'wamid.out1'), DOCTOR)).toEqual({ action: 'not_found' });
        expect(w.sendText).toHaveBeenCalledWith(DOCTOR, 'Pertanyaan tidak ditemukan.');
    });

    test('the answer is signed by the assigned doctor account, which must be a doctor', async () => {
        const w = world();
        await w.inbound.handle(text('wamid.in9', 'Jawab', 'wamid.out1'), DOCTOR);
        const userQuery = w.calls.find(c => /FROM users/.test(c[0]));
        expect(userQuery[1]).toEqual(['DOC1', 'dokter']);
        const none = world({ doctor: null });
        expect(await none.inbound.handle(text('wamid.in10', 'Jawab', 'wamid.out1'), DOCTOR)).toEqual({ action: 'no_doctor' });
        expect(none.answers()).toHaveLength(0);
    });

    test('a database failure tells the doctor to send again, without throwing', async () => {
        const w = world();
        w.db.query.mockImplementationOnce(async () => [{ affectedRows: 1 }]).mockImplementationOnce(async () => { throw new Error('db'); });
        expect(await w.inbound.handle(text('wamid.in11', 'Jawab', 'wamid.out1'), DOCTOR)).toEqual({ action: 'error' });
        expect(w.sendText).toHaveBeenCalledWith(DOCTOR, REPLIES.error);
    });

    test('a failing confirmation does not undo the answer', async () => {
        const w = world();
        w.sendText.mockRejectedValue(new Error('meta down'));
        expect(await w.inbound.handle(text('wamid.in12', 'Jawab', 'wamid.out1'), DOCTOR)).toEqual({ action: 'answered' });
        expect(w.answers()).toHaveLength(1);
    });
});

describe('webhook: the doctor branch', () => {
    const payload = (msg) => ({ entry: [{ changes: [{ value: { messages: [msg] } }] }] });
    const OLD = { ...process.env };
    afterEach(() => { process.env = { ...OLD }; });

    function service() {
        const calls = [];
        const db = { query: jest.fn(async (sql, params) => { calls.push([sql.replace(/\s+/g, ' ').trim(), params]); return [{ affectedRows: 1 }]; }) };
        const sendText = jest.fn(async () => ({ success: true }));
        return { calls, sendText, svc: createWhatsAppWebhookService({ db, logger: quiet, formatPhone, sendText }) };
    }

    test('by default the real doctor handler is wired; off = the doctor number is an ordinary sender', async () => {
        delete process.env.TANYA_WA_NOTIFY_ENABLED;
        process.env.TANYA_WA_DOCTOR_PHONE = DOCTOR;
        const { calls, svc } = service();
        const counts = await svc.handlePayload(payload({ id: 'wamid.a', from: DOCTOR, type: 'text', text: { body: 'Halo' } }));
        expect(counts.doctor).toBe(0);
        expect(calls.some(c => /INSERT IGNORE INTO wa_messages/.test(c[0]) && c[1].includes('Halo'))).toBe(true);
    });

    test('on: a doctor message never enters the patient inbox, STOP from it opts nobody out, no auto reply', async () => {
        process.env.TANYA_WA_NOTIFY_ENABLED = 'true';
        process.env.TANYA_WA_DOCTOR_PHONE = DOCTOR;
        const { calls, sendText, svc } = service();
        const counts = await svc.handlePayload(payload({ id: 'wamid.b', from: DOCTOR, type: 'text', text: { body: 'STOP' } }));
        expect(counts.doctor).toBe(1);
        expect(counts.optOuts).toBe(0);
        expect(calls.some(c => /wa_opt_outs|wa_consent|wa_auto_replies/.test(c[0]))).toBe(false);
        expect(calls.some(c => (c[1] || []).includes('STOP'))).toBe(false);
        expect(sendText).toHaveBeenCalledTimes(1);
        expect(sendText.mock.calls[0][1]).toBe(REPLIES.need_reply);
    });

    test('on: other numbers still go to the patient path', async () => {
        process.env.TANYA_WA_NOTIFY_ENABLED = 'true';
        process.env.TANYA_WA_DOCTOR_PHONE = DOCTOR;
        const { calls, svc } = service();
        const counts = await svc.handlePayload(payload({ id: 'wamid.c', from: '628333333333', type: 'text', text: { body: 'Halo' } }));
        expect(counts.doctor).toBe(0);
        expect(calls.some(c => (c[1] || []).includes('Halo'))).toBe(true);
    });
});

describe('TanyaForwardStatus', () => {
    const q = (over = {}) => ({ id: 'QST1', patient_name: 'Siti', at: '2026-12-19 10:00:00', age_minutes: 30, last_patient_reply_id: null, ...over });

    test('a waiting question with a delivered forward is fine', () => {
        for (const status of ['sent', 'delivered', 'read']) {
            expect(findProblems([q()], [{ ref_id: 'QST1', status }])).toEqual([]);
        }
    });

    test('no row at all, a failed row or a skipped row is a problem', () => {
        expect(findProblems([q()], [])).toEqual([{ question_id: 'QST1', patient_name: 'Siti', at: '2026-12-19 10:00:00', reason: 'tidak terkirim' }]);
        expect(findProblems([q()], [{ ref_id: 'QST1', status: 'failed', error_message: 'Template tidak ditemukan' }])[0].reason).toBe('Template tidak ditemukan');
        expect(findProblems([q()], [{ ref_id: 'QST1', status: 'skipped', error_message: 'opted_out' }])[0].reason).toBe('opted_out');
        expect(findProblems([q()], [{ ref_id: 'QST1', status: 'claimed' }])).toHaveLength(1);
    });

    test('a follow-up is checked by its own forward, not by the question forward', () => {
        const waiting = q({ last_patient_reply_id: 12 });
        expect(findProblems([waiting], [{ ref_id: 'QST1', status: 'read' }])).toHaveLength(1);
        expect(findProblems([waiting], [{ ref_id: 'QST1:r12', status: 'sent' }])).toEqual([]);
    });

    test('the first 5 minutes and anything older than 7 days are left out', () => {
        expect(findProblems([q({ age_minutes: 4 })], [])).toEqual([]);
        expect(findProblems([q({ age_minutes: 5 })], [])).toHaveLength(1);
        expect(findProblems([q({ age_minutes: 7 * 24 * 60 + 1 })], [])).toEqual([]);
    });

    test('switch off: nothing is reported and nothing is read', async () => {
        const db = { query: jest.fn() };
        const forward = { isEnabled: () => false, configProblem: () => null };
        expect(await loadForwardStatus({ db, forward })).toEqual({ enabled: false, config_problem: null, problems: [] });
        expect(db.query).not.toHaveBeenCalled();
    });

    test('switch on: open questions against forward rows, plus a configuration problem', async () => {
        const db = { query: jest.fn()
            .mockResolvedValueOnce([[q(), q({ id: 'QST2', last_patient_reply_id: 7 })]])
            .mockResolvedValueOnce([[{ ref_id: 'QST1', status: 'delivered' }]]) };
        const forward = { isEnabled: () => true, configProblem: () => 'WhatsApp Meta belum dikonfigurasi.' };
        const status = await loadForwardStatus({ db, forward, env: { TANYA_WA_DOCTOR_USER_ID: 'DOC1' } });
        expect(db.query.mock.calls[0][0]).toContain("pq.status = 'open'");
        expect(db.query.mock.calls[0][1]).toEqual(['DOC1', 'DOC1']);
        expect(db.query.mock.calls[1][1]).toEqual(['tanya_dokter_baru', ['QST1', 'QST2:r7']]);
        expect(status.enabled).toBe(true);
        expect(status.config_problem).toBe('WhatsApp Meta belum dikonfigurasi.');
        expect(status.problems.map(p => p.question_id)).toEqual(['QST2']);
    });

    test('the status route sits before /staff/:id and is for protected accounts only', () => {
        const route = read('routes', 'patient-questions.js');
        const at = route.indexOf("router.get('/staff/forward-status'");
        expect(at).toBeGreaterThan(-1);
        expect(at).toBeLessThan(route.indexOf("router.get('/staff/:id'"));
        expect(route.slice(at, at + 400)).toContain('isProtectedAccount(req.user)');
    });
});

describe('review fixes', () => {
    test('the confirmation to the doctor does not hold up the webhook', async () => {
        const db = { query: jest.fn(async (sql, params) => {
            if (/INSERT IGNORE/.test(sql)) return [{ affectedRows: 1 }];
            return [[]];
        }) };
        let release;
        const sendText = jest.fn(() => new Promise(r => { release = r; }));
        const inbound = createTanyaDoctorInbound({ db, env: ON, sendText, formatPhone, logger: quiet });
        const result = await Promise.race([
            inbound.handle({ id: 'wamid.slow', from: DOCTOR, type: 'text', text: { body: 'Halo' } }, DOCTOR),
            new Promise(r => setTimeout(() => r('blocked'), 200))
        ]);
        expect(result).toEqual({ action: 'need_reply' });
        expect(sendText).toHaveBeenCalledTimes(1);
        release({ success: true });
    });

    test('a doctor number that sent STOP is reported as a configuration problem', async () => {
        const forward = { isEnabled: () => true, configProblem: () => null };
        const db = { query: jest.fn(async (sql) => {
            if (/wa_opt_outs/.test(sql)) return [[{ 1: 1 }]];
            return [[]];
        }) };
        const status = await loadForwardStatus({ db, forward, env: { ...ON } });
        const optQuery = db.query.mock.calls.find(c => /wa_opt_outs/.test(c[0]));
        expect(optQuery[1]).toEqual([DOCTOR]);
        expect(status.config_problem).toBe('Nomor WhatsApp dokter tercatat berhenti berlangganan (STOP). Pesan tidak dikirim.');
    });

    test('an existing configuration problem wins; no doctor phone, no opt-out query', async () => {
        const db = { query: jest.fn(async () => [[]]) };
        const forward = { isEnabled: () => true, configProblem: () => 'Nomor WhatsApp dokter belum diisi.' };
        const status = await loadForwardStatus({ db, forward, env: { TANYA_WA_NOTIFY_ENABLED: 'true' } });
        expect(status.config_problem).toBe('Nomor WhatsApp dokter belum diisi.');
        expect(db.query.mock.calls.some(c => /wa_opt_outs/.test(c[0]))).toBe(false);
    });
});
