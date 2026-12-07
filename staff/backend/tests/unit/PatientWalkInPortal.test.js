const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '../../../../');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const { renderPatientQueueHtml } = require('../../../../public/scripts/patient-queue-view.js');

describe('patient portal shows staff-created walk-in bookings (source contract)', () => {
    test('home panel (patient-menu-shell.js): walk-in text, no cancel button, no "null" nomor', () => {
        const src = read('public/scripts/patient-menu-shell.js');
        expect(src).toContain("dateStr + ' · Walk-in'");
        expect(src).toMatch(/\['confirmed', 'pending', 'pending_confirmation'\]\.includes\(booking\.status\) && !booking\.is_walk_in/);
        expect(src).toMatch(/booking\.session == null/);
        expect(src).toContain("'Walk-in'");
    });

    test('riwayat-kunjungan.html: Walk-in replaces Sesi/slot and cancel is hidden', () => {
        const src = read('public/riwayat-kunjungan.html');
        expect(src).toContain('booking.is_walk_in');
        expect(src).toContain('Walk-in');
        expect(src).toMatch(/const canCancel = !booking\.is_walk_in &&/);
    });

    test('antrian.html: walk-in label and the server patients_ahead replace the same-session formula', () => {
        const src = read('public/antrian.html');
        expect(src).toContain('is_walk_in');
        expect(src).toContain('Walk-in');
        expect(src).toContain('patients_ahead');
        expect(src).toMatch(/_activeBooking\.is_walk_in/);
    });

    test('sisiwanita/index.html and newdesign/patient-portal.html: walk-in desc', () => {
        for (const file of ['public/sisiwanita/index.html', 'newdesign/patient-portal.html']) {
            const src = read(file);
            expect(src).toContain('booking.is_walk_in');
            expect(src).toContain("' · Walk-in'");
        }
    });

    test('service worker cache version', () => {
        expect(read('public/sw.js')).toContain("const CACHE_VERSION = '20261207walkin1';");
    });
});

describe('patient-queue-view with walk-ins', () => {
    const queue = [
        { session: null, session_label: 'Walk-in', slot_number: null, slot_time: null, queue_position: 3, is_walk_in: true, patients_ahead: 0, masked_name: 'Siti Aminah', queue_status: 'menunggu' },
        { session: 1, session_label: 'Pagi', slot_number: 1, slot_time: '09:00', queue_position: 1, masked_name: 'A***', queue_status: 'menunggu' },
        { session: 1, session_label: 'Pagi', slot_number: 2, slot_time: '09:15', queue_position: 2, masked_name: 'B***', queue_status: 'menunggu' },
        { session: null, session_label: 'Walk-in', slot_number: null, slot_time: null, queue_position: 4, is_walk_in: true, patients_ahead: 1, masked_name: 'C***', queue_status: 'menunggu' }
    ];

    test('walk-ins sort after scheduled patients, labelled Walk-in, never null/undefined', () => {
        const html = renderPatientQueueHtml(queue, { myBooking: { id: 9, session: null, slot_number: null } });
        expect(html.indexOf('Walk-in')).toBeGreaterThan(html.indexOf('Pagi'));
        expect(html).not.toMatch(/null|undefined|Unknown|- -|Sesi Walk-in/);
        expect(html.match(/is-mine/g)).toHaveLength(1);
        expect(html).toMatch(/is-mine">\s*<div class="slot-num">3</);
    });

    test('slotted viewer does not highlight walk-ins', () => {
        const html = renderPatientQueueHtml(queue, { myBooking: { session: 1, slot_number: 2 } });
        expect(html.match(/is-mine/g)).toHaveLength(1);
    });
});
