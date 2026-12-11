'use strict';

jest.mock('../../services/r2Storage', () => ({
    uploadFile: jest.fn(async (_buffer, filename, _mime, folder) => ({ key: `${folder}/${filename}`, url: `https://r2/${folder}/${filename}` }))
}));

const PDFDocument = require('pdfkit');
const gen = require('../../utils/pdf-generator');
const r2 = require('../../services/r2Storage');

const patient = { fullName: 'Pasien Uji' };
const bill = { total: 150000, items: [{ item_type: 'tindakan', item_name: 'Konsultasi', quantity: 1, price: 150000 }] };

function section(overrides, index) {
    return {
        title: index === 0 ? 'Tagihan Utama' : `Tagihan Tambahan T${String(index).padStart(2, '0')}`,
        reference: index === 0 ? 'DRD1' : `DRD1-T${String(index).padStart(2, '0')}`,
        items: [{ name: 'Konsultasi', qty: 1, subtotal: 100000 }, { name: 'Obat A', qty: 2, subtotal: 50000 }],
        total: 150000,
        saldoUsed: 0,
        paymentLabel: overrides.status === 'paid' ? 'Tunai' : null,
        paidAt: overrides.status === 'paid' ? new Date(2026, 11, 10, 10, 5) : null,
        status: 'confirmed',
        ...overrides
    };
}

function visit(list) {
    const sections = list.map(section);
    return { mrId: 'DRD1', visitDate: new Date(2026, 11, 10, 9), sections, grandTotal: sections.reduce((sum, s) => sum + s.total, 0) };
}

afterEach(() => jest.restoreAllMocks());

test('paid section gets a LUNAS stamp, unpaid gets Belum dibayar', async () => {
    const textSpy = jest.spyOn(PDFDocument.prototype, 'text');
    const result = await gen.generateVisitInvoice(visit([{ status: 'paid', saldoUsed: 50000 }, { status: 'confirmed' }]), patient);
    const texts = textSpy.mock.calls.map(c => c[0]);
    expect(texts.filter(t => t === 'LUNAS')).toHaveLength(1);
    expect(texts).toContain('BELUM DIBAYAR');
    expect(texts).toContain('INVOICE KUNJUNGAN');
    expect(texts).toContain('Rp 150.000'); // grid: amount still unpaid
    expect(texts).toContain('SISIwanita');
    expect(texts).toContain('01  Tagihan Utama');
    expect(texts).toContain('02  Tagihan Tambahan T01');
    expect(texts).toContain('Saldo dipakai');
    expect(texts).toContain('Total kunjungan');
    expect(result.filename).toMatch(/^DRD1-kunjungan-inv-\d+\.pdf$/);
    const call = r2.uploadFile.mock.calls[r2.uploadFile.mock.calls.length - 1];
    expect(call[0].subarray(0, 4).toString()).toBe('%PDF');
    expect(call[2]).toBe('application/pdf');
    expect(call[3]).toMatch(/^invoices\/\d{8}$/);
    expect(result).toMatchObject({ r2Key: `${call[3]}/${result.filename}`, size: call[0].length });
});

test('no saldo line when no saldo was used', async () => {
    const textSpy = jest.spyOn(PDFDocument.prototype, 'text');
    await gen.generateVisitInvoice(visit([{ status: 'paid' }]), patient);
    expect(textSpy.mock.calls.map(c => c[0])).not.toContain('Saldo dipakai');
});

test('12 sections flow onto more than one page', async () => {
    const addPage = jest.spyOn(PDFDocument.prototype, 'addPage');
    await gen.generateVisitInvoice(visit(Array.from({ length: 12 }, () => ({ status: 'paid' }))), patient);
    expect(addPage).toHaveBeenCalled();
});

test('cashier invoice shows LUNAS only for a paid bill, BELUM DIBAYAR / BATAL otherwise', async () => {
    const pills = async status => {
        const spy = jest.spyOn(PDFDocument.prototype, 'text');
        await gen.generateInvoice({ ...bill, status }, patient, { mrId: 'DRD1' });
        const texts = spy.mock.calls.map(c => c[0]);
        spy.mockRestore();
        return ['LUNAS', 'BELUM DIBAYAR', 'BATAL'].filter(label => texts.includes(label));
    };
    expect(await pills('paid')).toEqual(['LUNAS']);
    expect(await pills('confirmed')).toEqual(['BELUM DIBAYAR']);
    expect(await pills('cancelled')).toEqual(['BATAL']);
});

test('both invoices are A5 with a page footer', async () => {
    const pageSizes = [];
    const addPage = PDFDocument.prototype.addPage;
    jest.spyOn(PDFDocument.prototype, 'addPage').mockImplementation(function (options) {
        const result = addPage.call(this, options);
        pageSizes.push([Math.round(this.page.width), Math.round(this.page.height)]);
        return result;
    });
    const textSpy = jest.spyOn(PDFDocument.prototype, 'text');
    await gen.generateInvoice({ ...bill, status: 'paid' }, patient, { mrId: 'DRD1' });
    await gen.generateVisitInvoice(visit([{ status: 'paid' }]), patient);
    expect(pageSizes).toEqual([[420, 595], [420, 595]]);
    const texts = textSpy.mock.calls.map(c => c[0]);
    expect(texts.filter(t => t === '1 / 1')).toHaveLength(2);
    expect(texts.filter(t => t === 'sisiwanita.id')).toHaveLength(2);
});
