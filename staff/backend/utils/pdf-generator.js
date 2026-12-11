const DibyaDateTime = require('../../../public/scripts/date-time-format.js');
/**
 * PDF Generator for Billing Documents
 * Generates Invoice and Etiket (Label) PDFs
 * Stores files in Cloudflare R2 storage
 */

const PDFDocument = require('pdfkit');
const QRCode = require('qrcode');
const fs = require('fs');
const path = require('path');
const r2Storage = require('../services/r2Storage');

const { INVOICE_STYLE, createInvoiceDoc, InvoiceLayout } = require('./invoice-layout');

class PDFGenerator {
    constructor() {
        this.invoicesDir = path.join(__dirname, '../../../database/invoices');
        this.logoPath = path.join(__dirname, '../../public/images/logodpc.png');
        this.ensureDirectoryExists();
    }

    ensureDirectoryExists() {
        if (!fs.existsSync(this.invoicesDir)) {
            fs.mkdirSync(this.invoicesDir, { recursive: true });
        }
    }

    /**
     * Format date to European format (DD-MM-YYYY)
     */
    formatDateEuropean(date = new Date()) {
        return DibyaDateTime.date(date);
    }

    /**
     * Get date folder name in DDMMYYYY format
     */
    getDateFolder(date = new Date()) {
        const d = date instanceof Date ? date : new Date(date);
        const day = String(d.getDate()).padStart(2, '0');
        const month = String(d.getMonth() + 1).padStart(2, '0');
        const year = d.getFullYear();
        return `${day}${month}${year}`;
    }

    /**
     * QR image (PNG buffer) for an open QRIS payment, or null. Only a bill that is neither paid nor
     * cancelled gets one (spec 6); a QR that cannot be drawn leaves the invoice without it.
     */
    async buildInvoiceQrisImage(billingData, recordData) {
        const qris = recordData && recordData.qris;
        const status = billingData && billingData.status;
        if (!qris || !qris.qrString || status === 'paid' || status === 'cancelled') return null;
        try {
            return await QRCode.toBuffer(String(qris.qrString), { type: 'png', margin: 1, width: 420, errorCorrectionLevel: 'M' });
        } catch (error) {
            console.warn('[pdf-generator] QRIS image failed, invoice printed without it:', error.message);
            return null;
        }
    }

    /** "HH.MM" in WIB, as shown to patients and staff. */
    formatWibTime(value) {
        const time = DibyaDateTime.time(value);
        return time === '-' ? '-' : time.replace(':', '.');
    }

    /** Uploads a finished invoice PDF to R2 (invoices/DDMMYYYY/) and resolves with its key. */
    collectAndUpload(doc, filename, resolve, reject) {
        const chunks = [];
        doc.on('data', chunk => chunks.push(chunk));
        doc.on('end', async () => {
            try {
                const pdfBuffer = Buffer.concat(chunks);
                const dateFolder = this.getDateFolder();
                const result = await r2Storage.uploadFile(pdfBuffer, filename, 'application/pdf', `invoices/${dateFolder}`);
                resolve({ filename, r2Key: result.key, url: result.url, size: pdfBuffer.length });
            } catch (uploadError) {
                reject(uploadError);
            }
        });
    }

    /**
     * Cashier invoice for one Klinik Privat bill (main or additional). A5, design B.
     * Paid = green LUNAS pill; open QRIS order = QR block; cancelled = BATAL pill + audit page.
     * Uploads to R2: invoices/DDMMYYYY/{reference}inv[-cancelled].pdf
     */
    async generateInvoice(billingData, patientData, recordData) {
        const qrisImage = await this.buildInvoiceQrisImage(billingData, recordData);
        return new Promise((resolve, reject) => {
            try {
                const invoiceReference = recordData.invoiceReference || recordData.mrId;
                const cancelled = billingData.status === 'cancelled';
                const paid = billingData.status === 'paid';
                const invoiceTitle = cancelled ? 'INVOICE BATAL' : (recordData.invoiceTitle || 'Invoice Pembayaran');
                const patientName = patientData.fullName || patientData.full_name || '-';
                const doc = createInvoiceDoc(PDFDocument, {
                    Title: `Invoice ${invoiceReference}`,
                    Author: 'SISIwanita',
                    Subject: invoiceTitle,
                    Creator: 'Sunday Clinic System'
                });
                // A cancelled copy must never overwrite the original object in R2.
                const filename = `${invoiceReference}inv${cancelled ? '-cancelled' : ''}.pdf`;
                this.collectAndUpload(doc, filename, resolve, reject);
                const L = new InvoiceLayout(doc);

                const items = billingData.items || [];
                const tindakanItems = items.filter(item =>
                    item.item_type === 'tindakan' || item.item_type === 'konsultasi' || item.item_type === 'admin');
                const obatItems = items.filter(item => item.item_type === 'obat' || item.item_type === 'alkes');
                const lineTotal = item => (item.quantity || 1) * (item.price || 0);
                const tindakanTotal = tindakanItems.reduce((sum, item) => sum + lineTotal(item), 0);
                const obatTotal = obatItems.reduce((sum, item) => sum + lineTotal(item), 0);
                const grandTotal = tindakanTotal + obatTotal;

                const pill = paid
                    ? { label: 'Lunas', filled: true, color: INVOICE_STYLE.accent }
                    : cancelled
                        ? { label: 'Batal', color: INVOICE_STYLE.danger }
                        : { label: 'Belum dibayar' };

                L.header();
                L.heading('Invoice', { kicker: invoiceTitle, pill });
                L.grid([
                    { label: 'Nomor', value: invoiceReference },
                    { label: 'No. kunjungan', value: recordData.mrId },
                    { label: 'Tanggal', value: this.formatDateEuropean() },
                    { label: 'Pasien', value: patientName, span: 2 },
                    { label: 'Total', value: this.formatRupiah(grandTotal), bold: true, color: INVOICE_STYLE.accent }
                ]);

                let index = 0;
                if (tindakanItems.length > 0) {
                    L.section({ index: ++index, title: 'Layanan & administratif' });
                    tindakanItems.forEach(item => L.itemRow({
                        name: item.item_name || item.description || '-',
                        qty: `${item.quantity || 1} ×`,
                        amount: this.formatRupiah(lineTotal(item))
                    }));
                    L.endItems();
                    L.line('Subtotal layanan', this.formatRupiah(tindakanTotal), { bold: true });
                    L.gap(12);
                }
                if (obatItems.length > 0) {
                    L.section({ index: ++index, title: 'Obat & alkes' });
                    obatItems.forEach(item => L.itemRow({
                        name: item.item_name || item.description || '-',
                        qty: `${item.quantity || 1} × ${this.formatRupiahSimple(item.price || 0)}`,
                        amount: this.formatRupiah(lineTotal(item))
                    }));
                    L.endItems();
                    L.line('Subtotal obat & alkes', this.formatRupiah(obatTotal), { bold: true });
                    L.gap(12);
                }

                L.total('Total tagihan', this.formatRupiah(grandTotal));

                // Bayar di muka (Tahap 2): live prepay saldo that paid, or will pay, this bill.
                const prepay = !cancelled && recordData && recordData.prepay;
                if (prepay && prepay.mode === 'used' && Number(prepay.deduct_idr) > 0) {
                    // An online payment (VA/QRIS) that made the bill lunas passes through saldo in the
                    // ledger; the invoice names it as what it was. prepay.online = { label, amount }.
                    const deduct = Math.max(0, Math.round(Number(prepay.deduct_idr) || 0));
                    const online = prepay.online
                        ? Math.min(deduct, Math.max(0, Math.round(Number(prepay.online.amount) || 0)))
                        : 0;
                    if (online > 0) {
                        L.line(`Dibayar online (${prepay.online.label || 'VA/QRIS'})`, '-' + this.formatRupiah(online));
                    }
                    if (deduct - online > 0) {
                        L.line('Dibayar dari saldo di muka', '-' + this.formatRupiah(deduct - online));
                    }
                    if (online === 0 || Number(prepay.remaining_due_idr) > 0) {
                        L.line('Dibayar tunai/transfer', this.formatRupiah(prepay.remaining_due_idr), { bold: true });
                    }
                } else if (prepay && prepay.mode === 'preview' && Number(prepay.deduct_idr) > 0) {
                    L.note(`Perkiraan potongan saldo ${this.formatRupiah(prepay.deduct_idr)} (dipotong saat pelunasan)`);
                }

                if (qrisImage) {
                    // Open QRIS payment: the patient can scan or photograph the QR from the printed invoice.
                    const qris = recordData.qris;
                    const qrSize = 140;
                    L.gap(14);
                    L.ensure(qrSize + 50);
                    const x = L.left + (L.width - qrSize) / 2;
                    doc.image(qrisImage, x, L.y, { width: qrSize, height: qrSize });
                    L.y += qrSize + 4;
                    doc.font('Helvetica-Bold').fontSize(10).fillColor(INVOICE_STYLE.ink)
                        .text('Rp' + this.formatRupiahSimple(qris.amountIdr), L.left, L.y, { width: L.width, align: 'center', lineBreak: false });
                    L.y += 13;
                    doc.font('Helvetica').fontSize(7.6).fillColor(INVOICE_STYLE.muted)
                        .text(`Berlaku sampai ${this.formatWibTime(qris.expiresAt)}`, L.left, L.y, { width: L.width, align: 'center', lineBreak: false });
                    L.y += 10;
                    doc.text('Scan dengan aplikasi bank atau e-wallet', L.left, L.y, { width: L.width, align: 'center', lineBreak: false });
                    L.y += 12;
                }

                if (cancelled) {
                    // Dedicated audit page gives long reasons room without overlapping line items.
                    doc.addPage();
                    L.y = 36;
                    L.heading('Batal', { kicker: 'Tagihan batal', pill: { label: 'Tidak untuk dibayar', color: INVOICE_STYLE.danger } });
                    const cancellationDate = billingData.cancelled_at ? new Date(billingData.cancelled_at) : null;
                    L.grid([
                        { label: 'Nomor', value: invoiceReference },
                        { label: 'Pasien', value: patientName, span: 2 },
                        { label: 'Nilai awal', value: this.formatRupiah(billingData.total ?? grandTotal), bold: true },
                        { label: 'Dibatalkan oleh', value: billingData.cancelled_by_name || billingData.cancelled_by || '-' },
                        { label: 'Waktu', value: cancellationDate && !Number.isNaN(cancellationDate.valueOf())
                            ? DibyaDateTime.dateTime(cancellationDate, { timeZone: 'Asia/Jakarta' }) + ' WIB' : '-' }
                    ]);
                    L.hair(L.y, { color: INVOICE_STYLE.ink, width: 1.2 });
                    L.y += 8;
                    L.small('Alasan', L.left, L.y);
                    L.y += 10;
                    doc.font('Helvetica').fontSize(8.6).fillColor(INVOICE_STYLE.ink)
                        .text(String(billingData.cancellation_reason || '-'), L.left, L.y, { width: L.width });
                    L.y = doc.y + 12;
                    doc.font('Helvetica').fontSize(7.6).fillColor(INVOICE_STYLE.muted)
                        .text('Tidak untuk dibayar. Bukan bukti penerimaan atau pengembalian uang.', L.left, L.y, { width: L.width });
                }

                L.footer(paid
                    ? 'Simpan invoice ini sebagai bukti pembayaran.'
                    : cancelled ? 'Tagihan ini dibatalkan.' : 'Bayar di kasir atau lewat portal pasien.');
                doc.end();
            } catch (error) {
                reject(error);
            }
        });
    }

    /**
     * One invoice for a whole Klinik Privat visit (patient portal): the main bill and each additional bill
     * as numbered sections with a status pill, and the visit total. A5, design B, flows across pages.
     * visit = { mrId, visitDate, sections: [{ title, reference, items: [{ name, qty, subtotal }], total,
     *           saldoUsed, paymentLabel, paidAt, status }], grandTotal }
     * Uploads to R2: invoices/DDMMYYYY/{mrId}-kunjungan-inv-{timestamp}.pdf
     */
    async generateVisitInvoice(visit, patientData) {
        return new Promise((resolve, reject) => {
            try {
                const doc = createInvoiceDoc(PDFDocument, {
                    Title: `Invoice Kunjungan ${visit.mrId}`,
                    Author: 'SISIwanita',
                    Subject: 'Invoice Kunjungan',
                    Creator: 'Sunday Clinic System'
                });
                const filename = `${visit.mrId}-kunjungan-inv-${Date.now()}.pdf`;
                this.collectAndUpload(doc, filename, resolve, reject);
                const L = new InvoiceLayout(doc);

                const sections = Array.isArray(visit.sections) ? visit.sections : [];
                const unpaidTotal = sections
                    .filter(s => s.status !== 'paid' && s.status !== 'cancelled')
                    .reduce((sum, s) => sum + (Number(s.total) || 0), 0);
                const allPaid = sections.length > 0 && unpaidTotal === 0 && sections.some(s => s.status === 'paid');

                L.header();
                L.heading('Invoice', { kicker: 'Invoice Kunjungan' });
                L.grid([
                    { label: 'No. kunjungan', value: visit.mrId },
                    { label: 'Tanggal kunjungan', value: visit.visitDate ? this.formatDateEuropean(visit.visitDate) : '-' },
                    { label: 'Diterbitkan', value: this.formatDateEuropean() },
                    { label: 'Pasien', value: patientData.fullName || patientData.full_name || '-', span: 2 },
                    unpaidTotal > 0
                        ? { label: 'Belum dibayar', value: this.formatRupiah(unpaidTotal), bold: true, color: INVOICE_STYLE.danger }
                        : { label: 'Status', value: allPaid ? 'Lunas' : '-', bold: true, color: INVOICE_STYLE.accent }
                ]);

                sections.forEach((section, i) => {
                    const paid = section.status === 'paid';
                    const items = Array.isArray(section.items) ? section.items : [];
                    const saldo = paid ? Math.max(0, Number(section.saldoUsed) || 0) : 0; // nothing is spent before payment
                    const pill = paid
                        ? { label: 'Lunas', filled: true, color: INVOICE_STYLE.accent }
                        : section.status === 'cancelled'
                            ? { label: 'Dibatalkan', color: INVOICE_STYLE.danger }
                            : { label: 'Belum dibayar' };
                    L.section({ index: i + 1, title: section.title || 'Tagihan', reference: section.reference, pill });
                    items.forEach(item => L.itemRow({
                        name: item.name,
                        qty: `${item.qty == null ? 1 : item.qty} ×`,
                        amount: this.formatRupiah(item.subtotal)
                    }));
                    L.endItems();
                    L.line('Subtotal', this.formatRupiah(section.total), { bold: true });
                    if (saldo > 0) L.line('Saldo dipakai', '-' + this.formatRupiah(saldo));
                    if (paid && (section.paymentLabel || section.paidAt)) {
                        const when = section.paidAt
                            ? `${DibyaDateTime.dateTime(section.paidAt, { timeZone: 'Asia/Jakarta' })} WIB` : '';
                        const label = [section.paymentLabel, when].filter(Boolean).join(' · ');
                        L.line(label, this.formatRupiah(Math.max(0, (Number(section.total) || 0) - saldo)));
                    }
                    L.gap(12);
                });

                L.total('Total kunjungan', this.formatRupiah(visit.grandTotal));
                L.footer(allPaid
                    ? 'Simpan invoice ini sebagai bukti pembayaran.'
                    : 'Bayar di kasir atau lewat portal pasien.');
                doc.end();
            } catch (error) {
                reject(error);
            }
        });
    }

    /**
     * Generate Etiket (Label) PDF - 3 columns per page
     * Uploads to R2: etikets/DDMMYYYY/{mrId}e.pdf
     */
    async generateEtiket(billingData, patientData, recordData) {
        return new Promise((resolve, reject) => {
            try {
                const doc = new PDFDocument({ size: 'A4', margin: 20 });

                // Collect PDF as buffer for R2 upload
                const chunks = [];
                doc.on('data', chunk => chunks.push(chunk));

                const filename = `${recordData.invoiceReference || recordData.mrId}e.pdf`;

                // Label dimensions for 3-column layout
                const labelWidth = 180;
                const labelHeight = 130;
                const marginX = 15;
                const marginY = 15;
                const gapX = 12;
                const gapY = 12;
                const cols = 3;

                let currentX = marginX;
                let currentY = marginY;
                let col = 0;

                // Filter obat items with caraPakai (matching index-new.html logic)
                let drugsToPrint = (billingData.items || []).filter(item =>
                    item.item_type === 'obat' &&
                    (item.item_data?.caraPakai || item.item_data?.cara_pakai) &&
                    item.quantity > 0
                );

                // Fallback: print all obat items if none have caraPakai
                if (drugsToPrint.length === 0) {
                    drugsToPrint = (billingData.items || []).filter(item =>
                        item.item_type === 'obat' && item.quantity > 0
                    );
                }

                drugsToPrint.forEach((item, index) => {
                    // Check if need new page
                    if (currentY + labelHeight > doc.page.height - marginY) {
                        doc.addPage();
                        currentX = marginX;
                        currentY = marginY;
                        col = 0;
                    }

                    // Draw label border
                    doc.rect(currentX, currentY, labelWidth, labelHeight).stroke();

                    let textY = currentY + 10;

                    // Clinic header
                    doc.fontSize(9)
                       .font('Helvetica-Bold')
                       .text('Dr. Dibya Private Clinic', currentX + 5, textY, { width: labelWidth - 10, align: 'center' });

                    textY += 11;
                    doc.fontSize(7)
                       .font('Helvetica')
                       .text('RSIA Melinda', currentX + 5, textY, { width: labelWidth - 10, align: 'center' });

                    textY += 9;
                    doc.text('Jl. Balowerti 2 No. 59, Kediri', currentX + 5, textY, { width: labelWidth - 10, align: 'center' });

                    textY += 9;
                    doc.text('SIPA: 503/0522/SIP-SIK/419.104/2024', currentX + 5, textY, { width: labelWidth - 10, align: 'center' });

                    // Separator line
                    textY += 8;
                    doc.moveTo(currentX + 5, textY)
                       .lineTo(currentX + labelWidth - 5, textY)
                       .lineWidth(0.3)
                       .stroke();

                    textY += 8;

                    // Patient info line
                    doc.fontSize(7)
                       .font('Helvetica');
                    const patientName = patientData.fullName || patientData.full_name || '-';
                    doc.text(`Pasien: ${patientName}`, currentX + 5, textY, { width: labelWidth - 55 });
                    doc.text(this.formatDateEuropean(), currentX + labelWidth - 55, textY);

                    textY += 12;

                    // Drug name (bold)
                    doc.fontSize(10)
                       .font('Helvetica-Bold');
                    const itemName = item.item_name || item.description || '-';
                    doc.text(itemName, currentX + 5, textY, { width: labelWidth - 10 });

                    textY += 14;

                    // Dosage - format as "1x1" from caraPakai
                    doc.fontSize(9)
                       .font('Helvetica');
                    const caraPakai = item.item_data?.caraPakai || item.item_data?.cara_pakai || '1x1';
                    doc.text(caraPakai, currentX + 5, textY, { width: labelWidth - 10 });

                    // Footer
                    doc.fontSize(6)
                       .font('Helvetica-Bold')
                       .text('Diminum sebelum/sesudah makan',
                             currentX + 5, currentY + labelHeight - 14, { width: labelWidth - 10 });

                    // Move to next position
                    col++;
                    if (col >= cols) {
                        col = 0;
                        currentX = marginX;
                        currentY += labelHeight + gapY;
                    } else {
                        currentX += labelWidth + gapX;
                    }
                });

                // Upload to R2 when PDF is complete
                doc.on('end', async () => {
                    try {
                        const pdfBuffer = Buffer.concat(chunks);
                        const dateFolder = this.getDateFolder();

                        // Upload to R2
                        const result = await r2Storage.uploadFile(
                            pdfBuffer,
                            filename,
                            'application/pdf',
                            `etikets/${dateFolder}`
                        );

                        resolve({
                            filename,
                            r2Key: result.key,
                            url: result.url,
                            size: pdfBuffer.length
                        });
                    } catch (uploadError) {
                        reject(uploadError);
                    }
                });

                doc.end();

            } catch (error) {
                reject(error);
            }
        });
    }

    /**
     * Generate Tindakan Price List PDF (A4 Format)
     */
    async generateTindakanPriceList(tindakanData) {
        return new Promise((resolve, reject) => {
            try {
                const doc = new PDFDocument({
                    size: 'A4',
                    margin: 40,
                    info: {
                        Title: 'Daftar Tarif',
                        Author: 'Dr. Dibya Private Clinic',
                        Subject: 'Price List - Tarif',
                        Creator: 'Sunday Clinic System'
                    }
                });

                const chunks = [];
                doc.on('data', chunk => chunks.push(chunk));
                doc.on('end', () => resolve(Buffer.concat(chunks)));

                const pageWidth = doc.page.width;
                const leftMargin = 40;
                const rightMargin = 40;
                const contentWidth = pageWidth - leftMargin - rightMargin;
                let y = 40;

                // Header
                doc.fontSize(18)
                   .font('Helvetica-Bold')
                   .text('DAFTAR TARIF', leftMargin, y, { width: contentWidth, align: 'center' });

                y += 25;
                doc.fontSize(12)
                   .font('Helvetica')
                   .text('Klinik Privat Dr. Dibya', leftMargin, y, { width: contentWidth, align: 'center' });

                y += 16;
                doc.fontSize(9)
                   .text('RSIA Melinda - Jl. Balowerti 2 No. 59, Kediri', leftMargin, y, { width: contentWidth, align: 'center' });

                y += 12;
                doc.text(`Berlaku: ${this.formatDateEuropean()}`, leftMargin, y, { width: contentWidth, align: 'center' });

                y += 25;
                doc.moveTo(leftMargin, y).lineTo(pageWidth - rightMargin, y).lineWidth(1).stroke();

                // Group by category
                const categories = {};
                tindakanData.forEach(item => {
                    const cat = item.category || 'LAINNYA';
                    if (!categories[cat]) categories[cat] = [];
                    categories[cat].push(item);
                });

                const categoryOrder = ['ADMINISTRATIF', 'LAYANAN', 'TINDAKAN MEDIS', 'KONTRASEPSI', 'VAKSINASI', 'LABORATORIUM', 'LAINNYA'];

                categoryOrder.forEach(category => {
                    if (!categories[category] || categories[category].length === 0) return;

                    // Check if need new page
                    if (y > doc.page.height - 100) {
                        doc.addPage();
                        y = 40;
                    }

                    y += 20;
                    doc.fontSize(11)
                       .font('Helvetica-Bold')
                       .fillColor('#1a56db')
                       .text(category, leftMargin, y);

                    doc.fillColor('#000000');

                    y += 18;

                    // Table header
                    doc.fontSize(9)
                       .font('Helvetica-Bold');
                    doc.text('No', leftMargin, y, { width: 25 });
                    doc.text('Kode', leftMargin + 25, y, { width: 60 });
                    doc.text('Nama Tarif', leftMargin + 85, y, { width: 280 });
                    doc.text('Harga', leftMargin + 365, y, { width: 100, align: 'right' });

                    y += 12;
                    doc.moveTo(leftMargin, y).lineTo(pageWidth - rightMargin, y).lineWidth(0.5).stroke();

                    y += 8;
                    doc.font('Helvetica').fontSize(9);

                    categories[category].forEach((item, idx) => {
                        // Check if need new page
                        if (y > doc.page.height - 50) {
                            doc.addPage();
                            y = 40;
                        }

                        doc.text((idx + 1).toString(), leftMargin, y, { width: 25 });
                        doc.text(item.code || '-', leftMargin + 25, y, { width: 60 });
                        doc.text(item.name || '-', leftMargin + 85, y, { width: 280 });
                        doc.text(this.formatRupiah(item.price), leftMargin + 365, y, { width: 100, align: 'right' });
                        y += 14;
                    });
                });

                // Footer
                y = doc.page.height - 60;
                doc.fontSize(8)
                   .font('Helvetica')
                   .fillColor('#666666')
                   .text('* Harga dapat berubah sewaktu-waktu tanpa pemberitahuan terlebih dahulu', leftMargin, y, { width: contentWidth, align: 'center' });
                y += 12;
                doc.text('* Untuk informasi lebih lanjut hubungi: 0354-XXXXXXX', leftMargin, y, { width: contentWidth, align: 'center' });

                doc.end();

            } catch (error) {
                reject(error);
            }
        });
    }

    /**
     * Generate Obat Price List PDF (A4 Format)
     */
    async generateObatPriceList(obatData) {
        return new Promise((resolve, reject) => {
            try {
                const doc = new PDFDocument({
                    size: 'A4',
                    margin: 40,
                    info: {
                        Title: 'Daftar Harga Obat',
                        Author: 'Dr. Dibya Private Clinic',
                        Subject: 'Price List - Obat',
                        Creator: 'Sunday Clinic System'
                    }
                });

                const chunks = [];
                doc.on('data', chunk => chunks.push(chunk));
                doc.on('end', () => resolve(Buffer.concat(chunks)));

                const pageWidth = doc.page.width;
                const leftMargin = 40;
                const rightMargin = 40;
                const contentWidth = pageWidth - leftMargin - rightMargin;
                let y = 40;

                // Header
                doc.fontSize(18)
                   .font('Helvetica-Bold')
                   .text('DAFTAR HARGA OBAT & ALKES', leftMargin, y, { width: contentWidth, align: 'center' });

                y += 25;
                doc.fontSize(12)
                   .font('Helvetica')
                   .text('Klinik Privat Dr. Dibya', leftMargin, y, { width: contentWidth, align: 'center' });

                y += 16;
                doc.fontSize(9)
                   .text('RSIA Melinda - Jl. Balowerti 2 No. 59, Kediri', leftMargin, y, { width: contentWidth, align: 'center' });

                y += 12;
                doc.text(`Berlaku: ${this.formatDateEuropean()}`, leftMargin, y, { width: contentWidth, align: 'center' });

                y += 25;
                doc.moveTo(leftMargin, y).lineTo(pageWidth - rightMargin, y).lineWidth(1).stroke();

                // Group by category
                const categories = {};
                obatData.forEach(item => {
                    const cat = item.category || 'LAINNYA';
                    if (!categories[cat]) categories[cat] = [];
                    categories[cat].push(item);
                });

                const categoryOrder = ['OBAT-OBATAN', 'AMPUL & VIAL', 'ALKES', 'LAINNYA'];

                // Also include any categories not in the order
                Object.keys(categories).forEach(cat => {
                    if (!categoryOrder.includes(cat)) {
                        categoryOrder.push(cat);
                    }
                });

                categoryOrder.forEach(category => {
                    if (!categories[category] || categories[category].length === 0) return;

                    // Check if need new page
                    if (y > doc.page.height - 100) {
                        doc.addPage();
                        y = 40;
                    }

                    y += 20;
                    doc.fontSize(11)
                       .font('Helvetica-Bold')
                       .fillColor('#059669')
                       .text(category, leftMargin, y);

                    doc.fillColor('#000000');

                    y += 18;

                    // Table header
                    doc.fontSize(9)
                       .font('Helvetica-Bold');
                    doc.text('No', leftMargin, y, { width: 25 });
                    doc.text('Kode', leftMargin + 25, y, { width: 60 });
                    doc.text('Nama Obat', leftMargin + 85, y, { width: 220 });
                    doc.text('Satuan', leftMargin + 305, y, { width: 60 });
                    doc.text('Harga', leftMargin + 365, y, { width: 100, align: 'right' });

                    y += 12;
                    doc.moveTo(leftMargin, y).lineTo(pageWidth - rightMargin, y).lineWidth(0.5).stroke();

                    y += 8;
                    doc.font('Helvetica').fontSize(9);

                    categories[category].forEach((item, idx) => {
                        // Check if need new page
                        if (y > doc.page.height - 50) {
                            doc.addPage();
                            y = 40;
                        }

                        doc.text((idx + 1).toString(), leftMargin, y, { width: 25 });
                        doc.text(item.code || '-', leftMargin + 25, y, { width: 60 });
                        doc.text(item.name || '-', leftMargin + 85, y, { width: 220 });
                        doc.text(item.unit || '-', leftMargin + 305, y, { width: 60 });
                        doc.text(this.formatRupiah(item.price), leftMargin + 365, y, { width: 100, align: 'right' });
                        y += 14;
                    });
                });

                // Footer
                y = doc.page.height - 60;
                doc.fontSize(8)
                   .font('Helvetica')
                   .fillColor('#666666')
                   .text('* Harga dapat berubah sewaktu-waktu tanpa pemberitahuan terlebih dahulu', leftMargin, y, { width: contentWidth, align: 'center' });
                y += 12;
                doc.text('* Untuk informasi lebih lanjut hubungi: 0354-XXXXXXX', leftMargin, y, { width: contentWidth, align: 'center' });

                doc.end();

            } catch (error) {
                reject(error);
            }
        });
    }

    /**
     * Sanitize text for PDF (replace unsupported Unicode with ASCII)
     */
    sanitizeTextForPdf(text) {
        if (!text) return '';
        return String(text)
            // Replace bullet points
            .replace(/•/g, '-')
            .replace(/●/g, '-')
            .replace(/○/g, '-')
            .replace(/◦/g, '-')
            .replace(/▪/g, '-')
            .replace(/▫/g, '-')
            // Replace quotes
            .replace(/[""]/g, '"')
            .replace(/['']/g, "'")
            // Replace dashes
            .replace(/[–—]/g, '-')
            // Replace ellipsis
            .replace(/…/g, '...')
            // Replace other special chars
            .replace(/×/g, 'x')
            .replace(/÷/g, '/')
            .replace(/≤/g, '<=')
            .replace(/≥/g, '>=')
            .replace(/±/g, '+/-')
            .replace(/°/g, ' derajat ')
            // Remove any remaining non-printable characters
            .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
            // Trim each line
            .split('\n').map(line => line.trim()).join('\n');
    }

    /**
     * Generate Resume Medis PDF (A4 Format)
     * Uploads to R2: resume-medis/DDMMYYYY/{mrId}_resume.pdf
     */
    async generateResumeMedis(resumeData, patientData, recordData) {
        return new Promise((resolve, reject) => {
            try {
                const doc = new PDFDocument({
                    size: 'A4',
                    margin: 40,
                    info: {
                        Title: `Resume Medis - ${patientData.fullName || patientData.full_name || 'Pasien'}`,
                        Author: 'Dr. Dibya Private Clinic',
                        Subject: 'Resume Medis',
                        Creator: 'Sunday Clinic System'
                    }
                });

                // Collect PDF as buffer for R2 upload
                const chunks = [];
                doc.on('data', chunk => chunks.push(chunk));

                const filename = `${recordData.mrId}_resume.pdf`;

                const pageWidth = doc.page.width;
                const leftMargin = 40;
                const rightMargin = 40;
                const contentWidth = pageWidth - leftMargin - rightMargin;
                let y = 40;

                // Header - Clinic Name
                doc.fontSize(16)
                   .font('Helvetica-Bold')
                   .text('Klinik Privat Dr. Dibya', leftMargin, y, { width: contentWidth, align: 'center' });

                y += 20;
                doc.fontSize(9)
                   .font('Helvetica')
                   .text('RSIA Melinda - Jl. Balowerti 2 No. 59, Kediri', leftMargin, y, { width: contentWidth, align: 'center' });

                y += 12;
                doc.text('SIP: 503/0126/SIP-SIK/419.104/2024', leftMargin, y, { width: contentWidth, align: 'center' });

                // Title
                y += 25;
                doc.fontSize(14)
                   .font('Helvetica-Bold')
                   .text('RESUME MEDIS PASIEN', leftMargin, y, { width: contentWidth, align: 'center' });

                y += 20;
                doc.moveTo(leftMargin, y).lineTo(pageWidth - rightMargin, y).lineWidth(1).stroke();

                // Patient Info
                y += 15;
                doc.fontSize(10).font('Helvetica');
                const patientName = this.sanitizeTextForPdf(patientData.fullName || patientData.full_name || '-');
                doc.text(`Nama Pasien: ${patientName}`, leftMargin, y);
                doc.text(`Tanggal: ${this.formatDateEuropean()}`, leftMargin + 300, y);

                y += 14;
                doc.text(`No. MR: ${recordData.mrId || '-'}`, leftMargin, y);
                if (patientData.age) {
                    doc.text(`Usia: ${patientData.age} tahun`, leftMargin + 300, y);
                }

                y += 20;
                doc.moveTo(leftMargin, y).lineTo(pageWidth - rightMargin, y).lineWidth(0.5).stroke();

                // Resume Content
                y += 15;
                let resumeText = resumeData.resume || resumeData || '';

                // Sanitize the resume text
                resumeText = this.sanitizeTextForPdf(resumeText);

                if (resumeText) {
                    doc.fontSize(10).font('Helvetica');

                    // Split by lines and render
                    const lines = resumeText.split('\n');
                    for (const line of lines) {
                        // Skip empty lines but preserve some spacing
                        if (!line.trim()) {
                            y += 6;
                            continue;
                        }

                        // Check if need new page
                        if (y > doc.page.height - 80) {
                            doc.addPage();
                            y = 40;
                        }

                        // Check if it's a section header (Roman numerals or bold text)
                        if (line.match(/^[IVX]+\.\s/) || line.match(/^[A-Z][A-Z\s]+:$/)) {
                            doc.font('Helvetica-Bold');
                            y += 8; // Extra space before section
                        } else {
                            doc.font('Helvetica');
                        }

                        const textHeight = doc.heightOfString(line, { width: contentWidth });
                        doc.text(line, leftMargin, y, { width: contentWidth });
                        y += textHeight + 2;
                    }
                } else {
                    doc.text('Resume medis belum tersedia.', leftMargin, y);
                }

                // Footer with signature area - make sure we're on the last page
                if (y > doc.page.height - 120) {
                    doc.addPage();
                }
                y = doc.page.height - 100;
                doc.moveTo(leftMargin, y).lineTo(pageWidth - rightMargin, y).lineWidth(0.5).stroke();

                y += 15;
                doc.fontSize(9).font('Helvetica');
                doc.text(`Kediri, ${this.formatDateEuropean()}`, leftMargin + 350, y);

                y += 12;
                doc.text('Dokter Pemeriksa,', leftMargin + 350, y);

                y += 40;
                doc.font('Helvetica-Bold');
                doc.text('dr. Dibya Arfianda, Sp.OG', leftMargin + 350, y);

                // Upload to R2 when PDF is complete
                doc.on('end', async () => {
                    try {
                        const pdfBuffer = Buffer.concat(chunks);
                        const dateFolder = this.getDateFolder();

                        // Upload to R2
                        const result = await r2Storage.uploadFile(
                            pdfBuffer,
                            filename,
                            'application/pdf',
                            `resume-medis/${dateFolder}`
                        );

                        resolve({
                            filename,
                            r2Key: result.key,
                            url: result.url,
                            size: pdfBuffer.length
                        });
                    } catch (uploadError) {
                        reject(uploadError);
                    }
                });

                doc.end();

            } catch (error) {
                reject(error);
            }
        });
    }

    /**
     * Generate Obat Sale Invoice PDF (A6 Format)
     * Hospital-branded header (not Dr. Dibya clinic)
     * Uploads to R2: invoices/obat-sales/DDMMYYYY/{saleNumber}inv.pdf
     */
    async generateObatSaleInvoice(saleData) {
        return new Promise((resolve, reject) => {
            try {
                const hospitalHeaders = {
                    'rsia_melinda': {
                        name: 'RSIA MELINDA',
                        address: 'Jl. Balowerti 2 No. 59, Kediri'
                    },
                    'rsud_gambiran': {
                        name: 'RSUD GAMBIRAN',
                        address: 'Jl. KH. Wachid Hasyim No. 64, Kediri'
                    },
                    'rs_bhayangkara': {
                        name: 'RS BHAYANGKARA',
                        address: 'Jl. Imam Bonjol No. 1, Kediri'
                    }
                };

                const hospital = hospitalHeaders[saleData.hospital_source] || {
                    name: 'RUMAH SAKIT',
                    address: 'Kediri'
                };

                // A6 format
                const doc = new PDFDocument({
                    size: 'A6',
                    margin: 15,
                    info: {
                        Title: `Invoice ${saleData.sale_number}`,
                        Author: hospital.name,
                        Subject: 'Invoice Penjualan Obat',
                        Creator: 'Obat Sales System'
                    }
                });

                const chunks = [];
                doc.on('data', chunk => chunks.push(chunk));

                const filename = `${saleData.sale_number}inv.pdf`;

                const pageWidth = doc.page.width;
                const leftMargin = 15;
                const rightMargin = 15;
                const rightEdge = pageWidth - rightMargin;
                const contentWidth = rightEdge - leftMargin;
                let y = 15;

                // Header - Hospital Name
                doc.fontSize(14)
                   .font('Helvetica-Bold')
                   .text(hospital.name, leftMargin, y, { width: contentWidth, align: 'center' });

                y += 18;
                doc.fontSize(7)
                   .font('Helvetica')
                   .text(hospital.address, leftMargin, y, { width: contentWidth, align: 'center' });

                // SIPA (Pharmacist License)
                y += 10;
                doc.fontSize(6)
                   .text('SIPA: 503/0522/SIP-SIK/419.104/2024', leftMargin, y, { width: contentWidth, align: 'center' });

                // Invoice Title
                y += 18;
                doc.fontSize(12)
                   .font('Helvetica-Bold')
                   .text('Invoice Penjualan Obat', leftMargin, y, { width: contentWidth, align: 'center' });
                y += 16;
                doc.moveTo(leftMargin, y).lineTo(rightEdge, y).lineWidth(0.5).stroke();

                // Patient Info and Date
                y += 8;
                doc.fontSize(8).font('Helvetica');

                const patientAge = saleData.patient_age ? ` (${saleData.patient_age} th)` : '';
                doc.text(`Nama: ${this.sanitizeTextForPdf(saleData.patient_name || '-')}${patientAge}`, leftMargin, y);
                doc.text(`No: ${saleData.sale_number}`, leftMargin, y, { width: contentWidth, align: 'right' });

                y += 12;
                doc.text(`Tanggal: ${this.formatDateEuropean(saleData.created_at)}`, leftMargin, y);

                // Separator
                y += 12;
                doc.moveTo(leftMargin, y).lineTo(rightEdge, y).lineWidth(0.5).stroke();

                // Items Table Header
                y += 8;
                const colWidths = {
                    name: contentWidth * 0.45,
                    qty: contentWidth * 0.12,
                    price: contentWidth * 0.20,
                    total: contentWidth * 0.23
                };

                doc.font('Helvetica-Bold').fontSize(7);
                let x = leftMargin;
                doc.text('Obat', x, y);
                x += colWidths.name;
                doc.text('Qty', x, y, { width: colWidths.qty, align: 'center' });
                x += colWidths.qty;
                doc.text('Harga', x, y, { width: colWidths.price, align: 'right' });
                x += colWidths.price;
                doc.text('Subtotal', x, y, { width: colWidths.total, align: 'right' });

                y += 10;
                doc.moveTo(leftMargin, y).lineTo(rightEdge, y).lineWidth(0.3).stroke();

                // Items
                doc.font('Helvetica').fontSize(7);
                const items = saleData.items || [];

                for (const item of items) {
                    y += 10;

                    if (y > doc.page.height - 60) {
                        doc.addPage();
                        y = 15;
                    }

                    x = leftMargin;
                    const itemName = this.sanitizeTextForPdf(item.obat_name || '-');
                    const truncatedName = itemName.length > 25 ? itemName.substring(0, 24) + '...' : itemName;

                    doc.text(truncatedName, x, y, { width: colWidths.name });
                    x += colWidths.name;
                    doc.text(String(item.quantity || 1), x, y, { width: colWidths.qty, align: 'center' });
                    x += colWidths.qty;
                    doc.text(this.formatRupiahSimple(item.price), x, y, { width: colWidths.price, align: 'right' });
                    x += colWidths.price;
                    doc.text(this.formatRupiahSimple(item.total), x, y, { width: colWidths.total, align: 'right' });
                }

                // Total
                y += 15;
                doc.moveTo(leftMargin, y).lineTo(rightEdge, y).lineWidth(0.5).stroke();

                y += 8;
                doc.font('Helvetica-Bold').fontSize(9);
                doc.text('TOTAL', leftMargin, y);
                doc.text(this.formatRupiah(saleData.total), leftMargin, y, { width: contentWidth, align: 'right' });

                // Footer
                y += 20;
                doc.font('Helvetica').fontSize(6);
                doc.text('Terima kasih atas kepercayaan Anda', leftMargin, y, { width: contentWidth, align: 'center' });

                // End document and upload to R2
                doc.on('end', async () => {
                    try {
                        const pdfBuffer = Buffer.concat(chunks);
                        const dateFolder = this.getDateFolder();
                        const uniqueSuffix = `${Date.now()}-${Math.random().toString(36).substr(2, 6)}`;
                        const uniqueFilename = `${saleData.sale_number}inv-${uniqueSuffix}.pdf`;

                        const result = await r2Storage.uploadFile(
                            pdfBuffer,
                            uniqueFilename,
                            'application/pdf',
                            `invoices/obat-sales/${dateFolder}`
                        );

                        resolve({
                            filename,
                            r2Key: result.key,
                            url: result.url,
                            size: pdfBuffer.length
                        });
                    } catch (uploadError) {
                        reject(uploadError);
                    }
                });

                doc.end();
            } catch (error) {
                reject(error);
            }
        });
    }

    /**
     * Generate Etiket (Label) PDF for Obat Sales - 3 columns per page
     * Uploads to R2: etikets/obat-sales/DDMMYYYY/{saleNumber}e.pdf
     */
    async generateObatSaleEtiket(saleData) {
        return new Promise((resolve, reject) => {
            try {
                const hospitalHeaders = {
                    'rsia_melinda': {
                        name: 'RSIA MELINDA',
                        address: 'Jl. Balowerti 2 No. 59, Kediri'
                    },
                    'rsud_gambiran': {
                        name: 'RSUD GAMBIRAN',
                        address: 'Jl. KH. Wachid Hasyim No. 64, Kediri'
                    },
                    'rs_bhayangkara': {
                        name: 'RS BHAYANGKARA',
                        address: 'Jl. Imam Bonjol No. 1, Kediri'
                    }
                };

                const hospital = hospitalHeaders[saleData.hospital_source] || {
                    name: 'APOTEK',
                    address: 'Kediri'
                };

                const doc = new PDFDocument({ size: 'A4', margin: 20 });

                const chunks = [];
                doc.on('data', chunk => chunks.push(chunk));

                const filename = `${saleData.sale_number}e.pdf`;

                // Label dimensions for 3-column layout
                const labelWidth = 180;
                const labelHeight = 130;
                const marginX = 15;
                const marginY = 15;
                const gapX = 12;
                const gapY = 12;
                const cols = 3;

                let currentX = marginX;
                let currentY = marginY;
                let col = 0;

                const items = saleData.items || [];

                items.forEach((item) => {
                    // Check if need new page
                    if (currentY + labelHeight > doc.page.height - marginY) {
                        doc.addPage();
                        currentX = marginX;
                        currentY = marginY;
                        col = 0;
                    }

                    // Draw label border
                    doc.rect(currentX, currentY, labelWidth, labelHeight).stroke();

                    let textY = currentY + 10;

                    // Hospital header
                    doc.fontSize(9)
                       .font('Helvetica-Bold')
                       .text(hospital.name, currentX + 5, textY, { width: labelWidth - 10, align: 'center' });

                    textY += 11;
                    doc.fontSize(7)
                       .font('Helvetica')
                       .text(hospital.address, currentX + 5, textY, { width: labelWidth - 10, align: 'center' });

                    textY += 9;
                    doc.text('SIPA: 503/0522/SIP-SIK/419.104/2024', currentX + 5, textY, { width: labelWidth - 10, align: 'center' });

                    // Separator line
                    textY += 8;
                    doc.moveTo(currentX + 5, textY)
                       .lineTo(currentX + labelWidth - 5, textY)
                       .lineWidth(0.3)
                       .stroke();

                    textY += 8;

                    // Patient info line
                    doc.fontSize(7)
                       .font('Helvetica');
                    const patientName = this.sanitizeTextForPdf(saleData.patient_name || '-');
                    doc.text(`Pasien: ${patientName}`, currentX + 5, textY, { width: labelWidth - 55 });
                    doc.text(this.formatDateEuropean(saleData.created_at), currentX + labelWidth - 55, textY);

                    textY += 12;

                    // Drug name (bold)
                    doc.fontSize(10)
                       .font('Helvetica-Bold');
                    const itemName = this.sanitizeTextForPdf(item.obat_name || '-');
                    const truncatedName = itemName.length > 30 ? itemName.substring(0, 29) + '...' : itemName;
                    doc.text(truncatedName, currentX + 5, textY, { width: labelWidth - 10 });

                    textY += 14;

                    // Quantity
                    doc.fontSize(9)
                       .font('Helvetica');
                    doc.text(`Jumlah: ${item.quantity || 1}`, currentX + 5, textY, { width: labelWidth - 10 });

                    // Footer
                    doc.fontSize(6)
                       .font('Helvetica-Bold')
                       .text('Gunakan sesuai petunjuk',
                             currentX + 5, currentY + labelHeight - 14, { width: labelWidth - 10 });

                    // Move to next position
                    col++;
                    if (col >= cols) {
                        col = 0;
                        currentX = marginX;
                        currentY += labelHeight + gapY;
                    } else {
                        currentX += labelWidth + gapX;
                    }
                });

                // Upload to R2 when PDF is complete
                doc.on('end', async () => {
                    try {
                        const pdfBuffer = Buffer.concat(chunks);
                        const dateFolder = this.getDateFolder();
                        const uniqueSuffix = `${Date.now()}-${Math.random().toString(36).substr(2, 6)}`;
                        const uniqueFilename = `${saleData.sale_number}e-${uniqueSuffix}.pdf`;

                        const result = await r2Storage.uploadFile(
                            pdfBuffer,
                            uniqueFilename,
                            'application/pdf',
                            `etikets/obat-sales/${dateFolder}`
                        );

                        resolve({
                            filename,
                            r2Key: result.key,
                            url: result.url,
                            size: pdfBuffer.length
                        });
                    } catch (uploadError) {
                        reject(uploadError);
                    }
                });

                doc.end();
            } catch (error) {
                reject(error);
            }
        });
    }

    /**
     * Format number to Rupiah with 'Rp' prefix
     */
    formatRupiah(amount) {
        return 'Rp ' + Math.round(amount || 0).toLocaleString('id-ID');
    }

    /**
     * Format number to Rupiah without 'Rp' prefix (for table columns)
     */
    formatRupiahSimple(amount) {
        return Math.round(amount || 0).toLocaleString('id-ID');
    }
}

module.exports = new PDFGenerator();
