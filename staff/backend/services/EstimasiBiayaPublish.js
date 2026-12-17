'use strict';
// Copies the saved staff draft to the patient portal. Shared by the staff page and the CLI script.
const db = require('../db');
const { DRAFT_KEY, PUBLISHED_KEY, normalizeDraft, buildPreview } = require('./EstimasiBiayaDraft');
const { catalogFor } = require('./EstimasiBiayaCatalog');

const CONFLICT_MESSAGE = 'Draft sudah diubah di tempat lain. Muat ulang halaman, periksa lagi, lalu terbitkan.';

class PublishError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}
async function readSetting(key) {
    const [rows] = await db.query('SELECT setting_value FROM settings WHERE setting_key = ? LIMIT 1', [key]);
    return rows.length ? rows[0].setting_value : null;
}
// The estimate itself, without the time it was saved.
const contentOf = draft => JSON.stringify({ ...normalizeDraft(draft), updated_at: null });

async function publicationStatus(draft) {
    try {
        const raw = await readSetting(PUBLISHED_KEY);
        const published = raw && JSON.parse(raw);
        if (published?.version === 2 && published.trimesters) {
            return { published_at: published.published_at || null, up_to_date: contentOf(published) === contentOf(draft) };
        }
    } catch (_) { /* The patient route reports a damaged row; the draft stays editable. */ }
    return { published_at: null, up_to_date: false };
}
// Goes by `issues`: the calculator clears `ready` on every trimester until visits are filled in.
function trimesterProblems(preview, draft, catalog) {
    const named = (key, issue) => issue.replace(/^Obat (\d+):/, (text, number) => {
        const row = draft.trimesters[key].medications[number - 1];
        const master = catalog.medications.find(item => Number(item.id) === row?.obat_id);
        const name = master?.name || row?.name;
        return name ? 'Obat ' + number + ' (' + name + (master?.unit ? ', satuan master: ' + master.unit : '') + '):' : text;
    });
    return ['t1', 't2', 't3'].map((key, index) => !preview.trimesters[key].issues.length ? null
        : 'Trimester ' + (index + 1) + ': ' + preview.trimesters[key].issues.map(issue => named(key, issue)).join(' ')).filter(Boolean);
}
function incompleteMessage(preview, draft, catalog) {
    return 'Belum bisa diterbitkan. ' + (trimesterProblems(preview, draft, catalog).join(' ') || 'Harga biaya admin atau buku kontrol belum tersedia.');
}
// Whether the version patients see still matches the master lists. Patients get no total while it does not.
async function publishedHealth() {
    const raw = await readSetting(PUBLISHED_KEY);
    if (!raw) return { published_at: null, complete: true, problems: [] };
    let published = null;
    try { published = JSON.parse(raw); } catch (_) { /* reported below */ }
    if (!published || published.version !== 2 || !published.trimesters) {
        return { published_at: null, complete: false, problems: ['Data estimasi yang terbit tidak dapat dibaca. Terbitkan ulang.'] };
    }
    const draft = normalizeDraft(published);
    const catalog = await catalogFor(draft);
    const preview = buildPreview(draft, catalog);
    const fees = preview.mandatory_costs;
    const problems = trimesterProblems(preview, draft, catalog).concat([fees.admin, fees.books.obstetri, fees.books.ginekologi]
        .filter(fee => !fee.ready).map(fee => 'Tarif "' + fee.label + '" tidak aktif atau belum ada harganya.'));
    return { published_at: published.published_at || null, complete: preview.configuration_ready, problems };
}
// expectedUpdatedAt: the saved version the staff member has on screen. The CLI leaves it undefined.
async function publishDraft({ expectedUpdatedAt } = {}) {
    const raw = await readSetting(DRAFT_KEY);
    if (!raw) throw new PublishError(400, 'Belum ada draft tersimpan.');
    const draft = normalizeDraft(JSON.parse(raw));
    if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== draft.updated_at) throw new PublishError(409, CONFLICT_MESSAGE);
    const catalog = await catalogFor(draft);
    const preview = buildPreview(draft, catalog);
    if (!preview.configuration_ready) throw new PublishError(400, incompleteMessage(preview, draft, catalog));
    const published = { ...draft, published_at: new Date().toISOString() };
    // Publish only the exact version just validated, without writing to the draft.
    const [result] = await db.query('INSERT INTO settings (setting_key, setting_value, description) SELECT ?, ?, ? FROM settings WHERE setting_key = ? AND setting_value = ? ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)',
        [PUBLISHED_KEY, JSON.stringify(published), 'Approved patient cost estimate snapshot', DRAFT_KEY, raw]);
    if (!result.affectedRows) throw new PublishError(409, CONFLICT_MESSAGE);
    return { draft, publication: { published_at: published.published_at, up_to_date: true } };
}
module.exports = { PublishError, publicationStatus, publishDraft, publishedHealth };
