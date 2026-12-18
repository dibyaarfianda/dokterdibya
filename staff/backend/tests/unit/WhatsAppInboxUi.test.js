const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..', '..', '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
const pageSrc = read('staff', 'public', 'scripts', 'pages', 'whatsapp-inbox-page.js');
const navSrc = read('staff', 'public', 'scripts', 'shell', 'whatsapp-inbox-nav.js');

// Evaluate the ES module as a plain function body (jest runs without --experimental-vm-modules).
function loadPage() {
    const src = pageSrc
        .replace("import { staffApiRequest } from '../staff-api.js';", 'const staffApiRequest = async () => ({});')
        .replace(/^export /gm, '');
    // eslint-disable-next-line no-new-func
    return new Function('window', 'document', `${src}\nreturn { messageLine, displayPhone, senderLine };`)({}, {});
}

describe('Pesan WhatsApp page', () => {
    const { messageLine, displayPhone, senderLine } = loadPage();

    test('a text message shows its text', () => {
        expect(messageLine({ type: 'text', text: 'Dok, besok praktek?' })).toBe('Dok, besok praktek?');
    });

    test.each([
        ['image', '[Mengirim foto]'],
        ['audio', '[Mengirim pesan suara]'],
        ['video', '[Mengirim video]'],
        ['document', '[Mengirim dokumen]'],
        ['sticker', '[Mengirim stiker]'],
        ['location', '[Mengirim lokasi]'],
        ['contacts', '[Mengirim kontak]'],
        ['reaction', '[Pesan jenis lain]'],
        ['unknown', '[Pesan jenis lain]']
    ])('type %s shows %s', (type, label) => {
        expect(messageLine({ type, text: null })).toBe(label);
    });

    test('a row stored before texts were kept, or cleared later, says so', () => {
        expect(messageLine({ type: null, text: null })).toBe('[Isi tidak disimpan]');
        expect(messageLine({ type: 'text', text: null })).toBe('[Isi tidak disimpan]');
        expect(messageLine(null)).toBe('[Isi tidak disimpan]');
    });

    test('sender: names with ids, several patients on one number, or unknown', () => {
        expect(senderLine({ patients: [{ id: 'P1', name: 'Siti' }] })).toBe('Siti (P1)');
        expect(senderLine({ patients: [{ id: 'P1', name: 'Siti' }, { id: 'P2', name: 'Ani' }] })).toBe('Siti (P1), Ani (P2)');
        expect(senderLine({ patients: [] })).toBe('Nomor tidak dikenal');
        expect(senderLine({})).toBe('Nomor tidak dikenal');
    });

    test('phone is shown in the local form', () => {
        expect(displayPhone('6281234567890')).toBe('0812-3456-7890');
        expect(displayPhone('')).toBe('');
    });

    test('server values never become HTML, and the page cannot send anything', () => {
        expect(pageSrc).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML/);
        expect(pageSrc).toContain('textContent');
        expect(pageSrc).not.toMatch(/method:\s*'(POST|PUT|PATCH|DELETE)'/i);
        expect(pageSrc).not.toMatch(/<textarea|<input/);
        expect(pageSrc).toContain('Hanya baca. Nomor ini tidak membalas chat.');
    });

    test('text sizes are px, dates go through DibyaDateTime', () => {
        expect(pageSrc).not.toMatch(/font-size:\s*[\d.]+rem/);
        expect(pageSrc).toContain('window.DibyaDateTime');
        expect(pageSrc).not.toMatch(/toLocale(Date|Time)?String/);
    });
});

describe('Pesan WhatsApp sidebar item', () => {
    test('needs the permission and waits for the user', () => {
        expect(navSrc).toContain("window.hasAccountPermission('whatsapp_inbox.view')");
        expect(navSrc).toMatch(/if \(!currentUser\(\)\) return false;/);
    });

    test('is injected by the module, put back after the sidebar is rebuilt, and exported for the click', () => {
        expect(navSrc).toContain("const NAV_ID = 'nav-whatsapp-inbox';");
        expect(navSrc).toContain('new MutationObserver(onSidebarMutation)');
        expect(navSrc).toContain('window.showWhatsAppInboxPage = showWhatsAppInboxPage;');
        expect(navSrc).toContain('data-staff-call="showWhatsAppInboxPage"');
        expect(read('staff', 'public', 'index-adminlte.html')).not.toContain('nav-whatsapp-inbox');
    });

    test('bootstrap starts the nav; the page module comes only through the feature loader', () => {
        const bootstrap = read('staff', 'public', 'scripts', 'shell', 'bootstrap.js');
        expect(bootstrap).toContain("import('./whatsapp-inbox-nav.js').then(module => module.initWhatsAppInboxNav())");
        expect(bootstrap).not.toContain('whatsapp-inbox-page.js');
        expect(navSrc).not.toContain('whatsapp-inbox-page.js');
        const loader = read('staff', 'public', 'scripts', 'shell', 'feature-loader.js');
        expect(loader).toMatch(/whatsappInbox: async \(\) => \{[\s\S]{0,200}whatsapp-inbox-page\.js\?v=\$\{version\}/);
    });
});
