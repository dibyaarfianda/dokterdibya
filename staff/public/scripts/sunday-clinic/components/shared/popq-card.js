/**
 * POP-Q card of Pemeriksaan Ginekologi (Klinik Privat, gyn_repro and gyn_special).
 * Nothing is prefilled: an untouched form must never read as "stadium 0".
 */
import '../../../popq/popq-logic.js';
import '../../../popq/popq-exam.js';
import '../../../popq/anatomy.js';
import '../../../popq/anatomy-style.js';

const { POINTS, ORDER, STAGE_TEXT, assess, warnings, fmt, fmtLen } = window.POPQ;
const LENGTHS = ['gh', 'pb', 'tvl'];
const LABELS = { uterus: 'status uterus' };
const byId = id => document.getElementById(id);

const STYLE = `
.popq-body{display:grid;grid-template-columns:minmax(280px,1fr) minmax(280px,1fr);gap:20px;margin-top:12px}
.popq-body[hidden]{display:none}
.popq-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:8px 0 14px}
.popq-grid label{margin:0;font-weight:400}
.popq-grid b{display:block}.popq-grid small{display:block;color:#5b6470;min-height:2.6em;line-height:1.3}
.popq-stage{font-size:1.5rem;font-weight:600;margin:0 0 4px}
.popq-figure svg{display:block;width:100%;height:auto;background:#f6f8f9;border:1px solid #d2d6dc}
@media(max-width:767px){.popq-body{grid-template-columns:1fr}}
${window.AnatomyStyle.css('.popq-figure')}`;

const escapeHtml = text => String(text || '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

const options = (key, value) => {
    const show = LENGTHS.includes(key) ? fmtLen : fmt;
    let html = '<option value="">Pilih</option>';
    for (let n = POINTS[key].max; n >= POINTS[key].min; n -= 0.5) html += `<option value="${n}"${n === value ? ' selected' : ''}>${show(n)}</option>`;
    return html;
};

export default {
    render(popq) {
        const saved = popq || {}, values = saved.values || {}, on = saved.enabled === true;
        const radio = (value, text) => `
            <div class="custom-control custom-radio custom-control-inline">
                <input type="radio" class="custom-control-input" name="popq-uterus" id="popq-uterus-${value}" value="${value}"${saved.uterus === value ? ' checked' : ''}>
                <label class="custom-control-label" for="popq-uterus-${value}">${text}</label>
            </div>`;
        return `
            <style>${STYLE}</style>
            <div class="sc-card mt-3" id="popq-card">
                <div class="custom-control custom-checkbox">
                    <input type="checkbox" class="custom-control-input" id="popq-enabled"${on ? ' checked' : ''}>
                    <label class="custom-control-label" for="popq-enabled"><strong>POP-Q</strong></label>
                </div>
                <div class="popq-body" id="popq-body"${on ? '' : ' hidden'}>
                    <div>
                        <div class="mb-2"><span class="mr-3">Uterus</span>${radio(true, 'Ada')}${radio(false, 'Tidak ada')}</div>
                        <div class="popq-grid">
                            ${ORDER.map(key => `
                                <label for="popq-${key}"><b>${key}</b><small>${POINTS[key].label}</small>
                                    <select class="form-control form-control-sm" id="popq-${key}" data-popq="${key}">${options(key, values[key])}</select>
                                </label>`).join('')}
                        </div>
                        <div class="form-group">
                            <label for="popq-note">Catatan POP-Q</label>
                            <textarea class="form-control" id="popq-note" rows="3" maxlength="500">${escapeHtml(saved.note)}</textarea>
                            <small class="text-muted">Ikut tercetak di laporan pasien.</small>
                        </div>
                        <div id="popq-result" aria-live="polite"></div>
                    </div>
                    <div class="popq-figure" id="popq-figure"></div>
                </div>
            </div>`;
    },

    afterRender() {
        const card = byId('popq-card');
        if (!card) return;
        card.addEventListener('change', event => {
            if (event.target.id === 'popq-enabled') card.dataset.used = 'true';
            this.draw();
        });
        this.draw();
    },

    /** undefined when POP-Q was never used, so older examinations are saved exactly as before. */
    collect(previous) {
        const card = byId('popq-card');
        if (!card) return previous;
        const enabled = byId('popq-enabled').checked;
        // Unticking after a save must be stored as "off": the save API never removes a key.
        if (!enabled && !previous && !card.dataset.used) return undefined;
        const uterus = document.querySelector('input[name="popq-uterus"]:checked');
        const values = {};
        ORDER.forEach(key => {
            const raw = byId(`popq-${key}`).value;
            values[key] = raw === '' || (key === 'D' && uterus?.value === 'false') ? null : Number(raw);
        });
        return { enabled, uterus: uterus ? uterus.value === 'true' : null, values, note: byId('popq-note').value.trim() };
    },

    draw() {
        const popq = this.collect({});
        byId('popq-body').hidden = !popq.enabled;
        byId('popq-D').disabled = popq.uterus === false;
        const { state, v, missing } = window.PopqExam.read(popq);
        const result = byId('popq-result'), figure = byId('popq-figure');
        if (state !== 'ready') {
            result.innerHTML = state === 'off' ? '' : `<p class="text-muted mb-0">Belum lengkap: ${missing.map(key => LABELS[key] || key).join(', ')}. Laporan dibuat setelah semua terisi.</p>`;
            figure.innerHTML = '';
            return;
        }
        const r = assess(v), notes = warnings(v);
        result.innerHTML = `
            <p class="popq-stage">Stadium ${r.stage}</p>
            <p class="mb-1">${window.PopqExam.summary(v, r)}</p>
            <p class="text-muted small mb-2">${STAGE_TEXT[r.stage]}</p>
            ${notes.length ? `<div class="alert alert-warning mb-2"><strong>Periksa kembali angkanya.</strong> ${notes.join(' ')}</div>` : ''}
            <p class="small mb-0">Laporan POP-Q dibuat saat resume medis dibuat. Bila angka atau catatan diubah sesudahnya, buat ulang resume medis.</p>`;
        figure.innerHTML = window.Anatomy.render(v, { points: true, measures: r.stage < 2, viewBox: '0 42 720 678', label: `Gambaran pemeriksaan, stadium ${r.stage}` });
    }
};
