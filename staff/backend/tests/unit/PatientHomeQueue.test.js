const fs = require('fs');
const path = require('path');
const vm = require('vm');
const PatientQueueView = require('../../../../public/scripts/patient-queue-view');
const BookingBreakDisplay = require('../../../../public/scripts/booking-break-display');

const source = fs.readFileSync(path.resolve(__dirname, '../../../../public/scripts/patient-menu-shell.js'), 'utf8');
const functions = source.slice(source.indexOf('        function renderLiveQueueHome('), source.indexOf('        function initializeLiveQueueHome('));

function setup({ visible = true, status = 200, success = true, booking = { session: 2, slot_number: 7 } } = {}) {
    const elements = new Map();
    const element = id => {
        if (!elements.has(id)) {
            const classes = new Set();
            elements.set(id, { textContent: '', innerHTML: '', hidden: false, style: {},
                classList: { add: key => classes.add(key), remove: key => classes.delete(key), contains: key => classes.has(key) } });
        }
        return elements.get(id);
    };
    const settings = { success: true, is_queue_visible: visible, doctor_arrived: false, is_on_break: false };
    const queue = { success, my_booking: booking, data: [
        { session: 2, session_label: 'Siang', slot_number: 7, queue_position: 1, slot_time: '14:00', masked_name: 'A***', queue_status: 'menunggu' }
    ] };
    const fetch = jest.fn(async url => ({ ok: url.includes('/settings') || status === 200,
        status: url.includes('/settings') ? 200 : status,
        json: async () => url.includes('/settings') ? settings : queue }));
    const ctx = vm.createContext({ document: { visibilityState: 'visible', getElementById: element },
        getToken: () => 'synthetic-local-only', fetch, Date, PatientQueueView, BookingBreakDisplay,
        escapeHtml: value => String(value), requestAnimationFrame: fn => fn(), updateHomeActionGap() {},
        queueBusy: false, queuePending: false });
    vm.runInContext(functions, ctx);
    return { ctx, element, settings, queue, fetch };
}

test('booked patient sees their own slot above the home content, including while queue is closed', async () => {
    const { ctx, element, fetch } = setup({ visible: false });
    await ctx.loadLiveQueueHome();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(element('live-queue-home-section').classList.contains('show')).toBe(true);
    expect(element('live-queue-my-booking').textContent).toContain('7');
    expect(element('live-queue-empty').textContent).toContain('belum dibuka');
    expect(element('live-queue-home-list').innerHTML).not.toContain('A***');
    expect(element('live-queue-meta').hidden).toBe(true);
});

test('open queue shows personal slot and current doctor state', async () => {
    const { ctx, element, settings } = setup();
    settings.doctor_arrived = true;
    await ctx.loadLiveQueueHome();
    expect(element('live-queue-home-section').classList.contains('show')).toBe(true);
    expect(element('live-queue-my-booking').textContent).toContain('7');
    expect(element('live-queue-progress').textContent).toContain('14:00');
    expect(element('live-queue-doctor-status').innerHTML).toContain('sudah datang');
    expect(element('live-queue-home-list').innerHTML).toContain('live-queue-number">7<');
    expect(element('live-queue-meta').hidden).toBe(false);
});

test.each([{ status: 403 }, { status: 401 }, { success: false }, { booking: null }])('removes stale home queue when access/booking is no longer valid: %j', async options => {
    const { ctx, element } = setup(options);
    element('live-queue-home-section').classList.add('show');
    await ctx.loadLiveQueueHome();
    expect(element('live-queue-home-section').classList.contains('show')).toBe(false);
});

test('doctor states have distinct backgrounds hooks and break takes precedence over arrival', () => {
    expect(typeof PatientQueueView.renderDoctorStatusHtml).toBe('function');
    const waiting = PatientQueueView.renderDoctorStatusHtml({ doctor_arrived: false });
    const arrived = PatientQueueView.renderDoctorStatusHtml({ doctor_arrived: true });
    const rest = PatientQueueView.renderDoctorStatusHtml({ doctor_arrived: true, is_on_break: true });
    expect(waiting).toContain('patient-doctor-status--waiting');
    expect(waiting).toContain('belum datang');
    expect(arrived).toContain('patient-doctor-status--arrived');
    expect(arrived).toContain('sudah datang');
    expect(rest).toContain('patient-doctor-status--break');
    expect(rest).toContain('sedang istirahat');
    expect(rest).not.toContain('sudah datang');
});

describe('Beranda queue boxes and progress line', () => {
    const row = (slot, status, extra = {}) => ({ session: 1, session_label: 'Pagi', slot_number: slot, queue_position: slot,
        slot_time: `09:${String(slot * 5).padStart(2, '0')}`, masked_name: `P${slot}***`, queue_status: status, ...extra });
    const day = [row(1, 'lunas'), row(2, 'selesai_periksa'), row(3, 'diperiksa'), row(4, 'anamnesa'), row(5, 'menunggu'),
        row(6, 'menunggu'), row(7, 'menunggu', { estimated_call_time: '09.50' }), row(8, 'menunggu')];
    const me = { session: 1, slot_number: 7 };
    const numbers = html => [...html.matchAll(/live-queue-number">(\d+)</g)].map(match => Number(match[1]));

    test('boxes start at the patient being examined and always hold the viewer', () => {
        const html = PatientQueueView.renderHomeQueueHtml(day, me);
        expect(numbers(html)).toEqual([3, 4, 5, 7]);
        expect(html).toMatch(/is-mine"><div class="live-queue-number">7<\/div><div class="live-queue-name">Anda/);
        expect(html.match(/is-mine/g)).toHaveLength(1);
        expect(numbers(PatientQueueView.renderHomeQueueHtml(day, { session: 1, slot_number: 4 }))).toEqual([3, 4, 5, 6]);
        expect(numbers(PatientQueueView.renderHomeQueueHtml(day, { session: 1, slot_number: 1 }))).toEqual([1, 3, 4, 5]);
    });

    test('progress counts unfinished patients before the viewer, earlier sessions included', () => {
        expect(PatientQueueView.homeProgress(day, me)).toEqual({ text: '4 pasien lagi sebelum Anda \u00b7 perkiraan dipanggil 09.50', waiting: true });
        const late = { ...row(1, 'menunggu'), session: 2, slot_time: '13:00' };
        expect(PatientQueueView.homeProgress([late, ...day], { session: 2, slot_number: 1 }).text).toBe('6 pasien lagi sebelum Anda \u00b7 jadwal 13:00');
        expect(PatientQueueView.homeProgress([row(1, 'lunas'), row(2, 'menunggu')], { session: 1, slot_number: 2 }).text).toMatch(/^Giliran Anda berikutnya/);
    });

    test('once she is present, examined or finished the "come now" line no longer applies', () => {
        for (const [slot, text] of [[4, /^1 pasien lagi/], [3, /^Anda sedang diperiksa$/], [1, /^Pemeriksaan Anda sudah selesai$/]]) {
            const mine = PatientQueueView.homeProgress(day, { session: 1, slot_number: slot });
            expect(mine.text).toMatch(text);
            expect(mine.waiting).toBe(false);
        }
    });

    test('a walk-in uses the server count', () => {
        const walkIn = { session: null, slot_number: null, slot_time: null, is_walk_in: true, queue_position: 9, patients_ahead: 5, masked_name: 'Siti', queue_status: 'menunggu' };
        expect(PatientQueueView.homeProgress([...day, walkIn], { session: null, slot_number: null }).text).toBe('5 pasien lagi sebelum Anda');
        expect(numbers(PatientQueueView.renderHomeQueueHtml([...day, walkIn], { session: null, slot_number: null }))).toEqual([3, 4, 5, 9]);
    });

    test('a break that is over is not shown, an upcoming or running one is', () => {
        const options = { breaks: [{ startTime: '09:20', endTime: '09:40' }], renderBreak: () => '[BREAK]' };
        expect(PatientQueueView.renderHomeQueueHtml(day, me, { ...options, now: '09:45' })).not.toContain('[BREAK]');
        expect(PatientQueueView.renderHomeQueueHtml(day, me, { ...options, now: '09:10' })).toContain('[BREAK]');
        expect(PatientQueueView.renderHomeQueueHtml(day, me, { ...options, now: '09:45', onBreak: true })).toContain('[BREAK]');
    });
});
