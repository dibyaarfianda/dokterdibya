const fs = require('fs');
const path = require('path');
const vm = require('vm');

function load() {
    const source = fs.readFileSync(path.resolve(__dirname, '../../../public/scripts/legacy/patient-tools.js'), 'utf8');
    const elements = {};
    const el = id => (elements[id] = elements[id] || { innerHTML: '', textContent: '', dataset: {} });
    const context = {
        __elements: elements,
        console, setTimeout, clearTimeout,
        hasAccountPermission: () => true,
        document: { readyState: 'loading', addEventListener: jest.fn(), getElementById: el },
        addEventListener: jest.fn(),
        location: { hostname: 'dokterdibya.com', origin: 'https://dokterdibya.com' },
        fetch: jest.fn(),
        Swal: { fire: jest.fn(async () => ({})) },
        getAuthToken: () => 'tok'
    };
    context.window = context;
    vm.createContext(context);
    vm.runInContext(source, context, { filename: 'patient-tools.js' });
    return { ctx: context, el };
}
const ok = data => ({ ok: true, json: async () => ({ success: true, data }) });
const evil = '<img src=x onerror=alert(1)>';

test('earlier pregnancies escape hostile text, skip ongoing, and external has no resume button', () => {
    const { ctx } = load();
    const html = ctx.renderEarlierPregnanciesHtml([
        { id: 1, source: 'clinic', status: 'ended', outcome: 'lahir_hidup', year: 2020, delivery_method: 'SC', delivery_indication: evil, complications: ['a'], needs_review: true, latest_mr_id: "DRD'1" },
        { id: 2, source: 'clinic', status: 'ongoing', outcome: null, year: 2099, latest_mr_id: 'DRD0099' },
        { id: 3, source: 'external', status: 'ended', outcome: 'abortus', year: 2018, latest_mr_id: 'DRD0050' }
    ]);
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('Lahir hidup');
    expect(html).toContain('Perlu dicek');
    expect(html).not.toContain('2099');
    expect(html).toContain('Abortus');
    expect(html).toContain('Luar');
    expect((html.match(/Lihat resume/g) || []).length).toBe(1);
    expect(html).toContain('showPregnancyResume(&#39;DRD\\&#39;1&#39;)');
});

test('review rows escape names and the empty state is shown', () => {
    const { ctx } = load();
    const html = ctx.renderPregnancyReviewRows([{ patient_id: 'P1', full_name: evil, reason: '<b>x</b>' }]);
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<b>');
    expect(html).toContain('showPatientMRList');
    expect(ctx.renderPregnancyReviewRows([])).toContain('Tidak ada riwayat yang perlu dicek.');
});

test('loadPregnancyReviewList fills tbody and count; failure leaves a neutral row', async () => {
    const { ctx, el } = load();
    ctx.fetch.mockResolvedValueOnce(ok([{ patient_id: 'P1', full_name: 'Ani', reason: 'r' }]));
    await ctx.loadPregnancyReviewList();
    expect(el('pregnancy-review-count').textContent).toBe('1');
    expect(el('pregnancy-review-tbody').innerHTML).toContain('Ani');
    ctx.fetch.mockRejectedValueOnce(new Error('net'));
    await ctx.loadPregnancyReviewList();
    expect(el('pregnancy-review-tbody').innerHTML).toContain('tidak dapat dimuat');
});

test('showPregnancyResume shows escaped text or "Belum ada resume"', async () => {
    const { ctx } = load();
    ctx.fetch.mockResolvedValueOnce(ok({ resume: evil + '\nbaris2' }));
    await ctx.showPregnancyResume('DRD0001');
    expect(ctx.Swal.fire.mock.calls[0][0].html).toContain('white-space:pre-wrap');
    expect(ctx.Swal.fire.mock.calls[0][0].html).not.toContain('<img');
    ctx.fetch.mockResolvedValueOnce(ok(null));
    await ctx.showPregnancyResume('DRD0002');
    expect(ctx.Swal.fire.mock.calls[1][0].html).toContain('Belum ada resume');
});

test('loadEarlierPregnancies failure does not throw and clears the block', async () => {
    const { ctx, el } = load();
    el('patient-earlier-pregnancies').innerHTML = 'x';
    ctx.fetch.mockRejectedValueOnce(new Error('net'));
    await expect(ctx.loadEarlierPregnancies('P1')).resolves.toBeUndefined();
    expect(el('patient-earlier-pregnancies').innerHTML).toBe('');
});

test('markup and wiring exist', () => {
    const html = fs.readFileSync(path.resolve(__dirname, '../../../public/index-adminlte.html'), 'utf8');
    expect(html).toContain('id="pregnancy-review-tbody"');
    expect(html).toContain('id="pregnancy-review-count"');
    const src = fs.readFileSync(path.resolve(__dirname, '../../../public/scripts/legacy/patient-tools.js'), 'utf8');
    expect(src).toContain('<div id="patient-earlier-pregnancies"></div>');
    expect(src).toContain('window.loadPregnancyReviewList();');
});

test('#13 "Lihat resume" uses latest_resume_mr_id, falling back to latest_mr_id', () => {
    const { ctx } = load();
    const html = ctx.renderEarlierPregnanciesHtml([
        { id: 1, source: 'clinic', status: 'ended', outcome: 'lahir_hidup', year: 2020, latest_mr_id: 'DRD0009', latest_resume_mr_id: 'DRD0007' },
        { id: 2, source: 'clinic', status: 'ended', outcome: 'abortus', year: 2018, latest_mr_id: 'DRD0003', latest_resume_mr_id: null }
    ]);
    expect(html).toContain('showPregnancyResume(&#39;DRD0007&#39;)');
    expect(html).not.toContain('DRD0009');
    expect(html).toContain('showPregnancyResume(&#39;DRD0003&#39;)');
});

test('#11 a stale response for another patient is not rendered', async () => {
    const { ctx, el } = load();
    let resolveA;
    ctx.fetch.mockImplementationOnce(() => new Promise(r => { resolveA = r; }));
    const first = ctx.loadEarlierPregnancies('PA');
    // The modal now shows patient PB (new box element, as the modal body is replaced).
    delete ctx.__elements['patient-earlier-pregnancies'];
    ctx.fetch.mockResolvedValueOnce(ok({ pregnancies: [{ id: 2, source: 'clinic', status: 'ended', outcome: 'abortus', year: 2018 }] }));
    await ctx.loadEarlierPregnancies('PB');
    expect(el('patient-earlier-pregnancies').innerHTML).toContain('2018');
    resolveA(ok({ pregnancies: [{ id: 1, source: 'clinic', status: 'ended', outcome: 'lahir_hidup', year: 2011 }] }));
    await first;
    expect(el('patient-earlier-pregnancies').innerHTML).toContain('2018');
    expect(el('patient-earlier-pregnancies').innerHTML).not.toContain('2011');
    expect(el('patient-earlier-pregnancies').dataset.patientId).toBe('PB');
});

test('list badge labels a generic ended pregnancy (selesai) as "Kehamilan selesai"', () => {
    const source = fs.readFileSync(path.resolve(__dirname, '../../../public/scripts/legacy/patient-tools.js'), 'utf8');
    expect(source).toMatch(/PREGNANCY_OUTCOME_LABELS = \{[^}]*selesai: 'Kehamilan selesai'/);
});

test('earlier pregnancies mark patient reports and escape the place', () => {
    const { ctx } = load();
    const html = ctx.renderEarlierPregnanciesHtml([
        { id: 1, source: 'clinic', status: 'ended', outcome: 'lahir_hidup', year: 2026, ended_by_patient: 1, delivery_place: evil },
        { id: 2, source: 'clinic', status: 'ended', outcome: 'lahir_hidup', year: 2020, delivery_place: 'RS Lama' }
    ]);
    expect(html).toContain('(dilaporkan pasien)');
    expect(html).toContain('di &lt;img src=x onerror=alert(1)&gt;');
    expect(html).not.toContain('<img src=x');
    expect(html.match(/dilaporkan pasien/g)).toHaveLength(1);
    expect(html).toContain('di RS Lama');
});

describe('birth form and watch rows in Kelola Pasien', () => {
    const birth = { ended_on: '2026-12-01', delivery_method: 'Spt B (Spontan)' };
    const watch = { patient_id: "P'1", full_name: evil, pregnancy_id: 7, reason: 'HPL 1 Desember 2026 sudah lewat.', can_close: true };

    function setup({ closer = true } = {}) {
        const loaded = load();
        const { ctx } = loaded;
        ctx.currentStaffUser = { role: closer ? 'bidan' : 'admin' };
        ctx.isPregnancyCloserUser = () => closer;
        ctx.BirthForm = {
            open: jest.fn(async ({ onSave }) => { await onSave(birth); return birth; }),
            submit: jest.fn(async () => ({ success: true })),
            stillPregnant: jest.fn(async () => {})
        };
        ctx.loadHplRiskPatients = jest.fn();
        ctx.loadPregnancyReviewList = jest.fn();
        return loaded;
    }
    function button() {
        const removed = [];
        const row = {
            cells: [{}, {}, {}, { innerHTML: '' }],
            querySelectorAll: jest.fn(() => [{ remove: () => removed.push('pair') }])
        };
        return { row, removed, dataset: {}, disabled: false, innerHTML: 'Sudah Lahir', closest: () => row, remove: () => removed.push('self') };
    }

    test('markAsDelivered does nothing for a role that may not close', async () => {
        const { ctx } = setup({ closer: false });
        await ctx.markAsDelivered('P1', 'Ibu Melati', button());
        expect(ctx.BirthForm.open).not.toHaveBeenCalled();
    });

    test('cancel sends nothing and leaves the row alone', async () => {
        const { ctx } = setup();
        ctx.BirthForm.open = jest.fn(async () => null);
        const btn = button();
        await ctx.markAsDelivered('P1', 'Ibu Melati', btn);
        expect(ctx.BirthForm.submit).not.toHaveBeenCalled();
        expect(btn.disabled).toBe(false);
        expect(btn.removed).toEqual([]);
        expect(ctx.Swal.fire).not.toHaveBeenCalled();
        expect(ctx.loadHplRiskPatients).not.toHaveBeenCalled();
    });

    test('a save sends the facts, updates the row and reloads the panels', async () => {
        const { ctx } = setup();
        const btn = button();
        btn.dataset.hpht = '2026-03-08';
        btn.dataset.pregnancyId = '7';
        await ctx.markAsDelivered('P1', 'Ibu Melati', btn);
        expect(ctx.BirthForm.open.mock.calls[0][0]).toMatchObject({ patientName: 'Ibu Melati', hpht: '2026-03-08' });
        expect(ctx.BirthForm.submit).toHaveBeenCalledWith('P1', birth, { pregnancyId: '7' });
        expect(btn.row.cells[3].innerHTML).toContain('Sudah Lahir');
        expect(btn.removed).toEqual(['pair', 'self']);
        expect(ctx.loadHplRiskPatients).toHaveBeenCalledTimes(1);
        // Only the success message: the old "Tandai Sudah Melahirkan?" question is gone.
        expect(ctx.Swal.fire).toHaveBeenCalledTimes(1);
        expect(ctx.Swal.fire.mock.calls[0][0].icon).toBe('success');
    });

    test('a failed save gives the form the server message and re-enables the button', async () => {
        const { ctx } = setup();
        ctx.BirthForm.submit = jest.fn(async () => { throw new Error('Tanggal lahir tidak sesuai'); });
        const btn = button();
        let refused = null;
        ctx.BirthForm.open = jest.fn(async ({ onSave }) => {
            const saving = onSave(birth);
            expect(btn.disabled).toBe(true);
            refused = await saving.catch(error => error);
            return null;
        });
        await ctx.markAsDelivered('P1', 'Ibu Melati', btn);
        expect(refused.message).toBe('Tanggal lahir tidak sesuai');
        expect(btn.disabled).toBe(false);
        expect(btn.innerHTML).toBe('Sudah Lahir');
        expect(btn.removed).toEqual([]);
        // The row may be out of date: the panels are read again once the form is closed.
        expect(ctx.loadHplRiskPatients).toHaveBeenCalledTimes(1);
    });

    test('a row without its pregnancy sends none', async () => {
        const { ctx } = setup();
        await ctx.markAsDelivered('P1', 'Ibu Melati', button());
        expect(ctx.BirthForm.submit).toHaveBeenCalledWith('P1', birth, { pregnancyId: null });
    });

    test('the HPL panel rows carry their pregnancy', async () => {
        const { ctx, el } = load();
        ctx.currentStaffUser = { role: 'bidan' };
        ctx.isPregnancyCloserUser = () => true;
        ctx.DibyaDateTime = { date: String };
        ctx.loadPregnancyReviewList = jest.fn();
        ctx.fetch.mockImplementation(async url => ok([{
            patient_id: 'P1', full_name: 'Ibu Melati', hpht: '2026-03-08', hpl: '2026-12-13',
            pregnancy_id: url.includes('near-due') ? 7 : 8
        }]));
        await ctx.loadHplRiskPatients();
        expect(el('near-hpl-patients-tbody').innerHTML).toContain('data-pregnancy-id="7"');
        expect(el('overdue-hpl-patients-tbody').innerHTML).toContain('data-pregnancy-id="8"');
    });

    test('after a save without a known result the row button stays disabled', async () => {
        const { ctx } = setup();
        ctx.BirthForm.submit = jest.fn(async () => { throw Object.assign(new Error('Koneksi terputus.'), { unknownResult: true }); });
        ctx.BirthForm.open = jest.fn(async ({ onSave }) => { await onSave(birth).catch(() => {}); return null; });
        const btn = button();
        await ctx.markAsDelivered('P1', 'Ibu Melati', btn);
        expect(btn.disabled).toBe(true);
        expect(btn.innerHTML).toBe('Sudah Lahir');
        expect(btn.removed).toEqual([]);
    });

    test('watch rows get both buttons for a closer, none for other staff; old rows never', () => {
        const old = { patient_id: 'P2', full_name: 'Ibu Mawar', pregnancy_id: 8, reason: 'Dilaporkan pasien' };
        const html = setup().ctx.renderPregnancyReviewRows([watch, old]);
        expect(html.match(/Sudah Lahir/g)).toHaveLength(1);
        expect(html.match(/Masih hamil/g)).toHaveLength(1);
        expect(html).toContain('markStillPregnant(&#39;P\\&#39;1&#39;, &#39;7&#39;, this)');
        expect(html).toContain('markAsDelivered(&#39;P\\&#39;1&#39;, ');
        expect(html).toContain('data-pregnancy-id="7"');
        expect(html).not.toContain('<img');
        expect(html).toContain('Ibu Mawar');
        expect(html.match(/<td>/g)).toHaveLength(4);

        const other = setup({ closer: false }).ctx.renderPregnancyReviewRows([watch, old]);
        expect(other).not.toContain('<button');
        expect(other).toContain('HPL 1 Desember 2026 sudah lewat.');
        expect(other).toContain('Ibu Mawar');
    });

    test('the count covers both kinds of rows', async () => {
        const { ctx, el } = load();
        ctx.fetch.mockResolvedValueOnce(ok([watch, { patient_id: 'P2', full_name: 'Ibu Mawar', reason: 'r' }]));
        await ctx.loadPregnancyReviewList();
        expect(el('pregnancy-review-count').textContent).toBe('2');
    });

    test('"Masih hamil" saves and reloads the panel; a failure shows the message and re-enables the button', async () => {
        const { ctx } = setup();
        const btn = button();
        await ctx.markStillPregnant('P1', '7', btn);
        expect(ctx.BirthForm.stillPregnant).toHaveBeenCalledWith('P1', '7');
        expect(ctx.loadPregnancyReviewList).toHaveBeenCalledTimes(1);

        ctx.BirthForm.stillPregnant = jest.fn(async () => { throw new Error('Data kehamilan sudah berubah. Muat ulang halaman.'); });
        const second = button();
        await ctx.markStillPregnant('P1', '7', second);
        expect(second.disabled).toBe(false);
        expect(ctx.loadPregnancyReviewList).toHaveBeenCalledTimes(1);
        expect(ctx.Swal.fire.mock.calls.pop()[0]).toMatchObject({ icon: 'error', text: 'Data kehamilan sudah berubah. Muat ulang halaman.' });
    });

    test.each([
        ['markAsDelivered', ['P1', 'Ibu Melati']],
        ['markStillPregnant', ['P1', '7']]
    ])('%s without the form script shows a message and sends nothing', async (name, args) => {
        const { ctx } = setup();
        delete ctx.BirthForm;
        const btn = button();
        await ctx[name](...args, btn);
        expect(ctx.Swal.fire).toHaveBeenCalledTimes(1);
        expect(ctx.Swal.fire.mock.calls[0][0]).toMatchObject({ icon: 'error', text: 'Formulir gagal dimuat. Muat ulang halaman.' });
        expect(ctx.fetch).not.toHaveBeenCalled();
        expect(btn.disabled).toBe(false);
        expect(btn.removed).toEqual([]);
    });

    test('"Masih hamil" does nothing for a role that may not close', async () => {
        const { ctx } = setup({ closer: false });
        await ctx.markStillPregnant('P1', '7', button());
        expect(ctx.BirthForm.stillPregnant).not.toHaveBeenCalled();
    });
});
