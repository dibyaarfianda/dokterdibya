/**
 * Pregnancy tracker detail cards (Hasil USG, grafik berat janin, kontrol, linimasa,
 * riwayat kunjungan, BB & TD, yoga, tanda bahaya) for pregnancy-tracker.html.
 * Data: GET /api/patient/pregnancy-tracker/details. Styles: /styles/pregnancy-tracker-view.css (.pt-d-*).
 * No imports: the module is loaded by the page and by unit tests.
 */

// Cards 4 (timeline) and 9 (danger signs) stay hidden until dr. Dibya approves the texts.
export const APPROVED_STATIC_CONTENT = false;

export const YOGA_VIDEOS = {
    2: [{ id: 'k1dNL03Ic_8', start: 147 }],
    3: [{ id: 'cqdX0vKw4yw', start: 33 }, { id: 'k1dNL03Ic_8', start: 147 }]
};

export const TIMELINE = [
    { key: null, label: 'Lab awal kehamilan', window: 'trimester 1' },
    { key: 'first', label: 'USG trimester 1', window: 'sampai 13 minggu' },
    { key: 'screening', label: 'USG skrining kelainan kongenital', window: '21–26 minggu' },
    { key: null, label: 'Tes gula darah', window: '24–28 minggu' },
    { key: 'third', label: 'USG trimester 3', window: '32–36 minggu' }
];

export const DANGER_SIGNS = {
    1: [
        'perdarahan dari jalan lahir',
        'nyeri perut hebat atau nyeri di satu sisi perut bawah',
        'muntah terus-menerus sampai tidak bisa makan dan minum',
        'demam tinggi'
    ],
    2: [
        'perdarahan dari jalan lahir',
        'keluar air ketuban',
        'perut kencang teratur sebelum waktunya',
        'demam tinggi',
        'sakit kepala hebat dengan pandangan kabur atau bengkak di wajah dan tangan'
    ],
    3: [
        'perdarahan dari jalan lahir',
        'keluar air ketuban',
        'gerakan bayi berkurang atau tidak terasa',
        'sakit kepala hebat, pandangan kabur, bengkak di wajah dan tangan, atau kejang',
        'kontraksi teratur sebelum 37 minggu',
        'demam tinggi'
    ]
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const DETAILS_URL = '/api/patient/pregnancy-tracker/details';
const PRE_WEIGHT_URL = '/api/patient/pregnancy-tracker/pre-weight';
const DASH = '—';

function esc(value) {
    return String(value === null || value === undefined ? '' : value)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function filled(value) {
    return value !== null && value !== undefined && String(value).trim() !== '';
}

function show(value) {
    return filled(value) ? esc(value) : DASH;
}

// 'YYYY-MM-DD' -> '12 Des 2026' from the parts (never new Date('YYYY-MM-DD')).
function formatDate(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
    if (!match) return DASH;
    const month = MONTHS[Number(match[2]) - 1];
    return month ? `${Number(match[3])} ${month} ${match[1]}` : DASH;
}

function formatKg(value) {
    const rounded = Math.round(Number(value) * 10) / 10;
    return String(rounded).replace('.', ',');
}

function attrs(linkAttrs, href) {
    return typeof linkAttrs === 'function' ? linkAttrs(href) : ` data-href="${esc(href)}"`;
}

function panel(kicker, body, extraClass) {
    return `<section class="pt-panel pt-d-card${extraClass ? ' ' + extraClass : ''}">`
        + `<div class="panel-kicker">${esc(kicker)}</div>${body}</section>`;
}

/** Both cards present: each takes one column; a card without its partner keeps the full width. */
function pair(a, b) {
    if (!a || !b) return [a, b];
    return [a, b].map(html => html.replace('pt-d-card', 'pt-d-card pt-d-half'));
}

function tile(label, value) {
    return `<div class="pt-d-tile"><div class="pt-d-tile-label">${esc(label)}</div>`
        + `<div class="pt-d-tile-value">${value}</div></div>`;
}

function linkButton(linkAttrs, href, text) {
    return `<a class="pt-d-btn" href="${esc(href)}"${attrs(linkAttrs, href)}>${esc(text)}</a>`;
}

function withUnit(value, unit) {
    return /^\s*\d+(?:[.,]\d+)?\s*$/.test(String(value === null || value === undefined ? '' : value))
        ? show(`${String(value).trim()} ${unit}`) : show(value);
}

function usgCard(details) {
    const usg = details.latest_usg;
    if (!usg) return '';
    const key = usg.trimester_key;
    const early = key === 'first';
    let tiles;
    if (early) {
        tiles = tile('Detak jantung', withUnit(usg.heart_rate, 'x/menit'))
            + tile('Jumlah janin', show(usg.count))
            + tile('CRL', withUnit(usg.crl, 'cm'));
    } else {
        const tbj = Number.isFinite(Number(usg.efw_g)) && usg.efw_g !== null && usg.efw_g !== ''
            ? `${esc(usg.efw_g)} g` : show(usg.efw_text);
        tiles = tile('TBJ', tbj)
            + tile('Detak jantung', show(usg.heart_rate))
            + tile('Posisi bayi', show(usg.presentation))
            + tile('Air ketuban', filled(usg.afi) ? `${esc(usg.afi)} cm` : DASH);
    }
    return panel('Hasil USG Terakhir',
        `<div class="pt-d-date">${esc(formatDate(usg.date))}</div><div class="pt-d-tiles">${tiles}</div>`);
}

function chartCard(details) {
    const kicker = 'Grafik Berat Janin';
    if (Number(details.trimester) === 1) {
        return panel(kicker, '<p class="pt-d-muted">Grafik berat janin mulai tampil di trimester 2</p>');
    }
    const points = (details.growth || []).filter(p => Number.isFinite(Number(p.ga_days)) && Number.isFinite(Number(p.efw_g)));
    if (!points.length) return panel(kicker, '<p class="pt-d-muted">Belum ada data berat janin</p>');
    const W = 300, H = 150, left = 34, right = 10, top = 10, bottom = 24;
    const x = ga => left + (Math.min(280, Math.max(84, Number(ga))) - 84) / (280 - 84) * (W - left - right);
    const y = g => top + (1 - Math.min(4000, Math.max(0, Number(g))) / 4000) * (H - top - bottom);
    const coords = points.map(p => `${x(p.ga_days).toFixed(1)},${y(p.efw_g).toFixed(1)}`);
    const last = points[points.length - 1];
    const label = `Grafik berat janin: ${points.length} pengukuran, terakhir ${last.efw_g} gram pada ${formatDate(last.date)}`;
    const grid = [0, 2000, 4000].map(g => `<line class="pt-d-grid" x1="${left}" x2="${W - right}" y1="${y(g).toFixed(1)}" y2="${y(g).toFixed(1)}"/>`
        + `<text class="pt-d-axis" x="${left - 4}" y="${(y(g) + 3).toFixed(1)}" text-anchor="end">${g}</text>`).join('');
    const ticks = [84, 140, 196, 252].map(ga => `<text class="pt-d-axis" x="${x(ga).toFixed(1)}" y="${H - 8}" text-anchor="middle">${Math.round(ga / 7)} mgg</text>`).join('');
    const dots = coords.map(c => { const [cx, cy] = c.split(','); return `<circle class="pt-d-dot" cx="${cx}" cy="${cy}" r="3"/>`; }).join('');
    const svg = `<svg class="pt-d-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}">${grid}${ticks}`
        + `<polyline class="pt-d-line" fill="none" points="${coords.join(' ')}"/>${dots}</svg>`;
    return panel(kicker, svg + `<p class="pt-d-muted">Terakhir ${esc(last.efw_g)} g, ${esc(formatDate(last.date))}</p>`);
}

function bookingCard(details, linkAttrs) {
    const kicker = 'Kontrol Berikutnya';
    const booking = details.next_booking;
    if (!booking) {
        return panel(kicker, '<p class="pt-d-main">Belum ada jadwal kontrol</p>'
            + linkButton(linkAttrs, '/booking-appointment.html', 'Booking'));
    }
    const where = [booking.time_label, booking.location_label].filter(filled).map(esc).join(' · ');
    return panel(kicker, `<p class="pt-d-main">${esc(formatDate(booking.date))}</p>`
        + (where ? `<p class="pt-d-muted">${where}</p>` : '')
        + linkButton(linkAttrs, '/riwayat-kunjungan.html', 'Lihat'));
}

function timelineCard(details) {
    const done = details.usg_done || {};
    const rows = TIMELINE.map(item => {
        const ticked = item.key && done[item.key];
        const icon = ticked ? '<i class="fa-solid fa-circle-check pt-d-ok" aria-hidden="true"></i>'
            : '<i class="fa-regular fa-circle pt-d-todo" aria-hidden="true"></i>';
        return `<li class="pt-d-row">${icon}<span class="pt-d-row-main">${esc(item.label)}</span>`
            + `<span class="pt-d-row-side">${esc(item.window)}${ticked ? ' · Sudah' : ''}</span></li>`;
    }).join('');
    return panel('Linimasa Pemeriksaan', `<ul class="pt-d-list">${rows}</ul>`);
}

function visitsCard(details, linkAttrs) {
    const visits = (details.visits || []).slice(0, 6);
    if (!visits.length) return '';
    const rows = visits.map(v => {
        const side = [v.ga_label, Number.isFinite(Number(v.efw_g)) && v.efw_g !== null ? `${v.efw_g} g` : null].filter(filled).map(esc).join(' · ');
        return `<li class="pt-d-row"><span class="pt-d-row-main">${esc(formatDate(v.date))}</span>`
            + `<span class="pt-d-row-side">${esc(v.mr_id)}${side ? ' · ' + side : ''}</span></li>`;
    }).join('');
    return panel('Riwayat Kunjungan', `<ul class="pt-d-list">${rows}</ul>`
        + linkButton(linkAttrs, '/riwayat-kunjungan.html', 'Semua kunjungan'));
}

function sparkline(values) {
    const nums = values.filter(v => Number.isFinite(v));
    if (nums.length < 2) return '';
    const W = 60, H = 18, min = Math.min(...nums), max = Math.max(...nums), span = max - min || 1;
    const pts = nums.map((v, i) => `${(2 + i / (nums.length - 1) * (W - 4)).toFixed(1)},${(H - 2 - (v - min) / span * (H - 4)).toFixed(1)}`).join(' ');
    return `<svg class="pt-d-spark" viewBox="0 0 ${W} ${H}" aria-hidden="true"><polyline class="pt-d-line" fill="none" points="${pts}"/></svg>`;
}

function weightCard(details) {
    const vitals = details.vitals || [];
    const withWeight = vitals.filter(v => Number.isFinite(Number(v.weight_kg)) && v.weight_kg !== null);
    const latestBp = vitals.find(v => filled(v.bp));
    const pre = Number.isFinite(Number(details.pre_pregnancy_weight_kg)) && details.pre_pregnancy_weight_kg !== null
        ? Number(details.pre_pregnancy_weight_kg) : null;
    const oldestFirst = vitals.slice().reverse();
    const weightSpark = sparkline(oldestFirst.map(v => (v.weight_kg === null || v.weight_kg === undefined ? NaN : Number(v.weight_kg))));
    const sysSpark = sparkline(oldestFirst.map(v => { const m = /^(\d{2,3})\//.exec(String(v.bp || '')); return m ? Number(m[1]) : NaN; }));
    let body = '<div class="pt-d-tiles">'
        + tile('Berat badan', (withWeight.length ? `${esc(formatKg(withWeight[0].weight_kg))} kg` : (pre !== null ? `${esc(formatKg(pre))} kg` : DASH)) + weightSpark)
        + tile('Tekanan darah', (latestBp ? esc(latestBp.bp) : DASH) + sysSpark) + '</div>';
    if (withWeight.length) {
        let base = null;
        let since = '';
        if (pre !== null) { base = pre; since = 'sejak sebelum hamil'; }
        else if (withWeight.length > 1) { base = Number(withWeight[withWeight.length - 1].weight_kg); since = 'sejak kunjungan pertama kehamilan ini'; }
        if (base !== null) {
            const diff = Math.round((Number(withWeight[0].weight_kg) - base) * 10) / 10;
            body += `<p class="pt-d-muted">${diff > 0 ? '+' : ''}${esc(formatKg(diff))} kg ${since}</p>`;
        }
    }
    if (pre === null) {
        body += '<form class="pt-d-form" data-pt-preweight novalidate>'
            + '<label class="pt-d-label" for="pt-d-preweight">Isi berat sebelum hamil</label>'
            + '<div class="pt-d-form-row"><input id="pt-d-preweight" name="weight_kg" class="pt-d-input" type="text" inputmode="decimal" placeholder="kg">'
            + '<button type="submit" class="pt-d-btn">Simpan</button></div>'
            + '<p class="pt-d-error" data-pt-preweight-error role="alert" hidden></p></form>';
    } else {
        body += `<p class="pt-d-muted">Berat sebelum hamil ${esc(formatKg(pre))} kg · <a href="#" class="pt-d-link" data-pt-preweight-edit>Ubah</a></p>`
            + '<form class="pt-d-form" data-pt-preweight hidden novalidate>'
            + '<label class="pt-d-label" for="pt-d-preweight">Isi berat sebelum hamil</label>'
            + `<div class="pt-d-form-row"><input id="pt-d-preweight" name="weight_kg" class="pt-d-input" type="text" inputmode="decimal" value="${esc(pre)}">`
            + '<button type="submit" class="pt-d-btn">Simpan</button></div>'
            + '<p class="pt-d-error" data-pt-preweight-error role="alert" hidden></p></form>';
    }
    return panel('Berat Badan & Tekanan Darah', body);
}

function yogaCard(details) {
    const videos = YOGA_VIDEOS[Number(details.trimester)];
    if (!videos || !videos.length) return '';
    const items = videos.map((v, i) => {
        const url = `https://www.youtube.com/watch?v=${v.id}&t=${v.start}s`;
        return `<a class="pt-d-yoga" href="${esc(url)}" target="_blank" rel="noopener" aria-label="Buka video yoga ${i + 1} di YouTube">`
            + `<img src="https://img.youtube.com/vi/${esc(v.id)}/hqdefault.jpg" alt="" loading="lazy">`
            + '<span class="pt-d-yoga-play"><i class="fa-solid fa-play" aria-hidden="true"></i></span></a>';
    }).join('');
    return panel('Yoga untuk Ibu Hamil', `<div class="pt-d-yoga-row">${items}</div>`);
}

function dangerCard(details) {
    const signs = DANGER_SIGNS[Number(details.trimester)];
    if (!signs) return '';
    return panel('Tanda bahaya', '<p class="pt-d-main">Segera ke dokter atau rumah sakit bila:</p>'
        + `<ul class="pt-d-bullets">${signs.map(s => `<li>${esc(s)}</li>`).join('')}</ul>`, 'pt-d-danger');
}

export function renderDetailCards(details, options = {}) {
    if (!details) return '';
    const { linkAttrs } = options;
    // Two columns: small cards side by side in pairs; chart, timeline, yoga and danger span the width.
    const cards = [
        ...pair(bookingCard(details, linkAttrs), visitsCard(details, linkAttrs)),
        ...pair(weightCard(details), usgCard(details)),
        chartCard(details)
    ];
    if (APPROVED_STATIC_CONTENT) cards.push(timelineCard(details));
    cards.push(yogaCard(details));
    if (APPROVED_STATIC_CONTENT) cards.push(dangerCard(details));
    return `<div class="pt-d-wrap">${cards.filter(Boolean).join('')}</div>`;
}

export async function loadTrackerDetails({ token } = {}) {
    try {
        const response = await fetch(`${DETAILS_URL}?_t=${Date.now()}`, {
            headers: { Authorization: 'Bearer ' + token, 'Cache-Control': 'no-cache' }
        });
        if (!response.ok) return null;
        const body = await response.json();
        return body && body.success && body.data ? body.data : null;
    } catch (error) {
        return null;
    }
}

export async function savePreWeight({ token, weightKg } = {}) {
    try {
        const response = await fetch(PRE_WEIGHT_URL, {
            method: 'PUT',
            headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' },
            body: JSON.stringify({ weight_kg: weightKg })
        });
        const body = await response.json().catch(() => ({}));
        if (response.ok && body && body.success) {
            return { ok: true, value: body.data ? body.data.pre_pregnancy_weight_kg : null };
        }
        return { ok: false, message: (body && body.message) || 'Berat badan belum tersimpan. Coba lagi.' };
    } catch (error) {
        return { ok: false, message: 'Berat badan belum tersimpan. Coba lagi.' };
    }
}

export function bindPreWeightForm(root, { token, onSaved } = {}) {
    if (!root || !root.querySelector) return;
    const edit = root.querySelector('[data-pt-preweight-edit]');
    const form = root.querySelector('[data-pt-preweight]');
    if (!form) return;
    if (edit) {
        edit.addEventListener('click', event => {
            event.preventDefault();
            form.hidden = false;
        });
    }
    form.addEventListener('submit', async event => {
        event.preventDefault();
        const input = form.querySelector('input[name="weight_kg"]');
        const error = form.querySelector('[data-pt-preweight-error]');
        const button = form.querySelector('button[type="submit"]');
        const showError = text => { if (error) { error.textContent = text; error.hidden = !text; } };
        showError('');
        if (button) button.disabled = true;
        const result = await savePreWeight({ token, weightKg: input ? input.value : '' });
        if (button) button.disabled = false;
        if (result.ok) {
            if (typeof onSaved === 'function') onSaved(result.value);
        } else {
            showError(result.message);
        }
    });
}

/** Load and render the detail cards into `el` (Beranda); re-renders itself after the pre-weight is saved. */
export async function mountTrackerDetails(el, { token, linkAttrs, toast } = {}) {
    if (!el) return;
    const details = await loadTrackerDetails({ token });
    if (!details) { el.innerHTML = ''; return; }
    el.innerHTML = renderDetailCards(details, { linkAttrs });
    bindPreWeightForm(el, {
        token,
        onSaved: () => {
            if (typeof toast === 'function') toast('Berat sebelum hamil tersimpan', 'success');
            mountTrackerDetails(el, { token, linkAttrs, toast });
        }
    });
}
