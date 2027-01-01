const fs = require('fs');
const path = require('path');
const vm = require('vm');

// Evaluate the real role constants and widget together without an ESM loader.
const roles = fs.readFileSync(path.resolve(__dirname, '../../../public/scripts/role-constants.js'), 'utf8').replace(/export /g, '');
const source = roles + '\n' + fs.readFileSync(path.resolve(__dirname, '../../../public/scripts/chat-popup.js'), 'utf8')
    .replace(/^import \{ ROLE_IDS \} from '[^']+';\r?\n/, '');

function fixture({ width = 400, height = 800, stored = new Map(), storageFails = false, clinic = false, reduced = false, authenticated = false, shellZoom = 1, ios = false, audioContext, fetchImpl, socket, polling } = {}) {
    const elements = new Map();
    let releaseHistory;
    const history = new Promise(resolve => { releaseHistory = () => resolve({ ok: true, json: async () => ({ success: true, data: [] }) }); });
    function target() {
        const listeners = new Map();
        return {
            addEventListener(name, fn) { if (!listeners.has(name)) listeners.set(name, []); listeners.get(name).push(fn); },
            removeEventListener(name, fn) { listeners.set(name, (listeners.get(name) || []).filter(item => item !== fn)); },
            fire(name, props = {}) {
                const event = { type: name, pointerId: 1, pointerType: 'mouse', button: 0, isPrimary: true,
                    clientX: 350, clientY: 700, detail: 1, preventDefault() { this.defaultPrevented = true; },
                    stopPropagation() {}, stopImmediatePropagation() { this.stopped = true; }, ...props };
                for (const fn of listeners.get(name) || []) { fn(event); if (event.stopped) break; }
                if (name === 'click' && this.id === 'chat-toggle-btn' && !event.defaultPrevented && !event.stopped) win.toggleChatPopup();
                return event;
            }
        };
    }
    function element(id) {
        const values = new Map();
        const classes = new Set();
        const attrs = new Map();
        const style = {
            setProperty(k, v) { values.set(k, String(v)); }, getPropertyValue(k) { return values.get(k) || ''; },
            removeProperty(k) { values.delete(k); }, getPropertyPriority() { return ''; },
            set cssText(v) { if (!v) values.clear(); }, get cssText() { return ''; }
        };
        const el = { ...target(), id, style, textContent: '', value: '', children: [], parentNode: null,
            classList: { add(...names) { names.forEach(n => classes.add(n)); }, remove(...names) { names.forEach(n => classes.delete(n)); },
                contains(n) { return classes.has(n); }, toggle(n, enabled) { if (enabled ?? !classes.has(n)) classes.add(n); else classes.delete(n); } },
            setAttribute(k, v) { attrs.set(k, String(v)); }, getAttribute(k) { return attrs.get(k) ?? null; }, removeAttribute(k) { attrs.delete(k); },
            appendChild(child) { child.parentNode = this; this.children.push(child); },
            contains(child) { return child === this || this.children.some(c => c.contains(child)); },
            insertAdjacentHTML() {}, querySelector(selector) { return selector === '.chat-badge' ? elements.get('chat-badge') : null; },
            setPointerCapture() {}, releasePointerCapture() {}, hasPointerCapture() { return true; },
            focus() { doc.activeElement = this; this.fire('focus'); }, blur() { doc.activeElement = doc.body; this.fire('blur'); },
            getBoundingClientRect() {
                if (id === 'chat-toggle-btn') {
                    if (style.getPropertyValue('display') === 'none') return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
                    const frame = elements.get('chat-popup-container').getBoundingClientRect();
                    return { left: frame.left, top: frame.top, width: 50, height: 50, right: frame.left + 50, bottom: frame.top + 50 };
                }
                const scale = id === 'chat-popup-container' ? shellZoom * (parseFloat(style.getPropertyValue('zoom')) || 1) : 1;
                const w = (parseFloat(style.getPropertyValue('width')) || 50) * scale;
                const h = (parseFloat(style.getPropertyValue('height')) || 50) * scale;
                const left = parseFloat(style.getPropertyValue('left')) || (win.innerWidth - 64);
                const top = parseFloat(style.getPropertyValue('top')) || (win.innerHeight - 121);
                return { left, top, width: w, height: h, right: left + w, bottom: top + h };
            }
        };
        elements.set(id, el);
        return el;
    }
    const win = { ...target(), innerWidth: width, innerHeight: height, AudioContext: audioContext,
        location: { hostname: 'fixture.test', origin: 'https://fixture.test' },
        visualViewport: { ...target(), width, height, offsetLeft: 0, offsetTop: 0 },
        localStorage: { getItem(k) { if (storageFails) throw Error('blocked'); return stored.get(k) || null; },
            setItem(k, v) { if (storageFails) throw Error('blocked'); stored.set(k, v); } },
        getComputedStyle(el) { return { zoom: el.id === 'html' ? String(shellZoom) : '1', display: 'block', visibility: 'visible', opacity: '1', getPropertyValue() { return '0'; } }; },
        matchMedia() { return { matches: reduced }; }, getAuthToken() { return authenticated ? 'fixture' : null; },
        requestAnimationFrame(fn) { return setTimeout(fn, 0); }, cancelAnimationFrame: clearTimeout,
        setTimeout, clearTimeout
    };
    const doc = { ...target(), readyState: 'complete', body: element('body'), head: element('head'),
        documentElement: element('html'), getElementById(id) { return elements.get(id) || null; },
        querySelector(selector) { return selector === '.chat-badge' ? elements.get('chat-badge') : null; },
        createElement(tag) {
            const el = element(tag);
            // escapeHtml reads innerHTML back after setting textContent.
            if (tag === 'div') Object.defineProperty(el, 'innerHTML', { get() { return el.textContent; }, set() {} });
            return el;
        } };
    doc.activeElement = doc.body;
    if (authenticated) {
        win.auth = { currentUser: { id: 'fixture', name: 'Fixture Staff', role: 'staff' } };
        win.socket = socket || { connected: true, on() {}, off() {}, emit() {} };
        win.staffPollingCoordinator = polling;
    }
    if (clinic) doc.body.classList.add('mobile-app-mode', 'sunday-clinic-embedded-active');
    const container = element('chat-popup-container');
    doc.body.appendChild(container);
    for (const id of ['chat-toggle-btn', 'chat-box', 'chat-badge', 'chat-close-btn', 'chat-clear-btn', 'chat-input', 'chat-send-btn', 'chat-messages', 'online-names', 'chat-notification-volume', 'chat-notification-volume-value', 'chat-incoming-sound', 'chat-send-sound']) {
        container.appendChild(element(id));
    }
    Object.assign(elements.get('chat-messages'), { innerHTML: '', scrollTop: 0, scrollHeight: 0, clientHeight: 300,
        insertAdjacentHTML(_, html) { this.innerHTML += html; } });
    elements.get('chat-incoming-sound').volume = 1;
    elements.get('chat-incoming-sound').play = jest.fn(() => Promise.resolve());
    elements.get('chat-send-sound').volume = 1;
    if (ios) Object.defineProperty(elements.get('chat-incoming-sound'), 'volume', { get: () => 1, set() {} });
    elements.get('chat-box').style.setProperty('display', 'none');
    elements.get('chat-box').setAttribute('aria-modal', 'true');
    vm.runInNewContext(source, { DibyaDateTime: require('../../../../public/scripts/date-time-format'), window: win, document: doc, navigator: { userAgent: ios ? 'iPhone' : '', platform: '', maxTouchPoints: 0 },
        console, MutationObserver: class { observe() {} }, requestAnimationFrame: win.requestAnimationFrame,
        localStorage: win.localStorage, fetch: fetchImpl || (() => history),
        setTimeout, clearTimeout, atob: value => Buffer.from(value, 'base64').toString() });
    return { win, doc, elements, stored, container, releaseHistory, button: elements.get('chat-toggle-btn'), box: elements.get('chat-box') };
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

test('notification slider changes incoming volume immediately, preserves send volume, and survives reload', () => {
    const f = fixture();
    const slider = f.elements.get('chat-notification-volume');
    expect(slider.value).toBe('100');
    slider.value = '35';
    slider.fire('input');
    expect(f.elements.get('chat-incoming-sound').volume).toBe(0.35);
    expect(f.elements.get('chat-send-sound').volume).toBe(1);
    expect(f.elements.get('chat-notification-volume-value').textContent).toBe('35%');
    const reloaded = fixture({ stored: f.stored });
    expect(reloaded.elements.get('chat-notification-volume').value).toBe('35');
    expect(reloaded.elements.get('chat-incoming-sound').volume).toBe(0.35);
});

test('zero notification volume remains silent after reload', () => {
    const f = fixture();
    f.elements.get('chat-notification-volume').value = '0';
    f.elements.get('chat-notification-volume').fire('input');
    expect(f.elements.get('chat-incoming-sound').volume).toBe(0);
    expect(f.elements.get('chat-notification-volume-value').textContent).toBe('Senyap');
    const reloaded = fixture({ stored: f.stored });
    expect(reloaded.elements.get('chat-incoming-sound').volume).toBe(0);
});

test('incoming notifications obey the slider without changing sent-message playback', async () => {
    const f = fixture({ authenticated: true });
    f.releaseHistory();
    for (let i = 0; i < 25; i++) await Promise.resolve();
    const audio = f.elements.get('chat-incoming-sound');
    const slider = f.elements.get('chat-notification-volume');
    slider.value = '0';
    slider.fire('input');
    f.win.addChatMessage('A new message', 'received', null, 'Colleague');
    expect(audio.play).not.toHaveBeenCalled();
    slider.value = '25';
    slider.fire('input');
    f.win.addChatMessage('Another message', 'received', null, 'Colleague');
    expect(audio.play).toHaveBeenCalledTimes(1);
    expect(audio.volume).toBe(0.25);
    expect(f.elements.get('chat-send-sound').volume).toBe(1);
});

test('notification volume works in memory when browser storage is blocked', () => {
    const f = fixture({ storageFails: true });
    f.elements.get('chat-notification-volume').value = '60';
    expect(() => f.elements.get('chat-notification-volume').fire('input')).not.toThrow();
    expect(f.elements.get('chat-incoming-sound').volume).toBe(0.6);
    f.win.toggleChatPopup();
    f.win.closeChatPopup();
    jest.advanceTimersByTime(250);
    f.win.toggleChatPopup();
    expect(f.elements.get('chat-notification-volume').value).toBe('60');
});

test('iOS uses one incoming-audio gain graph and resumes it on interaction', () => {
    const contexts = [];
    class AudioContext {
        constructor() {
            this.state = 'suspended';
            this.destination = {};
            this.gainNode = { gain: { value: 1 }, connect: jest.fn() };
            this.sourceNode = { connect: jest.fn() };
            this.resume = jest.fn(() => { this.state = 'running'; return Promise.resolve(); });
            this.createGain = jest.fn(() => this.gainNode);
            this.createMediaElementSource = jest.fn(() => this.sourceNode);
            contexts.push(this);
        }
    }
    const f = fixture({ ios: true, audioContext: AudioContext,
        stored: new Map([['staff_team_chat_notification_volume_v1', '40']]) });
    expect(contexts).toHaveLength(1);
    const context = contexts[0];
    expect(context.createMediaElementSource).toHaveBeenCalledWith(f.elements.get('chat-incoming-sound'));
    expect(context.sourceNode.connect).toHaveBeenCalledWith(context.gainNode);
    expect(context.gainNode.connect).toHaveBeenCalledWith(context.destination);
    expect(context.gainNode.gain.value).toBe(0.4);
    expect(context.resume).not.toHaveBeenCalled();
    f.doc.fire('pointerdown');
    expect(context.resume).toHaveBeenCalledTimes(1);
    f.elements.get('chat-notification-volume').value = '15';
    f.elements.get('chat-notification-volume').fire('input');
    expect(context.gainNode.gain.value).toBe(0.15);
    f.doc.fire('touchend');
    expect(contexts).toHaveLength(1);
    expect(context.createMediaElementSource).toHaveBeenCalledTimes(1);
    expect(f.elements.get('chat-send-sound').volume).toBe(1);
    context.state = 'interrupted';
    f.doc.fire('keydown');
    expect(context.resume).toHaveBeenCalledTimes(2);
});

test.each([['-10', 0], ['150', 1], ['broken', 1], ['', 1]])('saved notification volume %s stays within the media volume range', (saved, expected) => {
    const f = fixture({ stored: new Map([['staff_team_chat_notification_volume_v1', saved]]) });
    expect(f.elements.get('chat-incoming-sound').volume).toBe(expected);
});

test.each([false, true])('chat fills the visible viewport, including Sunday Clinic=%s', clinic => {
    const f = fixture({ clinic });
    f.button.fire('click');
    expect(f.container.style.getPropertyValue('width')).toBe('400px');
    expect(f.container.style.getPropertyValue('height')).toBe('800px');
    expect(f.button.style.getPropertyValue('display')).toBe('none');
    f.win.visualViewport.height = 310;
    f.win.visualViewport.offsetTop = 24;
    f.win.visualViewport.fire('resize');
    jest.advanceTimersByTime(1);
    expect(f.container.style.getPropertyValue('top')).toBe('24px');
    expect(f.container.style.getPropertyValue('height')).toBe('310px');
});

test('desktop web opens a compact panel at the bottom right and leaves the page usable', () => {
    const f = fixture({ width: 1440, height: 900 });
    f.doc.body.style.setProperty('overflow', 'auto');
    f.button.fire('click');
    expect(f.container.style.getPropertyValue('width')).toBe('400px');
    expect(f.container.style.getPropertyValue('height')).toBe('560px');
    expect(f.container.style.getPropertyValue('left')).toBe('1024px');
    expect(f.container.style.getPropertyValue('top')).toBe('324px');
    expect(f.doc.body.style.getPropertyValue('overflow')).toBe('auto');
    expect(f.doc.documentElement.style.getPropertyValue('overflow')).toBe('');
    expect(f.box.getAttribute('aria-modal')).toBe('false');
});

test('desktop shell zoom at 80 percent preserves the compact chat size', () => {
    const f = fixture({ width: 1440, height: 900, shellZoom: 0.8 });
    f.win.toggleChatPopup();
    expect(f.container.getBoundingClientRect().width).toBe(400);
    expect(f.container.getBoundingClientRect().height).toBe(560);
});

test('a short desktop viewport keeps the full panel and input within view', () => {
    const f = fixture({ width: 1024, height: 500 });
    f.win.toggleChatPopup();
    expect(f.container.style.getPropertyValue('width')).toBe('400px');
    expect(f.container.style.getPropertyValue('height')).toBe('468px');
    expect(f.container.style.getPropertyValue('top')).toBe('16px');
});

test('mobile app mode retains fullscreen chat even on a wide display', () => {
    const f = fixture({ width: 1024, height: 800, clinic: true });
    f.win.toggleChatPopup();
    expect(f.container.style.getPropertyValue('width')).toBe('1024px');
    expect(f.container.style.getPropertyValue('height')).toBe('800px');
    expect(f.doc.body.style.getPropertyValue('overflow')).toBe('hidden');
    expect(f.box.getAttribute('aria-modal')).toBe('true');
});

test('resizing web chat switches layout and page scrolling without losing the draft', () => {
    const f = fixture({ width: 1024, height: 800 });
    f.doc.body.style.setProperty('overflow', 'auto');
    f.win.toggleChatPopup();
    f.elements.get('chat-input').value = 'Unsent draft';
    f.win.innerWidth = f.win.visualViewport.width = 400;
    f.win.fire('resize');
    jest.advanceTimersByTime(1);
    expect(f.container.style.getPropertyValue('height')).toBe('800px');
    expect(f.doc.body.style.getPropertyValue('overflow')).toBe('hidden');
    f.win.innerWidth = f.win.visualViewport.width = 1024;
    f.win.fire('resize');
    jest.advanceTimersByTime(1);
    expect(f.container.style.getPropertyValue('height')).toBe('560px');
    expect(f.doc.body.style.getPropertyValue('overflow')).toBe('auto');
    expect(f.box.getAttribute('aria-modal')).toBe('false');
    expect(f.elements.get('chat-input').value).toBe('Unsent draft');
});

test.each(['mouse', 'touch'])('drag with %s persists position without opening chat, even after navigation', pointerType => {
    const f = fixture();
    f.button.fire('pointerdown', { pointerType });
    f.button.fire('pointermove', { pointerType, clientX: 80, clientY: 160 });
    f.button.fire('pointerup', { pointerType, clientX: 80, clientY: 160 });
    f.button.fire('click');
    expect(f.container.classList.contains('chat-is-open')).toBe(false);
    expect(f.stored.size).toBe(1);
    const left = f.container.style.getPropertyValue('left');
    f.doc.fire('page:changed');
    jest.advanceTimersByTime(1);
    expect(f.container.style.getPropertyValue('left')).toBe(left);
    const reloaded = fixture({ stored: f.stored });
    expect(reloaded.container.style.getPropertyValue('left')).toBe(left);
});

test('a tap within six pixels still opens chat', () => {
    const f = fixture();
    f.button.fire('pointerdown');
    f.button.fire('pointermove', { clientX: 353, clientY: 704 });
    f.button.fire('pointerup');
    f.button.fire('click');
    expect(f.container.classList.contains('chat-is-open')).toBe(true);
});

test('cancelled drag restores the original position and cannot activate chat', () => {
    const f = fixture();
    const before = f.container.style.getPropertyValue('right');
    f.button.fire('pointerdown');
    f.button.fire('pointermove', { clientX: 100, clientY: 100 });
    f.button.fire('pointercancel');
    f.button.fire('click');
    expect(f.container.classList.contains('chat-is-open')).toBe(false);
    expect(f.container.style.getPropertyValue('right')).toBe(before);
    expect(f.stored.size).toBe(0);
});

test('storage failure does not break drag or close and reopen', () => {
    const f = fixture({ storageFails: true });
    f.button.fire('pointerdown');
    f.button.fire('pointermove', { clientX: -500, clientY: 5000 });
    f.button.fire('pointerup');
    f.button.fire('click');
    expect(f.container.classList.contains('chat-is-open')).toBe(false);
    expect(parseFloat(f.container.style.getPropertyValue('left'))).toBe(8);
    expect(parseFloat(f.container.style.getPropertyValue('top'))).toBe(742);
    f.win.toggleChatPopup();
    f.elements.get('chat-input').value = 'unsent draft';
    f.win.closeChatPopup();
    jest.advanceTimersByTime(250);
    expect(f.doc.body.style.getPropertyValue('overflow')).toBe('');
    f.win.toggleChatPopup();
    expect(f.elements.get('chat-input').value).toBe('unsent draft');
});

test('closing animates for 250ms, restores scroll, and rapid reopen cancels pending close', () => {
    const f = fixture();
    f.doc.body.style.setProperty('overflow', 'auto');
    f.win.toggleChatPopup();
    expect(f.doc.body.style.getPropertyValue('overflow')).toBe('hidden');
    f.win.closeChatPopup();
    expect(f.box.style.getPropertyValue('display')).toBe('flex');
    jest.advanceTimersByTime(200);
    f.win.toggleChatPopup();
    jest.advanceTimersByTime(100);
    expect(f.container.classList.contains('chat-is-open')).toBe(true);
    f.win.closeChatPopup();
    jest.advanceTimersByTime(250);
    expect(f.box.style.getPropertyValue('display')).toBe('none');
    expect(f.doc.body.style.getPropertyValue('overflow')).toBe('auto');
});

test('reduced motion closes immediately', () => {
    const f = fixture({ reduced: true });
    f.win.toggleChatPopup();
    f.win.closeChatPopup();
    expect(f.box.style.getPropertyValue('display')).toBe('none');
    expect(f.container.classList.contains('chat-is-open')).toBe(false);
});

test('rotation keeps a stored icon fully within the new viewport', () => {
    const f = fixture();
    f.button.fire('pointerdown');
    f.button.fire('pointermove', { clientX: 8000, clientY: 8000 });
    f.button.fire('pointerup');
    f.win.innerWidth = f.win.visualViewport.width = 800;
    f.win.innerHeight = f.win.visualViewport.height = 400;
    f.win.fire('resize');
    jest.advanceTimersByTime(1);
    expect(f.container.style.getPropertyValue('left')).toBe('742px');
    expect(f.container.style.getPropertyValue('top')).toBe('342px');
});

test('closing restores the saved edge position using the visible icon size', () => {
    const f = fixture();
    f.button.fire('pointerdown');
    f.button.fire('pointermove', { clientX: 8000, clientY: 8000 });
    f.button.fire('pointerup');
    f.win.toggleChatPopup();
    f.win.closeChatPopup();
    jest.advanceTimersByTime(250);
    expect(f.container.style.getPropertyValue('left')).toBe('342px');
    expect(f.container.style.getPropertyValue('top')).toBe('742px');
});

test('opening while history loads keeps one open state after the authenticated handlers upgrade', async () => {
    const f = fixture({ authenticated: true });
    for (let i = 0; i < 12; i++) await Promise.resolve();
    f.win.toggleChatPopup();
    expect(f.container.classList.contains('chat-is-open')).toBe(true);
    f.releaseHistory();
    for (let i = 0; i < 12; i++) await Promise.resolve();
    expect(typeof f.win.addChatMessage).toBe('function');
    f.win.toggleChatPopup();
    jest.advanceTimersByTime(250);
    expect(f.container.classList.contains('chat-is-open')).toBe(false);
    f.win.toggleChatPopup();
    expect(f.container.classList.contains('chat-is-open')).toBe(true);
    f.win.closeChatPopup();
    jest.advanceTimersByTime(250);
    expect(f.container.classList.contains('chat-is-open')).toBe(false);
});

// ---------- History completeness ----------

const COLLEAGUE = { user_id: 'colleague', user_name: 'Colleague', user_photo: null, role_id: 2 };
const row = (id, message = `m${id}`, extra = {}) => ({ id, message, created_at: '2026-11-29T02:00:00.000Z', ...COLLEAGUE, ...extra });
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => row(from + i));

function chatServer(initial) {
    const server = { rows: initial, urls: [], fail: false, sends: [], reads: [], lastRead: undefined };
    server.fetch = async (url, options = {}) => {
        if (url.endsWith('/api/chat/read')) {
            server.reads.push(JSON.parse(options.body).message_id);
            return { ok: true, json: async () => ({ success: true }) };
        }
        if (options.method === 'POST') {
            return new Promise(resolve => server.sends.push(data => resolve({ ok: true, json: async () => ({ success: true, data }) })));
        }
        server.urls.push(url);
        if (server.fail) return { ok: false, status: 503, json: async () => ({}) };
        const query = new URL(url, 'https://fixture.test').searchParams;
        const before = Number(query.get('before_id')) || Infinity;
        const data = server.rows.filter(item => item.id < before).slice(-100);
        return { ok: true, json: async () => ({ success: true, data, last_read_id: server.lastRead }) };
    };
    return server;
}

function chatSocket() {
    const handlers = {};
    return { connected: true, on(name, fn) { handlers[name] = fn; }, off() {}, emit() {}, receive(data, name = 'chat:message') { handlers[name](data); } };
}

const flush = async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); };
const shown = f => [...f.elements.get('chat-messages').innerHTML.matchAll(/class="chat-text"[^>]*>([^<]*)</g)].map(match => match[1]);

async function openChat(server) {
    const socket = chatSocket();
    const jobs = {};
    const polling = { register(key, job) { jobs[key] = job; }, reconcile() {} };
    const f = fixture({ authenticated: true, fetchImpl: server.fetch, socket, polling });
    await flush();
    return { f, socket, jobs };
}

test('messages missed while disconnected appear after reconnecting, in order', async () => {
    const server = chatServer([row(1), row(2)]);
    const { f, socket } = await openChat(server);
    expect(shown(f)).toEqual(['m1', 'm2']);
    server.rows = range(1, 5);
    socket.receive(row(5));
    f.win.fire('realtime:socket-connected');
    await flush();
    expect(shown(f)).toEqual(['m1', 'm2', 'm3', 'm4', 'm5']);
    expect(f.elements.get('chat-badge').textContent).toBe(3);
});

test('read on the phone: the badge of the panel follows, and the other way round', async () => {
    const server = chatServer(range(1, 5));
    server.lastRead = 3;
    const { f, socket } = await openChat(server);
    const badge = f.elements.get('chat-badge');
    expect(String(badge.textContent)).toBe('2'); // unread since the phone looked last
    socket.receive(row(6));
    expect(String(badge.textContent)).toBe('3');
    socket.receive({ user_id: 'colleague', message_id: 6 }, 'chat:read');
    expect(String(badge.textContent)).toBe('3');
    socket.receive({ user_id: 'fixture', message_id: 6 }, 'chat:read');
    expect(badge.style.display).toBe('none');
    expect(server.reads).toEqual([]); // nobody looked at the panel
    socket.receive(row(7));
    expect(String(badge.textContent)).toBe('1');
    f.win.toggleChatPopup();
    await flush();
    socket.receive(row(8));
    await flush();
    expect(server.reads).toEqual([7, 8]);
});

test('a reconnect during another history request still runs its own check', async () => {
    const server = chatServer([row(1)]);
    const { f } = await openChat(server);
    const calls = server.urls.length;
    f.win.fire('realtime:socket-connected');
    f.win.fire('realtime:socket-connected');
    await flush();
    expect(server.urls.length).toBe(calls + 2);
});

test('returning to the page or opening chat also recovers missed messages', async () => {
    const server = chatServer([row(1)]);
    const { f } = await openChat(server);
    server.rows = range(1, 2);
    f.doc.visibilityState = 'visible';
    f.doc.fire('visibilitychange');
    await flush();
    expect(shown(f)).toEqual(['m1', 'm2']);
    server.rows = range(1, 3);
    f.win.toggleChatPopup();
    await flush();
    expect(shown(f)).toEqual(['m1', 'm2', 'm3']);
});

test('the background check runs even when an iPhone socket still reports connected', async () => {
    const server = chatServer([row(1)]);
    const { f, jobs } = await openChat(server);
    server.rows = range(1, 2);
    await jobs['global-chat-history'].run({});
    expect(shown(f)).toEqual(['m1', 'm2']);
});

test('a failed first load is retried silently while the socket is connected', async () => {
    const server = chatServer([row(1), row(2)]);
    server.fail = true;
    const { f, jobs } = await openChat(server);
    expect(f.elements.get('chat-messages').innerHTML).toContain('Gagal memuat riwayat chat');
    expect(jobs['global-chat-history'].when()).toBe(true);
    server.fail = false;
    await jobs['global-chat-history'].run({});
    expect(shown(f)).toEqual(['m1', 'm2']);
    expect(f.elements.get('chat-messages').innerHTML).not.toContain('Gagal memuat');
    expect(f.elements.get('chat-incoming-sound').play).not.toHaveBeenCalled();
    expect(jobs['global-chat-history'].when()).toBe(false);
});

test('a colleague sending the same text as me is still shown', async () => {
    const server = chatServer([row(1)]);
    const { f, socket } = await openChat(server);
    f.elements.get('chat-input').value = 'ok';
    f.elements.get('chat-send-btn').fire('click');
    await flush();
    socket.receive(row(2, 'ok'));
    expect(shown(f)).toEqual(['m1', 'ok', 'ok']);
});

test('my message appears once whether its echo, history or send response arrives first', async () => {
    const server = chatServer([row(1)]);
    const { f, socket } = await openChat(server);
    const mine = id => row(id, 'ok', { user_id: 'fixture', user_name: 'Fixture Staff', created_at: new Date().toISOString() });
    const send = async () => {
        f.elements.get('chat-input').value = 'ok';
        f.elements.get('chat-send-btn').fire('click');
        await flush();
    };
    await send();
    socket.receive(mine(2));
    server.sends.shift()(mine(2));
    await flush();
    expect(shown(f)).toEqual(['m1', 'ok']);

    await send();
    server.rows = [row(1), mine(2), mine(3)];
    f.win.fire('realtime:socket-connected');
    await flush();
    server.sends.shift()(mine(3));
    socket.receive(mine(3));
    await flush();
    expect(shown(f)).toEqual(['m1', 'ok', 'ok']);

    await send();
    server.sends.shift()(mine(4));
    await flush();
    socket.receive(mine(4));
    expect(shown(f)).toEqual(['m1', 'ok', 'ok', 'ok']);
});

test('scrolling to the top loads older messages and keeps the reading position', async () => {
    const server = chatServer(range(1, 150));
    const { f } = await openChat(server);
    const messages = f.elements.get('chat-messages');
    expect(shown(f)).toHaveLength(100);
    expect(shown(f)[0]).toBe('m51');
    f.win.toggleChatPopup();
    await flush();
    jest.advanceTimersByTime(500);
    Object.defineProperty(messages, 'scrollHeight', { get() { return shown(f).length * 20; } });
    messages.scrollTop = 500;
    messages.fire('scroll');
    messages.scrollTop = 10;
    messages.fire('scroll');
    await flush();
    expect(server.urls[server.urls.length - 1]).toContain('before_id=51');
    expect(shown(f)).toEqual(range(1, 150).map(item => item.message));
    expect(messages.scrollTop).toBe(1010);
    const calls = server.urls.length;
    messages.scrollTop = 5;
    messages.fire('scroll');
    await flush();
    expect(server.urls.length).toBe(calls);
    expect(f.elements.get('chat-incoming-sound').play).not.toHaveBeenCalled();
});

test('more than 100 missed messages leave no hidden gap', async () => {
    const server = chatServer(range(1, 10));
    const { f, socket } = await openChat(server);
    server.rows = range(1, 250);
    socket.receive(row(250));
    f.win.fire('realtime:socket-connected');
    await flush();
    expect(shown(f)).toEqual(range(151, 250).map(item => item.message));
    f.win.toggleChatPopup();
    await flush();
    const messages = f.elements.get('chat-messages');
    messages.scrollHeight = 2000;
    for (let i = 0; i < 2; i++) {
        messages.scrollTop = 500;
        messages.fire('scroll');
        messages.scrollTop = 0;
        messages.fire('scroll');
        await flush();
    }
    expect(shown(f)).toEqual(range(1, 250).map(item => item.message));
});

test('a viewport change keeps the place while reading older messages, and follows the latest otherwise', async () => {
    const { f } = await openChat(chatServer(range(1, 20)));
    const messages = f.elements.get('chat-messages');
    messages.scrollHeight = 2000;
    f.win.toggleChatPopup();
    await flush();
    jest.advanceTimersByTime(1000);
    messages.scrollTop = 700;
    messages.fire('scroll');
    f.win.visualViewport.fire('resize');
    jest.advanceTimersByTime(1000);
    expect(messages.scrollTop).toBe(700);
    messages.scrollTop = 1700;
    messages.fire('scroll');
    f.win.visualViewport.fire('resize');
    jest.advanceTimersByTime(1000);
    expect(messages.scrollTop).toBe(2000);
});

test('scrolling up cancels a pending jump to the latest message', async () => {
    const { f } = await openChat(chatServer(range(1, 20)));
    const messages = f.elements.get('chat-messages');
    messages.scrollHeight = 2000;
    f.win.toggleChatPopup();
    await flush();
    jest.advanceTimersByTime(1000);
    messages.scrollTop = 1700;
    messages.fire('scroll');
    f.win.visualViewport.fire('resize');
    jest.advanceTimersByTime(2);
    messages.scrollTop = 1700;
    f.win.visualViewport.fire('resize');
    messages.scrollTop = 600;
    messages.fire('scroll');
    jest.advanceTimersByTime(1000);
    expect(messages.scrollTop).toBe(600);
});
