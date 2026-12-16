'use strict';

const {
    weekKeyFor,
    randomOpensAt,
    deadlineFor,
    pickSpotItems,
    pickRandom
} = require('../../services/StockOpnameSelection');

// Deterministic stand-in for crypto.randomInt(max): always the first candidate.
const firstInt = () => 0;
// Cycles through values so picks differ.
function seqInt(values) {
    let i = 0;
    return (max) => values[i++ % values.length] % max;
}

const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe('StockOpnameSelection', () => {
    test('picks 4 risk and 8 random without duplicates', () => {
        const active = range(1, 40);
        const risk = [1, 2, 3, 4, 5, 6];
        const picked = pickSpotItems({ activeIds: active, riskIds: risk, randomInt: seqInt([3, 1, 4, 1, 5, 9, 2, 6]) });
        expect(picked).toHaveLength(12);
        expect(new Set(picked.map((p) => p.obatId)).size).toBe(12);
        expect(picked.filter((p) => p.reason === 'risk')).toHaveLength(4);
        expect(picked.filter((p) => p.reason === 'random')).toHaveLength(8);
        picked.filter((p) => p.reason === 'risk').forEach((p) => expect(risk).toContain(p.obatId));
    });

    test('fills from random when fewer than 4 risk ids', () => {
        const picked = pickSpotItems({ activeIds: range(1, 40), riskIds: [7, 8], randomInt: firstInt });
        expect(picked).toHaveLength(12);
        expect(picked.filter((p) => p.reason === 'risk').map((p) => p.obatId).sort()).toEqual([7, 8]);
        expect(picked.filter((p) => p.reason === 'random')).toHaveLength(10);
        expect(new Set(picked.map((p) => p.obatId)).size).toBe(12);
    });

    test('ignores risk ids that are not active', () => {
        const picked = pickSpotItems({ activeIds: range(1, 20), riskIds: [100, 101, 102, 103, 5], randomInt: firstInt });
        const ids = picked.map((p) => p.obatId);
        expect(ids).not.toContain(100);
        expect(ids).not.toContain(103);
        expect(picked.filter((p) => p.reason === 'risk').map((p) => p.obatId)).toEqual([5]);
        expect(picked).toHaveLength(12);
    });

    test('returns every active id when fewer than 12', () => {
        const picked = pickSpotItems({ activeIds: [1, 2, 3, 4, 5], riskIds: [2, 9], randomInt: firstInt });
        expect(picked.map((p) => p.obatId).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);
        expect(picked.find((p) => p.obatId === 2).reason).toBe('risk');
    });

    test('pickRandom returns distinct ids and never more than available', () => {
        expect(pickRandom([1, 2, 3], 5, firstInt).sort()).toEqual([1, 2, 3]);
        const out = pickRandom(range(1, 10), 4, seqInt([9, 9, 9, 9]));
        expect(new Set(out).size).toBe(4);
    });

    test('weekKeyFor handles the year boundary', () => {
        expect(weekKeyFor(new Date(2026, 11, 28, 10))).toBe('2026-W53');
        expect(weekKeyFor(new Date(2027, 0, 4, 10))).toBe('2027-W01');
        expect(weekKeyFor(new Date(2026, 11, 20, 23, 59))).toBe('2026-W51');
        expect(weekKeyFor(new Date(2026, 11, 21, 0, 0))).toBe('2026-W52');
    });

    test('randomOpensAt never returns Sunday', () => {
        const monday = new Date(2026, 11, 14);
        const seen = new Set();
        for (let r = 0; r < 6; r += 1) {
            const d = randomOpensAt(monday, () => r);
            seen.add(d.getDay());
            expect(d.getHours()).toBe(6);
            expect(d.getMinutes()).toBe(0);
            expect(d.getSeconds()).toBe(0);
        }
        expect([...seen].sort()).toEqual([1, 2, 3, 4, 5, 6]);
        expect(randomOpensAt(monday, () => 0).getDate()).toBe(14);
        expect(randomOpensAt(monday, () => 5).getDate()).toBe(19);
    });

    test('deadlineFor is the end of the next day', () => {
        const d = deadlineFor(new Date(2026, 11, 19, 6, 0, 0));
        expect([d.getFullYear(), d.getMonth(), d.getDate()]).toEqual([2026, 11, 20]);
        expect([d.getHours(), d.getMinutes(), d.getSeconds()]).toEqual([23, 59, 59]);
        const m = deadlineFor(new Date(2026, 11, 31, 6, 0, 0));
        expect([m.getFullYear(), m.getMonth(), m.getDate()]).toEqual([2027, 0, 1]);
    });
});
