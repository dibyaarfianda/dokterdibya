const { renderPatientQueueHtml } = require('../../../../public/scripts/patient-queue-view.js');

const queue = Array.from({ length: 9 }, (_, i) => ({
    session: i < 6 ? 1 : 2, session_label: i < 6 ? 'Pagi' : 'Siang', slot_number: i + 1,
    slot_time: '09:00', masked_name: i === 7 ? 'Siti Aminah' : 'A***', queue_status: 'menunggu'
}));
const slots = html => [...html.matchAll(/<div class="slot-num">(\d+)<\/div>/g)].map(m => Number(m[1]));
const mine = { session: 2, slot_number: 8 };

test('collapsed list shows the first five, a gap, then the viewer card in its own colour', () => {
    const html = renderPatientQueueHtml(queue, { myBooking: mine, collapsible: true });
    expect(slots(html)).toEqual([1, 2, 3, 4, 5, 8]);
    expect(html).toContain('queue-gap');
    expect(html.match(/is-mine/g)).toHaveLength(1);
    expect(html).toMatch(/queue-row status-menunggu is-mine">\s*<div class="slot-num">8</);
    expect(html).toContain('Sesi Siang');
    expect(html).toContain('Lihat semua (9 pasien)');
});

test('expanded list shows everyone and keeps the viewer highlight', () => {
    const html = renderPatientQueueHtml(queue, { myBooking: mine, collapsible: true, expanded: true });
    expect(slots(html)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(html).not.toContain('queue-gap');
    expect(html.match(/is-mine/g)).toHaveLength(1);
    expect(html).toContain('Ringkas daftar');
});

test('viewer inside the first five: no duplicate, no gap', () => {
    const html = renderPatientQueueHtml(queue, { myBooking: { session: 1, slot_number: 2 }, collapsible: true });
    expect(slots(html)).toEqual([1, 2, 3, 4, 5]);
    expect(html).not.toContain('queue-gap');
});

test('short queue has no toggle; staff preview (no options) renders the full list unchanged', () => {
    expect(renderPatientQueueHtml(queue.slice(0, 5), { myBooking: mine, collapsible: true })).not.toContain('data-queue-toggle');
    const staff = renderPatientQueueHtml(queue);
    expect(slots(staff)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(staff).not.toMatch(/is-mine|data-queue-toggle|queue-gap/);
    expect(staff.match(/session-label/g)).toHaveLength(2);
});

const withStatus = statuses => statuses.map((queue_status, i) => ({
    session: 1, session_label: 'Pagi', slot_number: i + 1, slot_time: '09:00', masked_name: 'A***', queue_status
}));

test('collapsed window starts at the patient being examined, with a leading gap', () => {
    const items = withStatus(['lunas', 'lunas', 'selesai_periksa', 'diperiksa', 'anamnesa', 'menunggu', 'menunggu', 'menunggu', 'menunggu', 'menunggu']);
    const html = renderPatientQueueHtml(items, { collapsible: true });
    expect(slots(html)).toEqual([4, 5, 6, 7, 8]);
    expect(html.indexOf('queue-gap')).toBeLessThan(html.indexOf('slot-num'));
});

test('nobody examined yet: window starts at the first patient not finished', () => {
    const items = withStatus(['lunas', 'selesai_periksa', 'anamnesa', 'menunggu', 'menunggu', 'menunggu', 'menunggu', 'menunggu']);
    expect(slots(renderPatientQueueHtml(items, { collapsible: true }))).toEqual([3, 4, 5, 6, 7]);
});

test('window shifts up near the end and shows the last five when everyone is done', () => {
    const nearEnd = withStatus(['lunas', 'lunas', 'lunas', 'lunas', 'lunas', 'lunas', 'diperiksa', 'menunggu']);
    expect(slots(renderPatientQueueHtml(nearEnd, { collapsible: true }))).toEqual([4, 5, 6, 7, 8]);
    const done = withStatus(Array(8).fill('lunas'));
    expect(slots(renderPatientQueueHtml(done, { collapsible: true }))).toEqual([4, 5, 6, 7, 8]);
});

test('viewer already past (above the window) still shows, in queue order, with gaps', () => {
    const items = withStatus(['lunas', 'lunas', 'lunas', 'lunas', 'diperiksa', 'menunggu', 'menunggu', 'menunggu', 'menunggu', 'menunggu', 'menunggu']);
    const html = renderPatientQueueHtml(items, { collapsible: true, myBooking: { session: 1, slot_number: 2 } });
    expect(slots(html)).toEqual([2, 5, 6, 7, 8, 9]);
    expect(html.match(/queue-gap/g)).toHaveLength(2);
    expect(html.match(/session-label/g)).toHaveLength(1);
});
