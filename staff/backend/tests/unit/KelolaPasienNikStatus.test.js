'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const read = file => fs.readFileSync(path.resolve(__dirname, '../../../..', file), 'utf8').replace(/\r\n/g, '\n');

function load() {
    const marks = [];
    const listeners = {};
    const context = {
        console, setTimeout, clearTimeout,
        hasAccountPermission: () => true,
        document: {
            readyState: 'loading', getElementById: () => null,
            addEventListener: (name, fn) => { listeners[name] = fn; },
            querySelectorAll: () => marks
        },
        addEventListener: () => {},
        location: { hostname: 'dokterdibya.com', origin: 'https://dokterdibya.com' },
        DibyaDateTime: { date: () => '01-01-2026' }
    };
    context.window = context;
    vm.createContext(context);
    vm.runInContext(read('staff/public/scripts/legacy/patient-tools.js'), context);
    return { context, marks, listeners };
}

test('the row shows the NIK status under the name, and nothing while the feature is closed', () => {
    const { context } = load();
    const row = nik_status => context.renderManagePatientRow({ id: 'P1', full_name: 'Sari', status: 'active', nik_status });
    expect(row('kosong')).toContain('NIK kosong');
    expect(row('belum_dicek')).toContain('NIK belum dicek');
    expect(row('dicek')).toContain('NIK ✓');
    expect(row('tanpa_nik')).toContain('Tanpa NIK');
    expect(row('perlu_diganti')).toContain('NIK ibu, perlu diganti');
    expect(row(null)).toContain('<div data-nik-status="P1"></div>');
    expect(row('<b>x')).toContain('<div data-nik-status="P1"></div>');
});

test('a change in Detail Pasien updates only that row', () => {
    const { marks, listeners } = load();
    marks.push({ dataset: { nikStatus: 'P1' }, innerHTML: 'a' }, { dataset: { nikStatus: 'P2' }, innerHTML: 'b' });
    listeners['patient-nik-status']({ detail: { patientId: 'P1', status: 'dicek' } });
    expect(marks[0].innerHTML).toContain('NIK ✓');
    expect(marks[1].innerHTML).toBe('b');
});

test('both list routes send the status, and a failure never stops the patient list', () => {
    const source = read('staff/backend/routes/patients.js');
    expect(source.match(/nik_status: nikStatuses\.get/g)).toHaveLength(2);
    expect(source.match(/await nikStatusesFor\(patientIds\)|nikStatusesFor\(patientIds\)\.then/g)).toHaveLength(2);
    const helper = source.slice(source.indexOf('async function nikStatusesFor'), source.indexOf('function _enrichFail'));
    expect(helper).toContain('return new Map();');
    expect(helper).not.toContain('throw');
});
