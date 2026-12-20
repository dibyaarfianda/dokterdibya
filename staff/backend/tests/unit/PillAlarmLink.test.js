'use strict';

// "Atur alarm minum pil" on the KB card opens /jadwal-vitamin.html?tambah=pil-kb, which must open the
// alarm form already filled in (user decision 20 Dec 2026: the pill gets a daily alarm).
const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.resolve(__dirname, '../../../../public/jadwal-vitamin.html'), 'utf8');

function load({ search, meds }) {
    const start = html.indexOf('function openPillAlarmFromLink');
    expect(start).toBeGreaterThan(-1);
    const end = html.indexOf('\n        }\n', start) + '\n        }\n'.length;
    const calls = [];
    const fields = { 'add-modal-title': { textContent: '' }, 'med-name': { value: '' } };
    const run = new Function('location', 'getMedications', 'openAddModal', 'openEditModal', 'updateTimeInputs', 'document',
        `${html.slice(start, end)}; openPillAlarmFromLink();`);
    run({ search }, () => meds,
        () => calls.push(['add']), (i) => calls.push(['edit', i]), (t) => calls.push(['times', t]),
        { getElementById: (id) => fields[id] });
    return { calls, fields };
}

test('the link opens the form as "Pil KB" at 21.00', () => {
    const { calls, fields } = load({ search: '?tambah=pil-kb', meds: [{ name: 'Asam Folat' }] });
    expect(calls).toEqual([['add'], ['times', ['21:00']]]);
    expect(fields['med-name'].value).toBe('Pil KB');
    expect(fields['add-modal-title'].textContent).toBe('Alarm Pil KB');
});

test('an alarm that already exists is opened for editing, not added twice', () => {
    const { calls } = load({ search: '?tambah=pil-kb', meds: [{ name: 'Asam Folat' }, { name: ' pil kb ' }] });
    expect(calls).toEqual([['edit', 1]]);
});

test('without the link nothing opens', () => {
    expect(load({ search: '', meds: [] }).calls).toEqual([]);
    expect(load({ search: '?tambah=lain', meds: [] }).calls).toEqual([]);
});

test('the page runs it after the list is loaded', () => {
    const init = html.slice(html.indexOf('async function initVitaminPage'), html.indexOf('function getToken'));
    expect(init.indexOf('openPillAlarmFromLink()')).toBeGreaterThan(init.indexOf('loadMedications()'));
});
