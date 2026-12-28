'use strict';

/**
 * Kartu Darurat, chronology: decides who sees it, keeps the checked AI summary, and makes a new one when
 * the facts changed. A stored summary is used only while the hash of the facts is the same, so an edited
 * record or an ended pregnancy never shows an old text.
 *
 * Gates: EMERGENCY_TIMELINE_LIVE === 'true' (pilot list EMERGENCY_TIMELINE_PATIENTS, empty = everyone);
 * the AI also needs EMERGENCY_TIMELINE_AI_LIVE === 'true'. A patient who refuses the AI (privacy policy) is listed in
 * EMERGENCY_TIMELINE_AI_OPT_OUT: nothing of hers is sent and no stored AI text is shown. Logs reasons and counts only, never record text.
 */

const rules = require('./EmergencyTimelineRules');
const { createEmergencyTimelineAi } = require('./EmergencyTimelineAi');

const MAX_ATTEMPTS = 3;
const RETRY_AFTER_MS = 30 * 60 * 1000;

function parse(value) {
    if (value && typeof value === 'object') return value;
    try { return JSON.parse(value); } catch (_) { return null; }
}

function createEmergencyTimeline({ db, env = process.env, now = () => new Date(), ai, logger } = {}) {
    const aiService = ai || createEmergencyTimelineAi({ env });
    const log = () => logger || require('../utils/logger');

    const idList = (value) => String(value || '').split(',').map((id) => id.trim()).filter(Boolean);

    function aiAllowedFor(patientId) {
        return aiService.isEnabled() && !idList(env.EMERGENCY_TIMELINE_AI_OPT_OUT).includes(String(patientId));
    }

    function isOpenFor(patientId) {
        if (env.EMERGENCY_TIMELINE_LIVE !== 'true') return false;
        const pilot = idList(env.EMERGENCY_TIMELINE_PATIENTS);
        return !pilot.length || pilot.includes(String(patientId));
    }

    /** facts: { visits, pregnancies, ongoing, names } -> { rows, context, input, hash } */
    function prepare(facts) {
        const rows = rules.buildVisits(facts);
        const context = rules.buildContext({ ...facts, rows });
        const input = rules.aiInput(rows, context, facts.names);
        return { rows, context, input, hash: rules.factsHash(input, aiService.model()) };
    }

    async function stored(patientId, hash) {
        const [rows] = await db.query(
            "SELECT summary FROM emergency_card_timelines WHERE patient_id = ? AND facts_hash = ? AND state = 'ready' LIMIT 1", [patientId, hash]);
        return rows && rows[0] ? parse(rows[0].summary) : null;
    }

    /** One worker takes the job, in any process. False: done already, running, or tried too often. */
    async function claim(patientId, hash) {
        const at = now();
        const retryBefore = new Date(at.getTime() - RETRY_AFTER_MS);
        await db.query(
            "INSERT IGNORE INTO emergency_card_timelines (patient_id, facts_hash, state, attempts, claimed_at) VALUES (?, '', 'failed', 0, ?)", [patientId, at]);
        // `attempts` first: MySQL assigns from left to right and it needs the old hash.
        const [result] = await db.query(
            `UPDATE emergency_card_timelines
                SET attempts = IF(facts_hash = ?, attempts + 1, 1), facts_hash = ?, state = 'pending', summary = NULL, rejected = 0, claimed_at = ?
              WHERE patient_id = ? AND (facts_hash <> ? OR (state <> 'ready' AND attempts < ? AND claimed_at < ?))`,
            [hash, hash, at, patientId, hash, MAX_ATTEMPTS, retryBefore]);
        return Boolean(result && result.affectedRows === 1);
    }

    async function finish(patientId, hash, state, summary, rejected) {
        await db.query(
            "UPDATE emergency_card_timelines SET state = ?, summary = ?, rejected = ?, model = ? WHERE patient_id = ? AND facts_hash = ? AND state = 'pending'",
            [state, summary ? JSON.stringify(summary) : null, rejected, aiService.model(), patientId, hash]);
    }

    /** Asks at most twice: the second answer only fills the parts the first one got wrong. */
    async function write(prepared) {
        const { rows, context, input } = prepared;
        const summary = { visits: {}, condition: null };
        let rejected = [];
        for (let turn = 0; turn < 2; turn += 1) {
            let output;
            try {
                output = await aiService.summarize(input);
            } catch (error) {
                if (turn === 0) throw error;
                break;
            }
            const checked = rules.checkOutput(output, rows, context);
            Object.entries(checked.visits).forEach(([id, text]) => { if (!summary.visits[id]) summary.visits[id] = text; });
            if (!summary.condition) summary.condition = checked.condition;
            rejected = checked.rejected.filter((r) => (r.part === 'kondisi' ? !summary.condition : !summary.visits[r.part]));
            if (!rejected.length) break;
        }
        return { summary, rejected };
    }

    /** Makes and stores the summary of these facts if nobody did. -> 'off' | 'empty' | 'taken' | 'ready' | 'failed'. Never throws. */
    async function refresh(patientId, facts) {
        try {
            if (!isOpenFor(patientId) || !aiAllowedFor(patientId)) return 'off';
            const prepared = prepare(facts);
            if (!prepared.rows.length) return 'empty';
            if (!(await claim(patientId, prepared.hash))) return 'taken';
            try {
                const { summary, rejected } = await write(prepared);
                await finish(patientId, prepared.hash, 'ready', summary, rejected.length);
                if (rejected.length) log().info('[EmergencyTimeline] parts refused', { visits: prepared.rows.length, reasons: rejected.map((r) => r.reason) });
                return 'ready';
            } catch (error) {
                await finish(patientId, prepared.hash, 'failed', null, 0);
                throw error;
            }
        } catch (error) {
            log().warn('[EmergencyTimeline] summary not made', { message: error.message });
            return 'failed';
        }
    }

    /** What the card prints. A missing or outdated summary is made in the background; the reader does not wait. */
    async function view(patientId, facts, today) {
        const prepared = prepare(facts);
        if (!prepared.rows.length) return null;
        if (!aiAllowedFor(patientId)) return rules.timelineView(prepared.rows, null, today);
        let summary = null;
        try {
            summary = await stored(patientId, prepared.hash);
        } catch (error) {
            log().warn('[EmergencyTimeline] stored summary not readable', { message: error.message });
        }
        if (!summary) refresh(patientId, facts);
        return rules.timelineView(prepared.rows, summary, today);
    }

    return { isOpenFor, prepare, write, refresh, view };
}

module.exports = { createEmergencyTimeline, MAX_ATTEMPTS };
