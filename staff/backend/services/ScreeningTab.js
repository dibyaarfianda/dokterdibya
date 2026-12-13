'use strict';

/**
 * Values of the congenital screening tab: the trimester 2 measurements plus the checklist.
 *
 * Before staff v572 the tab had only the checklist and the measurements of the same scan were on
 * the trimester 2 tab. Such a record (no `bpd` key) still reads them there; newer ones never do.
 * The form has the same rule (screeningValues in usg-obstetri.js).
 */
function screeningTab(usg) {
    const scr = (usg && usg.screening) || {};
    const t2 = usg && usg.trimester_2;
    if ('bpd' in scr || !t2) return scr;
    if (t2.date && scr.date && t2.date !== scr.date) return scr;

    const filled = Object.fromEntries(Object.entries(scr).filter(([, value]) => value !== '' && value !== undefined));
    const tab = { ...t2, ...filled };
    if (scr.fetus_count === 'multiple' || t2.fetus_count === 'multiple') {
        tab.fetus_count = 'multiple';
        // The form hides these for twins; they can hold old values.
        for (const field of ['gender', 'fetus_lie', 'presentation', 'bpd', 'ac', 'fl', 'heart_rate']) delete tab[field];
        tab.fetuses = {};
        for (const key of ['a', 'b']) {
            const own = (scr.fetuses && scr.fetuses[key]) || {};
            const measured = (t2.fetuses && t2.fetuses[key]) || {};
            tab.fetuses[key] = { ...measured, ...own, gender: own.gender || measured.gender || '' };
        }
    }
    return tab;
}

module.exports = { screeningTab };
