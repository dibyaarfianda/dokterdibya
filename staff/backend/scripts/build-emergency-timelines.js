'use strict';

/**
 * Kartu Darurat, chronology: makes the AI summaries of existing patients before the card shows them.
 *
 *   node scripts/build-emergency-timelines.js                          counts only, nothing is sent or stored
 *   node scripts/build-emergency-timelines.js --send --review 20       20 patients + a side-by-side report for the doctor
 *   node scripts/build-emergency-timelines.js --send --again <file.kunci.txt>   the same patients as an earlier report, in the same order
 *   node scripts/build-emergency-timelines.js --send --all             every patient whose summary is missing or outdated
 *
 * --send passes record text (identity taken out) to Anthropic: the privacy
 * policy that says so must be live first. Summaries are stored; patients see them only when EMERGENCY_TIMELINE_LIVE
 * is on. The report holds medical data: --out must be outside the web folders and git, it is written with mode 600.
 */

const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const { createEmergencyCard } = require('../services/EmergencyCard');
const { createEmergencyTimeline } = require('../services/EmergencyTimeline');
const { sweep } = require('../services/EmergencyTimelineSweep');

const REPORT_DIR = '/var/lib/dokterdibya/kronologi-kartu-darurat';

function parseArgs(argv) {
    const args = { send: argv.includes('--send'), all: argv.includes('--all'), review: 0, again: null, out: null };
    const after = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : null);
    if (argv.includes('--review')) {
        args.review = Number(after('--review'));
        if (!Number.isInteger(args.review) || args.review < 1 || args.review > 100) throw new Error('--review needs a number from 1 to 100');
    }
    if (argv.includes('--again')) {
        args.again = after('--again');
        if (!args.again || args.again.startsWith('--')) throw new Error('--again needs the .kunci.txt file of an earlier report');
    }
    args.out = after('--out');
    if (args.send && [args.all, args.review, args.again].filter(Boolean).length !== 1) throw new Error('--send needs exactly one of --review N, --again FILE and --all');
    return args;
}

/** The patients of an earlier report. A line that is not understood stops everything: nobody else may be sent. */
function idsFromKey(file) {
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim());
    const ids = lines.map((line) => (/^Pasien \d+: (\S+)$/.exec(line.trim()) || [])[1]);
    if (!ids.length || ids.some((id) => !id)) throw new Error('--again: not a key file of a report');
    return ids;
}

/** Half with the longest history (hardest to summarize), half the most recent patients. */
function pickForReview(rows, count) {
    const longest = rows.slice().sort((a, b) => Number(b.visits) - Number(a.visits)).slice(0, Math.ceil(count / 2));
    const chosen = new Set(longest.map((row) => row.patient_id));
    for (const row of rows) {
        if (chosen.size >= count) break;
        chosen.add(row.patient_id);
    }
    return [...chosen];
}

const esc = (value) => String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function reportHtml(items) {
    const sections = items.map(({ input, timeline }, index) => {
        const visits = (timeline ? timeline.visits : []).map((v) =>
            `<p><b>${esc([v.date, v.ga, v.bp].filter(Boolean).join(', '))}</b><br>${esc(v.diagnosis)}<br>${esc(v.text)}</p>`).join('');
        const condition = timeline && timeline.condition ? esc(timeline.condition.text) : '<i>Tidak ada: AI gagal atau tidak memilih apa pun.</i>';
        return `<section><h2>Pasien ${index + 1}</h2><div class="two"><div><h3>Catatan yang dikirim ke AI</h3><pre>${esc(input)}</pre></div>`
            + `<div><h3>Yang tampil di kartu</h3><p class="now">${condition}</p>${visits}</div></div></section>`;
    }).join('\n');
    return `<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>Tinjauan kronologi kartu darurat</title><style>
body{font:15px/1.5 sans-serif;margin:24px;color:#111}section{border-top:2px solid #1f6f64;margin-top:28px}.two{display:grid;grid-template-columns:1fr 1fr;gap:28px}
pre{white-space:pre-wrap;font:14px/1.5 sans-serif;background:#f5f5f3;padding:12px}.now{border-left:3px solid #1f6f64;padding-left:12px;font-weight:600}</style></head><body>
<h1>Tinjauan kronologi kartu darurat</h1><p>Berisi data medis. Jangan dibagikan.</p>${sections}</body></html>`;
}

function reportPath(out) {
    const target = path.resolve(out || path.join(REPORT_DIR, `tinjauan-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}.html`));
    if (target.startsWith('/var/www/') || target.startsWith(path.resolve(__dirname, '..', '..', '..') + path.sep)) {
        throw new Error('--out must be outside /var/www and outside the repository');
    }
    return target;
}

/** `ai` and `print` are replaced by scripts/verify-emergency-card-isolated.js. */
async function build({ db, args, baseEnv = process.env, ai, print = console.log }) {
    const target = args.review || args.again ? reportPath(args.out) : null;
    const [rows] = await db.query(
        `SELECT patient_id, COUNT(*) AS visits FROM sunday_clinic_records
          WHERE status IN ('finalized','amended') AND COALESCE(visit_location, 'klinik_private') = 'klinik_private'
          GROUP BY patient_id ORDER BY MAX(created_at) DESC`);
    print(`Patients: ${rows.length}, visits: ${rows.reduce((sum, row) => sum + Number(row.visits), 0)}`);
    if (!args.send) {
        print('Counts only. Nothing was sent or stored.');
        return;
    }
    // The gates are opened inside this process only, so summaries can exist before anyone sees them.
    const env = { ...baseEnv, EMERGENCY_CARD_LIVE: 'true', EMERGENCY_CARD_PATIENTS: '', EMERGENCY_TIMELINE_LIVE: 'true',
        EMERGENCY_TIMELINE_PATIENTS: '', EMERGENCY_TIMELINE_AI_LIVE: 'true' };
    const timeline = createEmergencyTimeline({ db, env, ai });
    const inputs = new Map();
    const cards = createEmergencyCard({ db, env, timeline: {
        ...timeline,
        view: (patientId, facts, today) => {
            inputs.set(patientId, timeline.prepare(facts).input);
            return timeline.view(patientId, facts, today);
        }
    } });
    const refused = String(baseEnv.EMERGENCY_TIMELINE_AI_OPT_OUT || '').split(',').map((id) => id.trim());
    const willing = rows.filter((row) => !refused.includes(String(row.patient_id)));
    const everyone = willing.map((row) => row.patient_id);
    const patientIds = args.again ? idsFromKey(args.again).filter((id) => everyone.map(String).includes(id))
        : args.review ? pickForReview(willing, args.review) : everyone;
    let done = 0;
    const totals = await sweep({ db, cards, patientIds, onDone: () => { done += 1; if (done % 25 === 0) print(`${done}/${patientIds.length}`); } });
    print(JSON.stringify(totals));
    if (!target) return;
    const items = [];
    for (const id of patientIds) {
        const card = await cards.getCard(id);
        if (card && inputs.has(id)) items.push({ id, input: inputs.get(id), timeline: card.timeline || null });
    }
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    fs.writeFileSync(target, reportHtml(items), { mode: 0o600, flag: 'wx' });
    fs.writeFileSync(`${target}.kunci.txt`, items.map((item, i) => `Pasien ${i + 1}: ${item.id}`).join('\n') + '\n', { mode: 0o600, flag: 'wx' });
    print(`Report: ${target}`);
}

if (require.main === module) {
    Promise.resolve().then(() => build({ args: parseArgs(process.argv.slice(2)), db: require('../db') })).then(() => process.exit(0), (error) => { console.error('FAIL ' + error.message); process.exit(1); });
}

module.exports = { build, parseArgs, idsFromKey, pickForReview, reportHtml, reportPath };
