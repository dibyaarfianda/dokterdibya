const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..', '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');
const moduleSrc = () => read('public', 'scripts', 'announcement-whatsapp.js');

// Evaluate the ES module as a plain function body (jest runs without --experimental-vm-modules).
function loadModule() {
    const src = moduleSrc().replace(/^export /gm, '');
    // eslint-disable-next-line no-new-func
    return new Function(`${src}\nreturn { confirmText, countsLabel, formatRupiah };`)();
}

describe('Announcement WhatsApp UI pure functions', () => {
    test('confirmText names recipients, rupiah and days', () => {
        const { confirmText } = loadModule();
        const text = confirmText({ recipients: 840, cost_idr: 546386, days: 6 });
        expect(text).toContain('840 pasien');
        expect(text).toContain('Rp546.386');
        expect(text).toContain('6 hari');
        expect(text).toContain('tidak dapat ditarik');
    });

    test('confirmText keeps "1 hari" for one day', () => {
        const { confirmText } = loadModule();
        expect(confirmText({ recipients: 3, cost_idr: 1000, days: 1 })).toContain('selesai dalam 1 hari');
    });

    test('countsLabel formats counts, stopped and null', () => {
        const { countsLabel } = loadModule();
        expect(countsLabel({ queued: 5, sent: 10, failed: 1, status: 'sending' }))
            .toBe('WhatsApp: 10 terkirim · 5 menunggu · 1 gagal');
        expect(countsLabel({ queued: 0, sent: 2, failed: 0, status: 'stopped' }))
            .toBe('WhatsApp: 2 terkirim · 0 menunggu · 0 gagal · dihentikan');
        expect(countsLabel(null)).toBe('');
    });
});

describe('Announcement WhatsApp UI wiring', () => {
    test('kelola-announcement imports the module and sends send_whatsapp', () => {
        const src = read('public', 'scripts', 'kelola-announcement.js');
        expect(src).toMatch(/from '\.\/announcement-whatsapp\.js'/);
        expect(src).toContain('send_whatsapp');
        expect(src).toContain('/announcements/whatsapp-estimate');
        expect(src).toContain('countsLabel(');
    });

    test('markup lives in the module, not in index-adminlte.html', () => {
        expect(read('public', 'index-adminlte.html')).not.toContain('Kirim juga ke WhatsApp');
        const src = moduleSrc();
        expect(src).toContain('Kirim juga ke WhatsApp');
        expect(src).toContain('Yang dikirim hanya judul pengumuman.');
        expect(src).toContain('Belum ada pasien yang setuju menerima WhatsApp.');
    });

    test('module does not read tokens from localStorage', () => {
        expect(moduleSrc()).not.toContain('localStorage.getItem');
    });
});

// Behaviour tests with a minimal stub DOM.
function stubEl() {
    const el = { style: {}, children: [], checked: false, disabled: false, textContent: '', className: '', listeners: {} };
    el.append = (...c) => { el.children.push(...c); };
    el.appendChild = (c) => { el.children.push(c); };
    el.addEventListener = (n, f) => { el.listeners[n] = f; };
    return el;
}
function mountStub(fetchEstimate) {
    const boxes = [];
    const document = { createElement: () => { const e = stubEl(); boxes.push(e); return e; } };
    const src = moduleSrc().replace(/^export /gm, '');
    // eslint-disable-next-line no-new-func
    const { mountWhatsAppOption } = new Function('document', `${src}\nreturn { mountWhatsAppOption };`)(document);
    const form = stubEl();
    const option = mountWhatsAppOption(form, { fetchEstimate });
    return { option, box: form.children[0], input: boxes.find((e) => e.type === 'checkbox') || boxes[2] };
}

describe('mountWhatsAppOption behaviour', () => {
    test('a late create-mode estimate never shows the tick after switching to edit', async () => {
        let resolve;
        const { option, box } = mountStub(() => new Promise((r) => { resolve = r; }));
        const pending = option.refresh(true);
        await option.refresh(false);
        resolve({ live: true, recipients: 5, cost_idr: 1000, days: 1 });
        await pending;
        expect(box.style.display).toBe('none');
        expect(option.isChecked()).toBe(false);
        expect(option.getEstimate()).toBeNull();
    });

    test('resolved live estimate shows an unchecked option; reset hides and unchecks it', async () => {
        const { option, box, input } = mountStub(async () => ({ live: true, recipients: 5, cost_idr: 1000, days: 1 }));
        await option.refresh(true);
        expect(box.style.display).toBe('block');
        expect(option.isChecked()).toBe(false);
        input.checked = true;
        expect(option.isChecked()).toBe(true);
        option.reset();
        expect(box.style.display).toBe('none');
        expect(input.checked).toBe(false);
        expect(option.isChecked()).toBe(false);
    });
});
