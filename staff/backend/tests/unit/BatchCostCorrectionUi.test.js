const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..', '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
const html = () => read('public', 'index-adminlte.html');
const tools = () => read('public', 'scripts', 'legacy', 'patient-tools.js');

const tagOf = (source, id) => (source.match(new RegExp(`<[a-z]+[^>]*\\sid="${id}"[^>]*>`)) || [''])[0];

describe('Purchase price field', () => {
    test('is a numeric text field with an Rp prefix, a warning and a readback', () => {
        const page = html();
        const input = tagOf(page, 'purchase-cost-price');
        expect(input).toContain('type="text"');
        expect(input).toContain('inputmode="numeric"');
        expect(input).toContain('autocomplete="off"');
        expect(input).not.toContain('type="number"');
        expect(tagOf(page, 'purchase-cost-warning')).toContain('d-none');
        expect(tagOf(page, 'purchase-cost-readback')).toContain('text-muted');
    });

    test('rupiah-input.js runs before the shell that lazy-loads patient-tools.js', () => {
        const page = html();
        // patient-tools.js has no tag of its own: feature-loader.js injects it after bootstrap.js runs.
        const rupiah = page.indexOf('<script defer src="scripts/rupiah-input.js?v=');
        expect(rupiah).toBeGreaterThan(-1);
        expect(rupiah).toBeLessThan(page.indexOf('scripts/shell/bootstrap.js'));
        expect(read('public', 'scripts', 'shell', 'feature-loader.js'))
            .toContain('/staff/public/scripts/legacy/patient-tools.js');
    });

    test('rupiah-input.js is precached with the other shell scripts', () => {
        expect(read('public', 'sw.js')).toContain("'/staff/public/scripts/rupiah-input.js',");
    });

    test('sends the whole-rupiah value and confirms an odd price', () => {
        const source = tools();
        expect(source).toContain('confirm_price');
        expect(source).toContain('PRICE_OUT_OF_RANGE');
        expect(source).toContain('DUPLICATE_BATCH');
        expect(source).not.toContain('parseFloat(costPrice)');
    });

    test('Tambah Stok passes the drug unit to the modal', () => {
        const source = read('public', 'scripts', 'kelola-obat.js');
        expect(source).toContain('data-obat-unit="${escapeAttr(item.unit || \'\')}"');
        expect(source).toContain('window.openPurchaseModal(this.dataset.obatId, this.dataset.obatName, this.dataset.obatUnit)');
    });
});

describe('Batch price correction form', () => {
    test('has its own modal with a numeric price field and a bounded reason', () => {
        const page = html();
        expect(page).toContain('id="batchCostCorrectionModal"');
        const price = tagOf(page, 'correction-new-cost');
        expect(price).toContain('type="text"');
        expect(price).toContain('inputmode="numeric"');
        expect(tagOf(page, 'correction-reason')).toContain('maxlength="1000"');
        expect(tagOf(page, 'correction-submit-btn')).toContain('disabled');
    });

    test('lists empty batches too and talks to the correction endpoints', () => {
        const source = tools();
        expect(source).toContain('include_empty=true');
        expect(source).toContain('/cost-correction/preview');
        expect(source).toContain('/cost-corrections?status=pending');
        expect(source).toContain('/cost-corrections/${');
        expect(source).toContain('inventory.purchase');
    });

    test('uses the agreed copy', () => {
        const all = html() + tools();
        [
            'Koreksi harga', 'Koreksi menunggu', 'Batalkan', 'Harga benar', 'Alasan', 'Ajukan koreksi',
            'Saya sudah mencocokkan dengan faktur', 'sisa ikut harga baru', 'Harga dasar obat ikut menjadi',
            'Laba laporan', 'penjualan obat',
            'Pengajuan koreksi dikirim. Harga berubah setelah disetujui dokter.'
        ].forEach(text => expect(all).toContain(text));
    });
});

describe('Doctor approval list', () => {
    const vm = require('vm');
    const listSource = () => read('public', 'scripts', 'pages', 'drug-audit-cost-corrections.js');
    const fragment = () => read('public', 'fragments', 'pages', 'content-drug-audit.html');
    const page = () => read('public', 'scripts', 'pages', 'drug-audit-page.js');

    const movement = (id, movement_type, quantity) => ({ id, movement_type, quantity });
    // Batch 292: 1 purchase of 2000, 14 stock-out rows of 234 tablets in total.
    const impact = (over = {}) => ({
        batch: { id: 292, unit: 'tablet', quantity_remaining: 1766 },
        old_cost: 5.65,
        new_cost: 5648,
        movements: [movement(1, 'purchase', 2000)]
            .concat(Array.from({ length: 13 }, (_, i) => movement(i + 2, 'sale', -17)))
            .concat([movement(15, 'sale', -13)]),
        units_out: 234,
        sales: Array.from({ length: 11 }, (_, i) => ({ id: 1350 + i })),
        returns: [],
        default_cost_follows: true,
        hpp_delta: 1320309.9,
        report_profit_delta: -1320309.9,
        warnings: [],
        fingerprint: 'seen-1',
        ...over
    });
    const row = (over = {}) => ({
        id: 7, batch_id: 292, obat_id: 12, obat_name: 'Asam Folat', unit: 'tablet', batch_number: 'B-292',
        invoice_number: 'INV-9', old_cost: '5.65', new_cost: '5648.00', reason: 'Salah ketik koma', status: 'pending',
        requested_by_name: 'Sari', requested_at: '2026-12-24T09:05:00', current_impact: impact(), ...over
    });

    // The module in a bare context: elements are plain objects, fetch answers from a queue.
    function mount(responses) {
        const elements = new Map();
        const element = () => {
            const listeners = {};
            return {
                innerHTML: '', textContent: '', value: '', className: '', disabled: false, dataset: {}, listeners,
                classList: { add() {}, remove() {} },
                addEventListener(type, handler) { listeners[type] = handler; }
            };
        };
        const calls = [];
        const confirms = [];
        const context = {
            document: { getElementById: (id) => elements.get(id) || elements.set(id, element()).get(id) },
            window: { getAuthToken: () => 't', confirm: (text) => { confirms.push(text); return true; } },
            fetch: async (url, options = {}) => {
                calls.push({ url, method: options.method || 'GET', body: options.body && JSON.parse(options.body) });
                const next = responses.shift();
                if (next instanceof Error) throw next;
                const [status, body] = next;
                return { ok: status < 400, status, json: async () => body };
            }
        };
        vm.createContext(context);
        vm.runInContext(listSource().replace(/^export /gm, ''), context);
        const get = (id) => context.document.getElementById(id);
        const press = (action, id = 7) => {
            const button = { dataset: { costAction: action, id: String(id) }, disabled: false };
            return get('drug-audit-cost-corrections').listeners.click({ target: { closest: () => button } });
        };
        return { context, calls, confirms, get, press, list: () => get('drug-audit-cost-corrections').innerHTML };
    }
    const listOf = (...rows) => [200, { success: true, data: rows, pagination: { total: rows.length } }];
    const fail = (code, message, data) => [409, { success: false, ...(code && { code }), message, ...(data && { data }) }];
    const posts = (calls) => calls.filter((c) => c.method === 'POST');
    const button = (html, action) => (html.match(new RegExp(`<button[^>]*data-cost-action="${action}"[^>]*>`)) || [''])[0];

    test('source: exports, posts the fingerprint, IMPACT_CHANGED never approves again, page mounts it', () => {
        const source = listSource();
        expect(source).toContain("export async function loadCostCorrections(status = 'pending')");
        expect(source).toContain('export function bindCostCorrections()');
        expect(source).toContain('JSON.stringify({ fingerprint })');
        const start = source.indexOf("=== 'IMPACT_CHANGED'");
        expect(start).toBeGreaterThan(-1);
        const handler = source.slice(start, source.indexOf('\n    } else', start));
        expect(handler).not.toMatch(/approve|fetch|api\(|post/i);
        // The page is loaded with ?v=: importing it back would evaluate it a second time.
        expect(source).not.toMatch(/^import /m);
        expect(page()).toContain("import { loadCostCorrections, bindCostCorrections } from './drug-audit-cost-corrections.js';");
        expect(page()).toContain("loadCostCorrections('pending')");
        expect(page()).toContain('loadCostCorrections(status.value)');
    });

    test('markup: section in the approvals tab and its own reject modal', () => {
        const markup = fragment();
        expect(markup).toContain('Koreksi harga batch');
        expect(markup).toContain('id="drug-audit-cost-corrections"');
        expect(markup).toContain('id="drug-audit-cost-message"');
        expect(markup).toContain('id="drug-audit-cost-reject-modal"');
        expect(markup.indexOf('id="drug-audit-cost-corrections"'))
            .toBeLessThan(markup.indexOf('id="drug-audit-tab-reconciliation" role="tabpanel"'));
    });

    test('impact lines for batch 292 use the counting rule of the request form', () => {
        const { context } = mount([]);
        expect(Array.from(context.costImpactLines(impact()))).toEqual([
            '1 pembelian, 14 stok keluar (234 tablet), 11 penjualan obat',
            'HPP naik Rp1.320.310',
            'Laba laporan turun Rp1.320.310',
            '1766 tablet sisa ikut harga baru',
            'Harga dasar obat ikut menjadi Rp5.648'
        ]);
        // A positive adjustment brought the stock in; a price going down; no default cost change.
        const lines = context.costImpactLines(impact({
            movements: [movement(1, 'adjustment', 30), movement(2, 'adjustment', -3)],
            units_out: 3, sales: [], hpp_delta: -1500.4, report_profit_delta: 900, default_cost_follows: false
        }));
        expect(Array.from(lines)).toEqual([
            '0 pembelian, 1 stok keluar (3 tablet), 0 penjualan obat',
            'HPP turun Rp1.500',
            'Laba laporan naik Rp900',
            '1766 tablet sisa ikut harga baru'
        ]);
        expect(context.costImpactLines(impact({ hpp_delta: 0.3, report_profit_delta: -0.3 })).join()).not.toMatch(/HPP|Laba/);
        // Only write-offs: nothing in the profit report moves. Sold then returned: only the report does.
        const writeOffOnly = context.costImpactLines(impact({ report_profit_delta: 0 })).join();
        expect(writeOffOnly).toContain('HPP naik');
        expect(writeOffOnly).not.toContain('Laba');
        const soldAndReturned = context.costImpactLines(impact({ hpp_delta: 0 })).join();
        expect(soldAndReturned).toContain('Laba laporan turun Rp1.320.310');
        expect(soldAndReturned).not.toContain('HPP');
    });

    test('pending card: prices, escaping, warnings and both buttons', async () => {
        const harness = mount([listOf(row({
            obat_name: '<img src=x>', reason: '"a" & b',
            current_impact: impact({ warnings: [{ code: 'MOVEMENT_OTHER_COST', message: 'Harga <lain>', ids: [3] }] })
        }))]);
        harness.context.bindCostCorrections();
        await harness.context.loadCostCorrections();
        expect(harness.calls[0].url).toBe('/api/drug-audit/cost-corrections?status=pending&limit=100');
        const card = harness.list();
        expect(card).toContain('Rp5,65 → Rp5.648');
        expect(card).toContain('&lt;img src=x&gt;');
        expect(card).not.toContain('<img');
        expect(card).toContain('&quot;a&quot; &amp; b');
        expect(card).toContain('<div class="text-warning">Harga &lt;lain&gt;</div>');
        expect(card).not.toContain('Penjualan obat #');
        expect(button(card, 'approve')).not.toContain('disabled');
        expect(button(card, 'reject')).not.toContain('disabled');
    });

    test('empty list', async () => {
        const harness = mount([listOf()]);
        await harness.context.loadCostCorrections();
        expect(harness.list()).toContain('Tidak ada pengajuan koreksi harga.');
    });

    test('a sale in progress names the sales and blocks only Setujui', async () => {
        const blocked = impact({ warnings: [{ code: 'SALE_IN_PROGRESS', message: 'Ada penjualan obat yang sedang dikonfirmasi.', ids: [1402, 1403] }] });
        const harness = mount([listOf(row({ current_impact: blocked }))]);
        harness.context.bindCostCorrections();
        await harness.context.loadCostCorrections();
        expect(harness.list()).toContain('Penjualan obat #1402, Penjualan obat #1403');
        expect(button(harness.list(), 'approve')).toContain('disabled');
        expect(button(harness.list(), 'reject')).not.toContain('disabled');
        await harness.press('approve');
        expect(posts(harness.calls)).toHaveLength(0);
    });

    test('a stale row offers only Tolak; a decided row has no buttons', async () => {
        const harness = mount([listOf(
            row({ current_impact: null, stale: true }),
            row({ id: 8, status: 'approved', current_impact: undefined, decided_by_name: 'dr. Dibya', decided_at: '2026-12-24T10:00:00', decision_note: 'ok' })
        )]);
        await harness.context.loadCostCorrections('all');
        const [stale, decided] = harness.list().split('data-correction-id="8"');
        expect(stale).toContain('Harga batch sudah berubah');
        expect(button(stale, 'approve')).toBe('');
        expect(button(stale, 'reject')).not.toBe('');
        expect(decided).toContain('Disetujui');
        expect(decided).toContain('dr. Dibya · 24/12/2026 10:00');
        expect(decided).toContain('Catatan keputusan: ok');
        expect(decided).not.toContain('<button');
    });

    test('IMPACT_CHANGED shows the fresh impact and posts again only on the next press, with its fingerprint', async () => {
        const fresh = impact({ units_out: 251, hpp_delta: 1416229.85, report_profit_delta: -1416229.85, fingerprint: 'seen-2' });
        const harness = mount([
            listOf(row()),
            fail('IMPACT_CHANGED', 'Dampak koreksi sudah berubah.', { impact: fresh }),
            [200, { success: true, data: {} }],
            listOf()
        ]);
        harness.context.bindCostCorrections();
        await harness.context.loadCostCorrections();

        await harness.press('approve');
        expect(posts(harness.calls)).toEqual([{ url: '/api/drug-audit/cost-corrections/7/approve', method: 'POST', body: { fingerprint: 'seen-1' } }]);
        expect(harness.confirms[0]).toBe('Setujui koreksi harga Asam Folat, batch B-292?\nRp5,65 → Rp5.648\nHPP naik Rp1.320.310');
        expect(harness.list()).toContain('Dampak berubah karena ada transaksi baru. Periksa lagi lalu setujui.');
        expect(harness.list()).toContain('(251 tablet)');
        expect(button(harness.list(), 'approve')).not.toContain('disabled');

        await harness.press('approve');
        expect(posts(harness.calls)[1].body).toEqual({ fingerprint: 'seen-2' });
        expect(harness.confirms[1]).toContain('HPP naik Rp1.416.230');
        expect(harness.list()).toContain('Tidak ada pengajuan koreksi harga.');
        expect(harness.get('drug-audit-cost-message').textContent).toBe('Koreksi harga disetujui.');
    });

    test('SELF_APPROVAL shows the server message and keeps the card', async () => {
        const message = 'Permintaan Anda sendiri harus disetujui dokter.';
        const harness = mount([listOf(row()), [403, { success: false, code: 'SELF_APPROVAL', message }]]);
        harness.context.bindCostCorrections();
        await harness.context.loadCostCorrections();
        await harness.press('approve');
        expect(harness.get('drug-audit-cost-message').textContent).toBe(message);
        expect(button(harness.list(), 'approve')).not.toContain('disabled');
        expect(harness.calls).toHaveLength(2);
    });

    test('a refused confirmation posts nothing', async () => {
        const harness = mount([listOf(row())]);
        harness.context.bindCostCorrections();
        await harness.context.loadCostCorrections();
        harness.context.window.confirm = () => false;
        await harness.press('approve');
        expect(posts(harness.calls)).toHaveLength(0);
    });

    test('both buttons are disabled while the decision is in flight and a second press posts nothing', async () => {
        const harness = mount([listOf(row())]);
        harness.context.bindCostCorrections();
        await harness.context.loadCostCorrections();
        let release;
        const sent = [];
        harness.context.fetch = (url, options = {}) => new Promise((resolve) => {
            sent.push(options.method || 'GET');
            release = () => resolve({ ok: false, status: 500, json: async () => ({ message: 'Gagal' }) });
        });
        const first = harness.press('approve');
        expect(button(harness.list(), 'approve')).toContain('disabled');
        expect(button(harness.list(), 'reject')).toContain('disabled');
        await harness.press('approve');
        expect(sent).toEqual(['POST']);
        release();
        await first;
        // Any other error: the card stays, unlocked, with the server message.
        expect(button(harness.list(), 'approve')).not.toContain('disabled');
        expect(harness.get('drug-audit-cost-message').textContent).toBe('Gagal');
    });

    test.each([
        ['SALE_IN_PROGRESS', fail('SALE_IN_PROGRESS', 'Ada penjualan obat yang sedang dikonfirmasi. Coba lagi sebentar.'), 'Ada penjualan obat yang sedang dikonfirmasi. Coba lagi sebentar.'],
        ['BATCH_COST_CHANGED', fail('BATCH_COST_CHANGED', 'Harga batch sudah berubah. Pengajuan ditolak otomatis.'), 'Harga batch sudah berubah. Pengajuan ditolak otomatis.'],
        ['ALREADY_DECIDED', fail('ALREADY_DECIDED', 'Pengajuan sudah diputuskan'), 'Pengajuan sudah diputuskan'],
        ['no answer', new Error('offline'), 'Hasil persetujuan belum pasti. Periksa daftar sebelum mencoba lagi.']
    ])('%s: shows the message and reloads, without posting again', async (_name, answer, message) => {
        const harness = mount([listOf(row()), answer, listOf()]);
        harness.context.bindCostCorrections();
        await harness.context.loadCostCorrections();
        await harness.press('approve');
        expect(posts(harness.calls)).toHaveLength(1);
        expect(harness.calls).toHaveLength(3);
        expect(harness.calls[2].method).toBe('GET');
        expect(harness.get('drug-audit-cost-message').textContent).toBe(message);
    });

    test('switching the status filter drops the message of the previous list', async () => {
        const harness = mount([listOf(row()), [200, { success: true, data: {} }], listOf(), listOf()]);
        harness.context.bindCostCorrections();
        await harness.context.loadCostCorrections();
        await harness.press('approve');
        expect(harness.get('drug-audit-cost-message').textContent).toBe('Koreksi harga disetujui.');
        await harness.context.loadCostCorrections('approved');
        expect(harness.get('drug-audit-cost-message').textContent).toBe('');
    });

    test('IMPACT_CHANGED that arrives while the list reloads is still reported', async () => {
        const harness = mount([listOf(row())]);
        harness.context.bindCostCorrections();
        await harness.context.loadCostCorrections();
        const sent = [];
        let answer;
        harness.context.fetch = (url, options = {}) => new Promise((resolve) => {
            sent.push(options.method || 'GET');
            if (options.method === 'POST') answer = resolve;
        });
        const approval = harness.press('approve');
        harness.context.loadCostCorrections('approved');
        answer({ ok: false, status: 409, json: async () => ({ code: 'IMPACT_CHANGED', data: { impact: impact() } }) });
        await approval;
        expect(harness.get('drug-audit-cost-message').textContent)
            .toBe('Dampak berubah karena ada transaksi baru. Periksa lagi lalu setujui.');
        expect(harness.list()).toContain('Memuat...');
        expect(sent).toEqual(['POST', 'GET']);
    });

    test('Tolak posts an optional note to the correction, then reloads', async () => {
        const harness = mount([listOf(row()), [200, { success: true, data: {} }], listOf()]);
        harness.context.bindCostCorrections();
        await harness.context.loadCostCorrections();
        await harness.press('reject');
        expect(posts(harness.calls)).toHaveLength(0);
        await harness.get('drug-audit-cost-reject-submit').listeners.click();
        expect(posts(harness.calls)).toEqual([{ url: '/api/drug-audit/cost-corrections/7/reject', method: 'POST', body: { decision_note: '' } }]);
        expect(harness.get('drug-audit-cost-message').textContent).toBe('Pengajuan koreksi ditolak.');
        expect(harness.get('drug-audit-cost-reject-submit').disabled).toBe(false);
    });
});

// The real price field and the real form functions of patient-tools.js, over plain-object elements.
describe('A comma warning blocks submit', () => {
    const vm = require('vm');
    const RupiahInput = require('../../../public/scripts/rupiah-input.js');

    function mount() {
        const elements = new Map();
        const element = () => {
            const listeners = {};
            const classes = new Set(['d-none']);
            return {
                value: '', innerHTML: '', textContent: '', disabled: false, checked: false, dataset: {},
                selectionStart: 0,
                classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
                addEventListener(type, handler) { (listeners[type] = listeners[type] || []).push(handler); },
                fire(type, extra = {}) {
                    const event = { preventDefault() { this.prevented = true; }, ...extra };
                    (listeners[type] || []).forEach((handler) => handler(event));
                    return event;
                },
                setSelectionRange(start) { this.selectionStart = start; },
                focus() {}
            };
        };
        const get = (id) => elements.get(id) || elements.set(id, element()).get(id);
        const jq = () => ({ on() {}, modal() {}, hasClass: () => false, addClass() {} });
        const context = {
            window: { RupiahInput, getAuthToken: () => 't', loadKelolaObatList() {} },
            document: { getElementById: get },
            $: jq,
            console,
            setTimeout: () => 0,
            clearTimeout() {},
            fetch: jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ data: [] }) })),
            showWarning: jest.fn(),
            showError: jest.fn(),
            showSuccess: jest.fn(),
            escapeHtmlSafe: (text) => text,
            hasPatientToolsPermission: () => true,
            onPatientToolsReady() {},
            setPurchaseNoExpiry() {}
        };
        vm.createContext(context);
        const source = read('public', 'scripts', 'legacy', 'patient-tools.js');
        const slice = (from, to) => source.slice(source.indexOf(from), source.indexOf(to));
        vm.runInContext(slice('let purchaseCostField = null;', '// Batch price correction: end'), context);
        vm.runInContext(slice('window.submitPurchaseStock = async function', 'function showPurchaseStockLoading('), context);
        vm.runInContext('function showPurchaseStockLoading() {}', context);
        const type = (input, text) => {
            for (const key of text) {
                if (input.fire('keydown', { key }).prevented) continue;
                input.value += key;
                input.selectionStart = input.value.length;
                input.fire('input', { inputType: 'insertText' });
            }
        };
        const backspace = (input) => {
            input.value = input.value.slice(0, -1);
            input.selectionStart = input.value.length;
            input.fire('input', { inputType: 'deleteContentBackward' });
        };
        return { context, get, type, backspace };
    }

    function purchaseForm() {
        const h = mount();
        h.context.getPurchaseCostField();
        h.get('purchase-obat-id').value = '77';
        h.get('purchase-quantity').value = '10';
        h.get('purchase-date').value = '2026-12-24';
        h.get('purchase-batch-number').value = 'B1';
        h.get('purchase-expiry-date').value = '2027-12-31';
        return { ...h, price: h.get('purchase-cost-price') };
    }

    test.each([
        ['Simpan', undefined],
        ['Simpan & tambah lagi', { keepOpen: true }]
    ])('%s posts nothing while the warning is up, then posts after a correction', async (_name, options) => {
        const form = purchaseForm();
        form.type(form.price, '5647,90');
        await form.context.window.submitPurchaseStock(options);
        expect(form.context.fetch).not.toHaveBeenCalled();
        expect(form.context.showWarning).toHaveBeenCalledWith(RupiahInput.COMMA_WARNING);

        form.backspace(form.price);
        form.type(form.price, '7');
        await form.context.window.submitPurchaseStock(options);
        expect(form.context.fetch.mock.calls[0][0]).toBe('/api/inventory/purchase');
        expect(JSON.parse(form.context.fetch.mock.calls[0][1].body).cost_price).toBe(5647);
    });

    test('the price kept by Simpan & tambah lagi carries no warning typed while saving', async () => {
        const form = purchaseForm();
        form.type(form.price, '5648');
        form.context.fetch.mockImplementationOnce(async () => {
            form.type(form.price, ',');
            return { ok: true, status: 200, json: async () => ({}) };
        });
        await form.context.window.submitPurchaseStock({ keepOpen: true });
        expect(form.get('purchase-cost-warning').classList.contains('d-none')).toBe(true);
        expect(form.context.getPurchaseCostField().getValue()).toBe(5648);
        form.type(form.price, '1');
        expect(form.context.getPurchaseCostField().getValue()).toBe(56481);
    });

    function correctionForm() {
        const h = mount();
        h.context.openBatchCostCorrection({ id: 292, cost_price: '5.65', quantity_purchased: 600 });
        const price = h.get('correction-new-cost');
        h.get('correction-reason').value = 'Salah ketik harga';
        h.type(price, '5648');
        // The preview of the typed value has answered.
        vm.runInContext('correctionPreview = { cost: 5648, data: {} }; updateCorrectionSubmit();', h.context);
        return { ...h, price, button: h.get('correction-submit-btn') };
    }

    test('the correction button is off while the warning is up and the handler posts nothing', async () => {
        const form = correctionForm();
        expect(form.button.disabled).toBe(false);
        form.type(form.price, ',');
        expect(form.button.disabled).toBe(true);
        form.get('correction-reason').fire('input');
        expect(form.button.disabled).toBe(true);
        await form.context.submitBatchCostCorrection();
        expect(form.context.fetch).not.toHaveBeenCalled();
        expect(form.context.showWarning).toHaveBeenCalledWith(RupiahInput.COMMA_WARNING);
    });

    test('a rejected paste also turns the button off', () => {
        const form = correctionForm();
        form.price.fire('paste', { clipboardData: { getData: () => '5.647,90' } });
        expect(form.button.disabled).toBe(true);
    });
});

describe('Profit line of the request form and the approval card', () => {
    test.each([
        ['scripts', 'legacy', 'patient-tools.js'],
        ['scripts', 'pages', 'drug-audit-cost-corrections.js']
    ])('%s/%s/%s prints the report figure, HPP keeps hpp_delta', (...parts) => {
        const source = read('public', ...parts);
        expect(source).toMatch(/Math\.round\([^\n]*report_profit_delta/);
        expect(source).toMatch(/Laba laporan \$\{profit < 0 \? 'turun' : 'naik'\}/);
        expect(source).not.toMatch(/Laba laporan \$\{hpp/);
        expect(source).toMatch(/HPP \$\{hpp > 0 \? 'naik' : 'turun'\}/);
    });
});

describe('Batch price correction toasts', () => {
    test('escape every dynamic string, because toast.js inserts it as HTML', () => {
        const source = read('public', 'scripts', 'legacy', 'patient-tools.js');
        const block = source.slice(
            source.indexOf('batch price correction: start'),
            source.indexOf('// Batch price correction: end'));
        const args = [...block.matchAll(/show(?:Error|Warning|Success|Info)\((.*)\);/g)].map(match => match[1]);
        expect(args.length).toBeGreaterThanOrEqual(6);
        const unsafe = args.filter(arg => !/^'[^'+]*'$/.test(arg) && !/^escapeHtmlSafe\(.*\)$/.test(arg));
        expect(unsafe).toEqual([]);
    });
});
