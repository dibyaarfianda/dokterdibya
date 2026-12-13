const fs = require('fs');
const path = require('path');
const { renderPatientQueueHtml } = require('../../../../public/scripts/patient-queue-view.js');

const row = (overrides = {}) => ({
    session: 1, session_label: 'Malam', slot_number: 4, slot_time: '18:30',
    masked_name: 'A***', queue_status: 'menunggu', ...overrides
});

test('a row with an estimate shows it instead of the slot time', () => {
    const html = renderPatientQueueHtml([row({ estimated_call_time: '19.40' })]);
    expect(html).toContain('Perkiraan dipanggil 19.40');
    expect(html).not.toContain('18:30');
});

test('a row without an estimate keeps the slot time', () => {
    const html = renderPatientQueueHtml([row({ queue_status: 'lunas', estimated_call_time: null })]);
    expect(html).toContain('18:30');
    expect(html).not.toContain('Perkiraan dipanggil');
});

test('a walk-in shows its estimate, or Walk-in when it has none', () => {
    const walkIn = { session: null, session_label: 'Walk-in', slot_number: null, slot_time: null, is_walk_in: true, queue_position: 5, masked_name: 'W***', queue_status: 'menunggu' };
    expect(renderPatientQueueHtml([{ ...walkIn, estimated_call_time: '20.05' }])).toContain('Perkiraan dipanggil 20.05');
    expect(renderPatientQueueHtml([walkIn])).toMatch(/<\/i>Walk-in<\/div>/);
});

test('the estimate is escaped', () => {
    const html = renderPatientQueueHtml([row({ estimated_call_time: '<b>1</b>' })]);
    expect(html).not.toContain('<b>1</b>');
});

test('the Beranda queue panel shows the estimate before the slot time', () => {
    const { renderHomeQueueHtml } = require('../../../../public/scripts/patient-queue-view.js');
    const row = { session: 1, slot_number: 1, slot_time: '09:00', masked_name: 'A***', queue_status: 'menunggu' };
    expect(renderHomeQueueHtml([{ ...row, estimated_call_time: '09.40' }], null)).toContain('>\u00b1 09.40<');
    expect(renderHomeQueueHtml([row], null)).toContain('>09:00<');
});

test('the queue page explains that the estimate can change', () => {
    const page = fs.readFileSync(path.join(__dirname, '../../../../public/antrian.html'), 'utf8');
    expect(page).toContain('Perkiraan mengikuti lama pemeriksaan hari ini dan dapat berubah.');
});
