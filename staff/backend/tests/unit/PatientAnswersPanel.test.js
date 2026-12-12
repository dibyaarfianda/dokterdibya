const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '../../../public/scripts/sunday-clinic/components');

function makeEl(extra) {
    const classes = new Set();
    return Object.assign({
        value: '', innerHTML: '', checked: false, type: 'text', dataset: {},
        events: [],
        classList: { add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c) },
        addEventListener() {},
        dispatchEvent(e) { this.events.push(e.type); return true; }
    }, extra || {});
}

function context() {
    const elements = new Map();
    const radios = new Map();
    const node = id => {
        if (!elements.has(id)) elements.set(id, makeEl());
        return elements.get(id);
    };
    const timers = [];
    const appended = [];
    const ctx = vm.createContext({
        window: { getAuthToken: () => 'fake', hasAccountPermission: () => true, STAFF_CACHE_VERSION: 't' },
        document: {
            head: { appendChild: el => { appended.push(el); elements.set(el.id, el); } },
            createElement: () => makeEl(),
            getElementById: id => (id === 'patient-answers-panel-style' && !elements.has(id) ? null : node(id)),
            querySelectorAll: sel => {
                const m = /name="([^"]+)"/.exec(sel);
                return m && radios.has(m[1]) ? radios.get(m[1]) : [];
            }
        },
        Event: function Event(type) { this.type = type; },
        fetch: jest.fn(async () => ({ ok: true, json: async () => ({ success: true }) })),
        setTimeout: fn => { timers.push(fn); return timers.length; },
        clearTimeout() {},
        console, Date
    });
    const source = fs.readFileSync(path.join(root, 'shared/patient-answers-panel.js'), 'utf8')
        .replace(/^import .*;\r?\n/gm, '').replace('export default PatientAnswersPanel;', 'globalThis.Panel = PatientAnswersPanel;');
    vm.runInContext(source, ctx);
    return { ctx, node, radios, timers, appended, Panel: ctx.Panel };
}

const proposal = (over) => Object.assign({
    id: 7, submitted_at: '2026-12-11T12:42:00.000Z', reviewed_at: null,
    groups: [
        { code: 'haid', label: 'Haid', summary: 'Siklus 28 hari', fields: [
            { erm_key: 'lama_siklus', value: '28 hari', display: '28 hari', label: 'Lama siklus', source: 'patient' },
            { erm_key: 'siklus_teratur', value: 'Ya', display: 'Ya', label: 'Siklus teratur', source: 'patient' }
        ] },
        { code: 'data_lama', label: 'Data kunjungan sebelumnya', summary: 'Alergi', fields: [
            { erm_key: 'alergi_obat', value: 'Amoxicillin', display: 'Amoxicillin', label: 'Alergi obat', source: 'previous', origin: 'anamnesa 2026-11-02' }
        ] }
    ],
    history: [], extra_text: [], story: '', danger: []
}, over || {});

const obstetriState = (pre, complaint) => ({
    preAnamnesaData: pre === undefined ? proposal() : pre,
    appointmentData: complaint ? { chief_complaint: complaint } : {},
    currentMrId: 'DRD1', recordData: {}
});

describe('planFill', () => {
    test('empty -> fill, equal -> same, different -> conflict, unchecked checkbox is empty', () => {
        const { Panel } = context();
        const fields = [{ erm_key: 'a', value: 'x' }, { erm_key: 'b', value: 'y' }, { erm_key: 'c', value: 'z' }, { erm_key: 'd', value: true }];
        const current = { a: '', b: 'y', c: 'other', d: '' };
        const plan = Panel.planFill(fields, f => current[f.erm_key]);
        expect(plan.fill.map(f => f.erm_key)).toEqual(['a', 'd']);
        expect(plan.same.map(f => f.erm_key)).toEqual(['b']);
        expect(plan.conflicts).toEqual([{ field: fields[2], current: 'other' }]);
    });
});

describe('mount', () => {
    test('nothing to show leaves the placeholder empty', () => {
        const { node, Panel } = context();
        Panel.mount(obstetriState(null, ''), { category: 'obstetri' });
        expect(node('patient-answers-panel').innerHTML).toBe('');
    });

    test("a '-' booking complaint counts as empty", () => {
        const { node, Panel } = context();
        Panel.mount(obstetriState(null, '-'), { category: 'obstetri' });
        expect(node('patient-answers-panel').innerHTML).toBe('');
    });

    test('a booking complaint copied from the form is not shown twice', () => {
        const proposal = { id: 1, groups: [], story: '', danger: [], extra_text: [], history: [], complaint_text: 'Mual sejak 3 hari' };
        for (const [typed, shown] of [['Mual sejak 3 hari', false], ['Mau kontrol', true]]) {
            const { node, Panel } = context();
            Panel.mount(obstetriState(proposal, typed), { category: 'obstetri' });
            expect(node('patient-answers-panel').innerHTML.includes('Keluhan saat booking')).toBe(shown);
        }
    });

    test('only a booking complaint renders the single line and no Pakai', () => {
        const { node, Panel } = context();
        Panel.mount(obstetriState(null, 'kontrol hamil'), { category: 'obstetri' });
        const html = node('patient-answers-panel').innerHTML;
        expect(html).toContain('Keluhan saat booking');
        expect(html).toContain('kontrol hamil');
        expect(html).not.toContain('Pakai');
    });

    test('hostile story is escaped', () => {
        const { node, Panel } = context();
        Panel.mount(obstetriState(proposal({ story: '<img src=x onerror=alert(1)>' })), { category: 'obstetri' });
        const html = node('patient-answers-panel').innerHTML;
        expect(html).toContain('&lt;img');
        expect(html).not.toContain('<img');
    });

    test('data_lama has its own Pakai with origin, danger shown first in dark amber', () => {
        const { node, Panel } = context();
        Panel.mount(obstetriState(proposal({ danger: [{ key: 'bisa_makan_minum', label: 'Apakah masih bisa makan dan minum?', answer: 'Tidak bisa sama sekali' }] })), { category: 'obstetri' });
        const html = node('patient-answers-panel').innerHTML;
        expect(html).toContain('anamnesa 2026-11-02');
        expect(html).toContain('data-pa-action="group" data-pa-code="data_lama"');
        expect(html).toContain('Apakah masih bisa makan dan minum?: Tidak bisa sama sekali');
        expect(html).toContain('#8a5300');
        expect(html.indexOf('#8a5300')).toBeLessThan(html.indexOf('Haid'));
    });
});

describe('apply', () => {
    test('applyAll fills haid inputs, skips data_lama, fires input+change, marks reviewed once', async () => {
        const { ctx, node, Panel } = context();
        Panel.mount(obstetriState(), { category: 'obstetri' });
        await Panel.applyAll();
        expect(node('anamnesa-lama-siklus').value).toBe('28 hari');
        expect(node('anamnesa-siklus-teratur').value).toBe('Ya');
        expect(node('anamnesa-alergi-obat').value).toBe('');
        expect(node('anamnesa-lama-siklus').events).toEqual(['input', 'change']);
        expect(node('anamnesa-lama-siklus').classList.contains('sc-filled-by-patient')).toBe(true);
        await Panel.applyGroup('haid');
        const reviewed = ctx.fetch.mock.calls.filter(c => String(c[0]).includes('/api/sunday-clinic/pre-anamnesa/7/reviewed'));
        expect(reviewed).toHaveLength(1);
        expect(reviewed[0][1].method).toBe('POST');
    });

    test('applyGroup fills empty, leaves a different value untouched and lists the conflict; replaceField overwrites', async () => {
        const { node, Panel } = context();
        node('anamnesa-lama-siklus').value = '30 hari';
        Panel.mount(obstetriState(), { category: 'obstetri' });
        const result = await Panel.applyGroup('haid');
        expect(node('anamnesa-lama-siklus').value).toBe('30 hari');
        expect(node('anamnesa-siklus-teratur').value).toBe('Ya');
        expect(result.conflicts.map(c => c.field.erm_key)).toEqual(['lama_siklus']);
        expect(node('patient-answers-panel').innerHTML).toContain('Berbeda dengan isian');
        await Panel.replaceField('lama_siklus');
        expect(node('anamnesa-lama-siklus').value).toBe('28 hari');
    });

    test('radio and checkbox fields', async () => {
        const { node, radios, Panel } = context();
        const tidak = makeEl({ type: 'radio', value: 'Tidak pernah', checked: true });
        const pernah = makeEl({ type: 'radio', value: 'Pernah' });
        radios.set('anamnesa-riwayat-ektopik', [tidak, pernah]);
        Panel.mount(obstetriState(proposal({ groups: [{ code: 'riwayat', label: 'Riwayat', summary: 'x', fields: [
            { erm_key: 'riwayat_ektopik', value: 'Pernah', display: 'Pernah', label: 'Ektopik', source: 'patient' }
        ] }] })), { category: 'obstetri' });
        await Panel.applyGroup('riwayat');
        expect(pernah.checked).toBe(true);
        const g = context();
        g.Panel.mount(obstetriState(proposal({ groups: [{ code: 'riwayat', label: 'Riwayat', summary: 'x', fields: [
            { erm_key: 'riwayat_kista', value: true, display: 'Ya', label: 'Kista', source: 'patient' }
        ] }] })), { category: 'gyn' });
        g.node('riwayat-kista').type = 'checkbox';
        await g.Panel.applyGroup('riwayat');
        expect(g.node('riwayat-kista').checked).toBe(true);
    });

    test('story button appends to the keluhan utama textarea, never replaces', async () => {
        const { node, Panel } = context();
        node('anamnesa-keluhan-utama').value = 'Nyeri perut';
        Panel.mount(obstetriState(proposal({ story: 'Sejak minggu lalu' })), { category: 'obstetri' });
        await Panel.appendStory();
        expect(node('anamnesa-keluhan-utama').value).toBe('Nyeri perut\nSejak minggu lalu');
    });
});

describe('fix round 1', () => {
    const ektopik = () => proposal({ groups: [{ code: 'riwayat', label: 'Riwayat', summary: 'x', fields: [
        { erm_key: 'riwayat_ektopik', value: 'Pernah', display: 'Pernah', label: 'Ektopik', source: 'patient' }
    ] }] });
    const setup = saved => {
        const c = context();
        const tidak = makeEl({ type: 'radio', value: 'Tidak pernah', checked: true });
        const pernah = makeEl({ type: 'radio', value: 'Pernah' });
        c.radios.set('anamnesa-riwayat-ektopik', [tidak, pernah]);
        const state = obstetriState(ektopik());
        state.recordData = { anamnesa: saved ? { riwayat_ektopik: 'Tidak pernah' } : {} };
        c.Panel.mount(state, { category: 'obstetri' });
        return { c, pernah };
    };
    test('default ectopic answer is empty when nothing is saved', async () => {
        const { c, pernah } = setup(false);
        await c.Panel.applyGroup('riwayat');
        expect(pernah.checked).toBe(true);
    });
    test('a saved ectopic answer is a conflict with Ganti', async () => {
        const { c, pernah } = setup(true);
        const r = await c.Panel.applyGroup('riwayat');
        expect(pernah.checked).toBe(false);
        expect(r.conflicts).toHaveLength(1);
        await c.Panel.replaceField('riwayat_ektopik');
        expect(pernah.checked).toBe(true);
    });
    test('mount injects the highlight style once', () => {
        const { appended, Panel } = context();
        Panel.mount(obstetriState(), { category: 'obstetri' });
        Panel.mount(obstetriState(), { category: 'obstetri' });
        expect(appended).toHaveLength(1);
        expect(appended[0].id).toBe('patient-answers-panel-style');
        expect(appended[0].textContent).toContain('.sc-filled-by-patient');
    });
    test('remount does not post reviewed twice after success', async () => {
        const { ctx, Panel } = context();
        const st = obstetriState();
        Panel.mount(st, { category: 'obstetri' });
        await Panel.applyAll();
        Panel.mount(st, { category: 'obstetri' });
        await Panel.applyAll();
        expect(ctx.fetch.mock.calls.filter(c => String(c[0]).includes('/reviewed'))).toHaveLength(1);
    });
});

describe('history lines', () => {
    const withHistory = () => proposal({ history: [{ outcome: 'lahir_hidup', year: 2023, term: 'aterm', delivery_method: 'Spt B (Spontan)', kuretase: null, babies: [{ alive: true, weight_g: 3100, sex: 'L' }], display: '2023 · Cukup bulan' }] });

    test('obstetri shows Tambahkan ke riwayat and passes values to addExternal', async () => {
        const { node, Panel } = context();
        const card = { addExternal: jest.fn(async () => {}) };
        Panel.mount(obstetriState(withHistory()), { category: 'obstetri', pregnancyCard: card });
        expect(node('patient-answers-panel').innerHTML).toContain('Tambahkan ke riwayat');
        await Panel.addHistory(0);
        expect(card.addExternal).toHaveBeenCalledWith({ values: expect.objectContaining({ outcome: 'lahir_hidup', year: 2023, term: 'aterm', delivery_method: 'Spt B (Spontan)' }) });
    });

    test('hidden on gyn (read-only card)', () => {
        const { node, Panel } = context();
        Panel.mount(obstetriState(withHistory()), { category: 'gyn' });
        expect(node('patient-answers-panel').innerHTML).not.toContain('Tambahkan ke riwayat');
        expect(node('patient-answers-panel').innerHTML).toContain('2023 · Cukup bulan');
    });
});

describe('source wiring', () => {
    const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
    test.each(['obstetri/anamnesa-obstetri.js', 'gyn_repro/anamnesa-gyn_repro.js', 'gyn_special/anamnesa-gyn_special.js'])('%s mounts the panel', rel => {
        expect(read(rel)).toContain('patient-answers-panel');
        expect(read(rel)).toContain('PatientAnswersPanel');
    });
    test.each(['gyn_repro/anamnesa-gyn_repro.js', 'gyn_special/anamnesa-gyn_special.js'])('%s drops the dead booking block', rel => {
        expect(read(rel)).not.toContain('Keluhan dari Booking');
    });
    test('addExternal accepts a prefill parameter', () => {
        expect(read('shared/pregnancy-history-card.js')).toMatch(/async addExternal\(prefill = \{\}\)/);
    });
    test('state manager stores preAnamnesaData and queue shows the mark', () => {
        const sm = fs.readFileSync(path.join(root, '../utils/state-manager.js'), 'utf8');
        expect(sm).toContain('preAnamnesaData: recordData.preAnamnesa || null');
        const kp = fs.readFileSync(path.join(root, '../../klinik-private.js'), 'utf8');
        expect(kp).toContain('Anamnesa pasien ✓');
        expect(kp).toContain('pre_anamnesa_danger');
    });
});

describe('final review fixes', () => {
    const isOpen = html => /<details[^>]*\sopen>/.test(html);

    test('Important 1: the panel stays open after the first Pakai marks it reviewed', async () => {
        const { node, Panel } = context();
        Panel.mount(obstetriState(), { category: 'obstetri' });
        expect(isOpen(node('patient-answers-panel').innerHTML)).toBe(true);
        node('anamnesa-lama-siklus').value = '30 hari';
        await Panel.applyGroup('haid');
        expect(Panel._proposal.reviewed_at).toBeTruthy();
        Panel.render();
        const html = node('patient-answers-panel').innerHTML;
        expect(isOpen(html)).toBe(true);
        expect(html).toContain('Berbeda dengan isian');
    });

    test('Important 1: a proposal already reviewed starts collapsed', () => {
        const { node, Panel } = context();
        Panel.mount(obstetriState(proposal({ reviewed_at: '2026-12-12T03:00:00.000Z' })), { category: 'obstetri' });
        expect(isOpen(node('patient-answers-panel').innerHTML)).toBe(false);
    });

    test('Important 1: the live open/closed state of <details> survives a render', () => {
        const { node, Panel } = context();
        Panel.mount(obstetriState(), { category: 'obstetri' });
        const container = node('patient-answers-panel');
        container.querySelector = sel => (sel === 'details' ? { open: false } : null);
        Panel.render();
        expect(isOpen(container.innerHTML)).toBe(false);
        container.querySelector = sel => (sel === 'details' ? { open: true } : null);
        Panel.render();
        expect(isOpen(container.innerHTML)).toBe(true);
    });

    test('Important 3: a sent form changed into an incomplete one shows the amber header line', () => {
        const { node, Panel } = context();
        Panel.mount(obstetriState(proposal({ complete: false })), { category: 'obstetri' });
        const html = node('patient-answers-panel').innerHTML;
        const summary = html.slice(html.indexOf('<summary'), html.indexOf('</summary>'));
        expect(summary).toContain('Diubah pasien setelah dikirim, belum lengkap');
        expect(summary).toContain('#8a5300');
        const done = context();
        done.Panel.mount(obstetriState(proposal({ complete: true })), { category: 'obstetri' });
        expect(done.node('patient-answers-panel').innerHTML).not.toContain('belum lengkap');
        const old = context();
        old.Panel.mount(obstetriState(proposal()), { category: 'obstetri' });
        expect(old.node('patient-answers-panel').innerHTML).not.toContain('belum lengkap');
    });

    test('Cosmetic 2: a checkbox conflict shows Ya/Tidak, not true/false', async () => {
        const g = context();
        g.Panel.mount(obstetriState(proposal({ groups: [{ code: 'riwayat', label: 'Riwayat', summary: 'x', fields: [
            { erm_key: 'riwayat_kista', value: false, display: 'Tidak', label: 'Kista', source: 'patient' }
        ] }] })), { category: 'gyn' });
        g.node('riwayat-kista').type = 'checkbox';
        g.node('riwayat-kista').checked = true;
        await g.Panel.applyGroup('riwayat');
        const html = g.node('patient-answers-panel').innerHTML;
        expect(html).toContain('Berbeda dengan isian');
        expect(html).toContain('isian: Ya');
        expect(html).not.toContain('isian: true');
    });
});
