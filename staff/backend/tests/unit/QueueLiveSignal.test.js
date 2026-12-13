'use strict';

// A queue status change tells every signed-in client to reload the queue.
// The signal carries no patient data; pages then fetch their own projection.

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const mockCache = { key: '2026-12-12', expiresAt: 0, settingsVersion: 1, payload: null };
const mockQuery = jest.fn();
const mockRealtime = { broadcast: jest.fn(), broadcastToRoom: jest.fn() };

jest.mock('../../services/sunday-clinic/shared', () => ({
    db: { query: (...args) => mockQuery(...args) },
    logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
    normalizeMrId: value => value || null,
    queueTodayCache: mockCache,
    QUEUE_CACHE_TTL_MS: 1000,
    summarizeMedifySyncStatus: () => null,
    createPatientNotification: jest.fn(),
    listActiveQueueReminderSettings: jest.fn(async () => []),
    markQueueReminderTriggered: jest.fn(),
    realtimeSync: mockRealtime,
    getGmt7DayWindow: () => ({
        dateStr: '2026-12-12', startDateTime: '2026-12-12 00:00:00', endDateTime: '2026-12-13 00:00:00'
    }),
    getSessionSettings: async () => [],
    getSessionLabel: () => null,
    getSlotTime: () => null
}));

const queue = require('../../services/sunday-clinic/queue');
const root = path.join(__dirname, '../../../..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

beforeEach(() => {
    mockQuery.mockReset();
    mockQuery.mockResolvedValue([[]]);
    mockRealtime.broadcast.mockClear();
    mockRealtime.broadcastToRoom.mockClear();
});

describe('server', () => {
    test('a status change signals the authenticated room without patient data', async () => {
        await queue.updateQueueStatus('DRD1', 'diperiksa');
        expect(mockRealtime.broadcastToRoom).toHaveBeenCalledTimes(1);
        expect(mockRealtime.broadcastToRoom).toHaveBeenCalledWith('authenticated', { type: 'queue:changed', date: '2026-12-12' });
    });

    test('the staff event is still sent, with its details, to staff only', async () => {
        await queue.updateQueueStatus('DRD1', 'diperiksa');
        expect(mockRealtime.broadcast).toHaveBeenCalledWith(
            { type: 'queue:updated', date: '2026-12-12', mrId: 'DRD1', status: 'diperiksa' });
    });
});

describe('patient pages', () => {
    function load({ visible = true, withIo = true } = {}) {
        const handlers = {};
        const socket = { on: (event, fn) => { handlers[event] = fn; } };
        const appended = [];
        const timers = [];
        const win = {
            PatientSession: { getToken: () => 'tok' },
            bindSocketCredentials: jest.fn(),
            location: { origin: 'https://sisiwanita.id' },
            document: {
                visibilityState: visible ? 'visible' : 'hidden',
                createElement: () => ({}),
                head: { appendChild: (el) => appended.push(el) }
            },
            setTimeout: (fn) => { timers.push(fn); return timers.length; },
            clearTimeout: jest.fn()
        };
        const io = jest.fn(() => socket);
        if (withIo) win.io = io;
        win.window = win;
        vm.runInNewContext(read('public/scripts/queue-live-signal.js'), win);
        return { win, io, handlers, appended, timers, runTimers: () => timers.splice(0).forEach(fn => fn()) };
    }

    test('the signal reloads the page queue, polling-only, with the patient token', () => {
        const page = load();
        const reload = jest.fn();
        page.win.onQueueChanged(reload);
        expect(page.io).toHaveBeenCalledWith('https://sisiwanita.id', expect.objectContaining({
            autoConnect: false, transports: ['polling'], upgrade: false
        }));
        expect(page.win.bindSocketCredentials).toHaveBeenCalledTimes(1);
        page.handlers['queue:changed']();
        expect(reload).not.toHaveBeenCalled();
        page.runTimers();
        expect(reload).toHaveBeenCalledTimes(1);
    });

    test('the same listener is added once and one socket serves all listeners', () => {
        const page = load();
        const a = jest.fn();
        const b = jest.fn();
        page.win.onQueueChanged(a);
        page.win.onQueueChanged(a);
        page.win.onQueueChanged(b);
        expect(page.io).toHaveBeenCalledTimes(1);
        page.handlers['queue:changed']();
        page.runTimers();
        expect(a).toHaveBeenCalledTimes(1);
        expect(b).toHaveBeenCalledTimes(1);
    });

    test('a hidden page does not reload; a failing listener does not stop the next', () => {
        const hidden = load({ visible: false });
        const reload = jest.fn();
        hidden.win.onQueueChanged(reload);
        hidden.handlers['queue:changed']();
        hidden.runTimers();
        expect(reload).not.toHaveBeenCalled();

        const page = load();
        const good = jest.fn();
        page.win.onQueueChanged(() => { throw new Error('x'); });
        page.win.onQueueChanged(good);
        page.handlers['queue:changed']();
        page.runTimers();
        expect(good).toHaveBeenCalledTimes(1);
    });

    test('without the socket client it is loaded from the same site, then connected', () => {
        const page = load({ withIo: false });
        page.win.onQueueChanged(jest.fn());
        expect(page.appended).toHaveLength(1);
        expect(page.appended[0].src).toBe('/socket.io/socket.io.js');
        page.win.io = page.io;
        page.appended[0].onload();
        expect(page.io).toHaveBeenCalledTimes(1);
    });

    test('the queue page and the Beranda panel listen; the 30 s and 15 s refresh stay', () => {
        const antrian = read('public/antrian.html');
        expect(antrian).toMatch(/\/scripts\/queue-live-signal\.js\?v=/);
        expect(antrian).toMatch(/onQueueChanged\(/);
        expect(antrian).toMatch(/REFRESH_INTERVAL_MS = 30000/);
        const home = read('public/patient-menu.html');
        expect(home).toMatch(/\/scripts\/queue-live-signal\.js\?v=/);
        const shell = read('public/scripts/patient-menu-shell.js');
        expect(shell).toMatch(/globalThis\.onQueueChanged\?\.\(loadLiveQueueHome\)/);
        expect(shell).toMatch(/setInterval\(loadLiveQueueHome, 15000\)/);
        expect(Buffer.byteLength(shell)).toBeLessThan(176000);
    });
});
