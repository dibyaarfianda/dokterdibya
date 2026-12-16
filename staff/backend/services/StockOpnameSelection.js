'use strict';

const { SPOT_ITEM_COUNT, SPOT_RISK_COUNT } = require('../constants/stockOpname');

// Pure rules for the weekly random stock check. All date maths uses local
// components (server runs in WIB); never toISOString.

// ISO-8601 week of the local date, e.g. '2026-W51'.
function weekKeyFor(date) {
    const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const dayNum = (d.getDay() + 6) % 7; // Monday = 0
    d.setDate(d.getDate() - dayNum + 3); // Thursday of this week
    const isoYear = d.getFullYear();
    const firstThursday = new Date(isoYear, 0, 4);
    const firstDayNum = (firstThursday.getDay() + 6) % 7;
    firstThursday.setDate(firstThursday.getDate() - firstDayNum + 3);
    const week = 1 + Math.round((d.getTime() - firstThursday.getTime()) / (7 * 24 * 3600 * 1000));
    return `${isoYear}-W${String(week).padStart(2, '0')}`;
}

// Random day Monday..Saturday at 06:00 local, never Sunday.
function randomOpensAt(mondayDate, randomInt) {
    const offset = randomInt(6);
    return new Date(mondayDate.getFullYear(), mondayDate.getMonth(), mondayDate.getDate() + offset, 6, 0, 0, 0);
}

// 23:59:59 on the day after opensAt.
function deadlineFor(opensAt) {
    return new Date(opensAt.getFullYear(), opensAt.getMonth(), opensAt.getDate() + 1, 23, 59, 59, 0);
}

// Up to `count` distinct ids, chosen without replacement.
function pickRandom(ids, count, randomInt) {
    const pool = Array.from(new Set(ids));
    const out = [];
    while (out.length < count && pool.length > 0) {
        const idx = randomInt(pool.length);
        out.push(pool[idx]);
        pool.splice(idx, 1);
    }
    return out;
}

function pickSpotItems({ activeIds, riskIds, randomInt }) {
    const active = Array.from(new Set(activeIds));
    const activeSet = new Set(active);
    const riskPool = Array.from(new Set(riskIds || [])).filter((id) => activeSet.has(id));

    const risk = pickRandom(riskPool, SPOT_RISK_COUNT, randomInt);
    const riskSet = new Set(risk);
    const rest = active.filter((id) => !riskSet.has(id));
    const random = pickRandom(rest, SPOT_ITEM_COUNT - risk.length, randomInt);

    return [
        ...risk.map((obatId) => ({ obatId, reason: 'risk' })),
        ...random.map((obatId) => ({ obatId, reason: 'random' }))
    ];
}

module.exports = { weekKeyFor, randomOpensAt, deadlineFor, pickSpotItems, pickRandom };
