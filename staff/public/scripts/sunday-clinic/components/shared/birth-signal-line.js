/**
 * The line above every section of the newest visit: "Kehamilan masih tercatat berjalan. Sudah lahir?"
 * The server decides (GET /api/pregnancies/patient/:id/birth-signal); no signs, an older visit or an
 * error show nothing. Nothing here closes a pregnancy by itself: dokter/bidan fill in the birth form.
 */

const HOLDER_ID = 'birth-signal-line';
const ANSWER_TIMEOUT_MS = 10000;
const OPEN_ANAMNESA = 'Data kelahiran tersimpan. Buka Anamnesa, periksa G/P/A, lalu tekan Simpan.';

const visits = new Map();   // mrId -> { opts, data, running, again }
const painted = new WeakMap(); // holder -> the HTML it shows
// By pregnancy id, until the page is reloaded:
const settled = new Set();  // closed or "Masih hamil" from here: an older answer must not ask again
const blocked = new Set();  // an action is running, or its result is unknown: the buttons stay disabled

function esc(value) {
    return String(value === null || value === undefined ? '' : value)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function toast(type, message) {
    if (typeof window.showToast === 'function') window.showToast(type, message);
}

// Same rule as pregnancy-history-card.js: role helper or user not known yet -> let the server answer.
function canClose() {
    const user = window.currentStaffUser || null;
    if (typeof window.isPregnancyCloserUser !== 'function' || !user) return true;
    return !!window.isPregnancyCloserUser(user);
}

// 14px !important: the mobile style sheet sets every .alert to 11px !important.
function lineHtml(data) {
    if (!data || settled.has(data.pregnancy_id)) return '';
    const disabled = blocked.has(data.pregnancy_id) ? ' disabled' : '';
    const actions = canClose()
        ? `<button type="button" class="btn btn-sm btn-success mr-2 mt-2" data-birth-signal="fill"${disabled}>Isi data kelahiran</button>`
            + `<button type="button" class="btn btn-sm btn-outline-secondary mt-2" data-birth-signal="still"${disabled}>Masih hamil</button>`
        : '<div class="mt-1">Beri tahu dokter atau bidan.</div>';
    return `<div class="alert mb-3 py-2 px-3" style="color:#8a5300;background:#fff8e6;border:1px solid #e6c77a;font-size:14px !important;">
        <strong>Kehamilan masih tercatat berjalan. Sudah lahir?</strong>
        ${(data.signals || []).map(signal => `<div>${esc(signal.text)}</div>`).join('')}
        ${actions}
    </div>`;
}

function paint(visit) {
    const holder = document.getElementById(HOLDER_ID);
    if (!holder || !visit.opts.isCurrent()) return;
    const html = lineHtml(visit.data);
    if ((painted.get(holder) || '') === html) return;
    painted.set(holder, html);
    holder.innerHTML = html;
    const data = visit.data;
    const actions = { fill: fillBirth, still: stillPregnant };
    holder.querySelectorAll('[data-birth-signal]').forEach(button => {
        button.addEventListener('click', () => act(visit, data, actions[button.dataset.birthSignal]));
    });
}

async function ask({ patientId, mrId }, signal) {
    const url = `/api/pregnancies/patient/${encodeURIComponent(patientId)}/birth-signal?mr_id=${encodeURIComponent(mrId)}&_t=${Date.now()}`;
    const response = await fetch(url, {
        headers: { Authorization: `Bearer ${window.getAuthToken ? window.getAuthToken() : ''}` },
        signal
    });
    const result = await response.json();
    return response.ok && result.success ? result.data || null : null;
}

/** The signs, null when there are none or the request failed, undefined when no answer came in time. */
async function load(opts) {
    const controller = new AbortController();
    let timer;
    const timeout = new Promise(resolve => {
        timer = setTimeout(() => { resolve(undefined); controller.abort(); }, ANSWER_TIMEOUT_MS);
    });
    try {
        return await Promise.race([ask(opts, controller.signal).catch(() => null), timeout]);
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Shows the last answer for this visit at once and asks the server again. Never throws.
 * One request at a time per visit: calls during a request become one more request after it.
 * isCurrent(): is this visit still the open one? category: the visit category (obstetri has G/P/A).
 */
export async function refreshBirthSignalLine(opts) {
    if (!opts.patientId || !opts.mrId) return;
    const visit = visits.get(opts.mrId) || { data: null, running: null, again: false };
    visits.set(opts.mrId, visit);
    visit.opts = opts;
    paint(visit);
    if (visit.running) {
        visit.again = true;
        await visit.running;
        return;
    }
    visit.running = (async () => {
        do {
            visit.again = false;
            const answer = await load(visit.opts);
            if (answer !== undefined) visit.data = answer;
            paint(visit);
        } while (visit.again);
        visit.running = null;
    })();
    await visit.running;
}

/** Runs one button. action resolves with true when the question is answered. */
async function act(visit, data, action) {
    const id = data.pregnancy_id;
    if (blocked.has(id)) return;
    blocked.add(id);
    paint(visit);
    let unknownResult = false;
    try {
        if (!window.BirthForm) {
            try {
                await window.ensureStaffFeature('birthForm');
            } catch (_) {
                throw new Error('Formulir gagal dimuat. Muat ulang halaman.');
            }
        }
        const answered = await action(visit, data, error => { unknownResult = Boolean(error.unknownResult); });
        if (answered) settled.add(id);
    } catch (error) {
        toast('error', error.message);
    }
    // Unknown result: the save may have arrived, so it is not sent again before a reload.
    if (!unknownResult) blocked.delete(id);
    await refreshBirthSignalLine(visit.opts);
}

async function fillBirth(visit, data, failed) {
    const { patientId, patientName } = visit.opts;
    const birth = await window.BirthForm.open({
        patientName,
        hpht: data.hpht,
        prefill: data.prefill,
        // A refused save keeps the form open with the server message.
        onSave: async facts => {
            try {
                await window.BirthForm.submit(patientId, facts, { pregnancyId: data.pregnancy_id });
            } catch (error) {
                failed(error);
                throw error;
            }
        }
    });
    if (!birth) return false;
    await refreshHistory(visit.opts).catch(error => console.error('[BirthSignalLine] History not reloaded:', error));
    return true;
}

async function stillPregnant(visit, data, failed) {
    try {
        await window.BirthForm.stillPregnant(visit.opts.patientId, data.pregnancy_id);
    } catch (error) {
        failed(error);
        throw error;
    }
    return true;
}

/**
 * The anamnesa follows the new history, exactly as after a change made in the history card. When the
 * anamnesa of an obstetri visit is not on screen, its next opening does it (PregnancyHistoryCard.mountOpenedForm).
 */
async function refreshHistory({ patientId, mrId, category, isCurrent }) {
    const Card = window.PregnancyHistoryCard;
    const obstetri = category === 'obstetri';
    if (Card && isCurrent() && Card.isShowing(mrId)) {
        toast('success', 'Data kelahiran tersimpan.');
        const applied = await Card.afterHistoryChange().catch(() => false);
        if (applied || !obstetri) return;
    }
    if (obstetri) {
        (window.__pregnancyHistoryMissed = window.__pregnancyHistoryMissed || new Set()).add(mrId);
    }
    toast('success', obstetri ? OPEN_ANAMNESA : 'Data kelahiran tersimpan.');
    // The automatic diagnosis reads these totals.
    if (!Card || !isCurrent()) return;
    Card.clearTotals();
    const data = await Card.fetchData(patientId);
    if (isCurrent()) Card.publishTotals(patientId, data);
}
