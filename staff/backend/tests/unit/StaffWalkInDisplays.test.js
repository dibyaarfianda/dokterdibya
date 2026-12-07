'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const publicDir = path.resolve(__dirname, '../../../public/scripts');
const source = (file) => (process.env.WALK_IN_DISPLAY_SRC_DIR
    ? fs.readFileSync(path.join(process.env.WALK_IN_DISPLAY_SRC_DIR, file), 'utf8')
    : fs.readFileSync(path.join(publicDir, file), 'utf8'));

function loadLiveQueue() {
    const code = source('live-queue-dashboard-utils.js').replace(/^export /gm, '');
    const sandbox = { DibyaDateTime: { time: () => '08:00' }, PatientQueueView: {} };
    vm.createContext(sandbox);
    vm.runInContext(`${code}\nthis.renderLiveQueueHtml = renderLiveQueueHtml;`, sandbox);
    return sandbox.renderLiveQueueHtml;
}

const textOf = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&bull;/g, '*').replace(/\s+/g, ' ');

describe('dashboard live queue meta line', () => {
    const render = loadLiveQueue();

    test('a walk-in shows Walk-in only: no Slot, no dash, no time', () => {
        const html = render([{ patient_name: 'Siti', queue_status: 'menunggu', is_walk_in: true, session: null,
            session_label: 'Walk-in', slot_number: null, slot_time: null, chief_complaint: 'kontrol' }]);
        const meta = html.match(/dashboard-live-queue-meta small text-muted">([\s\S]*?)<\/div>/)[1];
        expect(textOf(meta).trim()).toBe('Walk-in');
        expect(html).not.toMatch(/Slot|Sesi/);
    });

    test('a walk-in recognised by a null session alone also shows Walk-in only', () => {
        const html = render([{ patient_name: 'Siti', session: null, slot_number: null }]);
        expect(html).not.toMatch(/Slot|Sesi/);
        expect(html).toContain('Walk-in');
    });

    test('a portal booking is unchanged', () => {
        const html = render([{ patient_name: 'Ani', session: 1, session_label: '08:00 - 10:30 (Pagi)', slot_time: '08:15' }]);
        expect(textOf(html)).toContain('08:00 - 10:30 (Pagi) * 08:15');
    });
});

describe('Pengaturan Booking list', () => {
    function renderBookings(bookings) {
        const code = source('kelola-booking-settings.js').replace(/^import .*$/m, '');
        const container = { innerHTML: '' };
        const sandbox = {
            console, setTimeout, clearTimeout,
            DibyaDateTime: { date: () => 'Sen, 7 Des' },
            document: {
                getElementById: (id) => (id === 'bookings-container' ? container : null),
                addEventListener: () => {}, querySelector: () => null, querySelectorAll: () => []
            },
            fetch: async () => ({ ok: true, json: async () => ({ bookings }) })
        };
        sandbox.window = sandbox;
        sandbox.window.BookingSlotUtils = { schedule: () => [], slotTime: () => '' };
        vm.createContext(sandbox);
        vm.runInContext(code, sandbox);
        return sandbox.loadBookings().then(() => container.innerHTML);
    }
    const base = { id: 1, appointment_date: '2026-12-07', status: 'confirmed', chief_complaint: 'kontrol' };

    test('a walk-in prints Walk-in once and a missing phone prints "-" without a tel link or "null"', async () => {
        const html = await renderBookings([{ ...base, is_walk_in: true, session: null, slot_time: 'Walk-in',
            session_label: 'Walk-in', patient_name: 'Siti', patient_phone: null }]);
        expect((html.match(/Walk-in/g) || [])).toHaveLength(1);
        expect(html).not.toMatch(/tel:|null|undefined/);
        expect(html).toMatch(/<td>-<\/td>/);
    });

    test('a portal booking keeps its slot time, session label and phone link', async () => {
        const html = await renderBookings([{ ...base, is_walk_in: false, session: 1, slot_time: '08:15',
            session_label: '08:00 - 10:30 (Pagi)', patient_name: 'Ani', patient_phone: '0812' }]);
        expect(html).toContain('<strong>08:15</strong>');
        expect(html).toContain('08:00 - 10:30 (Pagi)');
        expect(html).toContain('<a href="tel:0812">0812</a>');
    });
});
