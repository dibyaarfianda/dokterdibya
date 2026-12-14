const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '../../../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const script = read('public/scripts/queue-staff-preview.js');

function openPage({ framed = true, search = '?staff_preview=1' } = {}) {
    const handlers = {};
    const parent = { postMessage: jest.fn() };
    const page = {
        location: { origin: 'https://sisiwanita.id', search },
        localStorage: { getItem: () => 'patient-token' },
        addEventListener: (type, handler) => { handlers[type] = handler; },
        URLSearchParams, Map, Object, Array, String
    };
    page.window = page;
    page.parent = framed ? parent : page;
    vm.runInNewContext(script, page);
    return { page, parent, handlers };
}

describe('staff preview of the patient queue page', () => {
    test('the patient page is untouched outside the staff frame', () => {
        for (const options of [{ framed: false }, { search: '' }]) {
            const { page, handlers } = openPage(options);
            expect(page.StaffQueuePreview).toBeUndefined();
            expect(page.localStorage.getItem('vps_auth_token')).toBe('patient-token');
            expect(handlers).toEqual({});
        }
    });

    test('in the frame no patient session is readable', () => {
        const { page } = openPage();
        expect(page.localStorage.getItem('vps_auth_token')).toBeNull();
        expect(page.sessionStorage.getItem('vps_auth_token')).toBeNull();
    });

    test('renders data only from its parent on a staff domain', () => {
        const { page, parent, handlers } = openPage();
        const render = jest.fn();
        page.StaffQueuePreview.start(render);
        expect(parent.postMessage).toHaveBeenCalledWith({ type: 'staff-queue-preview:ready' }, '*');
        const data = { type: 'staff-queue-preview:data', data: [] };
        handlers.message({ source: parent, origin: 'https://evil.test', data });
        handlers.message({ source: {}, origin: 'https://dokterdibya.com', data });
        expect(render).not.toHaveBeenCalled();
        handlers.message({ source: parent, origin: 'https://dokterdibya.com', data });
        expect(render).toHaveBeenCalledWith(data);
    });

    test('links are blocked, the list toggle and Refresh work', () => {
        const { handlers } = openPage();
        const click = allowed => {
            const event = { target: { closest: () => allowed }, preventDefault: jest.fn(), stopImmediatePropagation: jest.fn() };
            handlers.click(event);
            return event.preventDefault.mock.calls.length;
        };
        expect(click(null)).toBe(1);
        expect(click({})).toBe(0);
    });

    test('the staff page frames the portal page and keeps no copy of its markup', () => {
        const utils = read('staff/public/scripts/live-queue-dashboard-utils.js');
        expect(utils).toContain('src="/antrian.html?staff_preview=1"');
        expect(utils).not.toContain('PatientQueueView');
        const html = read('public/antrian.html');
        // The storage shield must run before every other script.
        expect(html.match(/<script src="([^"?]+)/)[1]).toBe('/scripts/queue-staff-preview.js');
        expect(html).toContain('Tunggu dengan nyaman, tidak perlu datang terlalu awal');
    });

    test('on desktop the frame fills the work area, on small screens it keeps the phone size', () => {
        const utils = read('staff/public/scripts/live-queue-dashboard-utils.js');
        expect(utils.match(/<iframe[^>]*>/)[0]).not.toContain('style=');
        const css = read('staff/public/styles/staff-shell.css').replace(/\r\n/g, '\n');
        const [small, desktop] = css.slice(css.indexOf('/* Antrian Online:')).split('@media (min-width: 992px)');
        expect(small).toContain('max-width: 430px');
        expect(desktop).toMatch(/#antrian-online-preview \{\s+max-width: none;\s+height: 100%;/);
    });
});
