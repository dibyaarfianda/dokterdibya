'use strict';

// Spec 6: a reprinted invoice carries the QR while a QRIS payment is still open (record.qris),
// never for a paid or cancelled bill.

jest.mock('../../services/r2Storage', () => ({ uploadFile: jest.fn(async (_buffer, filename, _mime, folder) => ({ key: `${folder}/${filename}` })) }));
const PDFDocument = require('pdfkit');
const QRCode = require('qrcode');
const generator = require('../../utils/pdf-generator');
const r2 = require('../../services/r2Storage');

const bill = status => ({
    status, total: 255000,
    items: [{ item_type: 'tindakan', item_name: 'Konsultasi', quantity: 1, price: 255000 }]
});
const QRIS = { qrString: '00020101021226670016COM.NUSAPAY.WWW0118936', amountIdr: 255000, expiresAt: new Date('2026-12-10T04:47:00Z') };

async function generate(status, qris) {
    r2.uploadFile.mockClear();
    await generator.generateInvoice(bill(status), { fullName: 'Pasien Uji' }, { mrId: 'TEST-QRIS', status, ...(qris ? { qris } : {}) });
    return r2.uploadFile.mock.calls[0][0];
}

afterEach(() => jest.restoreAllMocks());

test('a confirmed bill with record.qris draws the QR, amount, expiry (WIB) and scan text', async () => {
    const toBuffer = jest.spyOn(QRCode, 'toBuffer');
    const textSpy = jest.spyOn(PDFDocument.prototype, 'text');
    const imageSpy = jest.spyOn(PDFDocument.prototype, 'image');
    const without = await generate('confirmed', null);
    expect(toBuffer).not.toHaveBeenCalled();
    textSpy.mockClear();
    const withQr = await generate('confirmed', QRIS);
    expect(toBuffer).toHaveBeenCalledWith(QRIS.qrString, expect.any(Object));
    expect(imageSpy).toHaveBeenCalled();
    expect(withQr.length).toBeGreaterThan(without.length);
    expect(withQr.subarray(0, 4).toString()).toBe('%PDF');
    const texts = textSpy.mock.calls.map(args => String(args[0]));
    expect(texts).toContain('Rp255.000');
    expect(texts).toContain('Berlaku sampai 11.47');
    expect(texts).toContain('Scan dengan aplikasi bank atau e-wallet');
});

test.each(['paid', 'cancelled'])('a %s bill never draws the QR even when record.qris is given', async status => {
    const toBuffer = jest.spyOn(QRCode, 'toBuffer');
    const textSpy = jest.spyOn(PDFDocument.prototype, 'text');
    await generate(status, QRIS);
    expect(toBuffer).not.toHaveBeenCalled();
    expect(textSpy.mock.calls.map(args => String(args[0]))).not.toContain('Scan dengan aplikasi bank atau e-wallet');
});

test('a QR that cannot be drawn never breaks the invoice', async () => {
    jest.spyOn(QRCode, 'toBuffer').mockRejectedValue(new Error('boom'));
    const buffer = await generate('confirmed', QRIS);
    expect(buffer.subarray(0, 4).toString()).toBe('%PDF');
});
