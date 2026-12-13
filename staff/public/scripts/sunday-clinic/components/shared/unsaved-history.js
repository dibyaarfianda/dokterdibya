/**
 * Visits whose saved anamnesa does not have the newest pregnancy history (riwayat persalinan, G/P/A) yet.
 * The obstetri form follows the history every time it is opened, until that anamnesa is saved.
 * Kept per browser tab, so a page reload does not lose it.
 */
const KEY = 'pregnancyHistoryUnsaved';
let memory = [];

function load() {
    try { memory = JSON.parse(window.sessionStorage.getItem(KEY)) || []; } catch (_) { /* this page only */ }
    return memory;
}

function store(list) {
    memory = list;
    try { window.sessionStorage.setItem(KEY, JSON.stringify(list)); } catch (_) { /* this page only */ }
}

const unsavedHistory = {
    has: mrId => load().includes(mrId),
    add: mrId => { if (mrId && !load().includes(mrId)) store([...memory, mrId]); },
    remove: mrId => { if (load().includes(mrId)) store(memory.filter(id => id !== mrId)); }
};

export default unsavedHistory;
