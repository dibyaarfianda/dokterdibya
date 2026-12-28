'use strict';

/* One-page A4 POP-Q report (pdfkit). The drawing comes from the same module as the exam form. */
const path = require('path');
const PDFDocument = require('pdfkit');
const SHARED = '../../../public/scripts/popq/';
const POPQ = require(`${SHARED}popq-logic.js`);
const Anatomy = require(`${SHARED}anatomy.js`);
const { RULES } = require(`${SHARED}anatomy-style.js`);
const { position, summary } = require(`${SHARED}popq-exam.js`);

const { fmt, fmtLen, ORDER } = POPQ;
const mm = n => n * 72 / 25.4;
const INK = '#1b1f23', KEY = '#0b3a53', MUTED = '#4a5560', LINE = '#b8c4cc', LEAD = '#a3123f';
const LENGTHS = ['gh', 'pb', 'tvl'];
const NAMES = { Aa: 'Dinding anterior, 3 cm dari meatus', Ba: 'Dinding anterior bagian atas', C: 'Serviks', gh: 'Hiatus genital',
    pb: 'Badan perineum', tvl: 'Panjang vagina total', Ap: 'Dinding posterior, 3 cm dari himen', Bp: 'Dinding posterior bagian atas', D: 'Forniks posterior' };
const NOTES = { gh: 'Meatus uretra ke himen posterior', pb: 'Himen posterior ke tengah anus', tvl: 'Diukur tanpa mengejan' };
const FONTS = { regular: 'fira-400', medium: 'fira-500', bold: 'fira-600' };

/* SVG of anatomy.js to PDF: path, circle, ellipse, rect and text, with rotate() as the only transform. */
function drawAnatomy(doc, svg, x, y, width, viewBox) {
    const [vx, vy, vw, vh] = viewBox, scale = width / vw;
    doc.save();
    doc.rect(x, y, width, vh * scale).clip();
    doc.translate(x, y).scale(scale).translate(-vx, -vy);
    const groups = [];
    for (const m of svg.matchAll(/<(\/?)(\w+)([^>]*?)(\/?)>([^<]*)/g)) {
        const [, close, tag, rawAttrs, , text] = m;
        if (tag === 'svg') continue;
        const a = Object.fromEntries([...rawAttrs.matchAll(/([\w-]+)="([^"]*)"/g)].map(q => [q[1], q[2]]));
        if (tag === 'g') { if (close) groups.pop(); else groups.push(a.class || ''); continue; }
        if (close) continue;
        const style = {};
        (a.class || '').split(' ').forEach(c => Object.assign(style, RULES[c]));
        groups.join(' ').split(' ').forEach(c => Object.assign(style, RULES[`${c} ${tag}`]));
        const n = k => Number(a[k]);
        doc.save();
        const turn = /rotate\((\S+) (\S+) (\S+)\)/.exec(a.transform || '');
        if (turn) doc.rotate(Number(turn[1]), { origin: [Number(turn[2]), Number(turn[3])] });
        if (tag === 'text') {
            doc.font(style.bold ? 'bold' : 'regular').fontSize(style.size);
            const w = doc.widthOfString(text), tx = n('x') - (a['text-anchor'] === 'end' ? w : a['text-anchor'] === 'middle' ? w / 2 : 0);
            const at = { lineBreak: false, baseline: 'alphabetic' };
            if (style.halo) { doc.lineJoin('round').lineWidth(style.halo).strokeColor('#ffffff').text(text, tx, n('y'), { ...at, stroke: true, fill: false }); }
            doc.fillColor(style.fill).text(text, tx, n('y'), at);
        } else if (tag !== 'path' || a.d) {
            if (style.stroke) {
                doc.lineWidth(style.width).lineCap(style.cap || 'butt').lineJoin(style.join || 'miter');
                if (style.dash) doc.dash(style.dash[0], { space: style.dash[1] });
            }
            if (tag === 'path') doc.path(a.d);
            else if (tag === 'circle') doc.circle(n('cx'), n('cy'), n('r'));
            else if (tag === 'ellipse') doc.ellipse(n('cx'), n('cy'), n('rx'), n('ry'));
            else if (tag === 'rect') doc.roundedRect(n('x'), n('y'), n('width'), n('height'), n('rx'));
            else throw new Error(`Unsupported drawing element: ${tag}`);
            if (style.fill && style.stroke) doc.fillAndStroke(style.fill, style.stroke);
            else if (style.stroke) doc.stroke(style.stroke);
            else doc.fill(style.fill);
        }
        doc.restore();
    }
    doc.restore();
}

/* 'YYYY-MM-DD' to '29 Desember 2026'. Works on the string only, so no time zone can move the day. */
const MONTHS = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
function longDate(ymd) {
    const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(ymd || '');
    return m && MONTHS[m[2] - 1] ? `${Number(m[3])} ${MONTHS[m[2] - 1]} ${m[1]}` : '';
}
function ageAt(birth, at) {
    if (!longDate(birth) || !longDate(at) || at < birth) return '';
    return ` (${at.slice(0, 4) - birth.slice(0, 4) - (at.slice(5) < birth.slice(5) ? 1 : 0)} tahun)`;
}

/**
 * values: complete POP-Q values. meta: { patientName, mrId, birthDate, visitDate, examiner, parity, note }.
 * signature: PNG buffer or null (then a blank line to sign by hand). Resolves to the PDF buffer.
 */
function buildPopqReportPdf({ values: v, meta, signature = null }) {
    const r = POPQ.assess(v);
    const doc = new PDFDocument({ size: 'A4', margin: 0, info: { Title: `Laporan POP-Q ${meta.mrId}`, Author: 'Klinik Privat Dr. Dibya', Subject: 'Pelvic Organ Prolapse Quantification' } });
    const chunks = [];
    const done = new Promise((resolve, reject) => {
        doc.on('data', c => chunks.push(c)); doc.on('error', reject);
        doc.on('end', () => resolve(Buffer.concat(chunks)));
    });
    for (const [name, file] of Object.entries(FONTS)) doc.registerFont(name, path.join(__dirname, 'fonts', `${file}.ttf`));

    const L = mm(14), R = doc.page.width - mm(14), W = R - L;
    // The font lacks U+2060 (word joiner), which the stage texts use after the minus sign.
    const clean = s => String(s === null || s === undefined ? '' : s).replace(/\u2060/g, '').replace(/[\u0000-\u001f]/g, ' ');
    const put = (s, x, y, o = {}) => {
        const { font = 'regular', size = 9, color = INK, ...rest } = o;
        doc.font(font).fontSize(size).fillColor(color).text(clean(s), x, y, { lineGap: 0, features: ['tnum', 'lnum', 'kern'], ...rest });
        return doc.y;
    };
    const oneLine = (s, x, y, width, o = {}) => put(s, x, y, { ...o, width, height: (o.size || 9) * 1.3, ellipsis: true, lineBreak: true });
    const rule = (y, w = 0.6, color = LINE, x0 = L, x1 = R) => doc.moveTo(x0, y).lineTo(x1, y).lineWidth(w).stroke(color);
    const heading = (s, x, y) => put(s, x, y, { font: 'bold', size: 9.5, color: KEY, lineBreak: false });

    const leadKeys = r.stage === 0 ? [] : ['Aa', 'Ba', 'C', 'Ap', 'Bp'].filter(k => v[k] === r.leadingValue && (k === 'C' || v[k] > -3));
    const val = k => v[k] === null ? '–' : LENGTHS.includes(k) ? fmtLen(v[k]) : fmt(v[k]);

    // Header
    let y = mm(12);
    put('Klinik Privat Dr. Dibya', L, y, { font: 'medium', size: 9, color: MUTED, lineBreak: false });
    put('RSIA Melinda, Jl. Balowerti 2 No. 59, Kediri', L, y, { size: 9, color: MUTED, width: W, align: 'right' });
    y += mm(6.5);
    put('Laporan Pemeriksaan POP-Q', L, y, { font: 'bold', size: 17, color: KEY, lineBreak: false });
    put('Pelvic Organ Prolapse Quantification', L, y + 21, { color: MUTED, lineBreak: false });
    put('Tanggal pemeriksaan', L, y + 8, { color: MUTED, width: W, align: 'right' });
    put(longDate(meta.visitDate) || '–', L, y + 21, { font: 'medium', width: W, align: 'right' });
    y += 21 + mm(6.4);
    rule(y, 2, KEY);

    // Identity
    const cols = [[L, mm(66)], [L + mm(73), mm(50)], [L + mm(130), W - mm(130)]];
    const fields = [['Nama pasien', meta.patientName], ['No. rekam medis', meta.mrId], ['Tanggal lahir', longDate(meta.birthDate) + ageAt(meta.birthDate, meta.visitDate)],
        ['Pemeriksa', meta.examiner], ['Paritas', meta.parity], ['Status uterus', v.uterus ? 'Ada' : 'Tidak ada']];
    y += mm(3);
    fields.forEach(([label, text], i) => {
        const [x, w] = cols[i % 3], top = y + Math.floor(i / 3) * mm(10.4);
        put(label, x, top, { size: 7.5, color: MUTED, lineBreak: false });
        oneLine(text || '–', x, top + 10, w, { font: 'medium', size: 10 });
    });
    y += mm(21.6);
    rule(y);

    // Conclusion
    y += mm(4);
    put(`Stadium ${r.stage}`, L, y, { font: 'bold', size: 23, color: KEY, lineBreak: false });
    const bw = (mm(44) - 4 * mm(0.8)) / 5, by = y + 32;
    for (let n = 0; n <= 4; n++) {
        const x = L + n * (bw + mm(0.8)), on = n === r.stage;
        doc.rect(x, by, bw, mm(4.6)).lineWidth(0.7);
        if (on) doc.fillAndStroke(KEY, KEY); else doc.stroke(LINE);
        put(n, x, by + 1.8, { size: 8, font: on ? 'bold' : 'regular', color: on ? '#ffffff' : MUTED, width: bw, align: 'center' });
    }
    const cx = L + mm(51), cw = W - mm(51);
    heading('Kesimpulan', cx, y);
    let cy = put(summary(v, r), cx, y + 15, { size: 10.5, width: cw, lineGap: 1.5 });
    const extra = v.uterus ? `Selisih C dan D ${fmtLen(Math.abs(v.C - v.D))} cm.` : 'Titik D tidak diukur karena uterus tidak ada.';
    cy = put(`${POPQ.STAGE_TEXT[r.stage].replace(/^Tidak ada prolaps\. /, '')} ${extra}`, cx, cy + 3, { color: '#3c4650', width: cw, lineGap: 1.2 });
    y = Math.max(by + mm(4.6), cy) + mm(3.4);
    rule(y);

    // Grid, compartments and drawing
    y += mm(4);
    const figW = mm(80), figX = R - figW, gridW = W - figW - mm(7), cell = gridW / 3, rowH = mm(12.6);
    heading('Kisi POP-Q (cm)', L, y);
    const gy = y + 16;
    ORDER.forEach((k, i) => {
        const x = L + (i % 3) * cell, top = gy + Math.floor(i / 3) * rowH;
        put(k, x + 5, top + 4, { size: 8.5, color: MUTED, lineBreak: false });
        put(val(k), x, top + rowH - 21, { font: 'medium', size: 15, width: cell - 6, align: 'right' });
    });
    for (let i = 1; i < 3; i++) {
        rule(gy + i * rowH, 0.6, LINE, L, L + gridW);
        doc.moveTo(L + i * cell, gy).lineTo(L + i * cell, gy + 3 * rowH).lineWidth(0.6).stroke(LINE);
    }
    doc.rect(L, gy, gridW, 3 * rowH).lineWidth(1).stroke(KEY);

    let ty = gy + 3 * rowH + mm(5);
    heading('Penilaian per kompartemen', L, ty);
    ty += 16;
    const compCols = [0, mm(32), gridW];
    put('Kompartemen', L, ty, { size: 7.5, color: MUTED, lineBreak: false });
    put('Titik terendah', L + compCols[1], ty, { size: 7.5, color: MUTED, lineBreak: false });
    put('Stadium', L, ty, { size: 7.5, color: MUTED, width: gridW, align: 'right' });
    ty += 12; rule(ty, 1, KEY, L, L + gridW);
    r.compartments.forEach(c => {
        const color = r.stage && c.stage === r.stage && c.value === r.leadingValue ? LEAD : INK;
        put(c.name, L, ty + 3.5, { font: 'bold', size: 8.7, color, lineBreak: false });
        put(`${c.point} ${fmt(c.value)} cm`, L + compCols[1], ty + 3.5, { size: 8.7, lineBreak: false });
        put(c.stage, L, ty + 3.5, { font: 'medium', size: 8.7, color, width: gridW, align: 'right' });
        ty += 17; rule(ty, 0.6, LINE, L, L + gridW);
    });

    heading('Gambaran anatomi', figX, y);
    const viewBox = [0, 42, 720, 678], figH = figW * viewBox[3] / viewBox[2];
    doc.rect(figX, gy, figW, figH).fill('#f6f8f9');
    drawAnatomy(doc, Anatomy.render(v, { points: true, measures: r.stage < 2 }), figX, gy, figW, viewBox);
    doc.rect(figX, gy, figW, figH).lineWidth(0.6).stroke(LINE);
    put('Potongan sagital skematis. Skala kiri dalam cm terhadap himen.', figX, gy + figH + 4, { size: 7.5, color: MUTED, width: figW });
    y = Math.max(ty, gy + figH + 14) + mm(5);

    // Details
    heading('Rincian ukuran', L, y);
    if (v.uterus) put('Untuk C dan D, cukup salah satu yang memenuhi batas tanpa prolaps.', L, y + 2, { size: 7.5, color: MUTED, width: W, align: 'right' });
    y += 16;
    const X = [L, L + mm(12), L + mm(66), L + mm(92), L + mm(130)];
    const resultW = mm(18);
    ['Titik', 'Parameter', 'Hasil (cm)', 'Tanpa prolaps (cm)', 'Keterangan'].forEach((h, i) =>
        put(h, X[i], y, i === 2 ? { size: 7.5, color: MUTED, width: resultW, align: 'right' } : { size: 7.5, color: MUTED, lineBreak: false }));
    y += 12; rule(y, 1, KEY);
    ORDER.forEach(k => {
        const lead = leadKeys.includes(k), color = lead ? LEAD : INK, o = { size: 8.7 };
        const reference = v[k] === null || LENGTHS.includes(k) ? '–' : k === 'C' || k === 'D' ? `${fmt(-r.limit)} atau lebih tinggi` : fmt(-3);
        const at = position(v[k] || 0);
        const note = v[k] === null ? 'Uterus tidak ada' : NOTES[k] || at[0].toUpperCase() + at.slice(1) + (lead ? ', tepi terdepan' : '');
        put(k, X[0], y + 3.2, { ...o, font: 'bold', color, lineBreak: false });
        put(k === 'C' && !v.uterus ? 'Puncak vagina (cuff)' : NAMES[k], X[1], y + 3.2, { ...o, lineBreak: false });
        put(val(k), X[2], y + 3.2, { ...o, font: lead ? 'bold' : 'medium', color, width: resultW, align: 'right' });
        put(reference, X[3], y + 3.2, { ...o, lineBreak: false });
        put(note, X[4], y + 3.2, { ...o, lineBreak: false });
        y += 16.4; rule(y);
    });
    const sw = mm(58), sx = R - sw, lineY = doc.page.height - mm(27), fy = doc.page.height - mm(15);

    // Note, left of the signature. A long one gets smaller letters; it is never cut off.
    if (meta.note) {
        const top = y + mm(3), noteW = W - sw - mm(12), room = fy - mm(2) - top - 15;
        const height = (text, size) => doc.font('regular').fontSize(size).heightOfString(text, { width: noteW, lineGap: 1 });
        const lines = meta.note.split('\n').map(clean), sizes = [9, 8.5, 8, 7.5, 7, 6.5, 6, 5.5];
        const text = height(lines.join('\n'), 7) <= room ? lines.join('\n') : lines.join(' / ');
        const size = sizes.find(s => height(text, s) <= room);
        if (!size) throw new Error('POP-Q note does not fit on the report');
        heading('Catatan', L, top);
        doc.font('regular').fontSize(size).fillColor(INK).text(text, L, top + 15, { width: noteW, lineGap: 1 });
    }

    // Signature, fixed to the bottom so the page always ends the same way
    if (y > lineY - mm(22)) throw new Error('POP-Q report does not fit on one page');
    put('Dokter pemeriksa,', sx, lineY - mm(22), { width: sw, align: 'center' });
    if (signature) doc.image(signature, sx, lineY - mm(17.5), { fit: [sw, mm(16.5)], align: 'center', valign: 'bottom' });
    rule(lineY, 0.6, INK, sx, R);
    oneLine(meta.examiner || '–', sx, lineY + 4, sw, { font: 'medium', align: 'center' });

    rule(fy);
    put('Dibuat oleh dr. Dibya Arfianda, SpOG, M.Ked.Klin. · Powered by Claude Anthropic', L, fy + 4, { size: 7.3, color: MUTED, lineBreak: false });
    put('Stadium menurut Bump dkk., 1996', L, fy + 4, { size: 7.3, color: MUTED, width: W, align: 'right' });
    doc.end();
    return done;
}

module.exports = { buildPopqReportPdf, longDate, ageAt };
