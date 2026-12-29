// Kartu Darurat: one view of the card for the patient page and for the page a midwife or doctor on
// duty opens with the patient's code. The server builds the card (services/EmergencyCardRules.js);
// this file only prints it. Every value is escaped; nothing here reads or stores a session.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;

function esc(value) {
    return String(value === null || value === undefined ? '' : value)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** '1996-03-14' -> '14 Mar 1996'; '' for anything else. */
export function formatDay(value) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
    if (!m || !MONTHS[Number(m[2]) - 1]) return '';
    return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
}

// A moment as WIB wall-clock parts, whatever the zone of the device that reads it.
function wibParts(value) {
    const time = value instanceof Date ? value.getTime() : new Date(value).getTime();
    if (!Number.isFinite(time)) return null;
    const d = new Date(time + WIB_OFFSET_MS);
    const two = (n) => String(n).padStart(2, '0');
    return {
        year: d.getUTCFullYear(), month: d.getUTCMonth(), day: d.getUTCDate(),
        clock: `${two(d.getUTCHours())}.${two(d.getUTCMinutes())}`,
        ymd: `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}`
    };
}

/** ISO moment -> '19 Des 2026 pukul 01.52 WIB'; '' when it is not a moment. */
export function formatMoment(value) {
    const p = wibParts(value);
    return p ? `${p.day} ${MONTHS[p.month]} ${p.year} pukul ${p.clock} WIB` : '';
}

export function pngFileName(now) {
    const p = wibParts(now || new Date());
    return `kartu-darurat-${p ? p.ymd : 'salinan'}.png`;
}

function whoMeta(patient) {
    const born = formatDay(patient.birth_date);
    const age = Number.isFinite(Number(patient.age_years)) && patient.age_years !== null ? ` (${Number(patient.age_years)} tahun)` : '';
    return { born: born ? { date: born, age } : null, id: patient.id ? String(patient.id) : '' };
}

function fieldHtml(line, number) {
    const source = line.source ? esc(line.source) : '';
    const old = line.old ? '<span class="old">Data lama.</span>' : '';
    const src = old || source ? `<div class="src">${[old, source].filter(Boolean).join(' ')}</div>` : '';
    return `<div class="field${line.wide ? ' wide' : ''}">`
        + `<span class="no">${number}</span>`
        + `<div><div class="name">${esc(line.label)}</div>`
        + `<div class="val${line.empty ? ' empty' : ''}">${esc(line.value)}</div>${src}</div></div>`;
}

/** Heading and source of the paragraph. "Otomatis", not "AI": wish of dr. Dibya; the privacy policy names the AI. A last visit long ago is not "saat ini". */
function conditionWords(condition) {
    return {
        title: condition.old ? 'Kondisi pada kunjungan terakhir' : 'Kondisi saat ini',
        source: `Dipilih otomatis dari rekam medis dengan kata-kata aslinya, sampai kunjungan ${formatDay(condition.until)}. Pastikan kembali ke pasien.`
    };
}

function visitMeta(visit) {
    return [visit.ga, visit.bp ? `${visit.bp} mmHg` : ''].filter(Boolean);
}

function timelineSource(timeline) {
    const range = timeline.first_date === timeline.last_date
        ? formatDay(timeline.last_date) : `${formatDay(timeline.first_date)} sampai ${formatDay(timeline.last_date)}`;
    return `${timeline.visits.length} kunjungan di Klinik Privat, ${range}. Ringkasan, bukan seluruh catatan.${timeline.ai ? ' Isi yang tampil dipilih otomatis, kata-katanya sesuai rekam medis.' : ''}`;
}

function conditionHtml(timeline) {
    if (!timeline || !timeline.condition) return '';
    const words = conditionWords(timeline.condition);
    const lines = String(timeline.condition.text).split('\n').map((line) => `<div class="now-line">${esc(line)}</div>`).join('');
    return `<div class="now"><div class="now-title">${esc(words.title)}</div><div class="now-text">${lines}</div>`
        + `<div class="src">${timeline.condition.old ? '<span class="old">Data lama.</span> ' : ''}${esc(words.source)}</div></div>`;
}

function timelineHtml(timeline) {
    if (!timeline || !Array.isArray(timeline.visits) || !timeline.visits.length) return '';
    const rows = timeline.visits.map((visit) => {
        const meta = visitMeta(visit).map((part) => `<span>${esc(part)}</span>`).join('');
        return `<div class="visit"><div class="visit-top"><b>${esc(formatDay(visit.date))}</b>${meta}</div>`
            + (visit.diagnosis ? `<div class="visit-dx">${esc(visit.diagnosis)}</div>` : '')
            + (visit.text ? `<div class="visit-text">${esc(visit.text)}</div>` : '')
            + (visit.diagnosis || visit.text ? '' : '<div class="visit-text">Tidak ada catatan yang dapat ditampilkan.</div>') + '</div>';
    }).join('');
    return `<hr class="rule"><div class="timeline"><div class="timeline-title">Kronologi kunjungan</div><div class="src">${esc(timelineSource(timeline))}</div>${rows}</div>`;
}

/** The card as HTML. `publicView` is the page opened with the patient's code. */
export function renderCard(card, { publicView = false } = {}) {
    const patient = card.patient || {};
    const headline = card.headline || {};
    const warnings = Array.isArray(card.warnings) ? card.warnings : [];
    const fields = Array.isArray(card.fields) ? card.fields : [];
    const pairs = Array.isArray(headline.pairs) ? headline.pairs : [];
    const who = whoMeta(patient);
    let number = 0;

    const sub = publicView ? 'Ringkasan medis dari Klinik Privat dr. Dibya, Kediri' : 'Ringkasan medis untuk bidan/dokter jaga';
    const meta = [
        who.born ? `<span>Lahir <b>${esc(who.born.date)}</b>${esc(who.born.age)}</span>` : '',
        who.id ? `<span>No. pasien <b>${esc(who.id)}</b></span>` : ''
    ].join('');
    const big = headline.big
        ? `<div class="big${/^\d+ minggu/.test(String(headline.big)) ? '' : ' long'}">${esc(headline.big)}</div>`
            + (headline.old ? '<div class="big-note"><span class="old">Data lama.</span></div>' : '')
        : '';
    const pairHtml = pairs.length
        ? `<dl class="pair">${pairs.map((p) => `<div><dt>${esc(p.label)}</dt><dd>${esc(p.value)}</dd></div>`).join('')}</dl>`
        : '';
    const first = warnings.length
        ? `<div class="first"><div class="first-title">Baca dulu</div>${warnings.map((l) => fieldHtml(l, ++number)).join('')}</div>`
        : '';
    const grid = fields.length
        ? `<hr class="rule"><div class="grid">${fields.map((l) => fieldHtml(l, ++number)).join('')}</div>`
        : '';
    const footDate = card.footer ? formatDay(card.footer.visit_date) : '';
    const foot = footDate
        ? `<hr class="rule"><div class="foot">Data dari kunjungan terakhir <b>${esc(footDate)}</b>, Klinik Privat.`
            + (card.footer.doctor ? ` Dokter yang merawat <b>${esc(card.footer.doctor)}</b>.` : '') + '</div>'
        : '';

    return '<div class="doc-top"><div>'
        + '<div class="doc-title" role="heading" aria-level="1">Kartu darurat.</div>'
        + `<div class="doc-sub">${sub}</div></div><div class="brand">Sisiwanita</div></div>`
        + '<hr class="rule strong">'
        + `<div class="who-name">${esc(patient.name)}</div>`
        + (meta ? `<div class="who-meta">${meta}</div>` : '')
        + '<hr class="rule">'
        + `<div class="state">${esc(headline.state)}</div>${big}${pairHtml}`
        + first + conditionHtml(card.timeline) + grid + timelineHtml(card.timeline) + foot;
}

/**
 * The card as plain lines for the saved picture: { kind, text } with kind
 * title | sub | name | meta | state | big | pair | warn-title | label | value | source | foot | gap.
 */
export function cardTextLines(card) {
    const patient = card.patient || {};
    const headline = card.headline || {};
    const who = whoMeta(patient);
    const out = [];
    const push = (kind, text) => { if (text) out.push({ kind, text: String(text) }); };
    let number = 0;
    const lineOut = (line, warn) => {
        number += 1;
        out.push({ kind: 'label', text: `${number}  ${line.label}`, warn });
        out.push({ kind: 'value', text: String(line.value === null || line.value === undefined ? '' : line.value), empty: !!line.empty });
        const src = [line.old ? 'Data lama.' : '', line.source || ''].filter(Boolean).join(' ');
        if (src) out.push({ kind: 'source', text: src, old: !!line.old });
    };

    push('title', 'Kartu darurat.');
    push('sub', 'Ringkasan medis dari Klinik Privat dr. Dibya, Kediri');
    out.push({ kind: 'rule', text: '', strong: true });
    push('name', patient.name);
    push('meta', [who.born ? `Lahir ${who.born.date}${who.born.age}` : '', who.id ? `No. pasien ${who.id}` : ''].filter(Boolean).join('   '));
    out.push({ kind: 'rule', text: '' });
    push('state', headline.state);
    push('big', headline.big);
    if (headline.big && headline.old) out.push({ kind: 'source', text: 'Data lama.', old: true });
    (Array.isArray(headline.pairs) ? headline.pairs : []).forEach((p) => push('pair', `${p.label}: ${p.value}`));
    const warnings = Array.isArray(card.warnings) ? card.warnings : [];
    if (warnings.length) {
        out.push({ kind: 'rule', text: '', warn: true });
        push('warn-title', 'Baca dulu');
        warnings.forEach((l) => lineOut(l, true));
    }
    const timeline = card.timeline && Array.isArray(card.timeline.visits) ? card.timeline : null;
    if (timeline && timeline.condition) {
        const words = conditionWords(timeline.condition);
        out.push({ kind: 'rule', text: '' });
        push('state', words.title);
        String(timeline.condition.text).split('\n').forEach((line) => push('condition', line));
        out.push({ kind: 'source', text: `${timeline.condition.old ? 'Data lama. ' : ''}${words.source}`, old: timeline.condition.old });
    }
    const fields = Array.isArray(card.fields) ? card.fields : [];
    if (fields.length) {
        out.push({ kind: 'rule', text: '' });
        fields.forEach((l) => lineOut(l, false));
    }
    if (timeline && timeline.visits.length) {
        out.push({ kind: 'rule', text: '' });
        push('state', 'Kronologi kunjungan');
        push('source', timelineSource(timeline));
        timeline.visits.forEach((visit) => {
            push('visit', [formatDay(visit.date), ...visitMeta(visit)].join(', '));
            push('text', visit.diagnosis);
            push('visit-text', visit.text);
            out.push({ kind: 'gap', text: '' });
        });
    }
    const footDate = card.footer ? formatDay(card.footer.visit_date) : '';
    if (footDate) {
        out.push({ kind: 'rule', text: '' });
        push('foot', `Data dari kunjungan terakhir ${footDate}, Klinik Privat.`
            + (card.footer.doctor ? ` Dokter yang merawat ${card.footer.doctor}.` : ''));
    }
    return out;
}

const PNG_WIDTH = 1080;
const PNG_STYLE = {
    title: { font: '600 84px "Barlow Semi Condensed"', color: '#111111', height: 92 },
    sub: { font: '400 28px Inter', color: '#6e6e6e', height: 44 },
    name: { font: '600 56px "Barlow Semi Condensed"', color: '#111111', height: 68 },
    meta: { font: '400 28px Inter', color: '#6e6e6e', height: 44 },
    state: { font: '600 28px Inter', color: '#1f6f64', height: 44 },
    big: { font: '600 88px "Barlow Semi Condensed"', color: '#111111', height: 98 },
    pair: { font: '600 44px "Barlow Semi Condensed"', color: '#111111', height: 58 },
    'warn-title': { font: '600 30px Inter', color: '#8a2f2f', height: 52 },
    label: { font: '500 27px Inter', color: '#6e6e6e', height: 40 },
    value: { font: '500 48px "Barlow Semi Condensed"', color: '#111111', height: 58 },
    source: { font: '400 25px Inter', color: '#9a9a9a', height: 34, after: 16 },
    text: { font: '500 38px "Barlow Semi Condensed"', color: '#111111', height: 48, after: 6 },
    condition: { font: '500 38px "Barlow Semi Condensed"', color: '#111111', height: 48, after: 24 },
    visit: { font: '600 28px Inter', color: '#111111', height: 44 },
    'visit-text': { font: '400 28px Inter', color: '#3f3f3f', height: 40 },
    foot: { font: '400 27px Inter', color: '#6e6e6e', height: 40 }
};

function wrapText(ctx, text, maxWidth) {
    const words = String(text).split(/\s+/).filter(Boolean);
    const lines = [];
    let current = '';
    words.forEach((word) => {
        const next = current ? `${current} ${word}` : word;
        if (current && ctx.measureText(next).width > maxWidth) {
            lines.push(current);
            current = word;
        } else {
            current = next;
        }
    });
    if (current) lines.push(current);
    return lines.length ? lines : [''];
}

/** Draws the card (text only, no code) on a canvas, 1080 px wide. -> Promise<Blob> (PNG) */
export async function cardToPng(card, { now = new Date(), doc = document } = {}) {
    try {
        await Promise.all([
            doc.fonts.load('600 48px "Barlow Semi Condensed"'),
            doc.fonts.load('500 48px "Barlow Semi Condensed"'),
            doc.fonts.load('400 28px Inter'), doc.fonts.load('600 28px Inter')
        ]);
    } catch (error) { /* the fallback fonts still give a readable picture */ }

    const lines = cardTextLines(card);
    lines.push({ kind: 'rule', text: '' });
    lines.push({ kind: 'foot', text: `Disimpan ${formatMoment(now)}. Data dapat berubah setelah tanggal ini.` });

    const padLeft = 84;
    const padRight = 60;
    const textWidth = PNG_WIDTH - padLeft - padRight;
    const measure = doc.createElement('canvas').getContext('2d');
    const rows = [];
    let height = 72;
    lines.forEach((line) => {
        if (line.kind === 'rule') {
            rows.push({ rule: true, strong: line.strong, warn: line.warn, y: height + 18 });
            height += 44;
            return;
        }
        if (line.kind === 'gap') { height += 18; return; }
        const style = PNG_STYLE[line.kind];
        const color = line.old ? '#8a2f2f' : (line.empty ? '#6e6e6e' : (line.warn ? '#8a2f2f' : style.color));
        measure.font = style.font;
        wrapText(measure, line.text, textWidth).forEach((text) => {
            rows.push({ text, font: style.font, color, y: height });
            height += style.height;
        });
        height += style.after || 0;
    });
    height += 56;

    const canvas = doc.createElement('canvas');
    canvas.width = PNG_WIDTH;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, PNG_WIDTH, height);
    ctx.fillStyle = '#1f6f64';
    ctx.fillRect(0, 0, 18, height);
    ctx.textBaseline = 'top';
    rows.forEach((row) => {
        if (row.rule) {
            ctx.fillStyle = row.warn ? '#8a2f2f' : (row.strong ? '#111111' : '#e3e3e3');
            ctx.fillRect(padLeft, row.y, textWidth, row.warn || row.strong ? 3 : 2);
            return;
        }
        ctx.font = row.font;
        ctx.fillStyle = row.color;
        ctx.fillText(row.text, padLeft, row.y);
    });
    return new Promise((resolve, reject) => {
        canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Gambar tidak dapat dibuat.'))), 'image/png');
    });
}
