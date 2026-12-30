'use strict';

const { createEmergencyTimeline } = require('../../services/EmergencyTimeline');
const { createEmergencyTimelineAi } = require('../../services/EmergencyTimelineAi');
const { createEmergencyCard } = require('../../services/EmergencyCard');
const { sweep, runEmergencyTimelineSweep } = require('../../services/EmergencyTimelineSweep');

const ON = { EMERGENCY_CARD_LIVE: 'true', EMERGENCY_TIMELINE_LIVE: 'true', EMERGENCY_TIMELINE_AI_LIVE: 'true', ANTHROPIC_API_KEY: 'k' };
const TODAY = '2026-12-18';
const facts = (over = {}) => ({
    pregnancies: [], identity: { names: ['Siti Aminah'] },
    visits: [{ date: '2026-12-01', mr_category: 'gyn_special', pregnancy_id: null, anamnesa: { keluhan_utama: 'Nyeri haid' }, planning: { terapi: 'Asam mefenamat' }, ...over }]
});
const answer = { kunjungan: [{ id: 'K1', pilih: ['K1.2'] }], kondisi: ['K1.1', 'K1.2'] };
const quiet = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };

/** One table, with the conditions the SQL must carry. */
function makeStore() {
    const state = { row: null, sql: [], broken: false };
    async function query(sql, p = []) {
        state.sql.push(sql);
        if (state.broken) throw new Error("Table 'emergency_card_timelines' doesn't exist");
        if (/^SELECT summary/.test(sql)) return [state.row && state.row.hash === p[1] && state.row.state === 'ready' ? [{ summary: state.row.summary }] : []];
        if (/^INSERT IGNORE/.test(sql)) { if (!state.row) state.row = { hash: '', state: 'failed', attempts: 0, claimed: p[1] }; return [{ affectedRows: 1 }]; }
        if (/SET attempts = IF/.test(sql)) {
            const [, hash, at, , , max, before] = p;
            const r = state.row;
            if (r.hash === hash && (r.state === 'ready' || r.attempts >= max || r.claimed >= before)) return [{ affectedRows: 0 }];
            state.row = { hash, state: 'pending', attempts: r.hash === hash ? r.attempts + 1 : 1, claimed: at, summary: null };
            return [{ affectedRows: 1 }];
        }
        if (/SET state = \?/.test(sql)) { if (state.row.hash === p[5]) Object.assign(state.row, { state: p[0], summary: p[1], rejected: p[2] }); return [{ affectedRows: 1 }]; }
        throw new Error('unexpected sql: ' + sql);
    }
    return { state, query };
}

function setup({ env = ON, summarize = async () => answer, clock = { now: new Date(2026, 11, 18, 10) } } = {}) {
    const db = makeStore();
    const ai = { isEnabled: () => env.EMERGENCY_TIMELINE_AI_LIVE === 'true', model: () => 'haiku', summarize: jest.fn(summarize) };
    return { db, ai, clock, service: createEmergencyTimeline({ db, env, ai, now: () => clock.now, logger: quiet }) };
}

describe('gates', () => {
    test('closed by default, pilot list, everyone', () => {
        expect(setup({ env: {} }).service.isOpenFor('P1')).toBe(false);
        const pilot = setup({ env: { ...ON, EMERGENCY_TIMELINE_PATIENTS: 'P1' } }).service;
        expect([pilot.isOpenFor('P1'), pilot.isOpenFor('P2')]).toEqual([true, false]);
        expect(setup().service.isOpenFor('P9')).toBe(true);
    });

    test('without the AI gate the chronology is there and the AI is not called', async () => {
        const { service, ai } = setup({ env: { ...ON, EMERGENCY_TIMELINE_AI_LIVE: 'false' } });
        const view = await service.view('P1', facts(), TODAY);
        expect(view.visits[0].text).toBe('Keluhan: Nyeri haid. Terapi: Asam mefenamat');
        expect(await service.refresh('P1', facts())).toBe('off');
        expect(ai.summarize).not.toHaveBeenCalled();
    });

    test('a patient who refuses the AI: nothing is sent and a stored text is no longer shown', async () => {
        const env = { ...ON };
        const { service, ai } = setup({ env });
        expect(await service.refresh('P1', facts())).toBe('ready');
        env.EMERGENCY_TIMELINE_AI_OPT_OUT = 'P7, P1';
        const view = await service.view('P1', facts(), TODAY);
        expect(view).toMatchObject({ condition: null, ai: false });
        expect(await service.refresh('P1', facts({ date: '2026-12-02' }))).toBe('off');
        expect(ai.summarize).toHaveBeenCalledTimes(1);
    });
});

describe('summary', () => {
    test('is made once, stored, and shown', async () => {
        const { service, ai } = setup();
        expect(await service.refresh('P1', facts())).toBe('ready');
        expect(await service.refresh('P1', facts())).toBe('taken');
        expect(ai.summarize).toHaveBeenCalledTimes(1);
        const view = await service.view('P1', facts(), TODAY);
        expect(view.condition.text).toBe('Kunjungan terakhir 1 Des 2026. Keluhan: Nyeri haid. Terapi: Asam mefenamat.');
        expect(view.visits[0].text).toBe('Terapi: Asam mefenamat');
    });

    test('an edited record never shows the old summary', async () => {
        const { service, ai } = setup();
        await service.refresh('P1', facts());
        ai.summarize.mockImplementation(() => new Promise(() => {}));
        const view = await service.view('P1', facts({ planning: { terapi: 'Ibuprofen' } }), TODAY);
        expect(view.condition).toBeNull();
        expect(view.visits[0].text).toContain('Ibuprofen');
    });

    test('the reader does not wait for the AI', async () => {
        const { service } = setup({ summarize: () => new Promise(() => {}) });
        expect((await service.view('P1', facts(), TODAY)).visits).toHaveLength(1);
    });

    test('a missing choice is asked once more; text the AI writes instead is not stored', async () => {
        const bad = { kunjungan: answer.kunjungan, kondisi: ['Kondisi stabil.'] };
        const { service, ai, db } = setup({ summarize: async () => bad });
        expect(await service.refresh('P1', facts())).toBe('ready');
        expect(ai.summarize).toHaveBeenCalledTimes(2);
        expect(db.state.row.rejected).toBe(1);
        expect(db.state.row.summary).not.toContain('stabil');
        expect((await service.view('P1', facts(), TODAY)).condition).toBeNull();
    });

    test('a failing AI is tried three times, half an hour apart, then left alone', async () => {
        const { service, ai, clock } = setup({ summarize: async () => { throw new Error('AI stopped: refusal'); } });
        expect(await service.refresh('P1', facts())).toBe('failed');
        expect(await service.refresh('P1', facts())).toBe('taken');
        for (let i = 0; i < 4; i += 1) { clock.now = new Date(clock.now.getTime() + 31 * 60000); await service.refresh('P1', facts()); }
        expect(ai.summarize).toHaveBeenCalledTimes(3);
        expect((await service.view('P1', facts(), TODAY)).visits).toHaveLength(1);
    });

    test('a missing table leaves the chronology without a summary', async () => {
        const { service, db } = setup();
        db.state.broken = true;
        expect((await service.view('P1', facts(), TODAY)).condition).toBeNull();
        expect(await service.refresh('P1', facts())).toBe('failed');
    });

    test('nothing from the record or the AI is logged', async () => {
        quiet.info.mockClear(); quiet.warn.mockClear();
        await setup({ summarize: async () => ({ kunjungan: [], kondisi: ['Kondisi stabil RAHASIA'] }) }).service.refresh('P1', facts());
        expect(JSON.stringify([...quiet.info.mock.calls, ...quiet.warn.mock.calls])).not.toMatch(/RAHASIA|stabil|haid|mefenamat/i);
    });
});

describe('the Haiku call', () => {
    const make = (response) => {
        const create = jest.fn(async () => response);
        return { create, ai: createEmergencyTimelineAi({ client: { messages: { create } }, env: ON }) };
    };

    test('sends the facts as data and reads the text block after the thinking block', async () => {
        const { create, ai } = make({ stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify(answer) }] });
        expect(await ai.summarize('[K1] isi')).toEqual(answer);
        const sent = create.mock.calls[0][0];
        expect(sent.model).toBe('claude-haiku-5-5');
        expect(sent.messages).toEqual([{ role: 'user', content: '<rekam_medis>\n[K1] isi\n</rekam_medis>' }]);
        expect(sent).not.toHaveProperty('temperature');
    });

    test.each([['refusal'], ['max_tokens'], ['schema_enforcement_failed']])('%s is a failure', async (stop) => {
        const { ai } = make({ stop_reason: stop, content: [{ type: 'text', text: JSON.stringify(answer) }] });
        await expect(ai.summarize('x')).rejects.toThrow(`AI stopped: ${stop}`);
    });

    test('broken JSON is a failure that does not repeat the text', async () => {
        const { ai } = make({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{RAHASIA' }] });
        await expect(ai.summarize('x')).rejects.toThrow('AI answer is not JSON');
    });

    test('off without its own gate or without a key', () => {
        expect(createEmergencyTimelineAi({ env: { ANTHROPIC_API_KEY: 'k' } }).isEnabled()).toBe(false);
        expect(createEmergencyTimelineAi({ env: { EMERGENCY_TIMELINE_AI_LIVE: 'true' } }).isEnabled()).toBe(false);
    });
});

describe('on the card', () => {
    function cardDb({ failPrescriptions = false } = {}) {
        const sql = [];
        const query = async (text) => {
            sql.push(text);
            if (/b\.mr_id IN/.test(text)) { if (failPrescriptions) throw new Error('down'); return [[{ mr_id: 'D1', item_name: 'Letrozole', item_data: '{"caraPakai":"1x1"}' }]]; }
            if (/FROM surgery_schedules|FROM sunday_clinic_billing_items|FROM pregnancies/.test(text)) return [[]];
            if (/FROM patient_identities/.test(text)) return [[]];
            if (/FROM patient_intake_submissions/.test(text)) return [[{ payload: JSON.stringify({ patient_husband_name: 'Budi', patient_address: 'Blok C Pare' }), received_on: '2026-01-01' }]];
            if (/SELECT phone, whatsapp/.test(text)) return [[{ phone: '081234567890', whatsapp: null, email: null }]];
            if (/FROM patients/.test(text)) return [[{ id: 'P1', full_name: 'Siti Aminah', birth_date: '1996-03-14', allergy: null }]];
            if (/FROM sunday_clinic_records/.test(text)) return [[{ mr_id: 'D1', pregnancy_id: null, mr_category: 'gyn_repro', visit_date: '2026-11-30', opened: '2026-11-30T09:00:00', appointment_date: '2026-12-01', saved_on: '2026-12-01' }]];
            if (/FROM medical_records/.test(text)) return [[{ mr_id: 'D1', record_type: 'anamnesa', version: 1, id: 1, record_data: JSON.stringify({ anamnesa: { keluhan_utama: 'Diantar Budi, promil' } }) }]];
            if (/emergency_card_timelines/.test(text)) return [[]];
            throw new Error('unexpected sql: ' + text);
        };
        return { sql, query };
    }
    const now = () => new Date(2026, 11, 18, 10);

    test('gate off: no key, no extra query', async () => {
        const db = cardDb();
        const card = await createEmergencyCard({ db, env: { EMERGENCY_CARD_LIVE: 'true' }, now }).getCard('P1');
        expect(card).not.toHaveProperty('timeline');
        expect(db.sql.join('\n')).not.toMatch(/emergency_card_timelines|b\.mr_id IN|sunday_appointments/);
    });

    test('gate on: rows with the prescribed medicines', async () => {
        const card = await createEmergencyCard({ db: cardDb(), env: { ...ON, EMERGENCY_TIMELINE_AI_LIVE: 'false' }, now }).getCard('P1');
        expect(card.timeline.visits).toEqual([{ date: '2026-12-01', ga: null, bp: null, diagnosis: null, text: 'Keluhan: Diantar Budi, promil. Terapi: Letrozole (1x1)' }]);
    });

    test('names of the patient and her husband never reach the AI', async () => {
        const seen = [];
        const timeline = { isOpenFor: () => true, refresh: async (_id, f) => { seen.push(createEmergencyTimeline({ db: {}, env: ON }).prepare(f).input); return 'ready'; } };
        await createEmergencyCard({ db: cardDb(), env: ON, now, timeline }).refreshTimeline('P1');
        expect(seen[0]).toContain('promil');
        expect(seen[0]).not.toMatch(/Budi|Siti|Aminah|P1\b|D1/);
    });

    test('a failure in the chronology leaves the card intact', async () => {
        const card = await createEmergencyCard({ db: cardDb({ failPrescriptions: true }), env: ON, now }).getCard('P1');
        expect(card.warnings.length).toBeGreaterThan(0);
        expect(card).not.toHaveProperty('timeline');
    });
});

describe('nightly run', () => {
    test('goes on after a failing patient and counts', async () => {
        const cards = { refreshTimeline: async (id) => { if (id === 'b') throw new Error('x'); return id === 'a' ? 'ready' : 'taken'; } };
        expect(await sweep({ cards, patientIds: ['a', 'b', 'c', 'd'] })).toEqual({ patients: 4, ready: 1, failed: 1, taken: 2 });
    });

    test('does nothing while a gate is closed', async () => {
        expect(await runEmergencyTimelineSweep({ env: { ...ON, EMERGENCY_TIMELINE_AI_LIVE: 'false' } })).toBeNull();
    });
});
