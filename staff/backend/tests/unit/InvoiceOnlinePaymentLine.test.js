'use strict';

// A bill paid by QRIS/VA: the invoice names the online payment, not "saldo di muka".
const uploaded = [];
jest.mock('../../services/r2Storage', () => ({
    uploadFile: jest.fn(async (buffer, filename) => { uploaded.push(buffer); return { key: `invoices/x/${filename}` }; })
}));
const PDFDocument = require('pdfkit');
const written = [];
const originalText = PDFDocument.prototype.text;
PDFDocument.prototype.text = function (value, ...rest) { written.push(String(value)); return originalText.call(this, value, ...rest); };
const pdfGenerator = require('../../utils/pdf-generator');

const billing = {
    id: 1, mr_id: 'DRD9001', status: 'paid', total: 30000, subtotal: 30000,
    items: [{ item_type: 'tindakan', item_name: 'Konsultasi', quantity: 1, price: 30000, total: 30000 }]
};
const patient = { fullName: 'Pasien Uji', birthDate: '1990-01-01', phone: '0800' };

async function invoiceText(prepay) {
    uploaded.length = 0;
    written.length = 0;
    await pdfGenerator.generateInvoice(billing, patient, { mrId: 'DRD9001', status: 'paid', prepay });
    expect(uploaded).toHaveLength(1);
    return written.join(' | ');
}

test('paid fully by QRIS: one online line, no saldo or cash line', async () => {
    const text = await invoiceText({ mode: 'used', deduct_idr: 30000, remaining_due_idr: 0, online: { label: 'QRIS', amount: 30000 } });
    expect(text).toContain('Dibayar online (QRIS)');
    expect(text).not.toContain('saldo di muka');
    expect(text).not.toContain('Dibayar tunai/transfer');
});

test('saldo the patient had plus a VA: both lines', async () => {
    const text = await invoiceText({ mode: 'used', deduct_idr: 30000, remaining_due_idr: 0, online: { label: 'VA BNI', amount: 20000 } });
    expect(text).toContain('Dibayar online (VA BNI)');
    expect(text).toContain('Dibayar dari saldo di muka');
});

test('saldo only (no online order): unchanged lines', async () => {
    const text = await invoiceText({ mode: 'used', deduct_idr: 20000, remaining_due_idr: 10000 });
    expect(text).toContain('Dibayar dari saldo di muka');
    expect(text).toContain('Dibayar tunai/transfer');
    expect(text).not.toContain('Dibayar online');
});
