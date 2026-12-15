const { createWhatsAppBroadcast } = require('../../services/WhatsAppBroadcast');

const wib = (hhmm) => new Date(`2026-12-15T${hhmm}:00+07:00`);
const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
const whatsapp = {
    formatPhoneNumber(phone) {
        const c = String(phone).replace(/\D/g, '');
        if (c.startsWith('62')) return c;
        if (c.startsWith('0')) return '62' + c.slice(1);
        if (c.startsWith('8')) return '62' + c;
        return c;
    }
};

// In-memory fake of the tables the service touches.
function makeFake({ patients = [], optOuts = [], announcements = {} } = {}) {
    const state = { patients, optOuts, announcements, messages: [], broadcasts: [], calls: [], nextId: 1 };
    const likeMatch = (ref, pattern) => String(ref).startsWith(String(pattern).replace(/%$/, ''));
    const db = {
        query: jest.fn(async (sql, params = []) => {
            state.calls.push({ sql, params });
            if (/FROM patients\s+WHERE wa_consent = 1/.test(sql)) {
                let rows = state.patients.filter(p => Number(p.wa_consent) === 1 && p.status !== 'deleted');
                if (/AND id IN \(\?\)/.test(sql)) rows = rows.filter(p => params[0].includes(p.id));
                rows = [...rows].sort((a, b) => String(a.id).localeCompare(String(b.id)));
                return [rows.map(p => ({ id: p.id, full_name: p.full_name, phone: p.whatsapp || p.phone }))];
            }
            if (/SELECT phone FROM wa_opt_outs/.test(sql)) return [state.optOuts.map(phone => ({ phone }))];
            if (/SELECT id FROM wa_broadcasts WHERE announcement_id/.test(sql)) {
                return [state.broadcasts.filter(b => b.announcement_id === params[0]).map(b => ({ id: b.id }))];
            }
            if (/SELECT COUNT\(\*\) AS n FROM wa_messages/.test(sql)) {
                return [[{ n: state.messages.filter(m => m.status === 'queued' && likeMatch(m.ref_id, params[1])).length }]];
            }
            if (/INSERT INTO wa_broadcasts/.test(sql)) {
                if (state.failBroadcastInsert) { state.failBroadcastInsert = false; throw new Error('crash'); }
                state.broadcasts.push({
                    id: state.broadcasts.length + 1, announcement_id: params[0], status: params[1],
                    total: params[2], created_by: params[3]
                });
                return [{ affectedRows: 1 }];
            }
            if (/INSERT IGNORE INTO wa_messages/.test(sql)) {
                for (const v of params[0]) {
                    if (state.messages.some(m => m.purpose === v[1] && m.ref_id === v[3])) continue;
                    state.messages.push({
                        id: state.nextId++, direction: v[0], purpose: v[1], ref_type: v[2], ref_id: v[3],
                        patient_id: v[4], phone: v[5], template_name: v[6], status: v[7], error_message: null
                    });
                }
                return [{ affectedRows: params[0].length }];
            }
            if (/UPDATE wa_broadcasts SET status = 'stopped'/.test(sql)) {
                const onlySending = /AND status = 'sending'/.test(sql);
                state.broadcasts.filter(b => b.announcement_id === params[0] && (!onlySending || b.status === 'sending'))
                    .forEach(b => { b.status = 'stopped'; });
                return [{ affectedRows: 1 }];
            }
            if (/UPDATE wa_messages SET status = 'skipped', error_message = 'stopped'/.test(sql)) {
                state.messages.filter(m => m.status === 'queued' && likeMatch(m.ref_id, params[1]))
                    .forEach(m => { m.status = 'skipped'; m.error_message = 'stopped'; });
                return [{ affectedRows: 1 }];
            }
            if (/FROM wa_messages m\s+JOIN wa_broadcasts b/.test(sql)) {
                const limit = params[1];
                const out = [];
                const activeOnly = /a\.status = 'active'/.test(sql);
                for (const b of state.broadcasts.filter(x => x.status === 'sending')) {
                    const ann = state.announcements[b.announcement_id];
                    if (activeOnly && ann && (ann.status || 'active') !== 'active') continue;
                    const rows = state.messages
                        .filter(m => m.status === 'queued' && likeMatch(m.ref_id, `${b.announcement_id}:`))
                        .sort((x, y) => String(x.patient_id).localeCompare(String(y.patient_id)));
                    for (const m of rows) {
                        const p = state.patients.find(pp => pp.id === m.patient_id);
                        const a = state.announcements[b.announcement_id];
                        out.push({
                            id: m.id, ref_id: m.ref_id, patient_id: m.patient_id, title: a ? a.title : null,
                            found_patient: p ? p.id : null, full_name: p && p.full_name,
                            wa_consent: p && p.wa_consent, phone: p && (p.whatsapp || p.phone)
                        });
                    }
                }
                return [out.slice(0, limit)];
            }
            if (/UPDATE wa_messages SET status = 'skipped', error_message = \? WHERE id = \?/.test(sql)) {
                const m = state.messages.find(x => x.id === params[1] && x.status === 'queued');
                if (m) { m.status = 'skipped'; m.error_message = params[0]; }
                return [{ affectedRows: m ? 1 : 0 }];
            }
            if (/UPDATE wa_broadcasts b SET b.status = 'done'/.test(sql)) {
                for (const b of state.broadcasts.filter(x => x.status === 'sending')) {
                    const open = state.messages.some(m => m.status === 'queued' && likeMatch(m.ref_id, `${b.announcement_id}:`));
                    if (!open) b.status = 'done';
                }
                return [{ affectedRows: 1 }];
            }
            if (/SELECT 1 FROM wa_opt_outs WHERE phone = \?/.test(sql)) {
                return [state.optOuts.includes(params[0]) ? [{ 1: 1 }] : []];
            }
            if (/SET status = 'claimed', created_at = NOW\(\), phone = \?/.test(sql)) {
                const m = state.messages.find(x => x.purpose === params[1] && x.ref_id === params[2] && x.status === 'queued');
                if (m) { m.status = 'claimed'; m.phone = params[0]; }
                return [{ affectedRows: m ? 1 : 0 }];
            }
            if (/UPDATE wa_messages SET status = 'sent', wa_message_id = \?/.test(sql)) {
                const m = state.messages.find(x => x.purpose === params[1] && x.ref_id === params[2]);
                if (m) { m.status = 'sent'; m.wa_message_id = params[0]; }
                return [{ affectedRows: m ? 1 : 0 }];
            }
            if (/UPDATE wa_messages SET status = 'failed', error_message = \?, error_code = \?/.test(sql)) {
                const m = state.messages.find(x => x.purpose === params[2] && x.ref_id === params[3]);
                if (m) { m.status = 'failed'; m.error_message = params[0]; m.error_code = params[1]; }
                return [{ affectedRows: m ? 1 : 0 }];
            }
            if (/UPDATE wa_messages SET status = 'queued'\s+WHERE purpose = \? AND ref_id <=> \? AND status = 'claimed'/.test(sql)) {
                const m = state.messages.find(x => x.purpose === params[0] && x.ref_id === params[1] && x.status === 'claimed');
                if (m) m.status = 'queued';
                return [{ affectedRows: m ? 1 : 0 }];
            }
            if (/SELECT announcement_id, status FROM wa_broadcasts/.test(sql)) {
                return [state.broadcasts.filter(b => params[0].includes(String(b.announcement_id)))
                    .map(b => ({ announcement_id: b.announcement_id, status: b.status }))];
            }
            if (/GROUP BY announcement_id, status/.test(sql)) {
                const tally = {};
                for (const m of state.messages) {
                    const aid = m.ref_id.split(':')[0];
                    if (!params[1].includes(aid)) continue;
                    const key = `${aid}|${m.status}`;
                    tally[key] = (tally[key] || 0) + 1;
                }
                return [Object.entries(tally).map(([k, n]) => {
                    const [announcement_id, status] = k.split('|');
                    return { announcement_id, status, n };
                })];
            }
            throw new Error(`Unexpected SQL: ${sql}`);
        })
    };
    return { db, state };
}

// Sender that behaves like the real one on queued rows: claims, then marks sent.
function makeSender(state, { onSend } = {}) {
    return {
        send: jest.fn(async (args) => {
            const row = state.messages.find(m => m.purpose === args.purpose && m.ref_id === args.refId && m.status === 'queued');
            if (!row) return { status: 'skipped', reason: 'already_claimed' };
            row.status = 'sent';
            if (onSend) onSend(args);
            return { status: 'sent', messageId: `wamid.${row.id}` };
        })
    };
}

function patient(n, extra = {}) {
    return { id: `P2026${String(n).padStart(3, '0')}`, full_name: `Ibu Nomor${n}`, wa_consent: 1, phone: `0812000${String(n).padStart(4, '0')}`, ...extra };
}

function build({ patients, optOuts, env = {}, hour = '09:00', recent = 0, announcements = { 35: { title: 'Libur Natal' } }, sleep } = {}) {
    const fake = makeFake({ patients, optOuts, announcements });
    const sender = makeSender(fake.state);
    const notifier = { recipientsLast24h: jest.fn(async () => recent) };
    const service = createWhatsAppBroadcast({
        db: fake.db, sender, notifier, whatsapp, logger,
        env: { WA_ANNOUNCE_LIVE: 'true', ...env },
        now: () => wib(hour),
        sleep: sleep || jest.fn(async () => {})
    });
    return { ...fake, sender, notifier, service };
}

describe('estimate', () => {
    test('840 recipients: cost and days', async () => {
        const patients = Array.from({ length: 840 }, (_, i) => patient(i + 1));
        const { service } = build({ patients });
        const result = await service.estimate();
        expect(result).toEqual({ recipients: 840, cost_idr: Math.ceil(840 * 586 * 1.11), days: 6 });
    });

    test('only consenting, not deleted, usable and not opted-out numbers count; 08, 628 and +628 forms match opt-outs', async () => {
        const patients = [
            patient(1),
            patient(2, { wa_consent: 0 }),
            patient(3, { status: 'deleted' }),
            patient(4, { phone: '' }),
            patient(5, { phone: '123' }),
            patient(6, { phone: '081200000006' }),
            patient(7, { phone: '+6281200000007' }),
            patient(8, { phone: '6281200000008' })
        ];
        const { service } = build({ patients, optOuts: ['6281200000006', '6281200000007', '6281200000008'] });
        expect((await service.estimate()).recipients).toBe(1);
    });

    test('pilot list limits the recipients query', async () => {
        const patients = [patient(1), patient(2), { ...patient(3), id: 'P2026669' }];
        const { service, db } = build({ patients, env: { WA_NOTIFY_PATIENTS: ' P2026669 ,' } });
        expect((await service.estimate()).recipients).toBe(1);
        const call = db.query.mock.calls.find(([sql]) => /FROM patients/.test(sql));
        expect(call[0]).toMatch(/id IN \(\?\)/);
        expect(call[1]).toEqual([['P2026669']]);
    });
});

describe('enqueue', () => {
    test('writes one queued row per recipient with ref ids, sets the broadcast sending', async () => {
        const { service, state } = build({ patients: [patient(1), patient(2)] });
        const result = await service.enqueue({ id: 35, title: 'Libur Natal' }, 'dr. Dibya');
        expect(result).toEqual({ queued: 2 });
        expect(state.messages.map(m => m.ref_id)).toEqual(['35:P2026001', '35:P2026002']);
        expect(state.messages.every(m => m.status === 'queued' && m.direction === 'outbound'
            && m.purpose === 'pengumuman_klinik' && m.ref_type === 'announcement'
            && m.template_name === 'pengumuman_klinik')).toBe(true);
        expect(state.messages[0].phone).toBe('628120000001');
        expect(state.broadcasts[0]).toMatchObject({ announcement_id: 35, status: 'sending', total: 2, created_by: 'dr. Dibya' });
    });

    test('pilot list: only the pilot patient gets a row', async () => {
        const patients = [patient(1), { ...patient(2), id: 'P2026669' }];
        const { service, state } = build({ patients, env: { WA_NOTIFY_PATIENTS: 'P2026669' } });
        expect(await service.enqueue({ id: 35, title: 'x' }, 'u')).toEqual({ queued: 1 });
        expect(state.messages.map(m => m.ref_id)).toEqual(['35:P2026669']);
    });

    test('inserts in batches of 100', async () => {
        const patients = Array.from({ length: 250 }, (_, i) => patient(i + 1));
        const { service, db } = build({ patients });
        await service.enqueue({ id: 35, title: 'x' }, 'u');
        const inserts = db.query.mock.calls.filter(([sql]) => /INSERT IGNORE INTO wa_messages/.test(sql));
        expect(inserts.map(([, p]) => p[0].length)).toEqual([100, 100, 50]);
    });

    test('refuses when not live', async () => {
        const { service, state } = build({ patients: [patient(1)], env: { WA_ANNOUNCE_LIVE: 'false' } });
        expect(await service.enqueue({ id: 35, title: 'x' }, 'u')).toEqual({ queued: 0, reason: 'not_live' });
        expect(state.messages).toHaveLength(0);
        expect(state.broadcasts).toHaveLength(0);
    });

    test('a second enqueue for the same announcement does not queue again', async () => {
        const { service, state } = build({ patients: [patient(1)] });
        await service.enqueue({ id: 35, title: 'x' }, 'u');
        expect(await service.enqueue({ id: 35, title: 'x' }, 'u')).toEqual({ queued: 0, reason: 'already_queued' });
        expect(state.broadcasts).toHaveLength(1);
        expect(state.messages).toHaveLength(1);
    });
});

describe('tick', () => {
    async function queued(n, opts = {}) {
        const ctx = build({ patients: Array.from({ length: n }, (_, i) => patient(i + 1)), ...opts });
        await ctx.service.enqueue({ id: 35, title: 'Libur Natal' }, 'u');
        return ctx;
    }

    test('does nothing outside 08:00-20:00 WIB', async () => {
        for (const hour of ['07:59', '20:00']) {
            const ctx = await queued(3, { hour });
            expect(await ctx.service.tick()).toEqual({ sent: 0 });
            expect(ctx.sender.send).not.toHaveBeenCalled();
        }
        const ok = await queued(1, { hour: '08:00' });
        expect((await ok.service.tick()).sent).toBe(1);
        const late = await queued(1, { hour: '19:59' });
        expect((await late.service.tick()).sent).toBe(1);
    });

    test('does nothing and never touches the database when not live', async () => {
        const ctx = build({ patients: [patient(1)], env: { WA_ANNOUNCE_LIVE: undefined } });
        expect(await ctx.service.tick()).toEqual({ sent: 0 });
        expect(ctx.db.query).not.toHaveBeenCalled();
    });

    test('budget 2 with 5 queued sends exactly 2, in patient order', async () => {
        const ctx = await queued(5, { env: { WA_DAILY_RECIPIENT_LIMIT: '102', WA_DAILY_PERSONAL_RESERVE: '100' } });
        expect((await ctx.service.tick()).sent).toBe(2);
        expect(ctx.sender.send.mock.calls.map(([a]) => a.refId)).toEqual(['35:P2026001', '35:P2026002']);
        expect(ctx.state.messages.filter(m => m.status === 'queued')).toHaveLength(3);
    });

    test('24h count at or above the budget sends nothing', async () => {
        const ctx = await queued(3, { recent: 150 });
        expect((await ctx.service.tick()).sent).toBe(0);
        expect(ctx.sender.send).not.toHaveBeenCalled();
    });

    test('at most 30 per tick, one second apart, none after the last', async () => {
        const sleep = jest.fn(async () => {});
        const ctx = await queued(40, { sleep, env: { WA_DAILY_RECIPIENT_LIMIT: '1000' } });
        expect((await ctx.service.tick()).sent).toBe(30);
        expect(sleep).toHaveBeenCalledTimes(29);
        expect(sleep).toHaveBeenCalledWith(1000);
    });

    test('title is one line of at most 100 characters; name is the first word', async () => {
        const ctx = await queued(1, { announcements: { 35: { title: 'Libur\n  Natal' } } });
        await ctx.service.tick();
        expect(ctx.sender.send.mock.calls[0][0]).toMatchObject({
            purpose: 'pengumuman_klinik', refType: 'announcement', patientId: 'P2026001', fromQueue: true,
            values: { nama: 'Ibu', judul: 'Libur Natal' }
        });

        const long = await queued(1, { announcements: { 35: { title: 'a'.repeat(300) } } });
        await long.service.tick();
        expect(long.sender.send.mock.calls[0][0].values.judul).toHaveLength(100);

        const messy = await queued(1, { announcements: { 35: { title: 'Libur\tNatal    bersama\r\nsemua' } } });
        await messy.service.tick();
        expect(messy.sender.send.mock.calls[0][0].values.judul).toBe('Libur Natal bersama semua');
    });

    test('a fresh instance after a restart sends only rows still queued, nobody twice', async () => {
        const ctx = await queued(4, { env: { WA_DAILY_RECIPIENT_LIMIT: '102', WA_DAILY_PERSONAL_RESERVE: '100' } });
        await ctx.service.tick();
        expect(ctx.state.messages.filter(m => m.status === 'sent')).toHaveLength(2);

        const sender2 = makeSender(ctx.state);
        const restarted = createWhatsAppBroadcast({
            db: ctx.db, sender: sender2, notifier: { recipientsLast24h: async () => 0 }, whatsapp, logger,
            env: { WA_ANNOUNCE_LIVE: 'true' }, now: () => wib('10:00'), sleep: async () => {}
        });
        await restarted.tick();
        expect(sender2.send.mock.calls.map(([a]) => a.refId)).toEqual(['35:P2026003', '35:P2026004']);
        expect(ctx.state.broadcasts[0].status).toBe('done');
    });

    test('a row left claimed does not keep the broadcast open', async () => {
        const ctx = await queued(2);
        ctx.state.messages[0].status = 'claimed';
        await ctx.service.tick();
        expect(ctx.sender.send.mock.calls.map(([a]) => a.refId)).toEqual(['35:P2026002']);
        expect(ctx.state.messages[0].status).toBe('claimed');
        expect(ctx.state.broadcasts[0].status).toBe('done');
    });

    test('stop: rows are skipped and the next tick sends nothing', async () => {
        const ctx = await queued(3);
        await ctx.service.stop(35);
        expect(ctx.state.broadcasts[0].status).toBe('stopped');
        expect(ctx.state.messages.every(m => m.status === 'skipped' && m.error_message === 'stopped')).toBe(true);
        expect((await ctx.service.tick()).sent).toBe(0);
        expect(ctx.sender.send).not.toHaveBeenCalled();
    });

    test('withdrawn consent, no phone and missing patient are skipped with a reason', async () => {
        const ctx = await queued(4);
        ctx.state.patients[0].wa_consent = 0;
        ctx.state.patients[1].phone = '';
        ctx.state.patients.splice(2, 1);
        expect((await ctx.service.tick()).sent).toBe(1);
        expect(ctx.state.messages.map(m => [m.status, m.error_message])).toEqual([
            ['skipped', 'no_consent'], ['skipped', 'no_phone'], ['skipped', 'no_patient'], ['sent', null]
        ]);
    });

    test('last row sent: broadcast becomes done; with rows left it stays sending', async () => {
        const ctx = await queued(2, { env: { WA_DAILY_RECIPIENT_LIMIT: '101', WA_DAILY_PERSONAL_RESERVE: '100' } });
        await ctx.service.tick();
        expect(ctx.state.broadcasts[0].status).toBe('sending');
        await ctx.service.tick();
        expect(ctx.state.broadcasts[0].status).toBe('done');
    });

    test('never throws: a failing row is logged without the phone and the loop continues', async () => {
        const ctx = await queued(2);
        ctx.sender.send.mockRejectedValueOnce(new Error('boom'));
        logger.warn.mockClear();
        const result = await ctx.service.tick();
        expect(result).toEqual({ sent: 1 });
        const logged = logger.warn.mock.calls.map(c => c[0]).join('\n');
        expect(logged).toMatch(/row \d+ failed/);
        expect(logged).not.toMatch(/boom/);
        expect(logged).not.toMatch(/62812|0812/);

        ctx.db.query.mockRejectedValue(new Error('db down'));
        await expect(ctx.service.tick()).resolves.toEqual({ sent: 0 });
    });

    test('sends only sent-resolved rows to the count', async () => {
        const ctx = await queued(2);
        ctx.sender.send.mockResolvedValueOnce({ status: 'failed', reason: 'x' });
        expect((await ctx.service.tick()).sent).toBe(1);
    });
});

describe('fix round 1', () => {
    async function queued(n, opts = {}) {
        const ctx = build({ patients: Array.from({ length: n }, (_, i) => patient(i + 1)), ...opts });
        await ctx.service.enqueue({ id: 35, title: 'Libur Natal' }, 'u');
        return ctx;
    }

    test('enqueue writes rows before the broadcast row; a tick in the gap sends nothing and marks nothing done', async () => {
        const ctx = build({ patients: [patient(1), patient(2)] });
        const orig = ctx.db.query.getMockImplementation();
        let tickResult;
        ctx.db.query.mockImplementation(async (sql, params) => {
            if (/INSERT INTO wa_broadcasts/.test(sql)) {
                tickResult = await ctx.service.tick();
            }
            return orig(sql, params);
        });
        expect(await ctx.service.enqueue({ id: 35, title: 'x' }, 'u')).toEqual({ queued: 2 });
        expect(tickResult).toEqual({ sent: 0 });
        expect(ctx.sender.send).not.toHaveBeenCalled();
        expect(ctx.state.broadcasts).toHaveLength(1);
        expect(ctx.state.broadcasts[0].status).toBe('sending');
    });

    test('a retried enqueue after a crash before the broadcast row completes the queue without duplicates', async () => {
        const ctx = build({ patients: [patient(1), patient(2)] });
        ctx.state.failBroadcastInsert = true;
        await expect(ctx.service.enqueue({ id: 35, title: 'x' }, 'u')).rejects.toThrow('crash');
        expect(ctx.state.broadcasts).toHaveLength(0);
        expect(ctx.state.messages).toHaveLength(2);
        expect(await ctx.service.enqueue({ id: 35, title: 'x' }, 'u')).toEqual({ queued: 2 });
        expect(ctx.state.messages).toHaveLength(2);
        expect(ctx.state.broadcasts).toHaveLength(1);
    });

    test('deleted announcement (null title): rows skipped no_title, broadcast done, a later broadcast still sends', async () => {
        const ctx = await queued(2, { announcements: { 36: { title: 'Lain' } } });
        ctx.state.announcements = { 36: { title: 'Lain' } };
        await ctx.service.enqueue({ id: 36, title: 'Lain' }, 'u');
        await ctx.service.tick();
        const first = ctx.state.messages.filter(m => m.ref_id.startsWith('35:'));
        expect(first.map(m => [m.status, m.error_message])).toEqual([['skipped', 'no_title'], ['skipped', 'no_title']]);
        expect(ctx.state.broadcasts.find(b => b.announcement_id === 35).status).toBe('done');
        expect(ctx.state.messages.filter(m => m.ref_id.startsWith('36:') && m.status === 'sent')).toHaveLength(2);
        expect(ctx.sender.send).toHaveBeenCalledTimes(2);
    });

    test('a number too short after queueing is skipped and not retried next tick', async () => {
        const ctx = await queued(2);
        ctx.state.patients[0].phone = '0812345';
        await ctx.service.tick();
        expect(ctx.state.messages[0]).toMatchObject({ status: 'skipped', error_message: 'no_phone' });
        await ctx.service.tick();
        expect(ctx.sender.send).toHaveBeenCalledTimes(1);
    });

    test('a permanent sender rejection that left the row queued parks the row', async () => {
        const ctx = await queued(2);
        ctx.sender.send.mockResolvedValueOnce({ status: 'skipped', reason: 'invalid_phone' });
        await ctx.service.tick();
        expect(ctx.state.messages[0]).toMatchObject({ status: 'skipped', error_message: 'invalid_phone' });
        expect(ctx.state.messages[1].status).toBe('sent');
    });

    test('meta_not_configured stops the loop and leaves rows queued', async () => {
        const ctx = await queued(3);
        ctx.sender.send.mockResolvedValue({ status: 'failed', reason: 'meta_not_configured' });
        await ctx.service.tick();
        expect(ctx.sender.send).toHaveBeenCalledTimes(1);
        expect(ctx.state.messages.every(m => m.status === 'queued')).toBe(true);
    });

    test('a retryable failure stops the loop for this tick', async () => {
        const ctx = await queued(3);
        ctx.sender.send.mockResolvedValue({ status: 'failed', reason: 'rate', errorCode: '130429', httpStatus: 429 });
        await ctx.service.tick();
        expect(ctx.sender.send).toHaveBeenCalledTimes(1);
    });

    test('the hour is re-checked before each send', async () => {
        const ctx = await queued(5);
        const times = ['19:59', '19:59', '20:00'];
        let i = 0;
        const svc = createWhatsAppBroadcast({
            db: ctx.db, sender: ctx.sender, notifier: { recipientsLast24h: async () => 0 }, whatsapp, logger,
            env: { WA_ANNOUNCE_LIVE: 'true' }, now: () => wib(times[Math.min(i++, times.length - 1)]), sleep: async () => {}
        });
        // call 1: tick hour check, call 2: first row, call 3+: 20:00
        expect((await svc.tick()).sent).toBe(1);
    });

    test('daily count includes a row queued 30 hours ago and sent now (claim refreshes created_at and phone)', async () => {
        const { createWhatsAppTemplateSender } = require('../../services/WhatsAppTemplateSender');
        const { createPatientWhatsAppNotifier } = require('../../services/PatientWhatsAppNotifier');
        const clock = { now: 1000 * 3600 * 100 };
        const HOUR = 3600 * 1000;
        const rows = [{ id: 1, direction: 'outbound', purpose: 'pengumuman_klinik', ref_id: '35:P1', phone: '6280000000000', status: 'queued', created_at: clock.now - 30 * HOUR }];
        const db = {
            query: jest.fn(async (sql, params) => {
                if (/SELECT 1 FROM wa_opt_outs/.test(sql)) return [[]];
                if (/SET status = 'claimed', created_at = NOW\(\), phone = \?/.test(sql)) {
                    const r = rows.find(x => x.purpose === params[1] && x.ref_id === params[2] && x.status === 'queued');
                    if (!r) return [{ affectedRows: 0 }];
                    r.status = 'claimed'; r.created_at = clock.now; r.phone = params[0];
                    return [{ affectedRows: 1 }];
                }
                if (/SET status = 'sent'/.test(sql)) { rows[0].status = 'sent'; return [{ affectedRows: 1 }]; }
                if (/COUNT\(DISTINCT phone\)/.test(sql)) {
                    const set = new Set(rows.filter(r => ['claimed', 'sent', 'delivered', 'read'].includes(r.status)
                        && r.created_at >= clock.now - 24 * HOUR).map(r => r.phone));
                    return [[{ n: set.size }]];
                }
                throw new Error(`Unexpected SQL: ${sql}`);
            })
        };
        const wa = { ...whatsapp, meta: { enabled: true }, sendViaMetaCloud: jest.fn(async () => ({ success: true, messageId: 'wamid.1' })) };
        const realSender = createWhatsAppTemplateSender({ db, whatsapp: wa, logger });
        const notifier = createPatientWhatsAppNotifier({ db, sender: realSender, env: {}, logger, whatsapp: wa });
        expect(await notifier.recipientsLast24h()).toBe(0);
        const res = await realSender.send({
            purpose: 'pengumuman_klinik', refType: 'announcement', refId: '35:P1', patientId: 'P1',
            phone: '081234567890', values: { nama: 'Ani', judul: 'Libur' }, fromQueue: true
        });
        expect(res.status).toBe('sent');
        expect(rows[0].created_at).toBe(clock.now);
        expect(rows[0].phone).toBe('6281234567890');
        expect(await notifier.recipientsLast24h()).toBe(1);
    });
});

describe('counts', () => {
    test('sent counts sent, delivered and read; failed counts failed', async () => {
        const ctx = build({ patients: [] });
        ctx.state.broadcasts.push({ id: 1, announcement_id: 35, status: 'sending' });
        const statuses = ['queued', 'sent', 'delivered', 'read', 'failed', 'skipped'];
        statuses.forEach((status, i) => ctx.state.messages.push({ id: i + 1, ref_id: `35:P${i}`, purpose: 'pengumuman_klinik', status }));
        const map = await ctx.service.counts([35, 36]);
        expect(map.get('35')).toEqual({ queued: 1, sent: 3, failed: 1, status: 'sending' });
        expect(map.get('36')).toEqual({ queued: 0, sent: 0, failed: 0, status: null });
        expect((await ctx.service.counts([])).size).toBe(0);
    });
});

describe('final review fixes', () => {
    async function queued(n, opts = {}) {
        const ctx = build({ patients: Array.from({ length: n }, (_, i) => patient(i + 1)), ...opts });
        await ctx.service.enqueue({ id: 35, title: 'Libur Natal' }, 'u');
        return ctx;
    }

    // Real template sender over the same fake tables; Meta answers from `answers` in order.
    function withRealSender(ctx, answers) {
        const { createWhatsAppTemplateSender } = require('../../services/WhatsAppTemplateSender');
        const queue = [...answers];
        const wa = {
            ...whatsapp,
            meta: { enabled: true },
            sendViaMetaCloud: jest.fn(async () => (queue.length > 1 ? queue.shift() : queue[0]))
        };
        const realSender = createWhatsAppTemplateSender({ db: ctx.db, whatsapp: wa, logger, sleep: async () => {} });
        const send = jest.spyOn(realSender, 'send');
        const service = createWhatsAppBroadcast({
            db: ctx.db, sender: realSender, notifier: { recipientsLast24h: async () => 0 }, whatsapp, logger,
            env: { WA_ANNOUNCE_LIVE: 'true' }, now: () => wib('09:00'), sleep: async () => {}
        });
        return { service, wa, send };
    }
    const OK = { success: true, method: 'meta', messageId: 'wamid.OK' };

    test('HTTP 401 (expired token): row goes back to queued, loop stops after one send, warning carries the code only', async () => {
        const ctx = await queued(3);
        const { service, wa } = withRealSender(ctx, [{ success: false, error: 'token expired', errorCode: '190', httpStatus: 401 }]);
        logger.warn.mockClear();
        expect(await service.tick()).toEqual({ sent: 0 });
        expect(wa.sendViaMetaCloud).toHaveBeenCalledTimes(1);
        expect(ctx.state.messages.map(m => m.status)).toEqual(['queued', 'queued', 'queued']);
        expect(ctx.state.broadcasts[0].status).toBe('sending');
        const logged = logger.warn.mock.calls.map(c => String(c[0])).join('\n');
        expect(logged).toMatch(/190/);
        expect(logged).not.toMatch(/62812|0812/);
    });

    test('account-level Meta code with HTTP 400 (template paused) also requeues and stops', async () => {
        const ctx = await queued(3);
        const { service, wa } = withRealSender(ctx, [{ success: false, error: 'template paused', errorCode: '132015', httpStatus: 400 }]);
        await service.tick();
        expect(wa.sendViaMetaCloud).toHaveBeenCalledTimes(1);
        expect(ctx.state.messages.every(m => m.status === 'queued')).toBe(true);
    });

    test('network error (no HTTP status) requeues and stops', async () => {
        const ctx = await queued(2);
        const { service, wa } = withRealSender(ctx, [{ success: false, error: 'fetch failed', errorCode: null, httpStatus: null }]);
        await service.tick();
        expect(wa.sendViaMetaCloud).toHaveBeenCalledTimes(1);
        expect(ctx.state.messages.every(m => m.status === 'queued')).toBe(true);
    });

    test('a per-recipient 400 (131026 undeliverable) stays failed and the loop continues', async () => {
        const ctx = await queued(3);
        const { service, wa } = withRealSender(ctx, [{ success: false, error: 'undeliverable', errorCode: '131026', httpStatus: 400 }, OK]);
        expect(await service.tick()).toEqual({ sent: 2 });
        expect(wa.sendViaMetaCloud).toHaveBeenCalledTimes(3);
        expect(ctx.state.messages.map(m => m.status)).toEqual(['failed', 'sent', 'sent']);
        expect(ctx.state.messages[0].error_code).toBe('131026');
        expect(ctx.state.broadcasts[0].status).toBe('done');
    });

    test('two patients with the same number: estimate counts one, enqueue queues the lowest patient id only', async () => {
        const patients = [
            patient(1, { phone: '081200009999' }),
            patient(2),
            patient(3, { phone: '+62 812-0000-9999' })
        ];
        const est = build({ patients });
        expect((await est.service.estimate()).recipients).toBe(2);

        const enq = build({ patients });
        expect(await enq.service.enqueue({ id: 35, title: 'x' }, 'u')).toEqual({ queued: 2 });
        expect(enq.state.messages.map(m => m.ref_id)).toEqual(['35:P2026001', '35:P2026002']);
    });

    test('a broadcast of an announcement that is no longer active sends nothing', async () => {
        const ctx = await queued(2, { announcements: { 35: { title: 'Libur Natal', status: 'inactive' } } });
        expect(await ctx.service.tick()).toEqual({ sent: 0 });
        expect(ctx.sender.send).not.toHaveBeenCalled();
        const pick = ctx.db.query.mock.calls.find(([sql]) => /FROM wa_messages m\s+JOIN wa_broadcasts b/.test(sql));
        expect(pick[0]).toMatch(/a\.status = 'active'/);
    });

    test('stop() turns only a sending broadcast into stopped; a finished one stays done', async () => {
        const ctx = await queued(1);
        await ctx.service.tick();
        expect(ctx.state.broadcasts[0].status).toBe('done');
        await ctx.service.stop(35);
        expect(ctx.state.broadcasts[0].status).toBe('done');

        const running = await queued(2);
        await running.service.stop(35);
        expect(running.state.broadcasts[0].status).toBe('stopped');
    });

    test('a caught row error logs its code, never the raw message', async () => {
        const ctx = await queued(2);
        const err = new Error("Duplicate entry '6281200000001' for key 'x'");
        err.code = 'ER_DUP_ENTRY';
        ctx.sender.send.mockRejectedValueOnce(err);
        logger.warn.mockClear();
        await ctx.service.tick();
        const logged = logger.warn.mock.calls.map(c => String(c[0])).join('\n');
        expect(logged).toMatch(/ER_DUP_ENTRY/);
        expect(logged).not.toMatch(/6281|Duplicate entry/);
    });
});
