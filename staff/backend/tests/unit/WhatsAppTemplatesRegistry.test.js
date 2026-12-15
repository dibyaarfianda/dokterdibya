const { WHATSAPP_TEMPLATES, resolveTemplate, sanitizeParam } = require('../../config/whatsapp-templates');

describe('WhatsApp template registry', () => {
    test.each([
        ['tagihan_terbit', ['nama']],
        ['jadwal_batal', ['nama', 'tanggal']],
        ['konfirmasi_hadir', ['nama', 'jam']],
        ['pengumuman_klinik', ['nama', 'judul']]
    ])('%s has its params', (name, params) => {
        expect(WHATSAPP_TEMPLATES[name]).toMatchObject({ name, language: 'id' });
        expect(WHATSAPP_TEMPLATES[name].params).toEqual(params);
        expect(resolveTemplate(name)).toBe(WHATSAPP_TEMPLATES[name]);
        expect(resolveTemplate(`test_${name}`)).toBe(WHATSAPP_TEMPLATES[name]);
    });

    test('existing entries are unchanged', () => {
        expect(WHATSAPP_TEMPLATES.janji_h1.params).toEqual(['nama', 'tanggal', 'jam']);
        expect(WHATSAPP_TEMPLATES.janji_belum_konfirmasi.params).toEqual(['nama', 'jam']);
        expect(WHATSAPP_TEMPLATES.kontrol_h3.params).toEqual(['nama', 'tanggal']);
    });

    test('sanitizeParam collapses whitespace runs and trims', () => {
        expect(sanitizeParam('A\n\tB     C', 100)).toBe('A B C');
        expect(sanitizeParam('  hello \r\n world  ', 100)).toBe('hello world');
    });

    test('sanitizeParam cuts to max characters', () => {
        expect(sanitizeParam('x'.repeat(300), 100)).toHaveLength(100);
    });

    test('sanitizeParam never splits an emoji at the cut', () => {
        const out = sanitizeParam('a'.repeat(99) + '\u{1F600}\u{1F600}', 100);
        expect(Array.from(out)).toHaveLength(100);
        expect(out.endsWith('\u{1F600}')).toBe(true);
        expect(/[\uD800-\uDBFF]$/.test(out)).toBe(false);
    });

    test('sanitizeParam handles null and undefined', () => {
        expect(sanitizeParam(null, 10)).toBe('');
        expect(sanitizeParam(undefined, 10)).toBe('');
    });
});

describe('sendViaMetaCloud failure details', () => {
    const envKeys = ['WHATSAPP_CLOUD_ENABLED', 'WHATSAPP_CLOUD_ACCESS_TOKEN', 'WHATSAPP_CLOUD_PHONE_NUMBER_ID'];
    let savedEnv;
    let savedFetch;

    beforeEach(() => {
        savedEnv = {};
        for (const k of envKeys) savedEnv[k] = process.env[k];
        savedFetch = global.fetch;
        process.env.WHATSAPP_CLOUD_ENABLED = 'true';
        process.env.WHATSAPP_CLOUD_ACCESS_TOKEN = 'tok';
        process.env.WHATSAPP_CLOUD_PHONE_NUMBER_ID = '123';
    });
    afterEach(() => {
        for (const k of envKeys) {
            if (savedEnv[k] === undefined) delete process.env[k];
            else process.env[k] = savedEnv[k];
        }
        global.fetch = savedFetch;
    });

    function loadService() {
        let svc;
        jest.isolateModules(() => { svc = require('../../services/whatsappService'); });
        return svc;
    }

    test('API error carries errorCode and httpStatus', async () => {
        global.fetch = jest.fn().mockResolvedValue({
            ok: false,
            status: 429,
            json: async () => ({ error: { code: 130429, message: 'Rate limit' } })
        });
        const result = await loadService().sendViaMetaCloud('08123', 'x', { templateName: 't' });
        expect(result).toEqual({ success: false, errorCode: '130429', httpStatus: 429, error: 'Rate limit', method: 'meta' });
    });

    test('API error without code gives null errorCode', async () => {
        global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({}) });
        const result = await loadService().sendViaMetaCloud('08123', 'x');
        expect(result).toMatchObject({ success: false, errorCode: null, httpStatus: 500, method: 'meta' });
    });

    test('network error gives null errorCode and httpStatus', async () => {
        global.fetch = jest.fn().mockRejectedValue(new Error('boom'));
        const result = await loadService().sendViaMetaCloud('08123', 'x');
        expect(result).toEqual({ success: false, errorCode: null, httpStatus: null, error: 'boom', method: 'meta' });
    });

    test('non-JSON answer takes the catch path', async () => {
        global.fetch = jest.fn().mockResolvedValue({
            ok: false,
            status: 502,
            json: async () => { throw new Error('Unexpected token <'); }
        });
        const result = await loadService().sendViaMetaCloud('08123', 'x');
        expect(result).toMatchObject({ success: false, errorCode: null, httpStatus: null, method: 'meta' });
    });

    test('success result is unchanged', async () => {
        global.fetch = jest.fn().mockResolvedValue({
            ok: true,
            status: 200,
            json: async () => ({ messages: [{ id: 'wamid.1' }] })
        });
        const result = await loadService().sendViaMetaCloud('08123', 'x');
        expect(result).toEqual({ success: true, method: 'meta', messageId: 'wamid.1' });
    });
});
