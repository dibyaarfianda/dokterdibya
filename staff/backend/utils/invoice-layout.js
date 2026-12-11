'use strict';

/**
 * Drawing helpers for the patient and cashier invoices (design B "Swiss minimal", approved 11 Dec 2026).
 * A5, no page margins (every position is explicit), a green strip on the left of every page,
 * a footer with page numbers drawn on every page at the end.
 */

const fs = require('fs');
const path = require('path');

const INVOICE_STYLE = {
    ink: '#111111',
    muted: '#6e6e6e',
    soft: '#9a9a9a',
    line: '#e3e3e3',
    accent: '#1f6f64',
    danger: '#8a2f2f'
};

const LOGO_PATH = path.join(__dirname, '../../../public/images/pwa-icons/sw2v8-any-512x512.png');
const SIDE = 32;         // left/right content margin
const TOP = 36;          // first line on a continued page
const FOOTER_SPACE = 52; // kept free at the bottom for the footer

const CLINIC_NAME = 'Klinik Privat dr. Dibya';
const CLINIC_ADDRESS = ['RSIA Melinda', 'Jl. Balowerti 2 No. 59, Kediri'];

let logoCache;
function logo() {
    if (logoCache === undefined) {
        try { logoCache = fs.readFileSync(LOGO_PATH); } catch (_) { logoCache = null; }
    }
    return logoCache;
}

function createInvoiceDoc(PDFDocument, info) {
    const doc = new PDFDocument({ size: 'A5', margin: 0, bufferPages: true, info });
    const strip = () => {
        doc.save();
        doc.rect(0, 0, 6, doc.page.height).fill(INVOICE_STYLE.accent);
        doc.restore();
    };
    strip();
    doc.on('pageAdded', strip);
    return doc;
}

class InvoiceLayout {
    constructor(doc) {
        this.doc = doc;
        this.left = SIDE;
        this.right = doc.page.width - SIDE;
        this.width = this.right - this.left;
        this.bottom = doc.page.height - FOOTER_SPACE;
        this.y = TOP;
        // Item table columns
        this.indent = this.left + 16;
        this.amountWidth = 84;
        this.qtyRight = this.right - this.amountWidth - 8;
        this.qtyWidth = 92;
        this.nameWidth = this.qtyRight - this.qtyWidth - 6 - this.indent;
    }

    /** Starts a new page when the next block of `height` points does not fit. */
    ensure(height) {
        if (this.y + height <= this.bottom) return false;
        this.doc.addPage();
        this.y = TOP;
        return true;
    }

    hair(y, { from = this.left, color = INVOICE_STYLE.line, width = 0.5 } = {}) {
        this.doc.moveTo(from, y).lineTo(this.right, y).lineWidth(width).strokeColor(color).stroke();
    }

    small(text, x, y, options = {}) {
        this.doc.font('Helvetica').fontSize(6.6).fillColor(INVOICE_STYLE.soft)
            .text(String(text), x, y, { lineBreak: false, ...options });
    }

    header() {
        const { doc } = this;
        const y = 30;
        const image = logo();
        if (image) {
            try { doc.image(image, this.left, y, { width: 20 }); } catch (_) { /* invoice without logo */ }
        }
        doc.font('Helvetica-Bold').fontSize(10).fillColor(INVOICE_STYLE.ink)
            .text('SISIwanita', this.left + 26, y + 1, { lineBreak: false });
        doc.font('Helvetica').fontSize(6.6).fillColor(INVOICE_STYLE.muted)
            .text(CLINIC_NAME, this.left + 26, y + 12, { lineBreak: false });
        CLINIC_ADDRESS.forEach((line, i) => this.small(line, this.left, y + 1 + i * 9, { width: this.width, align: 'right' }));
        this.y = 74;
    }

    /** Large "Invoice." heading with a small kicker above it and an optional status pill on the right. */
    heading(title, { kicker, pill } = {}) {
        const { doc } = this;
        if (kicker) {
            doc.font('Helvetica-Bold').fontSize(6.8).fillColor(INVOICE_STYLE.accent)
                .text(String(kicker).toUpperCase(), this.left, this.y, { characterSpacing: 1, lineBreak: false });
        }
        const top = this.y + 10;
        doc.font('Helvetica-Bold').fontSize(30).fillColor(INVOICE_STYLE.ink)
            .text(title, this.left, top, { lineBreak: false, characterSpacing: -0.8 });
        const titleWidth = doc.widthOfString(title, { characterSpacing: -0.8 });
        doc.font('Helvetica').fontSize(30).fillColor(INVOICE_STYLE.soft)
            .text('.', this.left + titleWidth - 1, top, { lineBreak: false });
        if (pill) this.pill({ ...pill, y: top + 12 });
        this.y = top + 44;
    }

    /** Rounded status label, right-aligned. filled = green background, otherwise an outline. */
    pill({ label, y, filled = false, color = INVOICE_STYLE.ink }) {
        const { doc } = this;
        const text = String(label).toUpperCase();
        doc.font('Helvetica-Bold').fontSize(6.4);
        const w = doc.widthOfString(text, { characterSpacing: 0.8 }) + 12;
        const x = this.right - w;
        if (filled) {
            doc.roundedRect(x, y - 2, w, 12, 6).fill(color);
            doc.fillColor('#ffffff');
        } else {
            doc.roundedRect(x, y - 2, w, 12, 6).lineWidth(0.7).strokeColor(color).stroke();
            doc.fillColor(color);
        }
        doc.text(text, x, y + 1.2, { width: w, align: 'center', characterSpacing: 0.8, lineBreak: false });
    }

    /** Three-column label/value grid. cell = { label, value, bold, color, span }. */
    grid(cells) {
        const { doc } = this;
        const colWidth = this.width / 3;
        let col = 0;
        let row = 0;
        cells.forEach(cell => {
            const span = Math.min(3, cell.span || 1);
            if (col + span > 3) { col = 0; row += 1; }
            const x = this.left + col * colWidth;
            const y = this.y + row * 30;
            this.small(cell.label, x, y);
            doc.font(cell.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.6).fillColor(cell.color || INVOICE_STYLE.ink)
                .text(String(cell.value == null || cell.value === '' ? '-' : cell.value), x, y + 10,
                    { width: colWidth * span - 8, lineBreak: false, ellipsis: true });
            col += span;
        });
        this.y += (row + 1) * 30 + 6;
    }

    /** Heavy rule + "01  Title   reference" + pill. */
    section({ index, title, reference, pill }) {
        const { doc } = this;
        this.ensure(60);
        this.hair(this.y, { color: INVOICE_STYLE.ink, width: 1.2 });
        this.y += 7;
        const label = `${String(index).padStart(2, '0')}  ${title}`;
        doc.font('Helvetica-Bold').fontSize(8.6).fillColor(INVOICE_STYLE.ink)
            .text(label, this.left, this.y, { lineBreak: false });
        if (reference) {
            const after = this.left + doc.widthOfString(label) + 12;
            this.small(reference, after, this.y + 1.5);
        }
        if (pill) this.pill({ ...pill, y: this.y });
        this.y += 20;
    }

    rowHeight(name) {
        this.doc.font('Helvetica').fontSize(8);
        return Math.max(10.5, this.doc.heightOfString(String(name || '-'), { width: this.nameWidth })) + 2;
    }

    itemRow({ name, qty, amount }) {
        const { doc } = this;
        const height = this.rowHeight(name);
        this.ensure(height);
        doc.font('Helvetica').fontSize(8).fillColor(INVOICE_STYLE.ink)
            .text(String(name || '-'), this.indent, this.y, { width: this.nameWidth });
        doc.fillColor(INVOICE_STYLE.muted)
            .text(String(qty), this.qtyRight - this.qtyWidth, this.y, { width: this.qtyWidth, align: 'right', lineBreak: false });
        doc.fillColor(INVOICE_STYLE.ink)
            .text(String(amount), this.right - this.amountWidth, this.y, { width: this.amountWidth, align: 'right', lineBreak: false });
        this.y += height;
    }

    /** Thin rule under the item rows. */
    endItems() {
        this.y += 3;
        this.hair(this.y, { from: this.indent });
        this.y += 6;
    }

    /** Label on the left (indented), value on the right. */
    line(label, value, { bold = false, color } = {}) {
        const { doc } = this;
        this.ensure(12);
        const valueWidth = 120;
        doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8).fillColor(color || (bold ? INVOICE_STYLE.ink : INVOICE_STYLE.muted));
        doc.text(String(label), this.indent, this.y, { width: this.right - valueWidth - 8 - this.indent, lineBreak: false, ellipsis: true });
        doc.text(String(value), this.right - valueWidth, this.y, { width: valueWidth, align: 'right', lineBreak: false });
        this.y += 12;
    }

    note(text, { color = INVOICE_STYLE.muted } = {}) {
        this.ensure(12);
        this.doc.font('Helvetica').fontSize(7.4).fillColor(color)
            .text(String(text), this.indent, this.y, { width: this.right - this.indent, align: 'right' });
        this.y += 12;
    }

    gap(points) {
        this.y += points;
    }

    /** Heavy rule, label on the left, large amount on the right. */
    total(label, amount) {
        const { doc } = this;
        this.ensure(40);
        this.hair(this.y, { color: INVOICE_STYLE.ink, width: 1.2 });
        this.y += 10;
        doc.font('Helvetica-Bold').fontSize(8.6).fillColor(INVOICE_STYLE.ink)
            .text(label, this.left, this.y + 6, { lineBreak: false });
        doc.font('Helvetica-Bold').fontSize(22).fillColor(INVOICE_STYLE.ink)
            .text(String(amount), this.left, this.y, { width: this.width, align: 'right', lineBreak: false, characterSpacing: -0.4 });
        this.y += 30;
    }

    /** Footer on every page: site, note, "page / pages". Call once, right before doc.end(). */
    footer(noteText) {
        const { doc } = this;
        const range = doc.bufferedPageRange();
        for (let i = 0; i < range.count; i += 1) {
            doc.switchToPage(range.start + i);
            const y = doc.page.height - 36;
            this.hair(y - 10);
            this.small('sisiwanita.id', this.left, y);
            this.small(noteText, this.left, y, { width: this.width, align: 'center' });
            this.small(`${i + 1} / ${range.count}`, this.left, y, { width: this.width, align: 'right' });
        }
    }
}

module.exports = { INVOICE_STYLE, LOGO_PATH, createInvoiceDoc, InvoiceLayout };
