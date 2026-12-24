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
